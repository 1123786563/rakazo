import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

const load = (file) => JSON.parse(readFileSync(file, "utf8"));
const report = readFileSync(new URL("evidence/report.md.txt", import.meta.url));
const expected = {
  bytes: report.length,
  sha256: createHash("sha256").update(report).digest("hex"),
  codes: [200, 304, 404, 401],
};
const samples = process.argv.slice(2);
const rows = samples.length
  ? samples.map(load)
  : ["first-allow", "first-deny", "second-allow", "second-deny"].map((k) =>
      load(new URL("evidence/api-" + k + ".json", import.meta.url)),
    );
function verify(r, decision) {
  assert.equal(r.experiment, "api-restart-at-approval");
  assert.deepEqual(r.process, {
    signal: "SIGKILL",
    differentProcess: true,
    oldSessions: 4,
    restoredSameRefs: true,
  });
  assert.deepEqual(r.groups, [["A.json", "C.json"], ["B.json"]]);
  assert.equal(r.generations.length, 8);
  assert(r.generations.every((x) => x.finish === "stop" && x.input > 0 && x.output > 0));
  assert.equal(r.before.originalReused, true);
  assert.equal(r.before.distinctHelpers, 2);
  assert(r.before.overlapMs > 0);
  assert.equal(r.before.effects, 0);
  assert.deepEqual(
    r.before.reads
      .filter((x) => !x.fault)
      .map((x) => x.name)
      .sort(),
    ["A.json", "B.json", "C.json"],
  );
  assert.deepEqual(
    r.before.reads.filter((x) => x.fault),
    [{ name: "C.json", fault: true }],
  );
  assert.equal(r.before.reads.filter((x) => x.name === "C.json")[0].fault, true);
  for (const phase of [r.before, r.restored]) {
    assert.equal(phase.waiting, "waiting_input");
    assert.equal(phase.attempts, 1);
    assert.deepEqual(phase.attachment, expected);
  }
  assert.deepEqual(r.after, {
    decision,
    answerCodes: [404, 409, 200, 409],
    after: "answered",
    attempts: 2,
    runCount: 5,
    completed: 5,
    effects: Number(decision === "allow"),
    replayedReads: 0,
    attachment: expected,
  });
  assert.deepEqual(r.modelRequests, { before: 12, waiting: 0, after: 1 });
  return {
    decision,
    overlapMs: r.before.overlapMs,
    fiveCompleted: r.after.completed === 5,
    effects: r.after.effects,
    waitingCalls: r.modelRequests.waiting,
    attempts: [r.before.attempts, r.restored.attempts, r.after.attempts],
    codes: r.after.answerCodes,
  };
}
assert(rows.length > 0 && rows.length % 2 === 0);
const runs = rows.map((r, i) => verify(r, i % 2 === 0 ? "allow" : "deny"));
let rejected = 0;
for (const [i, change] of [
  [0, (r) => (r.process.signal = "SIGTERM")],
  [0, (r) => (r.process.differentProcess = false)],
  [0, (r) => (r.process.restoredSameRefs = false)],
  [0, (r) => (r.before.overlapMs = 0)],
  [0, (r) => r.before.reads.reverse()],
  [0, (r) => r.restored.attempts++],
  [0, (r) => (r.restored.attachment.sha256 = "old")],
  [0, (r) => (r.restored.attachment.codes[2] = 304)],
  [0, (r) => r.after.effects++],
  [1, (r) => r.after.effects++],
  [0, (r) => r.after.replayedReads++],
  [0, (r) => r.after.runCount++],
  [0, (r) => (r.after.answerCodes[3] = 200)],
  [0, (r) => r.modelRequests.waiting++],
]) {
  const bad = structuredClone(rows[i]);
  change(bad);
  assert.throws(() => verify(bad, i ? "deny" : "allow"));
  rejected++;
}
console.log(
  JSON.stringify({ runs, rejected, download: expected, production: "NOT_VERIFIED" }, null, 2),
);
