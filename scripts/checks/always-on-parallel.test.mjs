import assert from "node:assert/strict";
import { test } from "node:test";
import { validateScope } from "../../docs/super-agent/always-on/plan/evidence.mjs";
import { handoff } from "../../docs/super-agent/always-on/plan/handoff.mjs";
import {
  developmentHead,
  missingDependencies,
  next,
  remainingWork,
  teamPreview,
  transition,
} from "../../docs/super-agent/always-on/plan/ledger.mjs";
import {
  preparation,
  preparationHash,
  workCard,
} from "../../docs/super-agent/always-on/plan/parallel.mjs";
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
function fixture(parkFull = false) {
  const state = new Map();
  function pass(key, sha = base) {
    const card = plan.map.get(key);
    for (const dep of card.deps) if (state.get(dep)?.status !== "accepted") pass(dep);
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
  if (parkFull) {
    for (const key of teamPreview(snapshot).ready) {
      state.set(key, { id: key, owner: plan.map.get(key).lane, status: "review", rev: 2 });
    }
  }
  function apply(op, rev, more = {}) {
    const row = transition(plan, state, { id, actor: "D", op, rev, ...more }, members);
    state.set(row.id, row);
    return row;
  }
  return { state, snapshot, apply, pass };
}

test("only isolated implementation work fills unused seats, without changing normal readiness", () => {
  const { state, snapshot, apply } = fixture(true);
  const view = teamPreview(snapshot);
  assert(!view.ready.includes(id));
  assert(view.parallel.ready.includes(id));
  const seats = Object.keys(view.parallel.suggested);
  assert(seats.length > 0 && seats.every((a) => !(a in view.suggested)));
  const cards = Object.values(view.parallel.suggested).map((c) => c.id);
  assert.equal(new Set(cards).size, cards.length);
  for (const key of view.parallel.ready) {
    const c = plan.map.get(key);
    const patch = workCard(plan, c, { preparing: true });
    assert.equal(c.existingTest, key === "D18" || key === "B24");
    for (const file of patch.files) {
      assert(
        plan.writes
          .get(file)
          .every((writer) => writer === key || plan.ancestors.get(writer).has(key)),
      );
    }
    assert(missingDependencies(plan, state, c).length);
  }
  assert.throws(() => apply("claim", 0, { base }));
  assert.throws(() => apply("prepare", 0, { base, id: "A06", actor: "A" }));
  assert.throws(() => apply("prepare", 0, { base, actor: "unknown" }), /未登记/);
  assert(next(plan, state, "C", members).parallel.ready.includes(id));
  assert.throws(() => apply("prepare", 0, { base, actor: "C", reviewer: "C" }), /复核者/);
  assert.throws(() => apply("prepare", 0, { base, inputs: { D03: head } }));
  const claimed = apply("prepare", 0, { base });
  assert.deepEqual(claimed.inputs, { D03: base });
  assert.equal(next(plan, state, "D", members).card.id, id);
  assert.throws(() => apply("prepare", 0, { base, actor: "I" }), /过期版本/);
  assert.throws(() => apply("prepare", 0, { base, id: "D15" }));
  assert(!remainingWork(snapshot).assumePass.includes(id));
  assert(!remainingWork(snapshot).stops.includes(id));
});

test("a changed preparation rule stops only its card without breaking the live handoff", () => {
  const { snapshot, state, apply } = fixture(true);
  const row = apply("prepare", 0, { base });
  const card = plan.map.get(id);
  const writes = new Map(plan.writes);
  writes.set(card.test, ["D03", id]);
  const stale = { ...snapshot, plan: { ...plan, writes } };
  const item = handoff(stale, "D").items.find((item) => item.id === id);
  assert.equal(item.action, "refresh-plan");
  assert.equal(item.swarm, undefined);
  assert(remainingWork(stale).stops.includes(id));
  assert(teamPreview(stale).attention.some((item) => item.id === id && item.refreshPlan));
  assert.deepEqual(handoff(stale, "C"), handoff(snapshot, "C"));
  assert.throws(() => workCard(stale.plan, card, row), /预做范围/);
  assert.throws(
    () =>
      transition(
        stale.plan,
        state,
        { actor: "D", id, op: "submit", rev: 1, proof, run, asyncReview: true },
        members,
      ),
    /预做范围/,
  );
  assert(row.preparationHash);
  state.set(id, { ...row, preparationHash: hash("older file set") });
  assert.throws(() => apply("submit", 1, { proof, run, asyncReview: true }), /预做范围/);
  state.set(id, { ...row, preparationHash: undefined });
  assert(
    handoff(snapshot, "D")
      .items.find((item) => item.id === id)
      .swarm.files.includes(card.test),
  );
  apply("submit", 1, { proof, run, asyncReview: true });
  state.set(id, { ...state.get(id), preparationHash: hash("older file set") });
  assert.throws(
    () => apply("review-local", 2, { actor: "review-D27-r2", proof: audit, run }),
    /预做范围/,
  );
});

test("the work order, scope check and final integration agree on component boundaries", () => {
  for (const [id, dep, list] of [
    ["E21", "E15"],
    ["E22", "E16"],
    ["E26", "E15", "E21"],
    ["E27", "E16", "E22"],
  ]) {
    const { snapshot, apply, pass, state } = fixture();
    pass(dep);
    if (list) {
      assert(!teamPreview(snapshot).parallel.ready.includes(id));
      pass("E25");
      state.set(list, { id: list, owner: "F", status: "claimed", rev: 1, preparing: true });
    }
    for (const key of teamPreview(snapshot).ready) {
      state.set(key, { id: key, owner: plan.map.get(key).lane, status: "review", rev: 2 });
    }
    const card = plan.map.get(id);
    const blocked = new Set(card.scope.filter((s) => !s.add).map((s) => s.file));
    const row = apply("prepare", 0, { id, actor: "E", base });
    const files = handoff(snapshot, "E").items.find((item) => item.id === id).swarm.files;
    const isolated = workCard(plan, card, row);
    assert.equal(files.length, 2);
    assert(files.includes(card.test));
    if (list) {
      const simultaneous = workCard(plan, plan.map.get(list), state.get(list));
      assert(!files.some((file) => simultaneous.files.includes(file)));
      assert(files.some((file) => file.endsWith("/GoalControls.tsx")));
    }
    validateScope(isolated, files);
    for (const file of blocked) {
      assert(!files.includes(file));
      assert.throws(() => validateScope(isolated, [...files, file]), /超出/);
    }
    const full = workCard(plan, card, { preparedHead: head });
    assert.throws(() => validateScope(full, files), /完整集成/);
    validateScope(full, card.files);
    // After a rejected or released slice, a fresh full claim has no preparedHead.
    const fresh = workCard(plan, card, { status: "claimed", op: "claim" });
    assert.throws(() => validateScope(fresh, files), /完整集成/);
    validateScope(fresh, card.files);
    assert(!developmentHead(state.get(id)));
  }
});

test("watch preparation leaves the file at the line limit untouched until integration", () => {
  const card = plan.map.get("B16");
  const writes = new Map(plan.writes);
  const work = workCard(plan, card, { preparing: true });
  const source = "packages/adapters/src/routines/goal-watch.ts";
  assert.deepEqual(work.files, [source, card.test]);
  assert.throws(() => validateScope(work, [...work.files, card.path]), /超出/);
  assert.throws(
    () => validateScope(workCard(plan, card, { preparedHead: head }), work.files),
    /完整集成/,
  );
  writes.set(source, ["B05", card.id]);
  assert(!preparation({ ...plan, writes }, card));
});

test("preparing a migration cannot change shared files or borrow an unreviewed table", () => {
  for (const [id, gate] of [
    ["A09", "A07"],
    ["A10", "A07"],
    ["A11", "A06"],
    ["A13", "A10"],
  ]) {
    const { snapshot, pass, state } = fixture();
    const card = plan.map.get(id);
    assert(!teamPreview(snapshot).parallel.ready.includes(id));
    pass(gate);
    assert(teamPreview(snapshot).parallel.ready.includes(id));
    assert(!teamPreview(snapshot).ready.includes(id));
    const work = workCard(plan, card, { preparing: true });
    assert.equal(work.files.length, 2);
    assert(work.files.some((file) => file.endsWith("/migration.sql")));
    assert(work.files.includes(card.test) && work.pg);
    validateScope(work, work.files);
    for (const file of card.scope.filter((s) => !s.add)) {
      assert.throws(() => validateScope(work, [...work.files, file.file]), /超出/);
      assert.throws(
        () =>
          validateScope(
            workCard(plan, card, { preparedHead: head }),
            card.files.filter((f) => f !== file.file),
          ),
        /完整集成/,
      );
    }
    state.delete(gate);
    assert(!teamPreview(snapshot).parallel.ready.includes(id));
  }
});

test("goal runtime preparations use reviewed inputs and reserve full integration for all dependencies", () => {
  for (const [id, needs, last] of [
    ["C17", ["B08", "C09", "C10"], "C15"],
    ["C18", ["C09", "C10"], "C17"],
    ["C19", ["C09", "C10"], "C18"],
    ["C24", ["C23", "B08", "C10"], "C14"],
    ["D16", ["D01", "A10", "A15", "D13"], "D15"],
    ["D19", ["A10", "A15", "D01", "D13"], "D18"],
    ["B17", ["B11"], "A25"],
  ]) {
    const { snapshot, pass, apply, state } = fixture();
    const card = plan.map.get(id);
    const request = { id, actor: "C", base };
    assert.throws(() => apply("prepare", 0, request), /非当前就绪卡/);
    for (const dep of needs) pass(dep);

    assert(teamPreview(snapshot).parallel.ready.includes(id));
    assert(!teamPreview(snapshot).ready.includes(id));
    assert.throws(() => apply("claim", 0, request), /非当前就绪卡/);
    const row = apply("prepare", 0, request);
    assert.deepEqual(row.inputs, Object.fromEntries(needs.map((dep) => [dep, base])));
    const patch = workCard(plan, card, row);
    const source = card.test.replace(/(?:\.postgres)?\.test\.ts$/, ".ts");
    assert.deepEqual(patch.files, [source, card.test]);
    validateScope(patch, patch.files);
    for (const { file, add } of card.scope) {
      if (add) continue;
      assert.throws(() => validateScope(patch, [...patch.files, file]), /超出/);
      assert.throws(
        () => validateScope(workCard(plan, card, { preparedHead: head }), patch.files),
        /完整集成/,
      );
    }

    const result = { ...run, command: card.command, files: hash(id) };
    const sent = apply("submit", 1, { ...request, proof, run: result, asyncReview: true });
    apply("review-local", 2, { id, actor: sent.reviewer, proof: audit, run: result });
    assert.equal(developmentHead(state.get(id)), undefined);
    for (const dep of card.deps) {
      if (dep !== last) pass(dep);
    }
    assert(missingDependencies(plan, state, card).includes(last));
    assert.throws(() => apply("claim", 3, request), /非当前就绪卡/);
    pass(last, integrated);
    assert(teamPreview(snapshot).ready.includes(id));
    const full = apply("claim", 3, { ...request, base: integrated });
    assert.equal(full.preparedHead, head);
    assert.equal(full.inputs[last], integrated);
    validateScope(workCard(plan, card, full), card.files);
  }
});

test("C14 keeps its reviewed preparation when C32 takes over both files", () => {
  const attempt = plan.map.get("C14");
  const successor = plan.map.get("C32");
  const [source, suite] = attempt.files;
  const slice = preparation(plan, attempt);
  assert.deepEqual(slice.files, attempt.files);
  assert.equal(
    preparationHash(slice),
    "3035d9baae27d38c0da606646e627dc28799cdb523ff62d0994bb8e10cdcccda",
  );

  const map = new Map(plan.map);
  for (const change of [
    { regression: undefined },
    { regression: successor.test },
    { id: "C17" },
    { scope: [] },
    { files: successor.files.filter((file) => file !== suite) },
  ]) {
    map.set("C32", { ...successor, ...change });
    assert.equal(preparation({ ...plan, map }, attempt), undefined);
  }

  const ancestors = new Map(plan.ancestors);
  ancestors.set("C32", new Set([...ancestors.get("C32")].filter((key) => key !== attempt.id)));
  assert.equal(preparation({ ...plan, ancestors }, attempt), undefined);
  ancestors.delete("C32");
  assert.equal(preparation({ ...plan, ancestors }, attempt), undefined);

  for (const file of [source, suite]) {
    const writes = new Map(plan.writes);
    for (const writers of [
      [attempt.id],
      ["C32"],
      [attempt.id, "C17"],
      [attempt.id, "C32", "C17"],
    ]) {
      writes.set(file, writers);
      assert.equal(preparation({ ...plan, writes }, attempt), undefined);
    }
  }
  const unrelated = plan.map.get("C17");
  assert.equal(preparation(plan, { ...attempt, test: unrelated.test }), undefined);
  assert.equal(preparation(plan, { ...attempt, scope: unrelated.scope }), undefined);
  assert.equal(
    preparation(plan, { ...attempt, files: [...attempt.files, unrelated.test] }),
    undefined,
  );
});

test("PostgreSQL preparation requires opt-in, a new module, a matching test and one writer", () => {
  const card = plan.map.get("C17");
  const [source] = card.scope;
  assert.equal(preparation(plan, plan.map.get("C15")), undefined);
  assert.equal(preparation(plan, { ...card, existingTest: true }), undefined);
  assert.equal(preparation(plan, { ...card, scope: [{ ...source, add: false }] }), undefined);

  const writes = new Map(plan.writes);
  const wrongTest = card.test.replace("recover.", "other.");
  writes.set(wrongTest, [card.id]);
  assert.equal(preparation({ ...plan, writes }, { ...card, test: wrongTest }), undefined);

  // C18 is a descendant, but a PostgreSQL module and its test must have a single writer.
  writes.set(card.test, [card.id, "C18"]);
  assert.equal(preparation({ ...plan, writes }, card), undefined);

  const watch = plan.map.get("B16");
  const test = watch.test.replace(".test.ts", ".postgres.test.ts");
  writes.set(test, [watch.id]);
  assert.equal(preparation({ ...plan, writes }, { ...watch, pg: true, test }), undefined);
});

test("unassigned work distinguishes an occupied group, recommendations and a reserved author", () => {
  const { state, pass, snapshot } = fixture();
  pass("E25");
  pass("E15");
  pass("E16");
  for (const [owner, id] of [
    ["E", "E21"],
    ["F", "E22"],
    ["H", "E10"],
  ]) {
    state.set(id, { id, owner, rev: 1, status: "claimed" });
  }
  const waiting = () => teamPreview(snapshot).flow.uncovered.find((c) => c.id === "E26");
  assert.deepEqual(
    waiting().candidates.map((c) => c.actor),
    [...members.keys()],
  );
  assert(waiting().candidates.every((c) => c.claimed || c.suggested));
  assert.deepEqual(
    { ...waiting(), candidates: waiting().candidates.filter((c) => c.claimed) },
    {
      id: "E26",
      preparing: true,
      candidates: [
        { actor: "E", claimed: "E21" },
        { actor: "F", claimed: "E22" },
        { actor: "H", claimed: "E10" },
      ],
    },
  );
  state.set("E26", {
    id: "E26",
    owner: "F",
    status: "ready",
    op: "reject",
    preparing: true,
    rev: 3,
  });
  assert.deepEqual(waiting().candidates, [{ actor: "F", claimed: "E22" }]);
  state.set("E22", { id: "E22", owner: "F", status: "review", rev: 2 });
  const offer = teamPreview(snapshot).suggested.F;
  if (offer) assert.deepEqual(waiting().candidates, [{ actor: "F", suggested: offer.id }]);
  else assert.equal(waiting(), undefined);
});

test("a mobile author gets the matching next slice while an independent review is running", () => {
  const { snapshot, pass, state } = fixture();
  for (const id of ["E25", "E15", "E16"]) pass(id);
  const candidates = ["E26", "E27"].map((id) => plan.map.get(id));
  const view = () =>
    teamPreview({ ...snapshot, plan: { ...plan, ordered: candidates } }).parallel.suggested;
  state.set("E21", { id: "E21", rev: 1, status: "claimed", owner: "E", preparing: true });
  state.set("E10", { id: "E10", rev: 1, status: "claimed", owner: "H" });
  state.set("E22", { id: "E22", rev: 2, status: "review", owner: "F", preparing: true });
  assert.equal(view().F.id, "E27");
  assert(!developmentHead(state.get("E22")));
  state.set("E21", { id: "E21", rev: 2, status: "review", owner: "E", preparing: true });
  assert.equal(view().E.id, "E26");
  assert.equal(view().F.id, "E27");
  state.set("E27", { id: "E27", rev: 1, status: "claimed", owner: "F", preparing: true });
  state.set("E21", { id: "E21", rev: 3, status: "claimed", owner: "E", preparing: true });
  state.delete("E10");
  assert.equal(view().H.id, "E26");
});

test("a free specialist and a multi-role member can cover one full card and one slice", () => {
  const { snapshot, state, pass } = fixture();
  pass("A02");
  for (const key of [...state.keys()]) {
    if (!["A01", "A02", "C01", "C08"].includes(key)) state.delete(key);
  }
  const crew = new Map([
    ["G", ["A", "C"]],
    ["A", ["A"]],
  ]);
  const focus = ["A03", "C16"];
  const isolated = { ...plan, ordered: focus.map((id) => plan.map.get(id)) };
  const view = teamPreview({ ...snapshot, plan: isolated, members: crew });
  assert.equal(view.suggested.A.id, "A03");
  assert.equal(view.parallel.suggested.G.id, "C16");
  assert.equal(next(isolated, state, "G", crew).parallel.suggested, "C16");
  crew.delete("A");
  const fewer = teamPreview({ ...snapshot, plan: isolated, members: crew });
  assert.equal(fewer.suggested.G.id, "A03");
  assert.deepEqual(fewer.parallel.suggested, {});
});

test("a matching predecessor can cover a file after the regular member gets a different full card", () => {
  const { snapshot, state, pass } = fixture();
  pass("C07");
  pass("E05");
  const crew = new Map([
    ["E", ["E"]],
    ["C", ["C"]],
  ]);
  const isolated = { ...plan, ordered: ["E06", "E32"].map((key) => plan.map.get(key)) };
  const view = teamPreview({ ...snapshot, plan: isolated, members: crew });
  assert.equal(view.suggested.E.id, "E06");
  assert.equal(view.suggested.C.id, "E32");
  assert.equal(next(isolated, state, "C", crew).continuation, "C07");
});

test("dependency impact separates shared ancestors from cards ready after just one approval", () => {
  const { snapshot, pass, state } = fixture();
  pass("A06");
  state.set("A07", { id: "A07", owner: "G", status: "review", rev: 2 });
  const before = teamPreview(snapshot);
  const root = before.flow.bottlenecks.find((row) => row.id === "A07");
  assert.deepEqual(root.waitingOnlyOnThis, ["A08"]);
  assert.equal(root.affected, plan.cards.filter((c) => plan.ancestors.get(c.id).has("A07")).length);
  assert.deepEqual(before.blocked, []);
  assert.equal(before.flow.waiting, plan.cards.length - state.size - before.ready.length);
  pass("A07");
  const after = teamPreview(snapshot);
  assert(after.ready.includes("A08"));
  assert(!after.flow.bottlenecks.some((entry) => entry.id === "A07"));
  assert.equal(after.flow.waiting, before.flow.waiting - 1);
});

test("independent review parks work without unlocking it, then the owner integrates on a new base", () => {
  const { apply, pass, state, snapshot } = fixture(true);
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
  assert(handoff(snapshot, "I").ready.some((item) => item.id === id && item.preparedBy === "D"));
  pass("D03", "f".repeat(40));
  assert(!teamPreview(snapshot).ready.includes(id));
  assert.throws(() => apply("claim", 3, { base: integrated, actor: "I" }));
  pass("D03");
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
  const { apply, pass, state, snapshot } = fixture(true);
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
  const { apply, snapshot } = fixture(true);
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

test("the two existing receipt reducers keep exclusive files and require full integration", () => {
  for (const id of ["B24", "D18"]) {
    const card = plan.map.get(id);
    const slice = preparation(plan, card);
    assert.deepEqual(slice.files, card.files);
    const state = new Map(
      [...plan.ancestors.get(id)]
        .filter((key) => !card.deps.includes(key))
        .map((key) => [key, { id: key, status: "accepted", proof: { head } }]),
    );
    assert.deepEqual(missingDependencies(plan, state, card, true), []);
    assert.deepEqual(missingDependencies(plan, state, card), card.deps);
    assert(teamPreview({ plan, state, members }).parallel.ready.includes(id));
    for (const file of card.files) {
      const writes = new Map(plan.writes);
      writes.set(file, [id, "E35"]);
      assert.equal(preparation({ ...plan, writes }, card), undefined);
    }
    for (const change of [
      { existingTest: false },
      { pg: true },
      { scope: [{ ...card.scope[0], add: true }] },
      { scope: [...card.scope, { add: false, file: "packages/core/src/index.ts" }] },
      { test: "packages/adapters/src/goals/other.test.ts" },
      { path: "packages/adapters/src/goals/other.ts" },
    ])
      assert.equal(preparation(plan, { ...card, ...change }), undefined);
  }
});

test("earlier edits need the published transaction and keep later integration separate", () => {
  for (const [id, inputs] of [
    ["C25", ["C23", "A10", "A16"]],
    ["B15", ["B10", "B08"]],
    ["D24", ["D23", "A10", "A15"]],
  ]) {
    const card = plan.map.get(id);
    const { pass, snapshot } = fixture();
    for (const key of inputs) pass(key);
    assert(teamPreview(snapshot).parallel.ready.includes(id));
    assert(!teamPreview(snapshot).ready.includes(id));
    const [source] = card.scope;
    const slice = preparation(plan, card);
    assert.deepEqual(slice.files, [source.file, card.test]);
    assert.equal(
      preparation(plan, { ...card, test: "packages/db/src/wrong.postgres.test.ts" }),
      undefined,
    );
    assert.equal(preparation(plan, { ...card, scope: [{ ...source, add: true }] }), undefined);
    const writes = new Map(plan.writes);
    writes.set(source.file, [...writes.get(source.file), "A01"]);
    assert.equal(preparation({ ...plan, writes }, card), undefined);
    const preparations = new Map(plan.preparations);
    preparations.set(id, { ...preparations.get(id), needs: inputs.slice(1) });
    assert.equal(preparation({ ...plan, preparations }, card), undefined);
  }
});
