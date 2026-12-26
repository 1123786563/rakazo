import type {
  CallCostBound,
  CallLimits,
  GoalActionDecision,
  GoalActionPolicy,
  GoalActionReason,
  GoalActionResult,
  GoalActionScope,
  GoalCapability,
  GoalStartDecision,
  GoalStartRefusal,
  GoalTrialScope,
  NoticeChange,
  NoticeDecision,
  NoticeGrant,
  NoticeSubscription,
  Payer,
  PriceVersion,
  QuietHours,
  UnitPrice,
} from "@rakazo/core";
import {
  canStartGoal,
  decideGoalAction,
  decideGoalActions,
  decideNotice,
  deliveryKey,
  maxCallCost,
  selectBatch,
} from "@rakazo/core";
import { describe, expect, it } from "vitest";
import { canStartGoal as capabilitiesImplementation } from "./capabilities.js";
import { maxCallCost as costBoundImplementation } from "./cost-bound.js";
import { deliveryKey as deliveryKeyImplementation } from "./delivery-key.js";
import { decideNotice as notificationImplementation } from "./notification.js";
import {
  decideGoalAction as permissionActionImplementation,
  decideGoalActions as permissionActionsImplementation,
} from "./permission.js";
import { selectBatch as selectBatchImplementation } from "./select-batch.js";

const trial: GoalTrialScope = { trial: true, required: 1 };
const speaks = (...supported: number[]): GoalCapability => ({ supported });
const closed = (reason: GoalStartRefusal): GoalStartDecision => ({ allowed: false, reason });

type BatchItem = {
  seq: string;
  source: string;
  generation: string;
  state: string;
  authorized: boolean;
};

const batchItem = (
  seq: string,
  source = "p1",
  extra: Partial<Omit<BatchItem, "seq" | "source">> = {},
): BatchItem => ({
  seq,
  source,
  generation: "2",
  state: "ready",
  authorized: true,
  ...extra,
});
const seqs = (items: readonly { seq: string }[]) => items.map((entry) => entry.seq);

const scenario = {
  goal: ["read", "write"],
  member: ["read", "write"],
  connection: ["read", "write"],
  tool: ["read", "write"],
  confirm: ["write"],
  request: "read",
} as const;

const fullScope = (overrides: Partial<GoalActionScope> = {}): GoalActionScope => ({
  goal: scenario.goal,
  member: scenario.member,
  connection: scenario.connection,
  tool: scenario.tool,
  ...overrides,
});

const allow = (reason: GoalActionReason = "allowed"): GoalActionResult => ({
  decision: "allow",
  reason,
});
const approval = (): GoalActionResult => ({
  decision: "approval",
  reason: "confirmation_required",
});
const deny = (reason: GoalActionReason): GoalActionResult => ({ decision: "deny", reason });

const perUnit = (micros: bigint): UnitPrice => ({ micros, perUnits: 1n });
const priceList = (prices: PriceVersion["prices"], currency = "USD"): PriceVersion => ({
  id: "v1",
  currency,
  prices,
});
const payer = (remainingMicros: bigint | null = 9n, currency = "USD"): Payer => ({
  id: "payer1",
  currency,
  remainingMicros,
});
const callLimits: CallLimits = { input: 2n, review: 3n, output: 4n };
const v1 = priceList({ input: perUnit(1n), review: perUnit(1n), output: perUnit(1n) });

type DeliveryParts = [goalId: string, resultVersion: string, recipientKey: string, channel: string];
const delivery: DeliveryParts = ["g1", "2", "u1", "inbox"];

const subscribed: NoticeSubscription = { subscribed: true };
const granted: NoticeGrant = { granted: true, expiresAt: null };
const changed: NoticeChange = { resultVersion: "2", changed: true };
const night: QuietHours = { start: "22:00", end: "07:00", zone: "Asia/Shanghai" };
const shanghai = (day: number, hour: number, minute = 0, second = 0) =>
  new Date(Date.UTC(2026, 0, day, hour - 8, minute, second));

describe("shared goal runtime decisions behind @rakazo/core", () => {
  it("exposes canStartGoal from the capabilities module itself, not a copy", () => {
    expect(canStartGoal).toBe(capabilitiesImplementation);
  });

  it("exposes selectBatch from the selection module itself, not a copy", () => {
    expect(selectBatch).toBe(selectBatchImplementation);
  });

  it("exposes decideGoalAction from the permission module itself, not a copy", () => {
    expect(decideGoalAction).toBe(permissionActionImplementation);
  });

  it("exposes decideGoalActions from the permission module itself, not a copy", () => {
    expect(decideGoalActions).toBe(permissionActionsImplementation);
  });

  it("exposes maxCallCost from the cost bound module itself, not a copy", () => {
    expect(maxCallCost).toBe(costBoundImplementation);
  });

  it("exposes deliveryKey from the delivery key module itself, not a copy", () => {
    expect(deliveryKey).toBe(deliveryKeyImplementation);
  });

  it("exposes decideNotice from the notification module itself, not a copy", () => {
    expect(decideNotice).toBe(notificationImplementation);
  });
});

