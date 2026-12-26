import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { git } from "./evidence.mjs";
import { hash, root } from "./plan.mjs";

// Use reviewed inputs without checking out a developer's branch or mounting any UI.
const sources = {
  E05: "e54424bf6ad3fe6ecf1aa72b83175ad7c312d6b2",
  E15: "0a9ed6279c851abc42eae68fdf02e66196246440",
  E16: "eb9d6f0864a2a4dcc0a9e4535a27007fb12b82ea",
  E25: "5b72104dad9a5a23a515c4fdbb145d6f00062553",
};
const runs = [];
for (const [upstream, folder] of [
  ["E15", "apps/web/src/pages/space"],
  ["E16", "apps/mobile/lib/goals"],
]) {
  assert.equal(git(root, "merge-base", sources.E05, sources[upstream]), sources.E05);
  const tree = git(
    root,
    "merge-tree",
    "--write-tree",
    "--no-messages",
    sources[upstream],
    sources.E25,
  );
  const list = folder + "/GoalList.tsx";
  assert.equal(git(root, "ls-tree", "--name-only", tree, "--", list), "");
  const path = mkdtempSync(join(tmpdir(), "goal-command-"));
  try {
    const files = {};
    writeFileSync(join(path, "package.json"), JSON.stringify({ type: "module" }));
    for (const key of ["client-command", "revision"]) {
      const source = git(root, "show", tree + ":packages/core/src/goals/" + key + ".ts");
      files[key] = hash(source);
      writeFileSync(join(path, key + ".js"), stripTypeScriptTypes(source));
    }
    const { prepareClientCommand, settleClientCommand } = await import(
      pathToFileURL(join(path, "client-command.js")).href
    );
    const scope = ["server", "first", "space"];
    const input = { goalId: "goal", commandId: "one", expectedRevision: "3", op: "pause" };
    const pending = prepareClientCommand(scope, input).pending;
    const repeat = prepareClientCommand(scope, input, pending);
    const switched = ["server", "second", "space"];
    const control = prepareClientCommand(switched, input).action;
    const changed = prepareClientCommand(switched, input, pending).action;
    const stale = settleClientCommand([...scope, input.goalId], pending, { kind: "stale" }, null);
    assert.equal(control, "send");
    assert.equal(changed, "refresh");
    assert.equal(repeat.action, "replay");
    assert.equal(repeat.request.commandId, input.commandId);
    assert(stale.readBack && stale.pending === null);
    runs.push({
      upstream,
      tree,
      absent: list,
      files,
      control,
      changed,
      repeat: repeat.action,
      stale,
    });
  } finally {
    rmSync(path, { recursive: true, force: true });
  }
}
console.log(JSON.stringify({ node: process.versions.node, sources, runs }, null, 2));
