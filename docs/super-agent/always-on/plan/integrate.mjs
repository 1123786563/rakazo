import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { verifySourceTip } from "./integrated-source.mjs";
import { developmentHead, missingDependencies, poolBranch } from "./ledger.mjs";
import { root } from "./plan.mjs";

const main = "refs/heads/main";
const ref = "refs/heads/always-on/integration";
function gitAt(cwd, ...args) {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    stdio: "pipe",
  }).trim();
}

function branchRefs(git, ...patterns) {
  return git(
    "for-each-ref",
    "--format=%(objectname) %(refname) %(symref) %(if)%(worktreepath)%(then)occupied%(end)",
    ...patterns,
  )
    .split("\n")
    .map((line) => {
      const [head, name, target, occupied] = line.split(" ");
      return { head, name, target, occupied };
    });
}

// Rebase and bisect temporarily detach HEAD. Their original branches and pending
// updates live in each worktree's own Git directory, including the main checkout.
function operationInProgress(dir, occupied) {
  const oid = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
  const files = readdirSync(dir);
  const read = (file) => readFileSync(join(dir, file), "utf8").trimEnd();
  const invalid = () => {
    throw Error(`无法确认工作树占用状态 ${dir}`);
  };
  const bisect = files.some((file) => file.startsWith("BISECT_"));
  if (bisect) {
    if (!files.includes("BISECT_START")) invalid();
    const start = read("BISECT_START");
    if (!start || /\s/.test(start)) invalid();
    if (!oid.test(start))
      occupied.add(start.startsWith("refs/heads/") ? start : `refs/heads/${start}`);
  }
  const rebases = ["rebase-merge", "rebase-apply"].filter((name) => files.includes(name));
  // REBASE_HEAD alone can survive a successful --continue or --skip.
  for (const rebase of rebases) {
    const state = readdirSync(join(dir, rebase));
    if (!state.includes("head-name")) {
      if (rebase === "rebase-apply" && state.includes("applying")) continue; // git am
      invalid();
    }
    const name = read(`${rebase}/head-name`);
    if (name !== "detached HEAD") {
      if (!/^refs\/heads\/\S+$/.test(name)) invalid();
      occupied.add(name);
    }
    if (state.includes("update-refs")) {
      // Git stores one ref, its old object ID and its replacement per entry.
      const updates = read(`${rebase}/update-refs`).split("\n");
      for (let i = 0; i < updates.length; i += 3) {
        if (
          !/^refs\/\S+$/.test(updates[i]) ||
          !oid.test(updates[i + 1]) ||
          !oid.test(updates[i + 2])
        )
          invalid();
        occupied.add(updates[i]);
      }
    } else {
      for (const file of ["git-rebase-todo", "done"]) {
        if (state.includes(file) && /^(?:update-ref|u)\s/m.test(read(`${rebase}/${file}`)))
          invalid();
      }
    }
  }
  return (
    bisect ||
    rebases.length > 0 ||
    ["MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD", "sequencer", "index.lock", "HEAD.lock"].some(
      (name) => files.includes(name),
    )
  );
}

function worktreeUsage(git) {
  const common = git("rev-parse", "--path-format=absolute", "--git-common-dir");
  const linked = join(common, "worktrees");
  const dirs = [common];
  if (existsSync(linked)) {
    for (const id of readdirSync(linked)) dirs.push(join(linked, id));
  }
  const occupied = new Set();
  const detached = new Map();
  const records = git("worktree", "list", "--porcelain", "-z").split("\0\0").filter(Boolean);
  // Git can omit a worktree with missing administrative files.
  if (records.length !== dirs.length) throw Error("无法确认工作树占用状态");
  const idle = new Set();
  for (const dir of dirs) if (!operationInProgress(dir, occupied) && dir !== common) idle.add(dir);
  if (occupied.size) {
    const pending = branchRefs(git, ...occupied);
    for (const name of [...occupied]) {
      const branch = pending.find((entry) => entry.name === name);
      if (!branch) throw Error("无法确认工作树占用状态");
      if (branch.target) occupied.add(branch.target);
    }
  }
  for (const record of records) {
    const [path, head, mode, ...flags] = record.split("\0");
    if (mode?.startsWith("branch ")) occupied.add(mode.slice(7));
    else if (mode !== "detached" || /^HEAD 0+$/.test(head)) throw Error("无法确认工作树占用状态");
    else if (!flags.length) detached.set(path.slice(9), head.slice(5));
  }
  return { common, occupied, detached, idle };
}

function integrationHead(git) {
  const branches = branchRefs(git, main, ref);
  const branch = branches.find(({ name }) => name === ref);
  if (!branch) throw Error("集成分支不存在");
  if (branch.target) throw Error("集成分支不能是符号引用");
  if (branches.some(({ name, target }) => name === main && target === ref))
    throw Error("main 是指向集成分支的符号引用");
  if (branch.occupied || worktreeUsage(git).occupied.has(ref)) throw Error("集成分支正在使用");
  return branch.head;
}