describe("canStartGoal through @rakazo/core", () => {
  it("allows a goal when every side speaks the trial's contract version", () => {
    const decision: GoalStartDecision = canStartGoal(trial, [speaks(1)], [speaks(1), speaks(1)]);
    expect(decision).toEqual({ allowed: true });
  });

  it("closes production with not_trial whatever the sides speak", () => {
    const decision: GoalStartDecision = canStartGoal(
      { trial: false, required: 1 },
      [speaks(1)],
      [speaks(1), speaks(1)],
    );
    expect(decision).toEqual(closed("not_trial"));
  });

  it("closes a trial when a side no longer speaks the required version", () => {
    const decision: GoalStartDecision = canStartGoal(trial, [speaks(1)], [speaks(1), speaks(0)]);
    expect(decision).toEqual(closed("version_mismatch"));
  });
});

describe("selectBatch through @rakazo/core", () => {
  it("takes the lowest sequence numbers up to the limit and keeps the rest", () => {
    const { selected, remaining } = selectBatch(
      [batchItem("3", "p2"), batchItem("1"), batchItem("2")],
      "2",
      2,
    );
    expect(seqs(selected)).toEqual(["1", "2"]);
    expect(seqs(remaining)).toEqual(["3"]);
  });

  it("stops a source at its gap while another source keeps filling the limit", () => {
    const gap = batchItem("1", "p1", { state: "gap" });
    const behindGap = batchItem("2", "p1");
    const independent = [batchItem("3", "p2"), batchItem("4", "p2")];
    const { selected, remaining } = selectBatch([...independent, behindGap, gap], "2", 2);
    expect(selected).toEqual(independent);
    // Nothing is lost or picked twice: what was not selected comes back in sequence order.
    expect(remaining).toEqual([gap, behindGap]);
  });
});

describe("decideGoalAction through @rakazo/core", () => {
  it("allows a delegated read that the connection and tool can take", () => {
    const policy: GoalActionPolicy = { confirm: scenario.confirm };
    const result: GoalActionResult = decideGoalAction(fullScope(), scenario.request, policy);
    const decision: GoalActionDecision = result.decision;
    const reason: GoalActionReason = result.reason;
    expect({ decision, reason }).toEqual(allow());
  });

  it("asks a person for an authorized write that is listed in confirm", () => {
    const policy: GoalActionPolicy = { confirm: scenario.confirm };
    expect(decideGoalAction(fullScope(), "write", policy)).toEqual(approval());
  });

  it("denies a write after the connection is revoked while the prior approval stays on record", () => {
    const policy: GoalActionPolicy = { approved: ["write"] };
    expect(decideGoalAction(fullScope(), "write", policy)).toEqual(allow("approved"));
    expect(decideGoalAction(fullScope({ connection: [] }), "write", policy)).toEqual(
      deny("connection_revoked"),
    );
  });

  it("lets an explicit deny win over delegation, capabilities, confirmation and approval", () => {
    const policy: GoalActionPolicy = {
      deny: ["write"],
      confirm: ["write"],
      approved: ["write"],
    };
    expect(decideGoalAction(fullScope(), "write", policy)).toEqual(deny("explicit_deny"));
  });
});

describe("decideGoalActions through @rakazo/core", () => {
  const confirmPolicy: GoalActionPolicy = { confirm: ["write"] };

  it("takes deny over approval and allow when the actions are mixed", () => {
    expect(decideGoalActions(fullScope(), ["read", "write"], confirmPolicy)).toEqual(approval());
    expect(decideGoalActions(fullScope(), ["read", "write", "teleport"], confirmPolicy)).toEqual(
      deny("unknown_capability"),
    );
  });

  it("allows a batch only when every capability is allowed and says why", () => {
    expect(decideGoalActions(fullScope(), ["read"], { approved: ["read"] })).toEqual(
      allow("approved"),
    );
    expect(decideGoalActions(fullScope(), ["read", "write"], { approved: ["read"] })).toEqual(
      allow(),
    );
  });

  it("does not allow an empty batch", () => {
    expect(decideGoalActions(fullScope(), [], confirmPolicy)).toEqual(deny("empty_batch"));
  });
});

