import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { integrate } from "./integrate.mjs";

test("collecting a review keeps other cards, pool branches and missing prerequisites separate", (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "scoped-integration-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  git("init", "-qb", "main");
  git("config", "user.name", "Test");
  git("config", "user.email", "test@example.invalid");
  git("config", "commit.gpgSign", "false");
  git("commit", "--allow-empty", "-qm", "base");
  const base = git("rev-parse", "HEAD");
  const ref = "always-on/integration";
  const old = "always-on/pool-G-C33-r1";
  git("branch", ref);
  git("branch", old);
  const state = new Map();
  const order = ["C33", "D33", "E34", "X0227"].map((id) => ({ id, files: [id] }));
  const ancestors = new Map(order.map(({ id }) => [id, id === "X0227" ? ["E34"] : []]));
  const snapshot = { plan: { order, ancestors }, state };
  for (const { id } of order) {
    if (id !== "C33") {
      git("switch", "--detach", "-q", base);
      writeFileSync(join(cwd, id), id);
      git("add", id);
      git("commit", "-qm", id);
    }
    const head = git("rev-parse", "HEAD");
    state.set(id, { status: "review", base, local: { head, context: "fresh" } });
  }
  const collect = (only) => integrate(snapshot, true, { only, cwd });
  assert.deepEqual(collect("C33").merged, []);
  assert.deepEqual(collect("X0227").conflicts, [["X0227", "等待前置归集"]]);
  assert.equal(git("rev-parse", ref), base);
  const result = collect("D33");
  assert.deepEqual(result.merged, ["D33"]);
  assert.equal(git("ls-tree", "--name-only", ref), "D33");
  assert.equal(git("rev-parse", old), base);
  assert.deepEqual(result.cleanup.branches, []);
  assert.equal(collect("D33").tip, result.tip);
  const preview = integrate(snapshot, false, { cwd });
  assert.deepEqual(preview.cleanup.branches, [`refs/heads/${old}`]);
  assert.deepEqual(preview.merged, ["E34", "X0227"]);
  assert.equal(git("rev-parse", ref), result.tip);
});
