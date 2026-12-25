import assert from "node:assert/strict";
import { test } from "node:test";
import { onDisk } from "../../docs/super-agent/always-on/plan/extensions.mjs";
import { handoff } from "../../docs/super-agent/always-on/plan/handoff.mjs";
import {
  missingDependencies,
  next,
  openLedger,
  teamPreview,
  transition,
} from "../../docs/super-agent/always-on/plan/ledger.mjs";
import {
  activePreparation,
  preparation,
  preparationHash,
} from "../../docs/super-agent/always-on/plan/parallel.mjs";
import { extend, hash, livePlan, loadPlan } from "../../docs/super-agent/always-on/plan/plan.mjs";
import { offers } from "../../docs/super-agent/always-on/plan/take.mjs";
import { expansion, initialMembers } from "../../docs/super-agent/always-on/plan/team.mjs";

const plan = loadPlan();
const base = "1".repeat(40);
const head = "2".repeat(40);
const members = new Map([...initialMembers(), ...expansion]);

test("a recommendation is not a reservation and the previous reviewer needs a different reviewer", (t) => {
  const db = openLedger(plan, ":memory:");
  t.after(() => db.close());
  for (const [actor, roles] of expansion) db.joinMember(actor, roles);
  const before = db.snapshot();
  const view = teamPreview(before);
  for (const actor of members.keys()) {
    const pool = handoff(before, actor).ready.map((offer) => offer.id);
    assert.deepEqual(pool.toSorted(), view.ready.toSorted());
  }
  assert.equal(view.suggested.A.id, "A01");
  const row = db.apply({ op: "claim", id: "A01", actor: "C", rev: 0, base });
  assert.notEqual(row.reviewer, "C");
  assert(members.get(row.reviewer).includes("C"));
  assert.throws(() => db.apply({ op: "claim", id: "A01", actor: "A", rev: 0, base }), /过期/);
  assert.throws(() => db.apply({ op: "claim", id: "E01", actor: "C", rev: 0, base }), /已有在办/);
  assert.equal(handoff(db.snapshot(), "C").ready.length, 0);
  assert.throws(() => handoff(before, "unknown"), /未登记/);
  assert(!next(plan, new Map(), "C").ready.includes("A01"));
});

test("one waiting process per actor and checkout, with no task reservation or path disclosure", (t) => {
  const db = openLedger(plan, ":memory:");
  t.after(() => db.close());
  const key = hash("worker directory");
  const first = teamPreview(db.snapshot());
  const stop = db.standBy("B", key);
  const after = teamPreview(db.snapshot());
  assert.deepEqual(after.flow.standby, ["B"]);
  assert.notEqual(after.token, first.token);
  assert(!JSON.stringify(after).includes(key));
  assert.deepEqual(after.claimed, {});
  assert.throws(() => db.standBy("B", hash("other")), /已有自动领取/);
  assert.throws(() => db.standBy("A", key), /已有自动领取/);
  assert.throws(
    () => db.apply({ op: "claim", id: "A01", actor: "A", rev: 0, workspace: key }),
    /正在自动领取/,
  );
  db.apply({ op: "claim", id: "A01", actor: "B", rev: 0, workspace: key });
  assert.deepEqual(teamPreview(db.snapshot()).flow.standby, []);
  assert.throws(
    () => db.apply({ op: "claim", id: "B01", actor: "A", rev: 0, workspace: key }),
    /工作树已有/,
  );
  stop();
  assert.equal(db.history("A01").length, 1);
});

test("the full task wins even if a slice was recommended before the worker woke", () => {
  const state = new Map();
  const approve = (key) => {
    const card = plan.map.get(key);
    for (const dep of card.deps) if (!state.has(dep)) approve(dep);
    state.set(key, {
      id: key,
      owner: card.lane,
      status: "accepted",
      proof: { head },
      cardHash: hash(card.text),
    });
  };
  approve("A07");
  const filtered = { ...plan, ordered: ["A08", "A09"].map((id) => plan.map.get(id)) };
  const snapshot = { plan: filtered, state, members };
  const queue = handoff(snapshot, "I");
  const ordered = offers(snapshot, queue);
  assert.deepEqual(
    ordered.map(({ op, offer }) => [op, offer.id]),
    [
      ["claim", "A08"],
      ["prepare", "A09"],
    ],
  );
  const req = {
    op: "prepare",
    id: "A09",
    rev: 0,
    actor: "I",
    base,
    inputs: { A07: head },
    checkout: {
      workspace: hash("I"),
      prior: hash("previous"),
      branch: "always-on/pool-I-A09-r1",
      start: base,
    },
  };
  assert.throws(() => transition(filtered, state, req, members), /完整任务/);
  const approved = transition(filtered, state, { ...req, skipped: ["A08"] }, members);
  assert.equal(approved.preparing, true);
  approve("A08");
  assert.throws(() => transition(filtered, state, { ...req, skipped: ["A08"] }, members), /就绪卡/);
  assert.throws(
    () =>
      transition(
        filtered,
        state,
        { op: "claim", id: "A09", rev: 0, actor: "I", base, inputs: { A08: base } },
        members,
      ),
    /前置提交变化/,
  );
});

test("only verified public entries extend the live dependencies, including component preparation", () => {
  const published = extend(plan, onDisk(plan));
  const live = livePlan(published);
  for (const [id, entry] of [
    ["E15", "X0180"],
    ["E16", "X0180"],
    ["A18", "X0181"],
    ["E26", "X0182"],
    ["E27", "X0182"],
  ]) {
    const c = live.map.get(id);
    assert.equal(c.text, plan.map.get(id).text);
    assert(!published.map.get(id).deps.includes(entry));
    assert(c.deps.includes(entry));
    assert(live.children.get(entry).includes(id));
    const slice = preparation(live, c);
    const state = new Map(
      [...live.ancestors.get(id)].map((k) => [k, { id: k, status: "accepted", proof: { head } }]),
    );
    state.delete(entry);
    assert(missingDependencies(live, state, c, Boolean(slice)).includes(entry));
    if (!slice) continue;
    const legacy = preparation(plan, plan.map.get(id));
    const row = {
      base,
      inputs: Object.fromEntries(slice.needs.map((key) => [key, base])),
      preparationHash: preparationHash(legacy),
    };
    assert(activePreparation(live, c, row));
    assert(!activePreparation(live, c, { ...row, inputs: { ...row.inputs, [entry]: head } }));
    assert(!activePreparation(live, c, { ...row, preparationHash: hash("other scope") }));
  }
});
