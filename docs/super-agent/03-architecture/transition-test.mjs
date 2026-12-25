import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { transition } from "./transitions.ts";

const states = [
  "blocked",
  "ready",
  "running",
  "waiting",
  "uncertain",
  "succeeded",
  "failed",
  "cancelled",
];
const edges = new Set();
let calls = 0;
for (const current of states)
  for (const requested of states)
    for (let bits = 0; bits < 256; bits++)
      for (const evidence of ["none", "verified", "confirmed_failure"]) {
        function flag(n) {
          return Boolean(bits & (1 << n));
        }
        const f = {
          current,
          requested,
          active: flag(0),
          sameVersion: flag(1),
          ownsFence: flag(2),
          permission: flag(3),
          allInputs: flag(4),
          mayHaveWritten: flag(5),
          cancelled: flag(6),
          wakeAuthorized: flag(7),
          evidence,
        };
        const to = transition(f);
        calls++;
        if (!to) continue;
        assert.equal(to, requested);
        assert(f.sameVersion);
        assert(!["succeeded", "failed", "cancelled"].includes(current));
        if (current === "running" && f.mayHaveWritten && evidence === "none")
          assert.equal(to, "uncertain");
        if (current === "uncertain") assert(["succeeded", "failed"].includes(to));
        if (to === "succeeded") assert.equal(evidence, "verified");
        if (to === "failed") assert.equal(evidence, "confirmed_failure");
        if (to === "running" || to === "ready")
          assert(f.active && f.permission && !f.cancelled && f.allInputs);
        if (current === "running" || to === "running") assert(f.ownsFence);
        if (current === "waiting" && to === "ready") assert(f.wakeAuthorized);
        edges.add(current + "->" + to);
      }
const diagram = readFileSync(new URL("task-state-machine.md", import.meta.url), "utf8");
const declared = new Set(
  [...diagram.matchAll(/^\s*([a-z]+)\s*-->\s*([a-z]+):/gm)].map((x) => x[1] + "->" + x[2]),
);
assert.deepEqual(edges, declared);
assert.deepEqual([...states].sort(), [...new Set([...edges].flatMap((e) => e.split("->")))].sort());
console.log(JSON.stringify({ calls, edges: Array.from(edges) }));
