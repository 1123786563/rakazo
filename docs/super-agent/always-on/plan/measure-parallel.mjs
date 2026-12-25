import assert from "node:assert/strict";
import { onDisk } from "./extensions.mjs";
import { teamPreview, transition } from "./ledger.mjs";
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
  for (const file of plan.map.get(id).files) {
    assert(!files.has(file), file);
    files.add(file);
  }
  state.set(id, row);
  assert.throws(() => transition(plan, state, { ...request, op: "prepare" }, members), /过期版本/);
}
const after = preview();
assert.equal(after.parallel.active.length, Object.keys(before.parallel.suggested).length);
assert.equal(after.parallel.active.length, 6);
assert.equal(after.pendingCI, before.pendingCI);
assert.equal(after.accepted, 0);
assert.deepEqual(after.ready, []);
approve("A05", "J");
approve("E09", "F");
const released = preview();
assert.deepEqual(released.ready.toSorted(), ["A06", "B05", "E15", "E16"]);
assert.equal(Object.keys(released.suggested).length, 4);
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
    },
    null,
    2,
  ),
);
