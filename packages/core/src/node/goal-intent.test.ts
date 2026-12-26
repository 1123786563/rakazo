import { describe, expect, it, vi } from "vitest";
import { canonicalGoalIntent } from "./goal-intent.js";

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

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object") {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

describe("canonicalGoalIntent", () => {
  it("returns byte-identical strings for the same intent with reordered keys and sources", () => {
    const permuted = {
      schedule: { at: "09:00", zone: "Asia/Shanghai" },
      budgetSelection: { capMicros: "10" },
      policySelection: { read: ["file1"] },
      sourceSelections: ["a", "b"],
      instruction: "比较报价",
      threadId: "t1",
      botId: "b1",
    };

    const canonical = canonicalGoalIntent(baseInput());
    expect(canonicalGoalIntent(permuted)).toBe(canonical);
    expect(canonicalGoalIntent(baseInput())).toBe(canonical);
  });

  it("deduplicates and code-unit sorts sources and keeps budget as string 10", () => {
    const withDuplicates = { ...baseInput(), sourceSelections: ["b", "a", "b"] };
    const parsed = JSON.parse(canonicalGoalIntent(withDuplicates)) as {
      sourceSelections: string[];
      budgetSelection: { capMicros: unknown };
      threadId: string;
    };

    expect(canonicalGoalIntent(withDuplicates)).toBe(canonicalGoalIntent(baseInput()));
    expect(parsed.sourceSelections).toEqual(["a", "b"]);
    expect(parsed.budgetSelection.capMicros).toBe("10");
    expect(typeof parsed.budgetSelection.capMicros).toBe("string");
    expect(parsed.threadId).toBe("t1");

    const mixedCase = canonicalGoalIntent({ ...baseInput(), sourceSelections: ["a", "B"] });
    expect(JSON.parse(mixedCase).sourceSelections).toEqual(["B", "a"]);
    expect(mixedCase).toBe(canonicalGoalIntent({ ...baseInput(), sourceSelections: ["B", "a"] }));
  });

  it("preserves business order in non-source arrays", () => {
    const ordered = { ...baseInput(), policySelection: { read: ["file2", "file1"] } };
    const reordered = { ...baseInput(), policySelection: { read: ["file1", "file2"] } };

    expect(JSON.parse(canonicalGoalIntent(ordered)).policySelection.read).toEqual([
      "file2",
      "file1",
    ]);
    expect(canonicalGoalIntent(ordered)).not.toBe(canonicalGoalIntent(reordered));
    expect(canonicalGoalIntent(ordered)).toBe(
      canonicalGoalIntent({ ...baseInput(), policySelection: { read: ["file2", "file1"] } }),
    );
  });

  it("changes the canonical string when budget, thread, bot, instruction, sources or policy change", () => {
    const canonical = canonicalGoalIntent(baseInput());
    const variants = [
      { ...baseInput(), budgetSelection: { capMicros: "11" } },
      { ...baseInput(), threadId: "t2" },
      { ...baseInput(), botId: "b2" },
      { ...baseInput(), instruction: "比较运费" },
      { ...baseInput(), sourceSelections: ["b", "c"] },
      { ...baseInput(), policySelection: { read: ["file2"] } },
      { ...baseInput(), schedule: { zone: "UTC", at: "09:00" } },
    ];

    for (const variant of variants) {
      expect(canonicalGoalIntent(variant)).not.toBe(canonical);
    }
  });

  it("does not mutate input arrays or objects and accepts frozen input", () => {
    const snapshot = structuredClone({ ...baseInput(), sourceSelections: ["b", "a", "b"] });
    const input = deepFreeze(structuredClone(snapshot));

    const canonical = canonicalGoalIntent(input);
    expect(input).toEqual(snapshot);
    expect(canonicalGoalIntent(input)).toBe(canonical);
    expect(canonicalGoalIntent({ ...input, sourceSelections: ["a", "b"] })).toBe(canonical);
  });

  it("returns the canonical string to the caller without logging it", () => {
    const methods = ["log", "info", "warn", "error", "debug"] as const;
    const spies = methods.map((name) => vi.spyOn(console, name).mockImplementation(() => {}));

    const canonical = canonicalGoalIntent(baseInput());
    expect(typeof canonical).toBe("string");
    expect(canonical.length).toBeGreaterThan(0);
    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
  });
});
