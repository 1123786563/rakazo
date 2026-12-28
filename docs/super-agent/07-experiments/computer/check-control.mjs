import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fromWorkspace } from "../workspace.mjs";
import sample from "./evidence/control.json" with { type: "json" };

const { COMPUTER_CONTROL_LEASE_MS: ttl } = await fromWorkspace("@rakazo/core/screen-reconnect");
const { hasActiveComputerControl, holdsUserControl } = await fromWorkspace("@rakazo/db");

const bytes = readFileSync(
  new URL("../assistant/fixtures/update-comparison/all.md.txt", import.meta.url),
);
assert.equal(sample.reportedBytes, bytes.length);
assert.equal(sample.sha256, createHash("sha256").update(bytes).digest("hex"));
assert.deepEqual(sample.caught.toSorted(), ["drop", "expiry", "space", "stale"]);
assert.equal(sample.expiresAfter, ttl);
assert.equal(sample.disconnected, 1);

// The second grant is to the same person. Checking only the holder would admit the old socket.
function replay(events) {
  const [first, retaken, next] = sample.generations;
  assert(first < retaken && retaken < next);
  const closed = events.findIndex((e) => e.action === "server saw close");
  assert(closed > 0 && events[closed].fence === first);
  assert.equal(events[closed + 1].current, first, "disconnect transferred control");
  const successor = events.find((e) => e.action === "e").holder;
  assert.notEqual(successor, sample.user);
  const inputs = [];
  for (const e of events) {
    if (e.action === "server saw close" || e.action === "observe") continue;
    const assigned = sample.generations.includes(e.current);
    const lease = {
      controlHolder: "user",
      controlLeaseId: assigned ? String(e.current) : null,
      controlUserId: e.current === next ? successor : sample.user,
      controlLeaseExpiresAt: new Date(e.current === next ? 2 * ttl : ttl),
    };
    const authorized =
      e.issued === e.current &&
      holdsUserControl(lease, e.holder) &&
      hasActiveComputerControl(lease, new Date(e.clock));
    assert.equal(e.answer, authorized ? "accepted" : "denied", "wrong input decision");
    if (authorized) inputs.push(e.action);
  }
  assert(events.some((e) => e.issued === first && e.current === retaken));
  assert(
    events.some((e) => e.clock === ttl - 1 && e.current === retaken && e.answer === "accepted"),
  );
  assert(events.some((e) => e.clock === ttl && e.current === retaken && e.issued === retaken));
  assert.deepEqual(inputs, ["a", "b", "c", "e"]);
  assert.deepEqual(inputs, sample.outputs);
  assert.equal(events.at(-1).answer, "denied");
  return inputs;
}

const inputs = replay(sample.control);
for (const index of sample.control.keys()) {
  const event = sample.control[index];
  if (event.action === "observe" || event.answer !== "denied") continue;
  const changed = sample.control.with(index, { ...event, answer: "accepted" });
  assert.throws(() => replay(changed), /wrong input decision/);
}
console.log(JSON.stringify({ inputs, leaseMs: ttl, bytes: bytes.length }));
