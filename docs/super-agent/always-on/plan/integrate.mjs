import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { developmentHead, missingDependencies } from "./ledger.mjs";
import { root } from "./plan.mjs";

const ref = "refs/heads/always-on/integration";
function gitAt(cwd, ...args) {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    stdio: "pipe",
  }).trim();
}

export function integrate({ plan, state }, apply = false, { only, cwd = root } = {}) {
  const git = gitAt.bind(null, cwd);
  const previous = git("rev-parse", ref);
  if (git("worktree", "list", "--porcelain").split("\n").includes(`branch ${ref}`))
    throw Error("集成分支正在使用");
  let tip = previous;
  const merged = [];
  const conflicts = [];
  const heads = new Map();
  const covered = new Set(git("rev-list", tip).split("\n"));
  const eligible = plan.order.filter(
    (c) =>
      (only === undefined || c.id === only) &&
      developmentHead(state.get(c.id)) &&
      !missingDependencies(plan, state, c).length,
  );
  for (const card of eligible) {
    const head = developmentHead(state.get(card.id));
    if (!covered.has(head)) {
      if (
        [...plan.ancestors.get(card.id)].some((id) => {
          const dependencyHead = developmentHead(state.get(id));
          return !covered.has(dependencyHead) && !heads.has(dependencyHead);
        })
      ) {
        conflicts.push([card.id, "等待前置归集"]);
        continue;
      }
      const row = state.get(card.id);
      const files = git("diff", "--name-only", "--no-renames", row.base, head).split("\n");
      if (files.some((file) => !card.files.includes(file))) {
        conflicts.push([card.id, "scope", files]);
        continue;
      }
      let tree;
      try {
        tree = git("merge-tree", "--write-tree", `--merge-base=${row.base}`, tip, head).split(
          "\n",
        )[0];
      } catch (error) {
        if (error.status !== 1) throw error;
        conflicts.push([card.id, error.stdout.slice(-300)]);
        continue;
      }
      tip = git("commit-tree", tree, "-p", tip, "-p", head, "-m", `Integrate reviewed ${card.id}`);
      merged.push(card.id);
    }
    heads.set(head, card);
  }
  if (apply && tip !== previous) git("update-ref", ref, tip, previous);
  const result = { tip, merged, conflicts, count: heads.size };
  // A review grants permission to collect one card, never to retire other checkouts.
  if (only !== undefined)
    return { ...result, cleanup: { branches: [], worktrees: [], errors: [] } };
  if (!apply) return { ...result, cleanup: cleanup(heads, state, false, cwd) };
  // A separate lock keeps slow worktree removal off the ledger's write path.
  const lock = new DatabaseSync(
    join(
      git("rev-parse", "--path-format=absolute", "--git-common-dir"),
      "always-on-cleanup.sqlite",
    ),
  );
  try {
    try {
      lock.exec("BEGIN IMMEDIATE");
    } catch (error) {
      if (error.errcode === 5) return { ...result, cleanup: "running" };
      throw error;
    }
    return { ...result, cleanup: cleanup(heads, state, true, cwd) };
  } finally {
    lock.close();
  }
}

function cleanup(heads, state, apply, cwd) {
  const git = gitAt.bind(null, cwd);
  const branches = [],
    worktrees = [],
    errors = [];
  const common = git("rev-parse", "--path-format=absolute", "--git-common-dir");
  const records = git("worktree", "list", "--porcelain").split("\n\n");
  for (const record of records) {
    const [pathLine, headLine, mode, ...flags] = record.split("\n");
    const path = pathLine.slice(9),
      head = headLine?.slice(5),
      card = heads.get(head);
    if (
      !card ||
      mode !== "detached" ||
      flags.length ||
      [cwd, process.cwd()].some((p) => p === path || p.startsWith(`${path}/`))
    )
      continue;
    const match = basename(path).match(/^(?:[a-j]-)?review-([a-e]\d{2}|x\d{4})(?:-r\d+)?$/i);
    if (
      !match ||
      match[1].toUpperCase() !== card.id ||
      resolve(path, "..") !== resolve(common, "../../rakazo-worktrees")
    )
      continue;
    if (Date.now() - Date.parse(`${state.get(card.id).at.replace(" ", "T")}Z`) < 3600000) continue;
    try {
      if (git("-C", path, "status", "--porcelain")) continue;
      const ignored = git(
        "-C",
        path,
        "ls-files",
        "--others",
        "--ignored",
        "--exclude-standard",
        "--directory",
      );
      if (
        ignored
          .split("\n")
          .some(
            (p) =>
              p &&
              !/(^|\/)(node_modules|\.turbo)\/?$/.test(p) &&
              p !== ".tmp/" &&
              p !== "packages/db/src/generated/",
          )
      )
        continue;
      if (apply) {
        if (existsSync(join(path, ".tmp"))) {
          const archive = join(common, "always-on-review-archive");
          mkdirSync(archive, { recursive: true });
          cpSync(join(path, ".tmp"), mkdtempSync(join(archive, `${basename(path)}-`)), {
            recursive: true,
            verbatimSymlinks: true,
          });
        }
        if (git("-C", path, "rev-parse", "HEAD") !== head) continue;
        git("worktree", "remove", path);
      }
      worktrees.push(path);
    } catch (error) {
      errors.push(error.message);
    }
  }
  for (const line of git(
    "for-each-ref",
    "--format=%(objectname) %(refname) %(worktreepath)",
    "refs/heads",
  ).split("\n")) {
    const [head, name, occupied] = line.split(" "),
      card = heads.get(head);
    if (!card || occupied || records.some((r) => r.split("\n").includes(`branch ${name}`)))
      continue;
    const task = `TASK-${String(card.number).padStart(4, "0")}`;
    if (
      !new RegExp(
        "^(?:agent-[a-j]/(?:" +
          task +
          "|" +
          card.id +
          ")|agent-" +
          card.id +
          "(?:-rework)?|always-on/(?:(?:pool-)?[a-j]-)?" +
          card.id +
          "(?:-r[0-9]+)?)$",
        "i",
      ).test(name.slice(11))
    )
      continue;
    try {
      if (apply) git("update-ref", "-d", name, head);
      branches.push(name);
    } catch (error) {
      errors.push(error.message);
    }
  }
  return { branches, worktrees, errors };
}
