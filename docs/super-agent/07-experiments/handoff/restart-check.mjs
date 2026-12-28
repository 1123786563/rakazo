import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { verify as verifyHandoff } from "./audit.mjs";

const samples = ["kill-first", "kill-deny"].map((name) =>
  JSON.parse(readFileSync(new URL(`evidence/${name}.json`, import.meta.url))),
);
function verify(s, decision) {
  const { effects } = verifyHandoff(s);
  const c = s.collector;
  assert(s.retry && c);
  assert.equal(s.decision, decision);
  return { decision, collector: c, artifacts: 1, effects };
}
let rejected = 0;
const runs = samples.map((s, i) => verify(s, i === 0 ? "allow" : "deny"));
for (const bad of [
  (r) => (r.collector.interrupt = "normal"),
  (r) => (r.collector.competition = ["joined", "joined"]),
  (r) => (r.collector.replay = "accepted"),
  (r) => (r.collector.committed.records = 1),
  (r) => (r.collector.obsolete = "ok"),
  (r) => (r.collector.mismatch = "duplicate"),
]) {
  const m = structuredClone(samples[0]);
  bad(m);
  assert.throws(() => verify(m, "allow"));
  rejected++;
}
console.log(JSON.stringify({ runs, rejected }, null, 2));
