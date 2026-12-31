import assert from "node:assert/strict";
import { test } from "node:test";
import { hasOriginalReadSignal } from "./claim.mjs";
import { validateScope } from "./evidence.mjs";
import { onDisk } from "./extensions.mjs";
import { missingDependencies, openLedger } from "./ledger.mjs";
import { preparation, verifyPlanUnchanged } from "./parallel.mjs";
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
  // Compare at publication time. Later receipt writers independently retire B24 preparation.
  const atPublication = extensions.filter((spec) => spec.number <= read.number);
  const live = livePlan(extend(base, atPublication));
  const published = livePlan(
    extend(
      base,
      atPublication.filter(
        ({ id }) => id !== storage.id && id !== read.id && !live.ancestors.get(id).has(storage.id),
      ),
    ),
  );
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
  assert.equal(
    live.order.find(({ id }) => id === card.id),
    card,
  );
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
      extensions.filter((spec) => spec !== gate && !spec.deps.includes(gate.id)),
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
    const baseInputs = id === "D32" ? [...original.deps, "D12", "B30"] : original.deps;
    const modelInput =
      id === "D32"
        ? ["X0224", "X0225", "X0229", "X0230"].filter((key) => published.map.has(key))
        : [];
    assert.deepEqual(withoutGate.map.get(id).deps, [...baseInputs, ...modelInput]);
    assert.deepEqual(current.deps, [...baseInputs, dependency, ...modelInput]);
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

test("X0195 uses the test-only scope for new claims and preserves already-started scopes", () => {
  const base = loadPlan();
  const extensions = onDisk(base);
  const published = extend(base, extensions);
  const originalPlan = livePlan(published);
  const original = originalPlan.map.get("X0195");
  const live = livePlan(published, null);
  const active = live.map.get("X0195");
  assert.deepEqual(active.deps, ["E08", "A30", "B20"]);
  assert.deepEqual(active.files, [original.test]);
  assert.equal(active.text, original.text);
  assert(live.map.get("C28").deps.includes("X0195"));
  assert(live.ancestors.get("X0195").has("B20"));
  for (const card of originalPlan.cards) {
    if (card.id !== "X0195") assert.deepEqual(live.map.get(card.id), card);
  }
  assert.deepEqual(livePlan(published, { rev: 1, inputs: {} }).map.get(original.id), original);
  const resumed = livePlan(published, { rev: 1, inputs: { B20: "synthetic-review-head" } });
  assert.deepEqual(resumed.map.get(original.id), active);
  const changed = extend(
    base,
    extensions.map((spec) =>
      spec.id === original.id ? { ...spec, good: spec.good + " 加入新条件。" } : spec,
    ),
  );
  assert.deepEqual(livePlan(changed, null).map.get(original.id), changed.map.get(original.id));
});

test("the completed goal signal export must be the original function binding", () => {
  assert(hasOriginalReadSignal("export { publishGoalChangeIn } from './goals/signal.js'"));
  assert(
    hasOriginalReadSignal(`
    export * from "./other.js";
    import { /* formatting */ publishGoalChangeIn as changed } from './goals/signal.js'
    export { changed as publishGoalChangeIn }
  `),
  );
  for (const source of [
    'export { different as publishGoalChangeIn } from "./goals/signal.js";',
    'export { publishGoalChangeIn } from "./other.js";',
    'export type { publishGoalChangeIn } from "./goals/signal.js";',
    '/* export { publishGoalChangeIn } from "./goals/signal.js"; */',
    'export const unrelated = `export { publishGoalChangeIn } from "./goals/signal.js";`;',
    'import { publishGoalChangeIn as source } from "./goals/signal.js"; export const publishGoalChangeIn = (...args) => source(...args);',
  ])
    assert.equal(hasOriginalReadSignal(source), false, source);
});

