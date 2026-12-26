import assert from "node:assert/strict";
import { test } from "node:test";
import { onDisk } from "./extensions.mjs";
import { preparation } from "./parallel.mjs";
import { extend, hash, livePlan, loadPlan } from "./plan.mjs";

test("A29 live claims require the backup key definition and package export without changing the published card", () => {
  const base = loadPlan();
  const published = base.map.get("A29");
  const live = livePlan(base);
  const card = live.map.get("A29");

  assert.deepEqual(published.deps, ["A14"]);
  assert.deepEqual(card.deps, ["A14", "B06", "B07"]);
  assert.equal(card.text, published.text);
  assert.equal(live.stamp, base.stamp);
  assert.equal(
    live.order.find(({ id }) => id === card.id),
    card,
  );
  assert(live.ancestors.get(card.id).has("B06"));
  assert(live.ancestors.get(card.id).has("B07"));
});

test("A25 claims require the title storage and read handoffs without changing existing card credentials", () => {
  const base = loadPlan();
  const extensions = onDisk(base);
  const storage = extensions.find(
    ({ test }) => test === "packages/db/src/goals/display-title-storage.postgres.test.ts",
  );
  const read = extensions.find(
    ({ test }) => test === "apps/api/src/goals/display-title-read.postgres.test.ts",
  );
  assert(storage);
  assert(read);
  const published = livePlan(
    extend(
      base,
      extensions.filter((spec) => spec !== storage && spec !== read),
    ),
  );
  const live = livePlan(extend(base, extensions));
  const original = published.map.get("A25");
  const card = live.map.get("A25");

  assert.deepEqual(card.deps, [...original.deps, storage.id, read.id]);
  assert.equal(hash(card.text), hash(original.text));
  assert.equal(live.stamp, published.stamp);
  assert.deepEqual(live.map.get(storage.id).deps, ["X0192", "A17", "A18"]);
  assert.deepEqual(live.map.get(read.id).deps, [storage.id, "A19", "A20", "E11"]);
  assert(!live.ancestors.get("X0192").has("A25"));
  for (const previous of published.cards) {
    const current = live.map.get(previous.id);
    assert.equal(hash(current.text), hash(previous.text), previous.id);
    assert.deepEqual(preparation(live, current), preparation(published, previous), previous.id);
  }
});

test("E19 live claims include the read-position draft's modules while preserving published inputs", () => {
  const base = loadPlan();
  const extensions = onDisk(base);
  const resultVersion = extensions.find(
    ({ test }) => test === "packages/db/src/goals/result-version.postgres.test.ts",
  );
  assert(resultVersion);
  const published = extend(base, [resultVersion]);
  const live = livePlan(published);
  const original = published.map.get("E19");
  const card = live.map.get("E19");

  assert.deepEqual(original.deps, ["A13", "E04"]);
  assert.deepEqual(card.deps, ["A13", "E04", "A15", "A16", "A20", "A21", resultVersion.id]);
  assert.equal(card.text, original.text);
  assert.equal(live.stamp, published.stamp);
  assert.equal(live.order.find(({ id }) => id === card.id), card);
  assert(!live.ancestors.get(card.id).has(card.id));
  for (const previous of published.cards) {
    assert.deepEqual(
      preparation(live, live.map.get(previous.id)),
      preparation(published, previous),
      previous.id,
    );
  }
});

test("goal tool approval orders the gate, T4, and model assembly without rewriting either published card", () => {
  const base = loadPlan();
  const extensions = onDisk(base);
  const gate = extensions.find(
    ({ test }) =>
      test === "packages/adapters/src/runs/tools/goal-group-approval-gate.postgres.test.ts",
  );
  assert(gate);
  const published = extend(base, extensions);
  const withoutGate = livePlan(
    extend(
      base,
      extensions.filter((spec) => spec !== gate),
    ),
  );
  const live = livePlan(published);
  assert.deepEqual(live.map.get(gate.id).deps, ["D17", "D15"]);
  for (const [id, dependency] of [
    ["C24", gate.id],
    ["D32", "C24"],
  ]) {
    const original = published.map.get(id);
    const current = live.map.get(id);
    assert.deepEqual(withoutGate.map.get(id).deps, original.deps);
    assert.deepEqual(current.deps, [...original.deps, dependency]);
    assert.equal(hash(current.text), hash(original.text));
    assert.deepEqual(current.files, original.files);
    assert.deepEqual(preparation(live, current), preparation(published, original));
  }
  assert(live.ancestors.get("D32").has(gate.id));
  assert(live.ancestors.get("C24").has("D17"));
  assert.throws(
    () =>
      livePlan(
        extend(
          base,
          extensions.map((spec) =>
            spec === gate ? { ...spec, deps: [...spec.deps, "D32"] } : spec,
          ),
        ),
      ),
    /循环依赖/,
  );
});
