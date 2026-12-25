// The only open of the working repository's database is SQLite read-only backup.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { backup, DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { dir, hash, root } from "../../always-on/plan/plan.mjs";

export async function isolated(run) {
  for (const key of [
    "GIT_DIR",
    "GIT_INDEX_FILE",
    "GIT_COMMON_DIR",
    "GIT_OBJECT_DIRECTORY",
    "GIT_WORK_TREE",
    "RAKAZO_BOARD_WORKTREE",
  ])
    assert(!process.env[key], "请在未指定 " + key + " 的主仓终端运行");
  const work = mkdtempSync(join(tmpdir(), "sa-rehearsal-"));
  try {
    return await run(work);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

export async function withSnapshot(run) {
  return isolated(async (work) => {
    const shared = execFileSync(
      "git",
      ["rev-parse", "--path-format=absolute", "--git-common-dir"],
      { cwd: root, encoding: "utf8" },
    ).trim();
    const source = join(shared, "always-on-plan.sqlite");
    assert(existsSync(source), "缺少本机台账，不得以空库代替");
    const db = new DatabaseSync(source, { readOnly: true });
    const capturedAt = new Date().toISOString();
    const copy = join(work, "snapshot.sqlite");
    try {
      db.exec("PRAGMA query_only=ON; PRAGMA busy_timeout=2500");
      await backup(db, copy);
    } finally {
      db.close();
    }
    return await run({ work, copy, capturedAt });
  });
}
export function fingerprint(file) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const digest = {};
    for (const table of ["events", "members", "standby", "additions"]) {
      const rows = db.prepare("SELECT * FROM " + table + " ORDER BY rowid").all();
      digest[table] = { rows: rows.length, sha256: hash(JSON.stringify(rows)) };
    }
    return digest;
  } finally {
    db.close();
  }
}

// Proposed change is limited to write paths in a temporary copy of the native compiler.
// Input anchors, tests, commands and the number of writable files keep their existing rules.
export const extraPaths = [
  "pnpm-lock.yaml",
  "infra/sandboxes/cubesandbox/template.Dockerfile",
  "apps/mobile/app/(settings)/integrations.tsx",
];
export async function staging(work, plan, extra) {
  const mirror = join(work, "mirror"),
    folder = join(mirror, "docs/super-agent/always-on/plan");
  mkdirSync(folder, { recursive: true });
  // Legacy entry-point claims use merge-base. Give only the disposable Git directory
  // access to the existing object store. No worktree or refs in the source repo.
  const objects = execFileSync(
    "git",
    ["rev-parse", "--path-format=absolute", "--git-path", "objects"],
    { cwd: root, encoding: "utf8" },
  ).trim();
  execFileSync("git", ["init", "-q", "--template="], { cwd: mirror });
  writeFileSync(join(mirror, ".git/objects/info/alternates"), objects + "\n");
  for (const path of [
    "plan.mjs",
    "ledger.mjs",
    "parallel.mjs",
    "team.mjs",
    "books.mjs",
    "extensions.mjs",
    "specs",
    "../mechanisms.md",
    "../rollout.md",
    "../08-tasks/extensions",
  ]) {
    cpSync(join(dir, path), join(folder, path), { recursive: true });
  }
  const compiler = join(folder, "plan.mjs");
  const before = readFileSync(compiler, "utf8"),
    needle = "filePath.test(value.slice(1))";
  assert.equal(before.split(needle).length, 2);
  const after = before.replace(
    needle,
    "(" +
      needle +
      " || (extension && " +
      JSON.stringify(extraPaths) +
      ".includes(value.slice(1))))",
  );
  const count =
    "plan.ancestors.get(end[0]).size === plan.cards.filter((c) => !c.extension).length - 1";
  const required =
    "plan.cards.every((c) => c.extension || c.id === end[0] || plan.ancestors.get(end[0]).has(c.id))";
  assert(after.includes(count) || after.includes(required), "上游预检已变化，请重新核对");
  writeFileSync(compiler, after.replace(count, required));
  for (const c of [...plan.cards, ...extra]) {
    for (const file of [c.path, ...c.writes.map((s) => s.slice(1)), c.test, c.regression].filter(
      Boolean,
    )) {
      assert(/^(?:apps|packages|infra)\/|^pnpm-lock\.yaml$/.test(file) && !file.includes(".."));
      if (existsSync(join(root, file)) && !existsSync(join(mirror, file))) {
        mkdirSync(dirname(join(mirror, file)), { recursive: true });
        cpSync(join(root, file), join(mirror, file));
      }
    }
    assert(/^[\w-]+$/.test(c.evidence));
    const evidence = "../results/" + c.evidence + ".json";
    cpSync(join(dir, evidence), join(folder, evidence));
  }
  const modules = await Promise.all(
    ["plan", "ledger", "books", "extensions"].map(
      (n) => import(pathToFileURL(join(folder, n + ".mjs"))),
    ),
  );
  const api = Object.assign({}, ...modules);
  assert.equal(api.root, realpathSync(mirror));
  return api;
}
