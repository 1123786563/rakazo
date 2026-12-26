import { describe, expect, it, vi } from "vitest";
import type { BudgetWait, BudgetWaitReason } from "./budget-wait.js";
import { budgetWait, withBudgetWait } from "./budget-wait.js";
import { budgetedCallObserver } from "./model-budget.js";

// TASK-0124 §6: the three conditions a model call can wait on, and a later authorized window.
const window = "2026-02-01T00:00:00Z";
const reasons: BudgetWaitReason[] = ["exhausted", "unpriced", "unknown_usage"];

describe("budgetWait", () => {
  it("registers exactly one resume time on the next authorized window when the budget is used up", () => {
    const result: BudgetWait = budgetWait("exhausted", window);

    expect(result).toEqual({ wait: "exhausted", retryAt: window });
    expect(Object.keys(result)).toEqual(["wait", "retryAt"]);
  });

  it("keeps an exhausted wait without a resume time when no later budget is authorized", () => {
    const result: BudgetWait = budgetWait("exhausted");

    expect(result).toEqual({ wait: "exhausted" });
    expect(Object.hasOwn(result, "retryAt")).toBe(false);
    expect(budgetWait("exhausted", undefined)).toEqual({ wait: "exhausted" });
  });

  it("keeps the reason and waits without a time when no price can be proven or usage is not reconciled yet", () => {
    for (const reason of ["unpriced", "unknown_usage"] as const) {
      for (const result of [budgetWait(reason), budgetWait(reason, window)]) {
        expect(result).toEqual({ wait: reason });
        expect(Object.hasOwn(result, "retryAt")).toBe(false);
      }
    }
  });

  it("names each condition with its own explicit wait reason", () => {
    const waits = reasons.map((reason) => budgetWait(reason).wait);

    expect(waits).toEqual(["exhausted", "unpriced", "unknown_usage"]);
    expect(new Set(waits).size).toBe(reasons.length);
  });

  it("decides from the inputs of each call and keeps no earlier window", () => {
    const later = "2026-03-01T00:00:00Z";

    expect(budgetWait("exhausted", window).retryAt).toBe(window);
    expect(Object.hasOwn(budgetWait("exhausted"), "retryAt")).toBe(false);
    expect(budgetWait("exhausted", later).retryAt).toBe(later);
    expect(budgetWait("exhausted", window)).toEqual(budgetWait("exhausted", window));
  });

  it("refuses a reason it cannot name and a window that is not a UTC instant that exists", () => {
    const badReasons: unknown[] = ["limited", "", undefined, null, 1, ["exhausted"]];
    for (const reason of badReasons) {
      expect(() => budgetWait(reason as BudgetWaitReason), JSON.stringify(reason)).toThrow(
        TypeError,
      );
    }

    const badWindows: unknown[] = [
      "",
      "soon",
      "2026-02-01T00:00:00",
      "2026-02-01T00:00:00+08:00",
      "2026-02-30T00:00:00Z",
      "2026-02-01",
      1769904000000,
      null,
    ];
    for (const next of badWindows) {
      expect(() => budgetWait("exhausted", next as string), JSON.stringify(next)).toThrow(
        TypeError,
      );
      expect(() => budgetWait("unpriced", next as string), JSON.stringify(next)).toThrow(TypeError);
    }
  });

  it("schedules nothing and returns plain frozen data", () => {
    vi.useFakeTimers();
    try {
      const result = budgetWait("exhausted", window);

      expect(vi.getTimerCount()).toBe(0);
      expect(Object.isFrozen(result)).toBe(true);
      expect(Object.getPrototypeOf(result)).toBe(Object.prototype);
      expect(JSON.parse(JSON.stringify(result))).toEqual(result);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("the D11 observer budget wait boundary", () => {
  function scenario() {
    const request = {
      callId: "call-1",
      modelRef: "model-1",
      limitMicros: 0n,
      heldMicros: 1n,
      changedEvents: 1,
      idleHours: 0,
    };
    const committedReservation = {
      callId: request.callId,
      goalId: "goal-1",
      priceVersion: "price-1",
      modelRef: request.modelRef,
      payer: "customer" as const,
      payerRef: "account-1",
      upperMicros: 1n,
      committed: true,
    };
    const inner = vi.fn(() => "sent");
    const consume = vi.fn(async () => true);
    const record = vi.fn();
    const observer = budgetedCallObserver(
      { beforeCall: inner, afterCall: () => {} },
      {
        payers: ["customer"],
        gate: async () => ({ request, committedReservation }),
        consume,
        record,
      },
    );
    const intents = new Map<string, string>();
    const authorizedWindow = vi.fn<() => Promise<{ key: string; retryAt: string } | null>>(
      async () => ({ key: "goal-1:window-2", retryAt: window }),
    );
    const register = vi.fn(async ({ key, retryAt }: { key: string; retryAt: string }) => {
      intents.set(key, retryAt);
    });
    const call = {
      callId: request.callId,
      provider: "test",
      modelId: request.modelRef,
      inputTokensEstimate: 1,
      maxOutputTokens: 1,
    };
    const boundary = withBudgetWait(observer, { authorizedWindow, register });
    return {
      invoke: () => boundary.beforeCall(call),
      request,
      committedReservation,
      intents,
      authorizedWindow,
      register,
      consume,
      record,
      inner,
    };
  }

  it("hands one keyed intent to an idempotent registrar on repeated exhausted decisions", async () => {
    const f = scenario();
    for (let attempt = 0; attempt < 2; attempt += 1) {
      await expect(f.invoke()).rejects.toMatchObject({
        budgetWait: { wait: "exhausted", retryAt: window },
      });
    }
    expect([...f.intents]).toEqual([["goal-1:window-2", window]]);
    expect(f.consume).not.toHaveBeenCalled();
    expect(f.record).not.toHaveBeenCalled();
    expect(f.inner).not.toHaveBeenCalled();
  });

  it("keeps D11's uncommitted reservation refusal and does not read a future window", async () => {
    const f = scenario();
    f.committedReservation.committed = false;

    await expect(f.invoke()).rejects.toMatchObject({ reason: "uncommitted_reservation" });
    expect(f.authorizedWindow).not.toHaveBeenCalled();
    expect(f.register).not.toHaveBeenCalled();
    expect(f.inner).not.toHaveBeenCalled();
  });

  it("does not register without authorization and recomputes after the ledger changes", async () => {
    const f = scenario();
    f.authorizedWindow.mockResolvedValue(null);
    f.request.limitMicros = 2n;
    f.request.heldMicros = 3n;
    await expect(f.invoke()).rejects.toMatchObject({ budgetWait: { wait: "exhausted" } });
    expect(f.register).not.toHaveBeenCalled();
    expect(f.inner).not.toHaveBeenCalled();
    f.request.heldMicros = 1n;
    f.request.limitMicros = 0n;
    await expect(f.invoke()).rejects.toMatchObject({ budgetWait: { wait: "exhausted" } });
    expect(f.inner).not.toHaveBeenCalled();
    f.request.limitMicros = 1n;
    await expect(f.invoke()).resolves.toBe("sent");
    expect(f.inner).toHaveBeenCalledTimes(1);
    expect(f.register).not.toHaveBeenCalled();
  });
});