test("quote storage preserves the original B09 suite and orders the private result and dispatch inputs", () => {
  const base = loadPlan();
  const original = extend(base, onDisk(base));
  const live = livePlan(original);
  const storage = live.map.get("X0202");
  const existing = "packages/db/src/goals/schema-inbox.postgres.test.ts";
  const security = "packages/db/src/database/row-security.postgres.test.ts";
  const registry = "packages/db/src/database/row-security.ts";

  assert.notEqual(hash(storage.text), hash(original.map.get(storage.id).text));
  assert.equal(
    storage.neverRemoteAddition.column,
    "goal_inbox_quote_snapshots.quoteSnapshotCiphertext",
  );
  assert.deepEqual(
    storage.companionSuites.map(({ test, readOnly }) => [test, readOnly]),
    [
      [existing, true],
      [security, undefined],
    ],
  );
  const originalFiles = original.map.get(storage.id).files;
  assert.throws(() => validateScope(storage, [...originalFiles, registry]), /缺少配套回归变更/);
  assert.throws(() => validateScope(storage, [...originalFiles, security]), /完整集成缺少变更/);
  validateScope(storage, [...originalFiles, registry, security]);
  assert.throws(() => validateScope(storage, storage.files), /配套回归必须保持原样/);
  assert(live.ancestors.get(storage.id).has("A14"));
  const draftStorage = live.map.get("X0208");
  assert.deepEqual(
    draftStorage.companionSuites.map(({ test }) => test),
    [security],
  );
  assert.equal(draftStorage.neverRemoteAddition.column, "goal_private_drafts.contentCiphertext");
  assert(live.ancestors.get(draftStorage.id).has(storage.id));
  assert(live.ancestors.get(draftStorage.id).has("A14"));

  for (const [card, dependencies] of [
    ["C18", ["X0201", "X0202", "X0204", "X0205", "X0206", "X0208", "X0209"]],
    ["D19", ["X0203", "X0207"]],
    ["D30", ["C24", "X0210"]],
  ]) {
    assert.equal(hash(live.map.get(card).text), hash(original.map.get(card).text));
    for (const dependency of dependencies) assert(live.ancestors.get(card).has(dependency));
  }
});

test("the API host owns the signed-byte integration independently of the quote receiver", () => {
  const published = loadPlan();
  const live = livePlan(extend(published, onDisk(published)));
  const host = live.map.get("B12");
  const receiver = live.map.get("X0205");

  assert(host.files.includes("apps/api/src/webhooks/webhook.ts"));
  assert.equal(host.test, "apps/api/src/webhooks/goal-inbound.postgres.test.ts");
  assert.equal(hash(host.text), hash(published.map.get("B12").text));
  assert(live.ancestors.get(host.id).has("X0191"));
  assert(receiver.files.every((file) => file.startsWith("packages/adapters/")));
  assert(!live.ancestors.get(receiver.id).has(host.id));
  assert(!live.ancestors.get(host.id).has(receiver.id));
  assert(!live.ancestors.get("C18").has(host.id));
});

test("committed tool claims are recovered by the existing attempt host after its original writers", () => {
  const base = loadPlan();
  const published = extend(base, onDisk(base));
  const live = livePlan(published);
  const runtime = "packages/adapters/src/runs/assembly/run-runtime.ts";

  assert(live.map.get("D29").files.includes(runtime));
  assert(!live.map.get("D20").files.includes(runtime));
  for (const input of ["B18", "C32", "D20", "D21", "D22", "X0211"]) {
    assert(live.ancestors.get("D29").has(input), input);
  }
  for (const id of ["C18", "D19", "D20"]) assert(!live.ancestors.get(id).has("X0211"), id);
  assert.equal(hash(live.map.get("D19").text), hash(published.map.get("D19").text));
  assert.equal(hash(live.map.get("D21").text), hash(published.map.get("D21").text));
});

test("bounded quote history can be implemented alongside ingestion and billing", () => {
  const base = loadPlan();
  const live = livePlan(extend(base, onDisk(base)));
  const history = live.map.get("X0212");

  assert.deepEqual(history.deps, ["X0204"]);
  assert(live.ancestors.get("C18").has(history.id));
  for (const card of ["D19", "X0205", "X0207", "X0209", "C19"]) {
    assert(!live.ancestors.get(history.id).has(card), card);
  }
  for (const card of ["D19", "X0205", "X0207"]) {
    assert(!live.ancestors.get(card).has(history.id), card);
  }
});

