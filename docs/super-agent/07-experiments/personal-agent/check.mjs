import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

const load = (name) => readFileSync(new URL(name, import.meta.url));
const read = (name) => JSON.parse(load(name));
const digest = (name) => createHash("sha256").update(load(name)).digest("hex");
const report = digest("../live/report.md");
const batches = [read("live1.json"), read("live2.json")];
const replay = read("replay.json");
const policy = read("policy.json");
const baseline = read("baseline.json");
const plans = read("../planner-comparison/results.json");
const engines = ["A", "C", "D"];
assert.equal(replay.mode, "replay");
assert.deepEqual(batches[1].orders, batches[0].orders.toReversed());
for (const [i, b] of batches.entries()) {
  assert.equal(b.mode, "live");
  assert.equal(b.model.weights, plans.model.weights);
  assert.equal(b.model.temperature, 0);
  assert.equal(b.rows.length, i === 0 ? 19 : 21);
  assert.equal(new Set(b.orders).size, 6);
  assert.equal(b.rows[0].route, "D");
  for (const [n, order] of b.orders.entries()) {
    assert.equal([...order].sort().join(""), "ACD");
    assert.equal(
      b.rows
        .filter((r) => r.round === n + 1)
        .map((r) => r.route)
        .join(""),
      order,
    );
  }
}
for (const b of [...batches, replay]) {
  assert.equal(b.trialSource, digest("../alternatives/trial.mjs"));
  assert.equal(b.piSource, replay.piSource);
  assert.deepEqual(b.versions, {
    "@mastra/core": "1.91.0",
    "@ag-ui/client": "1.0.7",
    "@earendil-works/pi-agent-core": "1.7.0",
  });
  for (const row of b.rows) {
    assert(engines.includes(row.route));
    const { outcome: o, fault } = row;
    assert(row.readers.every((x) => x === (row.route === "A" ? "Mastra" : "Pi")));
    assert(row.totalMs >= row.firstProgressMs && row.firstProgressMs > 0);
    if (b.mode === "live") assert.equal(fault, "ok");
    if (fault === "ok") {
      assert.equal(row.calls.length, 7);
      assert.deepEqual(row.calls.toSorted(), [
        "extract-A",
        "extract-B",
        "extract-C",
        "read-A",
        "read-B",
        "read-C",
        "three",
      ]);
      assert.equal(row.input, 461);
      assert.equal(row.output, 125);
      assert.deepEqual(o.facts, ["A", "B", "C"]);
      assert.equal(o.snapshots?.writes ?? 0, row.route === "A" ? 11 : 0);
    }
    const expected =
      { missing: "partial", cancel: "canceled", "late-cancel": "canceled" }[fault] ?? "complete";
    const count = Number(expected === "complete" || fault === "late-cancel");
    assert.equal(o.state, expected);
    assert.equal(o.hash, count ? report : null);
    assert.equal(o.bytes, count * 210);
    assert.equal(o.effects, count);
    assert.equal(o.requests, count);
    assert.equal(row.seen.includes("报告已送达。"), expected === "complete");
  }
}
for (const route of engines) {
  const rows = replay.rows.filter((x) => x.route === route);
  assert.deepEqual([...new Set(rows.map((x) => x.fault))].sort(), [
    "cancel",
    "duplicate",
    "late-cancel",
    "missing",
    "ok",
    "retry",
  ]);
}
assert.deepEqual(
  replay.recovered.map((r) => r.fault),
  ["kill-step", "kill-join", "kill-send"],
);
for (const r of replay.recovered) {
  assert.equal(r.signal, "SIGKILL");
  assert.equal(r.outcome.hash, report);
  assert.equal(r.outcome.requests, 1);
  assert.equal(r.outcome.effects, 1);
  assert.equal(r.modelCalls.length, r.fault === "kill-step" ? 4 : 0);
  assert.equal(r.newReads.length, r.fault === "kill-step" ? 2 : 0);
  assert(!r.newReads.some((k) => r.before.facts.includes(k)));
  assert.equal(r.intermediate, r.fault === "kill-send" ? "uncertain" : null);
}
assert.deepEqual(
  policy.concurrency.map((x) => x.runtime),
  ["Pi", "Mastra"],
);
for (const x of policy.concurrency) {
  assert.equal(x.concurrent, 8);
  assert.deepEqual(x.replies, [
    "mine",
    "team",
    "other",
    "peer",
    "ops",
    "removed",
    "disabled",
    "expired",
  ]);
}
assert.deepEqual(
  policy.approval.map((x) => x.change),
  ["omitted", "former", "replacement", "otherOrg", "revision", "removed", "deny"],
);
assert.deepEqual(policy.approval[0].seen, ["old", "old"]);
for (const r of policy.approval) {
  assert.equal(r.effects, Number(r.change === "replacement"));
  assert.equal(
    r.business,
    r.change === "replacement" ? "approved" : r.change === "deny" ? "declined" : "blocked",
  );
  assert.equal(r.workflow, "success");
}
assert.deepEqual(
  policy.chain.map((x) => x.domain.result),
  ["approved", "approved", "declined", "declined", "blocked", "approved", "blocked"],
);
assert.deepEqual(
  policy.chain.map((x) => x.domain.pauses.length),
  [1, 2, 1, 2, 2, 2, 2],
);
for (const y of policy.chain) assert.deepEqual(y.workflow, y.domain);
for (const suite of Object.values(baseline)) {
  assert.equal(suite.passed, suite.total);
  assert.equal(
    suite.total,
    suite.files.reduce((n, f) => n + f.total, 0),
  );
  for (const file of suite.files) {
    assert.equal(file.passed, file.total);
    assert.deepEqual(file.failed, []);
    assert(load(`../../../../${file.path}`).length > 0);
  }
}
const cases = plans.rows.filter((r) => r.engine === "Pi");
assert.equal(cases.length, 12);
assert.equal(plans.rows.length, 24);
for (const row of cases) {
  const other = plans.rows.find((r) => r.key === row.key && r.engine === "Mastra");
  for (const field of ["text", "valid", "correct", "input", "output"])
    assert.equal(row[field], other[field]);
}
assert.equal(cases.filter((r) => r.correct).length, 9);
function range(rows, field) {
  const v = rows.map((r) => r[field]).sort((a, b) => a - b);
  const median = (v[v.length / 2 - 1] + v[v.length / 2]) / 2;
  return [v[0], median, v.at(-1)].map((x) => Number((x / 1000).toFixed(3)));
}
const runs = batches.flatMap((b) => b.rows.filter((r) => r.round > 0));
const timing = engines.map((route) => {
  const rows = runs.filter((r) => r.route === route);
  assert.equal(rows.length, 12);
  return {
    route,
    n: rows.length,
    progressSeconds: range(rows, "firstProgressMs"),
    totalSeconds: range(rows, "totalMs"),
    input: rows[0].input,
    output: rows[0].output,
  };
});
const stats = {
  planningPairs: cases.length,
  correct: cases.filter((r) => r.correct).length,
  complete: runs.length,
  timing,
  policy: policy.approval.length,
  expense: policy.chain.length,
  restart: replay.recovered.length,
  unit: baseline.unit.passed,
  postgres: baseline.integration.passed,
};
console.log(JSON.stringify(stats, null, 2));
