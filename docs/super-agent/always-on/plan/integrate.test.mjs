import assert from "node:assert/strict";
import { mkdirSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { git } from "./evidence.mjs";
import { gitFixture } from "./git-fixture.mjs";
import { integrate } from "./integrate.mjs";

test("a review checks its prerequisites but neither collects nor retires another task", (t) => {
  const parent = realpathSync(gitFixture(t));
  const cwd = join(parent, "repo");
  mkdirSync(cwd);
  renameSync(join(parent, ".git"), join(cwd, ".git"));
  const run = (...args) => git(cwd, ...args);
  const ref = "always-on/integration";
  const branch = "always-on/pool-G-C33-r1";
  function commit(file, text = file) {
    writeFileSync(join(cwd, file), text);
    run("add", file);
    run("commit", "-qm", file);
    return run("rev-parse", "HEAD");
  }
  const base = commit("C33");
  run("branch", ref);
  run("branch", branch);
  const unclaimed = "always-on/pool-G-C33-r2";
  run("branch", unclaimed);
  const ordered = ["C33", "D33", "E34", "X0227"].map((id) => ({ id, files: [id] }));
  const ancestors = new Map(
    ordered.map(({ id }) => [
      id,
      new Set(id === "X0227" ? ["E34", "C33"] : id === "E34" ? ["C33"] : []),
    ]),
  );
  const state = new Map();
  for (const { id } of ordered) {
    run("switch", "-q", "--detach", base);
    const head = id === "C33" ? base : commit(id);
    state.set(id, {
      id,
      base,
      status: "review",
      local: { head, context: "fresh" },
      at: "2000-01-01 00:00:00",
    });
  }
  Object.assign(state.get("C33"), {
    owner: "G",
    rev: 3,
    claimBranch: branch,
    proof: { head: base, source: { files: ["C33"] } },
  });
  const review = join(parent, "rakazo-worktrees", "review-D33");
  run("worktree", "add", "-q", "--detach", review, state.get("D33").local.head);
  const snapshot = { plan: { ordered, ancestors }, state };
  const collect = (only, apply = true) => integrate(snapshot, apply, { only, cwd });
  assert.deepEqual(collect("C33").merged, []);
  assert.deepEqual(collect("X0227").conflicts, [["X0227", "等待前置归集"]]);
  assert.deepEqual(collect("D33", false).merged, ["D33"]);
  assert.equal(run("rev-parse", ref), base);
  const result = collect("D33");
  assert.deepEqual(result.merged, ["D33"]);
  assert.equal(run("ls-tree", "--name-only", ref), "C33\nD33");
  assert.equal(collect("D33").tip, result.tip);
  assert.deepEqual(result.cleanup, { branches: [], worktrees: [], errors: [] });
  const preview = integrate(snapshot, false, { cwd });
  assert.deepEqual(preview.cleanup.branches, [`refs/heads/${branch}`]);
  assert.deepEqual(preview.cleanup.worktrees, [review]);
  assert.deepEqual(preview.merged, ["E34", "X0227"]);
  assert.equal(run("rev-parse", ref), result.tip);
  assert.deepEqual(collect("E34").merged, ["E34"]);

  // A grandparent can already be in history, yet its approved source can have changed.
  run("switch", "-q", "--detach", ref);
  const drift = commit("C33", "changed");
  run("update-ref", `refs/heads/${ref}`, drift);
  const blocked = collect("X0227");
  assert.deepEqual(
    blocked.conflicts.map(([id]) => id),
    ["C33", "X0227"],
  );
  assert.match(blocked.conflicts[0][1], /来源文件已变/);
  assert.equal(run("rev-parse", ref), drift);
  run("update-ref", `refs/heads/${ref}`, commit("C33"), drift);
  assert.deepEqual(collect("X0227").merged, ["X0227"]);
  assert.equal(run("rev-parse", branch), base);
  assert.equal(run("rev-parse", unclaimed), base);
  const sweep = integrate(snapshot, true, { cwd });
  assert.deepEqual(sweep.cleanup, {
    branches: [`refs/heads/${branch}`],
    worktrees: [review],
    errors: [],
  });
  assert.equal(run("rev-parse", unclaimed), base);
});
