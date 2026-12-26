import type { CreateGoalConfirmation } from "@rakazo/core/goal-create-summary";
import { summarizeCreateIntent } from "@rakazo/core/goal-create-summary";
import { expect, it } from "vitest";
import { summarizeCreateIntent as implementation } from "./create-summary.js";

it("loads the existing goal summary implementation through the public entry", () => {
  expect(summarizeCreateIntent).toBe(implementation);
});

it("preserves the confirmation for the same selected scope", () => {
  const selection = {
    commandId: "451c1563-b4a7-4f4c-9ad5-a8b06c31144c",
    sources: ["p2", "p1"],
    capMicros: "10",
    audience: ["self"],
  };
  const grants = {
    sources: ["p1", "p2"],
    capMicros: "100",
    currency: "USD",
    endsAt: "2026-02-01T00:00:00Z",
    capabilities: [],
  };
  const expected = implementation(selection, grants);
  const confirmation: CreateGoalConfirmation = expected.confirmation;

  expect(summarizeCreateIntent({ ...selection, sources: ["p1", "p2"] }, grants)).toEqual({
    ...expected,
    confirmation,
  });
});