export function integrate({ plan, state }, apply = false, options = {}) {
  // The original third argument lets branch-only callers skip worktrees.
  const {
    only,
    cwd = root,
    includeTrees = true,
    registry,
  } = typeof options === "boolean" ? { includeTrees: options } : options;
  const git = gitAt.bind(null, cwd);
  const previous = integrationHead(git);
  let tip = previous;
  const merged = [];
  const conflicts = [];
  const reviewed = [];
  const stale = new Set();
  const covered = new Set(git("rev-list", tip).split("\n"));
  // Published order predates live dependencies. Check even already-covered sources first.
  const prerequisites = only === undefined ? undefined : new Set(plan.ancestors.get(only));
  const eligible = plan.ordered.filter(
    (c) =>
      (!prerequisites || c.id === only || prerequisites.has(c.id)) &&
      developmentHead(state.get(c.id)) &&
      !missingDependencies(plan, state, c).length,
  );
  for (const card of eligible) {
    const row = state.get(card.id);
    const head = developmentHead(row);
    if (row.proof?.source) {
      try {
        verifySourceTip(cwd, row, row.proof.source.files, tip, card, registry);
      } catch (error) {
        conflicts.push([card.id, error.message]);
        stale.add(card.id);
        continue;
      }
    }
    // Check previously collected sources without collecting a prerequisite for this review.
    if (only !== undefined && card.id !== only) continue;
    if (!covered.has(head)) {
      if (
        [...plan.ancestors.get(card.id)].some(
          (id) => stale.has(id) || !covered.has(developmentHead(state.get(id))),
        )
      ) {
        conflicts.push([card.id, "等待前置归集"]);
        continue;
      }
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
      covered.add(head);
      merged.push(card.id);
    }
    reviewed.push(card);
  }
  if (apply && tip !== previous) {
    if (integrationHead(git) !== previous) throw Error("集成分支已变化");
    git("update-ref", "--no-deref", ref, tip, previous);
  }
  const result = { tip, merged, conflicts, count: reviewed.length };
  if (only !== undefined)
    return { ...result, cleanup: { branches: [], worktrees: [], errors: [] } };
  if (!apply || !includeTrees)
    return { ...result, cleanup: cleanup(cwd, reviewed, state, apply, includeTrees) };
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
    return { ...result, cleanup: cleanup(cwd, reviewed, state, true, true) };
  } finally {
    lock.close();
  }
}

function cleanup(cwd, reviewed, state, apply, includeTrees) {
  const git = gitAt.bind(null, cwd);
  const claims = new Map();
  const heads = new Map();
  for (const card of reviewed) {
    const row = state.get(card.id);
    const head = developmentHead(row);
    const rev = Number(row.claimBranch?.match(/-r([1-9]\d*)$/)?.[1]);
    if (rev < row.rev && row.claimBranch === poolBranch(row.owner, card.id, rev))
      claims.set("refs/heads/" + row.claimBranch, head);
    // Only a unique task commit can identify a legacy branch or detached review tree.
    heads.set(head, heads.has(head) || row.proof?.source || head === row.base ? null : card);
  }
  const branches = [],
    worktrees = [],
    errors = [];
  const { common, occupied: inUse, detached, idle } = worktreeUsage(git);
  for (const [path, head] of includeTrees ? detached : []) {
    const card = heads.get(head);
    if (!card || [cwd, process.cwd()].some((p) => p === path || p.startsWith(`${path}/`))) continue;
    const match = basename(path).match(/^(?:[a-j]-)?review-([a-e]\d{2}|x\d{4})(?:-r\d+)?$/i);
    if (
      !match ||
      match[1].toUpperCase() !== card.id ||
      resolve(path, "..") !== resolve(common, "../../rakazo-worktrees")
    )
      continue;
    if (Date.now() - Date.parse(`${state.get(card.id).at.replace(" ", "T")}Z`) < 3600000) continue;
    try {
      const dir = git("-C", path, "rev-parse", "--absolute-git-dir");
      if (!idle.has(dir)) continue;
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
        const current = worktreeUsage(git);
        if (current.detached.get(path) !== head || !current.idle.has(dir)) continue;
        git("worktree", "remove", path);
      }
      worktrees.push(path);
    } catch (error) {
      errors.push(error.message);
    }
  }
  const refs = branchRefs(git, "refs/heads");
  const protectedNames = new Set([main, ref, refs.find(({ name }) => name === main)?.target]);
  for (const { head, name, target, occupied } of refs) {
    if (target || occupied || protectedNames.has(name) || inUse.has(name)) continue;
    const card = heads.get(head);
    if (claims.has(name)) {
      if (claims.get(name) !== head) continue;
    } else {
      if (!card || state.get(card.id).claimBranch) continue;
      const task = `TASK-${String(card.number).padStart(4, "0")}`;
      if (
        !new RegExp(
          "^(?:agent-[a-j]/(?:" +
            task +
            "|" +
            card.id +
            ")|agent-" +
            card.id +
            "(?:-rework)?|always-on/(?:[a-j]-)?" +
            card.id +
            "(?:-r[0-9]+)?)$",
          "i",
        ).test(name.slice(11))
      )
        continue;
    }
    try {
      if (apply) {
        if (worktreeUsage(git).occupied.has(name)) continue;
        git("update-ref", "--no-deref", "-d", name, head);
      }
      branches.push(name);
    } catch (error) {
      errors.push(error.message);
    }
  }
  return { branches, worktrees, errors };
}
