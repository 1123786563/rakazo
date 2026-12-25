// Synthetic evidence in memory only. This entry point never opens the live ledger.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { project } from "./board.mjs";
import { inspect, sources } from "./handoff.mjs";

const plan = sources(),
  book = JSON.parse(readFileSync(new URL("../backlog.json", import.meta.url)));
const at = Date.parse("2026-12-25T16:15:00Z");
const base = { head: "f".repeat(40), at: at - 3600000 };
const run = (c) => ({
  command: c.command,
  exit: 0,
  skipped: 0,
  passed: 2,
  files: "1".repeat(64),
  output: "2".repeat(64),
});
const state = new Map();
for (const c of plan.cards) {
  state.set(c.id, {
    op: "accept",
    status: "accepted",
    at,
    cardHash: book.imports[c.id].specHash,
    run: { ...run(c), regression: c.regression ? run(c.regressionSuite) : undefined },
    proof: {
      base: "a".repeat(40),
      head: c.number.toString(16).padStart(40, "0"),
      observed: "合成复核",
      ci: "passed",
      run: "测试凭据",
      surface: "设备样本",
    },
  });
}
for (const c of plan.cards)
  state.get(c.id).inputs = Object.fromEntries(c.deps.map((k) => [k, state.get(k).proof.head]));
const log = { state, extensions: plan.cards.filter((c) => c.extension).map((c) => c.spec) };
const test = (data = log, ref = base, contains = () => true) =>
  inspect(plan, book.imports, data, ref, contains, book.tasks);
const gate = test();
assert.equal(gate.status, "READY");
assert.equal(gate.handoffDate, "2026-12-26"); // UTC to Shanghai
assert.equal(test(log, { ...base, at: at + 86400000 }).handoffDate, "2026-12-27");
const rejected = [];
function deny(g, status) {
  assert.equal(g.status, status);
  assert.deepEqual(project({ base: base.head, accepted: [], in_flight: {} }, g).ready, {});
  rejected.push(status);
}
deny(test(null), "NO_LEDGER");
deny(test(log, null), "NEEDS_BASE");
deny(test({ ...log, extensions: [] }), "LEDGER_MISMATCH");
deny(
  test(log, base, (head) => head !== state.get("B10").proof.head),
  "NOT_MERGED",
);
deny(
  inspect(plan, { ...book.imports, X9999: {} }, log, base, () => true, book.tasks),
  "SPEC_CHANGED",
);
const drift = [
  ["B10", { dependencyCodes: book.imports.B10.dependencyCodes.filter((k) => k !== "E09") }],
  ["A03", { regression: null }],
  ["X0177", { stage: "G0" }],
  ["X0179", { path: "spec.json" }],
  ["E09", { cards: [] }],
];
for (const [id, patch] of drift) {
  const imports = { ...book.imports, [id]: { ...book.imports[id], ...patch } };
  const g = inspect(plan, imports, log, base, () => true, book.tasks);
  assert.deepEqual(g.changed, [id]);
  deny(g, "SPEC_CHANGED");
}
const fewerFiles = book.tasks.map((t) =>
  t.upstream === "E09"
    ? { ...t, allowed_files: t.allowed_files.filter((f) => f !== "packages/db/src/index.ts") }
    : t,
);
const missingExport = inspect(plan, book.imports, log, base, () => true, fewerFiles);
assert.deepEqual(missingExport.changed, ["E09"]);
deny(missingExport, "SPEC_CHANGED");
const row = state.get("E09");
function revised(patch) {
  return test({ ...log, state: new Map(state).set("E09", { ...row, ...patch }) });
}
const pending = revised({ status: "review", local: { context: "fresh" } });
assert.equal(pending.pendingCI, 1);
assert.notEqual(pending.status, "READY");
deny(revised({ proof: { ...row.proof, ci: "pending" } }), "INVALID_EVIDENCE");
deny(revised({ cardHash: "stale" }), "INVALID_EVIDENCE");
deny(revised({ run: { ...row.run, skipped: 1 } }), "INVALID_EVIDENCE");
deny(revised({ inputs: { E08: "old" } }), "INVALID_EVIDENCE");
deny(revised({ inputs: undefined }), "INVALID_EVIDENCE");
const q = (accepted = [], in_flight = {}) =>
  project({ base: base.head, accepted, in_flight }, gate).ready;
const first = q();
assert.deepEqual(Object.values(first).flat().sort(), ["TASK-3001", "TASK-3003", "TASK-3004"]);
assert.throws(() => q(["TASK-2005"]), /只读/);
assert.throws(() => q(["TASK-3016"]), /前置/);
assert.throws(() => q([], { "TASK-3002": "coding" }), /前置/);
assert.throws(() => q(["TASK-3001", "TASK-3001"]), /重复/);
assert.throws(() => project({ base: base.head, transferred: ["A01"] }, gate), /接管/);
for (const stage of ["coding", "blocked", "review", "ci", "signoff"]) {
  const ready = q([], { "TASK-3001": stage });
  assert(!ready.C.includes("TASK-3002") && ready.B.includes("TASK-3004"));
}
assert.equal(q([], { "TASK-3001": "changes" }).D[0], "TASK-3001");
assert(q(["TASK-3001"]).C.includes("TASK-3002"));
const allocation = book.allocation.increment,
  accepted = [];
const lane = Object.fromEntries(book.tasks.map((t) => [t.id, t.owner]));
let concurrency;
for (let slot = 0; slot < allocation.length; slot++) {
  const group = Object.keys(allocation.slots).filter((k) => allocation.slots[k] === slot);
  const ready = q(accepted);
  for (const k of group)
    assert(ready[Object.keys(first).find((a) => book.agents.actors[a] === lane[k])].includes(k), k);
  if (!concurrency && Object.values(ready).every((v) => v.length)) {
    for (const id of group) {
      const choices = q(accepted, { [id]: "review" });
      if (!Object.values(choices).every((v) => v.length)) continue;
      const peers = Object.fromEntries(
        Object.entries(choices).map(([actor, ids]) => [book.agents.actors[actor], ids[0]]),
      );
      const flight = Object.fromEntries(Object.values(peers).map((k) => [k, "coding"]));
      assert(!Object.values(q(accepted, { ...flight, [id]: "review" })).flat().length);
      assert.throws(() => q(accepted, { ...flight, [id]: "coding" }), /重复领取/);
      concurrency = { held: id, initiator: lane[id], concurrent: peers };
      break;
    }
  }
  accepted.push(...group);
}
assert(concurrency);
assert(!Object.values(q(accepted)).flat().length);
assert.equal(new Set(accepted).size, cardsCount());
function cardsCount() {
  return book.tasks.filter((t) => t.scope === "increment").length;
}
console.log(
  JSON.stringify(
    {
      simulated: true,
      first,
      slots: allocation.length,
      completed: accepted.length,
      upstream: state.size,
      pendingDenied: true,
      mappingRejections: [
        ...drift.map(([id, patch]) => id + "." + Object.keys(patch)[0]),
        "E09.allowed_files",
      ],
      gateRejections: rejected,
      ...concurrency,
    },
    null,
    2,
  ),
);
