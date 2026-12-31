import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { extensionWritePaths } from "./plan.mjs";

function runGit(cwd, env, args, input) {
  const result = spawnSync(
    "git",
    [
      "--no-optional-locks",
      "--no-replace-objects",
      "-c",
      "core.fsmonitor=false",
      "-c",
      "core.splitIndex=false",
      "-c",
      "core.sparseCheckout=false",
      ...args,
    ],
    {
      cwd,
      env,
      input,
      encoding: "utf8",
      stdio: ["pipe", "pipe", "pipe"],
      maxBuffer: 16 * 1024 * 1024,
    },
  );
  return result.status === 0 ? result.stdout : undefined;
}

function readPatch(cwd, common, id, patchPath) {
  const parts = ["always-on-drafts", id, "change.patch"];
  if (!/^(?:[A-E]\d{2}|X\d{4,})$/.test(id) || resolve(cwd, patchPath) !== join(common, ...parts)) {
    return { reason: "path" };
  }
  let location = realpathSync(common);
  for (const [i, part] of parts.entries()) {
    location = join(location, part);
    const stat = lstatSync(location, { throwIfNoEntry: false });
    if (!stat) return {};
    if (i < parts.length - 1 ? !stat.isDirectory() : !stat.isFile()) return { reason: "file-type" };
  }
  const fd = openSync(location, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    if (!fstatSync(fd).isFile() || realpathSync(location) !== location)
      return { reason: "file-type" };
    return { patch: readFileSync(fd) };
  } finally {
    closeSync(fd);
  }
}

function safePath(path, extension) {
  return (
    path.split("/").every((part) => /^[\w.-]+$/.test(part) && !/^\.(?:\.|git)?$/i.test(part)) ||
    (extension && extensionWritePaths.includes(path))
  );
}

function appliedFiles(raw, extension) {
  const records = raw.split("\0");
  const files = [];
  for (let i = 0; i < records.length - 1; ) {
    const [before, after, , , status] = records[i++].slice(1).split(" ");
    const oldPath = records[i++];
    const rename = status.startsWith("R");
    const path = rename ? records[i++] : oldPath;
    if (!safePath(path, extension) || !safePath(oldPath, extension))
      return { files, reason: "path" };
    const change = { A: "add", M: "modify", D: "delete", R: "rename", T: "type-change" }[status[0]];
    files.push({ path, change, ...(rename ? { from: oldPath } : {}) });
    if (![before, after].every((mode) => /^(?:000000|100644|100755)$/.test(mode))) {
      return { files, reason: "file-type" };
    }
  }
  return { files };
}

function missingFiles(card, files) {
  const present = new Set(files.map(({ path }) => path));
  const required = [card.test, card.regression, ...(card.required ?? [])].filter(Boolean);
  if (!card.scope.some(({ file }) => present.has(file))) {
    required.push(...card.scope.map(({ file }) => file));
  }
  return [...new Set(required)].filter((file) => !present.has(file));
}

/** Preflight only. A complete patch still needs the normal submission checks. */
export function checkDraft(cwd, card, patchPath) {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)),
  );
  env.GIT_NO_LAZY_FETCH = "1";
  const head = runGit(cwd, env, ["rev-parse", "--verify", "HEAD^{commit}"])?.trimEnd();
  const result = { head, files: [], missing: missingFiles(card, []) };
  const reject = (reason) => ({ ...result, status: "invalid", reason });
  if (!head) return reject("repository");
  const common = runGit(cwd, env, [
    "rev-parse",
    "--path-format=absolute",
    "--git-common-dir",
  ])?.trimEnd();
  const root = runGit(cwd, env, ["rev-parse", "--show-toplevel"])?.trimEnd();
  const objects = runGit(cwd, env, [
    "rev-parse",
    "--path-format=absolute",
    "--git-path",
    "objects",
  ])?.trimEnd();
  if (!common || !root || !objects) return reject("repository");

  let draft;
  try {
    draft = readPatch(cwd, common, card.id, patchPath);
  } catch {
    return reject("read");
  }
  if (draft.reason) return reject(draft.reason);
  const { patch } = draft;
  if (!patch) return { ...result, status: "missing" };
  result.patchSha256 = createHash("sha256").update(patch).digest("hex");
  if (!patch.length) return { ...result, status: "partial" };

  const numstat = runGit(root, env, ["apply", "--numstat", "-z", "-"], patch);
  if (numstat === undefined) return reject("patch-format");
  const paths = numstat
    .split("\0")
    .filter(Boolean)
    .map((row) => row.split("\t").slice(2).join("\t"));
  if (!paths.every((path) => safePath(path, card.extension))) return reject("path");
  result.files = [...new Set(paths)].map((path) => ({ path, change: "unknown" }));
  if (paths.some((path) => !card.files.includes(path))) return reject("scope");

  let dir;
  try {
    dir = mkdtempSync(join(tmpdir(), "rakazo-draft-"));
    const objectDirectory = join(dir, "objects");
    mkdirSync(objectDirectory);
    const isolated = {
      ...env,
      GIT_INDEX_FILE: join(dir, "index"),
      GIT_OBJECT_DIRECTORY: objectDirectory,
      GIT_ALTERNATE_OBJECT_DIRECTORIES: JSON.stringify(objects),
    };
    if (runGit(root, isolated, ["read-tree", head]) === undefined) return reject("repository");
    const apply = [
      "-c",
      "apply.ignoreWhitespace=no",
      "apply",
      "--cached",
      "--whitespace=nowarn",
      "-",
    ];
    if (runGit(root, isolated, apply, patch) === undefined)
      return { ...result, status: "conflict" };
    const raw = runGit(root, isolated, [
      "diff",
      "--cached",
      "--raw",
      "--find-renames",
      "--no-ext-diff",
      "--no-textconv",
      "--ignore-submodules=none",
      "-z",
      head,
      "--",
    ]);
    if (raw === undefined) return reject("repository");
    const { files, reason } = appliedFiles(raw, card.extension);
    result.files = files;
    if (reason) return reject(reason);
    for (const { path, from, change } of files) {
      if (!card.files.includes(path) || (from && !card.files.includes(from)))
        return reject("scope");
      if (change !== "add" && change !== "modify") return reject(change ?? "file-type");
      const source = card.scope.find(({ file }) => file === path);
      if (source && source.add !== (change === "add")) return reject("change-kind");
    }
    result.missing = missingFiles(card, files);
    return { ...result, status: result.missing.length ? "partial" : "complete" };
  } catch {
    return reject("isolation");
  } finally {
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
}