describe("maxCallCost through @rakazo/core", () => {
  it("bounds one call at 9 micros, which a payer with 9 left can reserve once", () => {
    const bound: CallCostBound = maxCallCost(v1, callLimits, payer());
    expect(bound).toEqual({ decision: "bounded", upperMicros: 9n, fits: true });
  });

  it("does not offer the call when the payer cannot cover the bound", () => {
    const bound: CallCostBound = maxCallCost(v1, callLimits, payer(8n));
    expect(bound).toEqual({ decision: "bounded", upperMicros: 9n, fits: false });
  });

  it("blocks the call when a price is missing instead of treating it as zero", () => {
    const bound: CallCostBound = maxCallCost(
      priceList({ input: perUnit(1n), output: perUnit(1n) }),
      callLimits,
      payer(),
    );
    expect(bound).toEqual({
      decision: "blocked",
      reasons: [{ component: "review", reason: "unpriced" }],
    });
  });

  it("blocks a price list in another currency", () => {
    const bound: CallCostBound = maxCallCost(priceList(v1.prices, "EUR"), callLimits, payer());
    expect(bound).toEqual({
      decision: "blocked",
      reasons: [{ reason: "currency_mismatch" }],
    });
  });
});

describe("deliveryKey through @rakazo/core", () => {
  it("keys one delivery by goal, result version, recipient and channel, in that order", () => {
    expect(deliveryKey(...delivery)).toBe("dk1:2:g11:22:u15:inbox");
  });

  it("keeps the key when the same result is sent again on another attempt", () => {
    expect(deliveryKey("g1", "2", "u1", "inbox")).toBe(deliveryKey(...delivery));
  });

  it("gives another recipient, result version, channel or goal its own key", () => {
    const base = deliveryKey(...delivery);
    const others = [
      deliveryKey("g1", "2", "u2", "inbox"),
      deliveryKey("g1", "3", "u1", "inbox"),
      deliveryKey("g1", "2", "u1", "push"),
      deliveryKey("g2", "2", "u1", "inbox"),
    ];
    expect(others.map((other) => other !== base)).toStrictEqual([true, true, true, true]);
    expect(new Set(others).size).toBe(others.length);
  });

  it("refuses an address or body text where an identifier or version belongs", () => {
    const misplaced: DeliveryParts[] = [
      ["g1", "2", "alice@example.test", "inbox"],
      ["Here is the report body", "2", "u1", "inbox"],
      ["g1", "v2", "u1", "inbox"],
    ];
    for (const parts of misplaced) {
      expect(() => deliveryKey(...parts), parts.join("/")).toThrow(TypeError);
    }
    expect(deliveryKey(...delivery)).not.toMatch(/@|\s/);
  });
});

describe("decideNotice through @rakazo/core", () => {
  it("defers a new result that arrives in quiet hours to the next local morning", () => {
    const decision: NoticeDecision = decideNotice(
      subscribed,
      granted,
      "1",
      night,
      changed,
      shanghai(15, 22, 30),
    );
    expect(decision).toStrictEqual({ kind: "defer", until: "2026-01-16T07:00:00+08:00" });
  });

  it("sends a subscribed new result that arrives in the daytime", () => {
    const decision: NoticeDecision = decideNotice(
      subscribed,
      granted,
      "1",
      night,
      changed,
      shanghai(15, 10),
    );
    expect(decision).toStrictEqual({ kind: "send" });
  });

  it("suppresses in the stated order when several reasons apply", () => {
    const noon = shanghai(15, 12);
    const topScore = { ...changed, score: Number.MAX_SAFE_INTEGER };
    const decide = (
      subscription: NoticeSubscription,
      grant: NoticeGrant,
      readVersion: string,
      change: NoticeChange,
    ): NoticeDecision => decideNotice(subscription, grant, readVersion, null, change, noon);

    expect(
      decide({ subscribed: false }, { ...granted, granted: false }, "3", {
        ...topScore,
        changed: false,
      }),
    ).toStrictEqual({ kind: "suppress", reason: "unauthorized" });
    expect(
      decide({ subscribed: false }, granted, "3", { ...topScore, changed: false }),
    ).toStrictEqual({ kind: "suppress", reason: "unsubscribed" });
    expect(decide(subscribed, granted, "3", { ...topScore, changed: false })).toStrictEqual({
      kind: "suppress",
      reason: "unchanged",
    });
    expect(decide(subscribed, granted, "2", topScore)).toStrictEqual({
      kind: "suppress",
      reason: "read",
    });
    expect(decide(subscribed, granted, "1", topScore)).toStrictEqual({ kind: "send" });
  });
});