test("D24 requires the dispatch entry for formal claims while keeping its published preparation", () => {
  const base = loadPlan();
  const published = extend(base, onDisk(base));
  const live = livePlan(published);
  const original = published.map.get("D24");
  const card = live.map.get("D24");

  assert.deepEqual(card.deps, [...original.deps, "X0213"]);
  assert.equal(hash(card.text), hash(original.text));
  assert.deepEqual(preparation(live, card), preparation(published, original));
  assert(!preparation(live, card).needs.includes("X0213"));
  assert(!live.ancestors.get("X0213").has(card.id));
});

test("Goal consumer claims take the new inputs without widening preparation", () => {
  const base = loadPlan();
  const extensions = onDisk(base);
  const added = new Set(["X0214", "X0215", "X0216", "X0217", "X0218", "X0226", "X0227"]);
  const published = extend(base, extensions);
  const previous = livePlan(
    extend(
      base,
      extensions.filter(({ id }) => !added.has(id)),
    ),
  );
  const live = livePlan(published);

  for (const [consumer, ...inputs] of [
    ["E20", "X0214"],
    ["B31", "X0215", "X0218"],
    ["A31", "X0218"],
    ["E21", "X0216"],
    ...(published.map.has("X0226") ? [["B30", "X0226"]] : []),
    ...(published.map.has("X0227") ? [["B34", "X0227"]] : []),
  ]) {
    const original = published.map.get(consumer);
    const card = live.map.get(consumer);
    assert.deepEqual(
      card.deps.filter((id) => !inputs.includes(id)),
      previous.map.get(consumer).deps,
    );
    assert.deepEqual(
      card.deps.filter((id) => inputs.includes(id)),
      inputs,
    );
    if (consumer === "B31") {
      const hostTest = "apps/mobile/lib/goals/NativeCreateGoal.test.tsx";
      assert.equal(card.companionSuites[0].test, hostTest);
      assert.equal(JSON.parse(card.text).original, previous.map.get(consumer).text);
      validateScope(card, card.files);
      assert.throws(() => validateScope(card, original.files), /缺少配套回归/);
    } else assert.equal(hash(card.text), hash(previous.map.get(consumer).text));
    assert.deepEqual(preparation(live, card), preparation(published, original));
    for (const input of inputs) assert(!live.ancestors.get(input).has(consumer));
  }
});

