import assert from "node:assert/strict";
import { test } from "node:test";
import { handoff } from "../../docs/super-agent/always-on/plan/handoff.mjs";
import {
  developmentHead,
  missingDependencies,
  next,
  remainingWork,
  teamPreview,
  transition,
} from "../../docs/super-agent/always-on/plan/ledger.mjs";
import { preparation } from "../../docs/super-agent/always-on/plan/parallel.mjs";
import { hash, loadPlan, preflight } from "../../docs/super-agent/always-on/plan/plan.mjs";
import { expansion, initialMembers } from "../../docs/super-agent/always-on/plan/team.mjs";

const plan = loadPlan();
const members = new Map([...initialMembers(), ...expansion]);
const base = "1".repeat(40);
const head = "2".repeat(40);
const integrated = "3".repeat(40);
const id = "D27";
const run = {
  command: plan.map.get(id).command,
  passed: 7,
  skipped: 0,
  exit: 0,
  files: hash(id),
  output: hash("offline"),
};
const proof = {
  head,
  normal: "七个直接问题命中",
  fault: "过期文档被排除",
  control: "先截断会漏掉有效文档",
  minutes: [2, 10, 12, 3, 2],
};
const audit = { head, base, context: "fresh", observed: "独立验证样本隔离" };
function fixture() {
  const state = new Map();
  function pass(key, sha = base) {
    const card = plan.map.get(key);
    for (const dep of card.deps) if (!state.has(dep)) pass(dep);
    state.set(key, {
      id: key,
      rev: 3,
      status: "accepted",
      owner: card.lane,
      proof: { head: sha },
      cardHash: hash(card.text),
    });
  }
  for (const key of ["D03", "D06", "D13", "D05", "D23", "B29", "C05", "C08", "E05"]) pass(key);
  const snapshot = { plan, state, members };
  function apply(op, rev, more = {}) {
    const row = transition(plan, state, { id, actor: "D", op, rev, ...more }, members);
    state.set(row.id, row);
    return row;
  }
  return { state, snapshot, apply, pass };
}

test("only isolated implementation work fills unused seats, without changing normal readiness", () => {
  const { state, snapshot, apply } = fixture();
  const view = teamPreview(snapshot);
  assert(!view.ready.includes(id));
  assert(view.parallel.ready.includes(id));
  const seats = Object.keys(view.parallel.suggested);
  assert(seats.length > 0 && seats.every((a) => !(a in view.suggested)));
  const cards = Object.values(view.parallel.suggested).map((c) => c.id);
  assert.equal(new Set(cards).size, cards.length);
  for (const key of view.parallel.ready) {
    const c = plan.map.get(key);
    assert(!c.pg && !c.existingTest && c.scope.every((s) => s.add));
    assert(c.files.every((f) => plan.writes.get(f).length === 1));
    assert(missingDependencies(plan, state, c).length);
  }
  assert.throws(() => apply("claim", 0, { base }));
  assert.throws(() => apply("prepare", 0, { base, id: "A06", actor: "A" }));
  assert.throws(() => apply("prepare", 0, { base, actor: "C" }));
  assert.throws(() => apply("prepare", 0, { base, inputs: { D03: head } }));
  const claimed = apply("prepare", 0, { base });
  assert.deepEqual(claimed.inputs, { D03: base });
  assert.equal(next(plan, state, "D", members).card.id, id);
  assert.throws(() => apply("prepare", 0, { base, actor: "I" }), /过期版本/);
  assert.throws(() => apply("prepare", 0, { base, id: "D15" }));
  assert(!remainingWork(snapshot).assumePass.includes(id));
  assert(!remainingWork(snapshot).stops.includes(id));
});

