import assert from "node:assert/strict";
import { test } from "node:test";
import { handoff } from "./handoff.mjs";
import { loadPlan } from "./plan.mjs";

test("implementation and fallback review emit the explicit standard Codex target", () => {
  const plan = loadPlan();
  const card = plan.map.get("A01");
  const target = {
    driverKind: "codex",
    providerInstanceId: "codex",
    model: "gpt-6.2-sol",
    options: { reasoningEffort: "low", serviceTier: "default" },
  };

  for (const [status, action, extra] of [
    ["claimed", "implement", {}],
    ["review", "dispatch-review", { role: "review" }],
  ]) {
    const state = new Map([
      [card.id, { id: card.id, owner: "A", reviewer: "B", rev: 1, status, fallback: true }],
    ]);
    const item = handoff({ plan, state }, "A").items.find(({ id }) => id === card.id);

    assert.equal(item.action, action);
    assert.deepEqual(item.delegate, { mode: "async", target, ...extra });
  }
});