test("verification rereads the B33 live card and rejects card or prerequisite changes", () => {
  const base = loadPlan();
  let current = base;
  const ledger = openLedger(() => current, ":memory:");
  try {
    const { plan } = ledger.snapshot();
    const card = plan.map.get("B33");
    assert.match(base.map.get("B33").test, /^packages\/testkit\//);
    assert.match(card.test, /^packages\/adapters\//);
    assert.doesNotThrow(() => verifyPlanUnchanged(plan, ledger.plan(), card));
    assert.throws(() => verifyPlanUnchanged(plan, base, card), /前置已变 B33/);

    for (const key of ["B33", "C32"]) {
      const change = (entry) => (entry.id === key ? { ...entry, text: entry.text + " " } : entry);
      current = {
        ...base,
        cards: base.cards.map(change),
        map: new Map(base.cards.map((entry) => [entry.id, change(entry)])),
      };
      // A live card transform replaces B33 text from its spec, so exercise that
      // card's live text change at the comparison boundary.
      const refreshed = ledger.plan();
      if (key === "B33") refreshed.map.set(key, change(refreshed.map.get(key)));
      assert.throws(
        () => verifyPlanUnchanged(plan, refreshed, card),
        new RegExp("前置已变 " + key),
      );
    }

    current = base;
    const refreshed = ledger.plan();
    refreshed.ancestors.set(
      card.id,
      new Set([...refreshed.ancestors.get(card.id)].filter((key) => key !== "C32")),
    );
    assert.throws(() => verifyPlanUnchanged(plan, refreshed, card), /前置已变 B33/);
  } finally {
    ledger.close();
  }
});

test("D29 takes the approved replay and API host after the timer writer", () => {
  const base = loadPlan();
  const published = extend(base, onDisk(base));
  const plan = livePlan(published);
  const card = plan.map.get("D29");
  assert(plan.ancestors.get("D29").has("B32"));
  assert.deepEqual(card.files.slice(-2), [
    "packages/adapters/src/runs/tools/run-tool-request.ts",
    "apps/api/src/app.ts",
  ]);
  assert.deepEqual(card.files.slice(0, -2), published.map.get("D29").files);
  assert.throws(
    () => validateScope(card, [card.test, "apps/api/src/router.ts"]),
    /实现文件没有改动/,
  );
});

test("C33 uses the private host fixture without changing the takeover contract", () => {
  const base = loadPlan();
  const published = extend(base, onDisk(base));
  const card = livePlan(published).map.get("C33");
  const test = "packages/adapters/src/goals/takeover.postgres.test.ts";
  assert.deepEqual(card.files, [test]);
  assert.equal(card.command, "pnpm test:integration --spec=" + test);
  assert.deepEqual(JSON.parse(card.text), { ...JSON.parse(published.map.get("C33").text), test });
  assert.deepEqual(card.deps, ["C30", "C32", "C22", "D32", "X0222"]);
});

function revision(spec, number, deps = [spec.id]) {
  return {
    ...spec,
    number,
    id: `X${String(number).padStart(4, "0")}`,
    deps,
    writes: [],
    existingTest: true,
  };
}

function draftOf(spec) {
  const { id, number, ...input } = spec;
  return input;
}

function extensionClosure(extensions, ids) {
  const specs = new Map(extensions.map((spec) => [spec.id, spec]));
  const chosen = new Set(ids);
  const pending = [...ids];
  while (pending.length) {
    const spec = specs.get(pending.pop());
    for (const dep of spec?.deps ?? [])
      if (specs.has(dep) && !chosen.has(dep)) {
        chosen.add(dep);
        pending.push(dep);
      }
  }
  return extensions.filter((spec) => chosen.has(spec.id));
}

function latestWriter(extensions, test) {
  return extensions
    .filter((spec) => spec.test === test)
    .toSorted((a, b) => a.number - b.number)
    .at(-1);
}

function assertCardsUnchanged(before, after) {
  for (const card of before.cards) {
    const current = after.map.get(card.id);
    assert(current, card.id + " 意外消失");
    assert.deepEqual(current.deps, card.deps, card.id);
    assert.equal(hash(current.text), hash(card.text), card.id);
    assert.deepEqual(
      [...after.ancestors.get(card.id)].toSorted(),
      [...before.ancestors.get(card.id)].toSorted(),
      card.id,
    );
  }
}

test("test-only successor revisions do not become integration inputs or alter existing cards", () => {
  const base = loadPlan();
  const extensions = onDisk(base);
  const fixture = extensionClosure(extensions, ["X0201", "X0185"]);
  const baseline = livePlan(extend(base, fixture));
  const nextNumber =
    Math.max(...extensions.map((spec) => spec.number), ...baseline.cards.map((c) => c.number)) + 1;
  const revisions = ["X0201", "X0185"].map((id, index) =>
    revision(
      extensions.find((spec) => spec.id === id),
      nextNumber + index,
    ),
  );
  const live = livePlan(extend(base, [...fixture, ...revisions]));
  assertCardsUnchanged(baseline, live);

  for (const [target, consumer] of [
    ["X0201", "C18"],
    ["X0185", "B20"],
  ]) {
    const successor = revisions.find((spec) => spec.deps[0] === target);
    assert.deepEqual(live.map.get(successor.id).deps, [target]);
    assert(!live.map.get(consumer).deps.includes(successor.id), consumer);
    assert(live.map.get(consumer).deps.includes(target), consumer);
    assert(!live.ancestors.get(consumer).has(successor.id), consumer);
  }

  const original = extensions.find((spec) => spec.id === "X0201");
  const production = {
    ...original,
    number: nextNumber + 2,
    id: `X${String(nextNumber + 2).padStart(4, "0")}`,
    deps: ["X0201"],
    writes: ["=packages/adapters/src/goals/read-only-outcome.ts"],
  };
  const published = livePlan(extend(base, [...fixture, production]));
  assert.deepEqual(published.map.get(production.id).deps, ["X0201"]);
  assert(published.map.get("C18").deps.includes(production.id));
  assert(published.ancestors.get("C18").has(production.id));

  const first = revisions.find((spec) => spec.deps[0] === "X0201");
  const later = {
    ...production,
    number: nextNumber + 3,
    id: `X${String(nextNumber + 3).padStart(4, "0")}`,
    deps: [first.id],
  };
  const chained = livePlan(extend(base, [...fixture, ...revisions, later]));
  assert.deepEqual(chained.map.get(later.id).deps, [first.id]);
  assert(chained.map.get("C18").deps.includes(later.id));
  assert(chained.map.get("C18").deps.includes("X0201"));
  assert(!chained.map.get("C18").deps.includes(first.id));
  assert(chained.ancestors.get("C18").has(first.id));

  const probeNumber = Math.max(...base.cards.map((card) => card.number)) + 1;
  const probe = {
    ...original,
    number: probeNumber,
    id: `X${String(probeNumber).padStart(4, "0")}`,
    deps: [],
    writes: [],
    existingTest: false,
  };
  assert(
    livePlan(extend(base, [probe]))
      .map.get("C18")
      .deps.includes(probe.id),
  );
});

test("test-only successor registrations stay compatible with published extensions", (t) => {
  const base = loadPlan();
  const extensions = onDisk(base);
  const before = livePlan(extend(base, extensions), null);
  const specs = [...base.cards.map((card) => card.spec), ...extensions];
  const ledger = openLedger(base, ":memory:");
  t.after(() => ledger.close());
  assert.equal(ledger.sync(extensions).length, extensions.length);
  const snapshot = ledger.snapshot();
  assertCardsUnchanged(before, snapshot.plan);
  let number = Math.max(...snapshot.plan.cards.map((card) => card.number));
  const saved = [];
  for (const target of ["X0201", "C35"]) {
    const original = specs.find((spec) => spec.id === target);
    const writer = latestWriter(specs, original.test);
    const first = revision(writer, ++number, [writer.id]);
    const result = ledger.add(draftOf(first));
    assert.equal(result.added, true);
    assert.equal(result.id, first.id);
    assert(!snapshot.plan.map.has(result.id));
    assert.equal(ledger.add(draftOf(first)).added, false);
    const second = revision(original, ++number, [result.id]);
    assert.equal(ledger.add(draftOf(second)).added, true);
    assert.equal(ledger.add(draftOf(second)).added, false);
    saved.push([first, second]);
  }
  const after = ledger.snapshot();
  assert.equal(after.plan.cards.length, before.cards.length + saved.length * 2);
  assertCardsUnchanged(before, after.plan);
  assert.deepEqual(after.plan.map.get("C18").deps, before.map.get("C18").deps);
  for (const [first, second] of saved) {
    assert.deepEqual(after.plan.map.get(first.id).deps, [first.deps[0]]);
    assert.deepEqual(after.plan.map.get(first.id).files, [first.test]);
    assert.deepEqual(after.plan.map.get(second.id).deps, [first.id]);
    assert(
      missingDependencies(after.plan, after.state, after.plan.map.get(first.id)).includes(
        first.deps[0],
      ),
    );
    assert(
      missingDependencies(after.plan, after.state, after.plan.map.get(second.id)).includes(
        first.id,
      ),
    );
  }
});

test("a test-only successor that denies an existing test path is rejected without touching the ledger", (t) => {
  const base = loadPlan();
  const extensions = onDisk(base);
  const specs = [...base.cards.map((card) => card.spec), ...extensions];
  const original = extensions.find((spec) => spec.id === "X0201");
  const targets = [original, latestWriter(specs, original.test)].filter(
    (spec, index, list) => list.findIndex((entry) => entry.id === spec.id) === index,
  );
  const nextNumber =
    Math.max(...extensions.map((spec) => spec.number), ...base.cards.map((c) => c.number)) + 1;
  for (const target of targets) {
    const fake = { ...revision(target, nextNumber, [target.id]), existingTest: false };
    assert.throws(() => extend(base, [...extensions, fake]), /existingTest/);
    const ledger = openLedger(base, ":memory:");
    t.after(() => ledger.close());
    assert.equal(ledger.sync(extensions).length, extensions.length);
    const before = ledger.snapshot();
    assert.throws(() => ledger.add(draftOf(fake)), /existingTest/);
    const after = ledger.snapshot();
    assert.deepEqual(
      after.plan.cards.map((card) => card.id),
      before.plan.cards.map((card) => card.id),
    );
    assertCardsUnchanged(before.plan, after.plan);
  }
});
