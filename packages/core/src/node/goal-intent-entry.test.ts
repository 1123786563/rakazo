import { canonicalGoalIntent as viaPackageEntry } from "@rakazo/core/node/goal-intent";
import { describe, expect, it } from "vitest";
import { canonicalGoalIntent as implementation } from "./goal-intent.js";

function baseInput() {
  return {
    botId: "b1",
    threadId: "t1",
    instruction: "比较报价",
    sourceSelections: ["b", "a"],
    policySelection: { read: ["file1"] },
    budgetSelection: { capMicros: "10" },
    schedule: { zone: "Asia/Shanghai", at: "09:00" },
  };
}

describe("@rakazo/core/node/goal-intent", () => {
  it("reaches A01's function itself, not a copy", () => {
    expect(viaPackageEntry).toBe(implementation);
  });

  it("exposes exactly what A01's module exports", async () => {
    const entry = await import("@rakazo/core/node/goal-intent");
    const direct = await import("./goal-intent.js");

    expect(Object.keys(entry).sort()).toEqual(Object.keys(direct).sort());
  });

  it("canonicalizes an intent through the public entry: reordered or repeated sources give one string, a changed budget a different one", () => {
    const canonical = viaPackageEntry(baseInput());

    expect(typeof canonical).toBe("string");
    expect(canonical).toBe(implementation(baseInput()));
    expect(viaPackageEntry({ ...baseInput(), sourceSelections: ["a", "b", "a"] })).toBe(canonical);
    expect(viaPackageEntry({ ...baseInput(), budgetSelection: { capMicros: "11" } })).not.toBe(
      canonical,
    );
    expect(viaPackageEntry({ ...baseInput(), threadId: "t2" })).not.toBe(canonical);
  });

  it("keeps the Node-only function out of the cross-platform root entry", async () => {
    const root = await import("@rakazo/core");

    expect("canonicalGoalIntent" in root).toBe(false);
  });
});
