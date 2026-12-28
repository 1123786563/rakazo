import assert from "node:assert/strict";
import { onDisk } from "./extensions.mjs";
import { teamPreview, transition } from "./ledger.mjs";
import { workCard } from "./parallel.mjs";
import { extend, hash, loadPlan } from "./plan.mjs";
import { expansion, initialMembers } from "./team.mjs";

// Reconstruct the wait at the two gates. Only synthetic heads, never the live ledger.
const inputs = {
  A: "A01 A02 A16 A17",
  B: "B01 B02 B03 B04 B06 B07 B08 B19 B21 B29",
  C: "C01 C03 C08 C05 C02 C04 C06 C07 E32",
  D: "D01 D13 D06 D02 D03 D23",
  E: "E01 E02 E03 E04 E05 E06 E25",
  F: "E08 E30",
  G: "A03 A15 X0178",
  H: "E07 E14 D05",
  I: "X0176 X0179",
  J: "A04 X0177",
};
const baseline = loadPlan();
const plan = extend(
  baseline,
  onDisk(baseline).filter((c) => c.number <= 179),
);
const members = new Map([...initialMembers(), ...expansion]);
const state = new Map();
const preview = () => teamPreview({ plan, state, members });
const sha = (id) => hash("fixture-" + id).slice(0, 40);
function approve(id, owner) {
  const c = plan.map.get(id);
  state.set(id, {
    id,
    owner,
    rev: 3,
    status: "review",
    cardHash: hash(c.text),
    local: { context: "fresh", head: sha(id) },
    inputs: Object.fromEntries(c.deps.map((k) => [k, sha(k)])),
  });
}
for (const [actor, ids] of Object.entries(inputs))
  for (const id of ids.split(" ")) approve(id, actor);
state.set("A05", { id: "A05", owner: "J", status: "review", rev: 5, op: "submit" });
state.set("E09", { id: "E09", owner: "F", status: "claimed", rev: 5, op: "claim" });
const before = preview();
assert.deepEqual(before.ready, []);
assert.equal(before.pendingCI, 48);
const files = new Set(plan.map.get("E09").files.concat(plan.map.get("A05").files));
for (const [actor, { id, rev }] of Object.entries(before.parallel.suggested)) {
  const request = { actor, id, rev, base: sha("base") };
  assert.throws(
    () => transition(plan, state, { ...request, op: "claim" }, members),
    /非当前就绪卡/,
  );
  const row = transition(plan, state, { ...request, op: "prepare" }, members);
  for (const file of workCard(plan, plan.map.get(id), row).files) {
    assert(!files.has(file), file);
    files.add(file);
  }
  state.set(id, row);
  assert.throws(() => transition(plan, state, { ...request, op: "prepare" }, members), /过期版本/);
}
const after = preview();
assert.equal(after.parallel.active.length, Object.keys(before.parallel.suggested).length);
assert.equal(after.parallel.active.length, 9);
assert.equal(after.pendingCI, before.pendingCI);
assert.equal(after.accepted, 0);
assert.deepEqual(after.ready, []);
approve("A05", "J");
approve("E09", "F");
const released = preview();
assert.deepEqual(released.ready.toSorted(), ["A06", "B05", "E15", "E16"]);
assert.equal(Object.keys(released.suggested).length, 1);
assert.equal(released.flow.uncovered.filter((c) => !c.preparing).length, 3);
const sent = new Map(state);
for (const id of after.parallel.active)
  sent.set(id, { ...sent.get(id), status: "review", op: "submit", rev: 2 });
const afterHandoff = teamPreview({ plan, state: sent, members });
assert.equal(Object.keys(afterHandoff.suggested).length, 4);

