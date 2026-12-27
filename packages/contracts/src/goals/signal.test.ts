import { describe, expect, it } from "vitest";
import type { GoalSignal, GoalSignalCapabilities } from "../index.js";
import * as root from "../index.js";
import { ProductEventSchema, ProductEventType } from "../threads/events.js";
import { negotiateGoalSignal } from "./signal.js";

const negotiated: GoalSignalCapabilities = { version: 1, goals: true };

const internalChange = {
  type: "goals",
  internalGoalId: "goal-secret-1",
  goalId: "41d65634-4d33-40d6-882b-e658beac56ec",
  title: "报价对比内部标题",
  preview: "preview-secret-text",
  accountId: "account-secret-1",
  ownerId: "owner-secret-1",
  memberId: "member-secret-1",
  entryId: "entry-secret-1",
  spaceId: "space-secret-1",
  threadId: "thread-secret-1",
  commandId: "451c1563-b4a7-4f4c-9ad5-a8b06c31144c",
  actionId: "action-secret-1",
  previewDigest: "digest-secret-1",
  payload: { prompt: "inner-prompt-secret" },
};

const SECRETS = [
  "goal-secret-1",
  "41d65634-4d33-40d6-882b-e658beac56ec",
  "报价对比内部标题",
  "preview-secret-text",
  "account-secret-1",
  "owner-secret-1",
  "member-secret-1",
  "entry-secret-1",
  "space-secret-1",
  "thread-secret-1",
  "451c1563-b4a7-4f4c-9ad5-a8b06c31144c",
  "action-secret-1",
  "digest-secret-1",
  "inner-prompt-secret",
];

const legacyNotification = {
  id: "ev-1",
  spaceId: "space-1",
  threadId: "thread-1",
  botId: "bot-1",
  seq: 12,
  type: "thread.message.created",
  createdAt: "2026-12-24T12:00:00Z",
  payload: { messageId: "message-1" },
};

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object") {
    for (const key of Reflect.ownKeys(value)) {
      deepFreeze((value as Record<PropertyKey, unknown>)[key]);
    }
    Object.freeze(value);
  }
  return value;
}

describe("negotiating goal change signals", () => {
  it("sends a negotiated client only the content-free goal marker", () => {
    const out: GoalSignal | null = negotiateGoalSignal(negotiated, internalChange);
    expect(out).toStrictEqual({ type: "goals" });
    expect(Object.keys(out ?? {})).toEqual(["type"]);
    expect(Object.getOwnPropertyNames(out ?? {})).toEqual(["type"]);
    expect(JSON.stringify(out)).toBe('{"type":"goals"}');
    for (const secret of SECRETS) {
      expect(JSON.stringify(out)).not.toContain(secret);
    }
  });

  it("leaves non-enumerable or inherited fields of the internal change behind", () => {
    const inherited = { memberId: "member-secret-inherited", title: "inherited title" };
    const change = Object.assign(Object.create(inherited), internalChange, {
      nonEnumerableGoalId: undefined,
    });
    Object.defineProperty(change, "ownerId", {
      value: "owner-secret-hidden",
      enumerable: false,
    });
    const out = negotiateGoalSignal(deepFreeze(negotiated), deepFreeze(change));
    expect(out).toStrictEqual({ type: "goals" });
    expect(JSON.stringify(out)).toBe('{"type":"goals"}');
  });

  it("hands out a marker that no consumer can attach a goal, title or preview to", () => {
    const marker = negotiateGoalSignal(negotiated, internalChange) as unknown as Record<
      string,
      unknown
    >;
    expect(Object.isFrozen(marker)).toBe(true);
    expect(Reflect.set(marker, "goalId", "goal-secret-1")).toBe(false);
    expect(Reflect.set(marker, "preview", "preview-secret-text")).toBe(false);
    expect(Reflect.deleteProperty(marker, "type")).toBe(false);
    expect(JSON.stringify(marker)).toBe('{"type":"goals"}');
  });

  it("never sends the new signal to old or unnegotiated clients", () => {
    const refused: unknown[] = [
      { version: 0 },
      { version: 0, goals: true },
      { version: 1, goals: false },
      { version: 1 },
      { version: -1, goals: true },
      { version: 1.5, goals: true },
      { version: "1", goals: true },
      { version: 1, goals: "true" },
      { version: 1, goals: 1 },
      { version: 1, goals: null },
      { version: null, goals: true },
      {},
      null,
      undefined,
      1,
      "version 1",
    ];
    for (const capabilities of refused) {
      expect(negotiateGoalSignal(capabilities, internalChange)).toBeNull();
    }
  });

  it("reads capability flags only from the client's own fields", () => {
    expect(negotiateGoalSignal(Object.create(negotiated), internalChange)).toBeNull();
    expect(
      negotiateGoalSignal({ version: 1, __proto__: { goals: true } }, internalChange),
    ).toBeNull();
    expect(
      negotiateGoalSignal(
        Object.assign(Object.create({ version: 1 }), { goals: true }),
        internalChange,
      ),
    ).toBeNull();
    const negotiatedCaps: GoalSignalCapabilities = deepFreeze({ version: 1, goals: true });
    expect(negotiateGoalSignal(negotiatedCaps, internalChange)).toStrictEqual({ type: "goals" });
  });

  it("still lets old clients decode their original notifications", () => {
    expect(negotiateGoalSignal({ version: 0 }, internalChange)).toBeNull();
    expect(negotiateGoalSignal({ version: 0, goals: true }, internalChange)).toBeNull();
    expect(ProductEventSchema.parse(legacyNotification)).toEqual(legacyNotification);
    expect(ProductEventType.safeParse("goals").success).toBe(false);
    const leaked = { ...legacyNotification, type: "goals" };
    expect(ProductEventSchema.safeParse(leaked).success).toBe(false);
  });

  it("emits nothing for changes that are not goal changes", () => {
    const nonGoals: unknown[] = [
      { type: "alert", goalId: "goal-secret-1" },
      { type: "roster" },
      { type: "goal", goalId: "goal-secret-1" },
      { type: "GOALS" },
      {},
      { type: 1 },
      { type: null },
      null,
      undefined,
      "goals",
      7,
      [],
    ];
    for (const change of nonGoals) {
      expect(negotiateGoalSignal(negotiated, change)).toBeNull();
    }
    expect(negotiateGoalSignal(negotiated, Object.create({ type: "goals" }))).toBeNull();
  });

  it("does not mutate the caller's capabilities or change", () => {
    const caps = deepFreeze(structuredClone(negotiated));
    const change = deepFreeze(structuredClone(internalChange));
    expect(negotiateGoalSignal(caps, change)).toStrictEqual({ type: "goals" });
    expect(caps).toStrictEqual({ version: 1, goals: true });
    expect(change).toStrictEqual(internalChange);
  });

  it("exposes only the controlled call and types on the package root, keeping old exports", () => {
    expect(root.negotiateGoalSignal).toBe(negotiateGoalSignal);
    expect(root.projectGoalView).toBeTypeOf("function");
    expect(root.toGoalCommand).toBeTypeOf("function");
    expect(root.toGoalDecision).toBeTypeOf("function");
    expect(root.normalizeCreateGoal).toBeTypeOf("function");
  });
});
