import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const samples = ["kill-first", "kill-deny"].map((name) =>
  JSON.parse(readFileSync(new URL("evidence/" + name + ".json", import.meta.url))),
);
function verify(s, decision) {
  const c = s.collector;
  assert(s.retry && c);
  assert.equal(s.decision, decision);
  assert.equal(c.first, s.requests.find((r) => r.role?.startsWith("return-")).role.slice(7));
  assert.deepEqual(
    [c.interrupt, c.replay, c.mismatch, c.obsolete],
    ["killed", "duplicate", "conflict", "stale"],
  );
  assert.deepEqual(c.competition, ["duplicate", "joined"]);
  assert.deepEqual(c.committed, { records: 2, joined: true });
  assert.equal(s.requests.filter((r) => r.response === "write_file").length, 1);
  assert.equal(s.requests.filter((r) => r.response === "attach_file").length, 1);
  assert.equal(s.effects, decision === "allow" ? 1 : 0);
  assert.equal(s.download.bytes, 395);
  assert.equal(s.download.sha256, samples[0].download.sha256);
  return { decision, collector: c, artifacts: 1, effects: s.effects };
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
