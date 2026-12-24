import { describe, expect, it } from "vitest";
import { ZodError } from "zod";
import * as root from "../index.js";
import type { CreateGoalInput, CreateGoalIntent, GoalCapability } from "./create.js";
import { CreateGoalInputSchema, normalizeCreateGoal } from "./create.js";

const draft: CreateGoalInput = {
  commandId: "451c1563-b4a7-4f4c-9ad5-a8b06c31144c",
  botId: "b1",
  threadId: "t1",
  instruction: "跟踪三份报价",
  sourceSelections: ["p1", "p2", "p1", "p3"],
  policySelection: { mode: "read" },
  budgetSelection: { capMicros: "10", currency: "USD" },
  schedule: { zone: "Asia/Shanghai", at: "09:00" },
};

const copyOfDraft = () => structuredClone(draft);

function outboundDraft(recipients: string[]): CreateGoalInput {
  return {
    ...draft,
    policySelection: { mode: "read", outbound: { recipients } },
  };
}

describe("creating a delegated goal intent", () => {
  it("keeps three distinct sources in the user's order and drops the duplicate", () => {
    const before = copyOfDraft();
    const intent: CreateGoalIntent = normalizeCreateGoal(draft, []);

    expect(intent).toEqual({ ...draft, sourceSelections: ["p1", "p2", "p3"] });
    expect(intent.budgetSelection).toEqual({ capMicros: "10", currency: "USD" });
    expect(intent.schedule).toEqual({ zone: "Asia/Shanghai", at: "09:00" });
    expect(draft).toEqual(before);
  });

  it("grants no sending permission under the read-only policy", () => {
    const intent = normalizeCreateGoal(draft, []);

    expect(intent.policySelection).toEqual({ mode: "read" });
    expect(Object.keys(intent.policySelection)).toEqual(["mode"]);
    expect(Object.keys(intent).sort()).toEqual([
      "botId",
      "budgetSelection",
      "commandId",
      "instruction",
      "policySelection",
      "schedule",
      "sourceSelections",
      "threadId",
    ]);
  });

  it("refuses a draft that names an owner or another hidden field instead of dropping it", () => {
    const before = copyOfDraft();
    const hidden = [
      { ownerId: "u2" },
      { spaceId: "s2" },
      { userId: "u2" },
      { grantedCapabilities: ["outbound"] },
      { deliveredAt: "2026-01-01T00:00:00Z" },
    ];
    for (const extra of hidden) {
      const input = { ...draft, ...extra };
      expect(() => normalizeCreateGoal(input, [])).toThrow(ZodError);
      expect(input.sourceSelections).toEqual(["p1", "p2", "p1", "p3"]);
    }
    expect(draft).toEqual(before);
  });

  it("refuses a budget that is negative, fractional or beyond a 64-bit micro amount", () => {
    const invalidCaps = [
      "-1",
      "-0",
      "1.5",
      "1e3",
      " 1",
      "01",
      "",
      "NaN",
      "9223372036854775808",
      10,
    ];
    for (const capMicros of invalidCaps) {
      const input = { ...draft, budgetSelection: { capMicros, currency: "USD" } };
      expect(() => normalizeCreateGoal(input, []), String(capMicros)).toThrow(ZodError);
    }
    for (const currency of ["usd", "US", "USDX", "US1", ""]) {
      const input = { ...draft, budgetSelection: { capMicros: "10", currency } };
      expect(() => normalizeCreateGoal(input, []), currency).toThrow(ZodError);
    }
    for (const capMicros of ["0", "9223372036854775807"]) {
      const intent = normalizeCreateGoal(
        { ...draft, budgetSelection: { capMicros, currency: "USD" } },
        [],
      );
      expect(intent.budgetSelection).toEqual({ capMicros, currency: "USD" });
    }
  });

  it("refuses outbound recipients unless the outbound capability is granted", () => {
    const input = outboundDraft(["chat-1", "chat-1", "chat-2"]);
    const before = structuredClone(input);

    expect(() => normalizeCreateGoal(input, [])).toThrow(ZodError);
    expect(input).toEqual(before);

    const intent = normalizeCreateGoal(input, ["outbound"]);
    expect(intent.policySelection).toEqual({
      mode: "read",
      outbound: { recipients: ["chat-1", "chat-2"] },
    });
    expect(input).toEqual(before);
  });

  it("refuses capabilities the contract cannot grant and policy shapes it cannot represent", () => {
    const unknownCapabilities: GoalCapability[] = JSON.parse('["send"]');
    expect(() => normalizeCreateGoal(draft, unknownCapabilities)).toThrow(ZodError);

    const invalidPolicies = [
      { mode: "write" },
      { mode: "read", extra: true },
      { mode: "read", outbound: { recipients: [] } },
      { mode: "read", outbound: { recipients: ["chat-1"], channels: ["mail"] } },
    ];
    for (const policySelection of invalidPolicies) {
      expect(() => normalizeCreateGoal({ ...draft, policySelection }, ["outbound"])).toThrow(
        ZodError,
      );
    }
  });

  it("carries an outbound request on the wire and leaves the grant to the capability check", () => {
    expect(CreateGoalInputSchema.safeParse(outboundDraft(["chat-1"])).success).toBe(true);
    expect(CreateGoalInputSchema.safeParse({ ...draft, ownerId: "u2" }).success).toBe(false);
  });

  it("keeps the shape-only wire schema off the package root", () => {
    expect(Object.keys(root)).toContain("normalizeCreateGoal");
    expect(Object.keys(root)).not.toContain("CreateGoalInputSchema");
    expect(() => root.normalizeCreateGoal(outboundDraft(["chat-1"]), [])).toThrow(ZodError);
  });

  it("refuses hidden fields nested inside budget, schedule or outbound", () => {
    const loose = [
      { ...draft, budgetSelection: { capMicros: "10", currency: "USD", ownerId: "u2" } },
      { ...draft, budgetSelection: { capMicros: "10", currency: "USD", spaceId: "s2" } },
      { ...draft, schedule: { zone: "Asia/Shanghai", at: "09:00", ownerId: "u2" } },
      { ...draft, schedule: { zone: "Asia/Shanghai", at: "09:00", spaceId: "s2" } },
      {
        ...draft,
        policySelection: { mode: "read", outbound: { recipients: ["chat-1"], spaceId: "s2" } },
      },
    ];
    const before = copyOfDraft();
    for (const input of loose) {
      const snapshot = structuredClone(input);
      expect(() => normalizeCreateGoal(input, ["outbound"])).toThrow(ZodError);
      expect(input).toEqual(snapshot);
    }
    expect(draft).toEqual(before);
  });

  it("refuses empty or NUL-bearing source and recipient ids", () => {
    const before = copyOfDraft();
    for (const id of ["", "p\u0000q"]) {
      expect(() => normalizeCreateGoal({ ...draft, sourceSelections: [id] }, [])).toThrow(ZodError);
      expect(() =>
        normalizeCreateGoal(
          { ...draft, policySelection: { mode: "read", outbound: { recipients: [id] } } },
          ["outbound"],
        ),
      ).toThrow(ZodError);
    }
    expect(draft).toEqual(before);
  });

  it("requires an explicit budget and a real time zone with a 24-hour local time", () => {
    for (const zone of ["UTC+8", "+08:00", "Mars/Olympus", ""]) {
      expect(() => normalizeCreateGoal({ ...draft, schedule: { zone, at: "09:00" } }, [])).toThrow(
        ZodError,
      );
    }
    for (const at of ["24:00", "9:00", "09:60", "09:00:00", ""]) {
      expect(() =>
        normalizeCreateGoal({ ...draft, schedule: { zone: "Asia/Shanghai", at } }, []),
      ).toThrow(ZodError);
    }
    const missingBudget = { ...draft } as Partial<CreateGoalInput>;
    delete missingBudget.budgetSelection;
    const missingSchedule = { ...draft } as Partial<CreateGoalInput>;
    delete missingSchedule.schedule;
    expect(() => normalizeCreateGoal(missingBudget, [])).toThrow(ZodError);
    expect(() => normalizeCreateGoal(missingSchedule, [])).toThrow(ZodError);
  });

  it("names every request with a uuid command and real bot and thread ids", () => {
    expect(() => normalizeCreateGoal({ ...draft, commandId: "cmd-1" }, [])).toThrow(ZodError);
    expect(() => normalizeCreateGoal({ ...draft, botId: "" }, [])).toThrow(ZodError);
    expect(() => normalizeCreateGoal({ ...draft, threadId: "" }, [])).toThrow(ZodError);
    expect(() => normalizeCreateGoal({ ...draft, instruction: "   " }, [])).toThrow(ZodError);
  });
});