test("independent review parks work without unlocking it, then the owner integrates on a new base", () => {
  const { apply, pass, state, snapshot } = fixture();
  apply("prepare", 0, { base });
  const item = handoff(snapshot, "D").items.find((x) => x.id === id);
  assert.equal(item.swarm.scope, preparation(plan, plan.map.get(id)).scope);
  assert.throws(() => apply("submit", 1, { proof, run }));
  const sent = apply("submit", 1, { proof, run, asyncReview: true });
  assert.equal(sent.reviewer, "review-D27-r2");
  assert.throws(() => apply("review-local", 2, { proof: audit, run }));
  assert.throws(() =>
    apply("accept", 2, {
      actor: sent.reviewer,
      proof: { ...audit, ci: "passed", run: "fake" },
      run,
    }),
  );
  const before = teamPreview(snapshot);
  const parked = apply("review-local", 2, { actor: sent.reviewer, proof: audit, run });
  assert.equal(parked.prepared.head, head);
  assert.equal(developmentHead(parked), undefined);
  assert.equal(teamPreview(snapshot).pendingCI, before.pendingCI);
  assert.equal(teamPreview(snapshot).accepted, before.accepted);
  assert(!teamPreview(snapshot).attention.some((a) => a.id === id));
  assert(!teamPreview(snapshot).parallel.ready.includes(id));
  assert.equal(handoff(snapshot, "D").items.find((x) => x.id === id).action, "await-integration");
  assert.throws(() => apply("claim", 3, { base }));
  assert.throws(() => apply("prepare", 3, { base }));
  pass("D04", integrated);
  assert(teamPreview(snapshot).ready.includes(id));
  assert(missingDependencies(plan, state, plan.map.get("A34")).includes(id));
  assert.throws(() => apply("claim", 3, { base: integrated, actor: "I" }));
  const queued = handoff(snapshot, "D").ready.find((x) => x.id === id);
  assert.equal(queued.preparedHead, head);
  const integratedClaim = apply("claim", 3, { base: integrated });
  assert.equal(integratedClaim.base, integrated);
  assert.deepEqual(integratedClaim.inputs, { D02: base, D03: base, D04: integrated });
  assert.throws(() => apply("submit", 4, { proof, run, asyncReview: true }), /预做提交/);
  assert.throws(
    () => apply("submit", 4, { proof: { ...proof, head: "4".repeat(40) }, run }),
    /独立审核/,
  );
  const newHead = "4".repeat(40);
  const full = apply("submit", 4, { proof: { ...proof, head: newHead }, run, asyncReview: true });
  const reviewed = apply("review-local", 5, {
    actor: full.reviewer,
    proof: { ...audit, base: integrated, head: newHead },
    run,
  });
  assert.equal(developmentHead(reviewed), newHead);
  assert.equal(teamPreview(snapshot).pendingCI, before.pendingCI + 1);
});

test("a changed or rejected input invalidates preparation and the next claim respects the author", () => {
  const { apply, pass, state, snapshot } = fixture();
  apply("prepare", 0, { base });
  pass("D03", head);
  assert.throws(() => apply("submit", 1, { proof, run, asyncReview: true }), /前置/);
  pass("D03");
  const sent = apply("submit", 1, { proof, run, asyncReview: true });
  state.delete("D02");
  assert.throws(
    () => apply("review-local", 2, { actor: sent.reviewer, proof: audit, run }),
    /前置/,
  );
  apply("reject", 2, { actor: sent.reviewer, note: "归档样本缺少反例" });
  assert(!teamPreview(snapshot).parallel.ready.includes(id));
  pass("D02");
  assert.throws(() => apply("prepare", 3, { base, actor: "H" }));
  assert.equal(apply("prepare", 3, { base: head }).base, base);
  pass("D04", integrated);
  const resubmitted = apply("submit", 4, { proof, run, asyncReview: true });
  const reviewed = apply("review-local", 5, { actor: resubmitted.reviewer, proof: audit, run });
  assert.equal(developmentHead(reviewed), undefined);
  assert(teamPreview(snapshot).ready.includes(id));
});

test("the preparation gate closes for a shared writer, an ordinary edit, or a database suite", () => {
  const c = plan.map.get(id);
  for (const patch of [
    { pg: true },
    { existingTest: true },
    { scope: [{ add: false }] },
    { extension: true },
    { regression: "companion" },
  ])
    assert.equal(preparation(plan, { ...c, ...patch }), undefined);
  const writes = new Map(plan.writes);
  writes.set(c.test, ["D03", id]);
  assert.equal(preparation({ ...plan, writes }, c), undefined);
  const { apply, snapshot } = fixture();
  apply("prepare", 0, { base });
  apply("block", 1, { note: "复现后暂时阻塞" });
  assert(!teamPreview(snapshot).parallel.ready.includes(id));
  apply("resume", 2, { note: "已确认依赖有效" });
  assert.throws(() => apply("prepare", 3, { actor: "I", base }));
  apply("release", 3, { actor: "A", note: "原作者明确交接" });
  const available = new Map([...members, ["relief", ["D"]]]);
  const reassigned = transition(
    plan,
    snapshot.state,
    { op: "prepare", actor: "relief", id, rev: 4, base },
    available,
  );
  assert.equal(reassigned.owner, "relief");
});

test("a planned source can be absent only for catalog checks and only with its declared producer", () => {
  const path = "packages/core/src/goals/catalog-fixture-only.ts";
  const creator = plan.map.get("D03");
  const consumer = { ...plan.map.get(id), path };
  const map = new Map(plan.map);
  map.set("D03", { ...creator, scope: [{ file: path, add: true }] });
  const scenario = { ...plan, map };
  const options = { allowPlannedSource: true };
  assert.throws(() => preflight(scenario, consumer), /ENOENT|缺少前置源码/);
  assert.deepEqual(preflight(scenario, consumer, options).planned, [{ id, producer: "D03" }]);
  assert.throws(() => preflight(plan, consumer, options), /ENOENT/);
  assert.throws(
    () =>
      preflight(
        scenario,
        { ...consumer, path: creator.path, symbol: "nonexistentFixtureSymbol" },
        options,
      ),
    /源码入口已失效/,
  );
});
