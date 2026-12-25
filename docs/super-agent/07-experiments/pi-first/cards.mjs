import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  canAcceptProposal,
  candidateTool,
  chooseProposal,
  pairEvals,
  pinProposal,
  toReadProposal,
} from "../../05-contracts/proposal.ts";

const plan = JSON.parse(readFileSync(new URL("../../08-planning/backlog.json", import.meta.url)));
const items = new Map(plan.tasks.map((task) => [task.id, task]));
const calls = {
  1223: pinProposal,
  1224: ({ pinned, current, aborted }) => canAcceptProposal(pinned, current, aborted),
  1225: candidateTool,
  1226: chooseProposal,
  1235: pairEvals,
  1715: toReadProposal,
};
for (const [id, fn] of Object.entries(calls)) {
  const t = items.get("TASK-" + id);
  assert.deepEqual(fn(t.input_example), t.expected_result, t.id);
}
const scope = items.get("TASK-1223").input_example;
const pin = pinProposal(scope);
scope.fence = "111";
assert.notEqual(pin.fence, scope.fence);
assert(Object.isFrozen(pin));
assert.throws(() => pinProposal({ ...pin, generation: "-1" }));
assert(canAcceptProposal(pin, { ...pin }, false));
assert(!canAcceptProposal(pin, pin, true));
for (const key of Object.keys(pin))
  assert(!canAcceptProposal(pin, { ...pin, [key]: key === "planRevision" ? 9 : "other" }, false));
const tool = items.get("TASK-1225").input_example;
for (const edit of [
  { mode: "write" },
  { grantEpoch: "5" },
  { url: "https://fixture.invalid" },
  { payloadRef: "/private" },
])
  assert.throws(() => candidateTool({ ...tool, ...edit }));
for (const effect of ["none", "done", "unknown"])
  for (const remaining of [0, 1])
    for (const aborted of [false, true])
      assert.equal(
        chooseProposal({ effect, remaining, aborted }),
        effect === "unknown"
          ? "reconcile"
          : effect === "none" && remaining && !aborted
            ? "retry"
            : "stop",
      );
const pair = items.get("TASK-1235").input_example;
for (const edit of [{ temperature: 1 }, { model: "other" }, { samples: 0 }, { dataset: "other" }])
  assert(!pairEvals({ ...pair, candidate: { ...pair.candidate, ...edit } }).comparable);
const read = items.get("TASK-1715").input_example;
for (const key of ["url", "token", "scope", "connectionRef"]) {
  assert.throws(() => toReadProposal({ ...read, [key]: "outside" }));
  assert.throws(() => toReadProposal({ ...read, args: { ...read.args, [key]: "outside" } }));
}
console.log(JSON.stringify({ validated: Object.keys(calls), production: "NOT_VERIFIED" }));