// A second checkpoint. Replay owners and phases only, never source contents or real approvals.
function replayBatches() {
  const plan = extend(
    baseline,
    onDisk(baseline).filter((c) => c.number <= 181),
  );
  const state = new Map();
  const inputs = {
    A: "A01 A02 A16 A17 X0181",
    B: "B01 B02 B03 B04 B06 B07 B08 B19 B21 B29",
    C: "C01 C02 C03 C04 C05 C06 C07 C08 E32",
    D: "D01 D02 D03 D06 D13 D23",
    E: "E01 E02 E03 E04 E05 E06 E25",
    F: "E08 E09 E15 E28 E30",
    G: "A03 A15 A18 X0178",
    H: "D05 E07 E14 E16 X0180",
    I: "B05 X0176 X0179",
    J: "A04 A05 A06 X0177",
  };
  const pending = { A: "A19", G: "A07", H: "E29" };
  const claimed = { J: "A22", I: "B13", H: "E10" };
  const prior = { B35: "B", C29: "G", C31: "C", D12: "I", D15: "I", D21: "H", D27: "D" };
  const snapshot = { plan, members, state };
  const approve = (id, owner) => {
    const card = plan.map.get(id);
    state.set(id, {
      id,
      owner,
      rev: 3,
      status: "review",
      cardHash: hash(card.text),
      local: { context: "fresh", head: sha(id) },
      inputs: Object.fromEntries(card.deps.map((d) => [d, sha(d)])),
    });
  };
  for (const [actor, ids] of Object.entries(inputs))
    for (const id of ids.split(" ")) approve(id, actor);
  for (const [id, owner] of Object.entries(prior))
    state.set(id, { id, owner, status: "ready", rev: 3, prepared: { head: sha(id) } });
  for (const [owner, id] of Object.entries(pending))
    state.set(id, { id, owner, status: "review", rev: 2, op: "submit" });
  for (const [owner, id] of Object.entries(claimed))
    state.set(id, { id, owner, status: "claimed", rev: 1, op: "claim" });
  const view = teamPreview(snapshot);
  assert.equal(view.flow.waiting, 117);
  assert.equal(view.pendingCI, 58);
  const gate = view.flow.bottlenecks.find((g) => g.id === "A07");
  assert.equal(gate.affected, 114);
  assert.deepEqual(gate.waitingOnlyOnThis, ["A08"]);
  const control = [...view.ready, ...view.parallel.ready.filter((id) => Object.hasOwn(prior, id))];
  assert.deepEqual(control, []);
  const writes = new Set(
    Object.values({ ...pending, ...claimed }).flatMap((id) => plan.map.get(id).files),
  );
  for (const [actor, { id, rev }] of Object.entries(view.parallel.suggested)) {
    const request = { actor, id, rev, base: sha("base") };
    assert.throws(
      () => transition(plan, state, { ...request, op: "claim" }, members),
      /非当前就绪卡/,
    );
    const row = transition(plan, state, { ...request, op: "prepare" }, members);
    for (const file of workCard(plan, plan.map.get(id), row).files) {
      assert(!writes.has(file), file);
      writes.add(file);
    }
    state.set(id, row);
  }
  const active = teamPreview(snapshot);
  assert.equal(active.parallel.active.length, 7);
  assert.equal(active.pendingCI, 58);
  assert.equal(active.accepted, 0);
  assert.deepEqual(active.ready, []);
  assert.deepEqual(active.parallel.ready.toSorted(), [
    "B16",
    "D26",
    "E23",
    "E24",
    "E26",
    "E27",
    "E31",
  ]);
  const later = new Map(state);
  let afterMobile;
  for (const key of ["E22", "E21"]) {
    const row = later.get(key);
    later.set(key, { ...row, status: "review", rev: row.rev + 1, op: "submit" });
    if (key === "E22") {
      afterMobile = teamPreview({ ...snapshot, state: later }).parallel.suggested;
      assert.equal(afterMobile.F.id, "E27");
    }
  }
  const nextSlices = teamPreview({ ...snapshot, state: later }).parallel.suggested;
  assert.deepEqual(
    Object.values(nextSlices)
      .map((c) => c.id)
      .toSorted(),
    ["E26", "E27"],
  );
  for (const [actor, { id, rev }] of Object.entries(nextSlices)) {
    const row = transition(
      plan,
      later,
      { actor, id, rev, op: "prepare", base: sha("base") },
      members,
    );
    for (const file of workCard(plan, plan.map.get(id), row).files) {
      assert(!writes.has(file), file);
      writes.add(file);
    }
    later.set(id, row);
  }
  assert.deepEqual(teamPreview({ ...snapshot, state: later }).ready, []);
  approve("A07", "G");
  const reopened = teamPreview(snapshot);
  assert.deepEqual(reopened.ready, ["A08"]);
  assert.deepEqual(reopened.suggested, {});
  assert.equal(reopened.flow.free.length, 0);
  assert.deepEqual(
    reopened.parallel.ready.toSorted(),
    ["A09", "A10", ...active.parallel.ready].toSorted(),
  );
  const firstFree = new Map(state);
  firstFree.set("C16", { ...firstFree.get("C16"), status: "review", op: "submit", rev: 2 });
  const dispatch = teamPreview({ ...snapshot, state: firstFree });
  assert.equal(dispatch.suggested.C.id, "A08");
  assert(!dispatch.parallel.suggested.C);
  return {
    total: plan.cards.length,
    inputs,
    pending,
    claimed,
    prior,
    control,
    flow: view.flow,
    offered: view.parallel.suggested,
    active: active.claimed,
    afterMobileSubmitted: afterMobile,
    afterListsSubmitted: nextSlices,
    pendingCI: active.pendingCI,
    accepted: active.accepted,
    afterA07: {
      ready: reopened.ready,
      firstFree: dispatch.suggested,
      suggested: reopened.suggested,
      parallel: reopened.parallel.ready,
    },
  };
}
console.log(
  JSON.stringify(
    {
      environment: { node: process.versions.node, platform: process.platform, arch: process.arch },
      plan: plan.stamp,
      total: plan.cards.length,
      inputs,
      waiting: { review: "A05", claimed: "E09" },
      control: { ready: before.ready, suggested: before.suggested },
      candidate: before.parallel,
      claimed: after.parallel.active,
      remaining: after.parallel.ready,
      pendingCI: after.pendingCI,
      accepted: after.accepted,
      afterBothReviewed: { ready: released.ready, suggested: released.suggested },
      afterHandoff: afterHandoff.suggested,
      batchCheckpoint: replayBatches(),
    },
    null,
    2,
  ),
);
