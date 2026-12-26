import { describe, expect, it, vi } from "vitest";
import type {
  CommittedModelReservation,
  GoalModelCallBudget,
  ModelCallBudgetRequest,
  ModelCallWait,
  RecordedModelCall,
} from "./model-budget.js";
import {
  beforeModelCall,
  budgetedCallObserver,
  ModelBudgetWaitError,
  reservationBindingOf,
  sendPermittedModelCall,
} from "./model-budget.js";

const request = {
  callId: "call1",
  modelRef: "m1",
  limitMicros: 9n,
  heldMicros: 9n,
  changedEvents: 1,
  idleHours: 168,
} satisfies ModelCallBudgetRequest;

const reservation = {
  callId: "call1",
  goalId: "goal1",
  priceVersion: "price1",
  modelRef: "m1",
  payer: "customer",
  payerRef: "payer-one",
  upperMicros: 9n,
  committed: true,
} satisfies CommittedModelReservation;

const call = {
  callId: "call1",
  provider: "test-provider",
  modelId: "m1",
  inputTokensEstimate: 10,
  maxOutputTokens: 5,
};

function modelAttempt() {
  return {
    consume: vi
      .fn<GoalModelCallBudget["consume"]>()
      .mockResolvedValueOnce(true)
      .mockResolvedValue(false),
    record: vi.fn((_entry: RecordedModelCall) => {}),
    send: vi.fn(async () => {}),
  };
}

async function expectWait(
  budgetRequest: ModelCallBudgetRequest,
  committedReservation: CommittedModelReservation | null | undefined,
  reason: ModelCallWait["reason"],
) {
  const attempt = modelAttempt();
  const decision = beforeModelCall(budgetRequest, committedReservation);
  expect(decision).toEqual({ kind: "wait", reason });
  await expect(sendPermittedModelCall(decision, attempt)).resolves.toEqual({ sent: false, reason });
  expect(attempt.record).not.toHaveBeenCalled();
  expect(attempt.send).not.toHaveBeenCalled();
}

describe("model call budget", () => {
  it.each([
    { limitMicros: 9n, heldMicros: 9n, upperMicros: 9n, payer: "customer" },
    { limitMicros: 10n, heldMicros: 4n, upperMicros: 4n, payer: "customer" },
    {
      limitMicros: 9n,
      heldMicros: 9n,
      upperMicros: 9n,
      payer: "operator",
      payerRef: "operator-account",
    },
  ] as const)(
    "records and sends one change with a $payer reservation ($heldMicros/$limitMicros)",
    async ({ limitMicros, heldMicros, upperMicros, payer, payerRef = "payer-one" }) => {
      const entry = {
        callId: "call1",
        goalId: reservation.goalId,
        priceVersion: reservation.priceVersion,
        modelRef: "m1",
        payer,
        payerRef,
        upperMicros,
      };
      const decision = beforeModelCall(
        { ...request, limitMicros, heldMicros },
        { ...reservation, payer, payerRef, upperMicros },
      );
      expect(decision).toEqual({ kind: "permit", ...entry });
      expect(Object.isFrozen(decision)).toBe(true);
      if (decision.kind !== "permit") throw new Error("Expected model call permit");
      expect(reservationBindingOf(decision)).toEqual({
        callId: entry.callId,
        goalId: entry.goalId,
        payerRef: entry.payerRef,
        priceVersion: entry.priceVersion,
        upperMicros,
      });

      const attempt = modelAttempt();
      attempt.record.mockImplementationOnce(() => {
        expect(attempt.consume.mock.calls).toEqual([[decision]]);
      });
      attempt.send.mockImplementationOnce(async () => {
        expect(attempt.record.mock.calls).toEqual([[entry]]);
      });
      await expect(sendPermittedModelCall(decision, attempt)).resolves.toEqual({ sent: true });
      expect(attempt.record.mock.calls).toEqual([[entry]]);
      expect(attempt.send).toHaveBeenCalledTimes(1);
    },
  );

  it("does not send after seven idle days with no changes", async () => {
    await expectWait({ ...request, changedEvents: 0 }, reservation, "no_change");
  });

  it("does not switch the model or payer on a wait", async () => {
    const switchedRequest = { ...request, modelRef: "m2" };
    const operatorReservation = { ...reservation, payer: "operator" } as const;
    const originalRequest = { ...switchedRequest };
    const originalReservation = { ...operatorReservation };
    await expectWait(switchedRequest, operatorReservation, "model_switch");
    expect(switchedRequest).toEqual(originalRequest);
    expect(operatorReservation).toEqual(originalReservation);
  });

  it.each([
    { heldMicros: 10n, upperMicros: 9n },
    { heldMicros: 9n, upperMicros: 10n },
  ])(
    "waits when held $heldMicros or upper $upperMicros exceeds the limit",
    async ({ heldMicros, upperMicros }) => {
      await expectWait({ ...request, heldMicros }, { ...reservation, upperMicros }, "budget_wait");
    },
  );

  it.each([
    { label: "uncommitted", value: { ...reservation, committed: false } },
    { label: "null", value: null },
    { label: "undefined", value: undefined },
  ])("waits when the reservation is $label", async ({ value }) => {
    await expectWait(request, value, "uncommitted_reservation");
  });

  it.each([
    { goalId: undefined },
    { goalId: "" },
    { priceVersion: undefined },
    { priceVersion: "" },
    { payerRef: undefined },
    { payerRef: "" },
  ])("rejects invalid reservation binding fields %o", async (fields) => {
    await expectWait(
      request,
      { ...reservation, ...fields } as CommittedModelReservation,
      "uncommitted_reservation",
    );
  });

  it("waits when the reservation belongs to another call", async () => {
    await expectWait(request, { ...reservation, callId: "call2" }, "reservation_mismatch");
  });

  it.each([
    { limitMicros: -1n },
    { heldMicros: -1n },
    { limitMicros: 9 as unknown as bigint },
    { heldMicros: "9" as unknown as bigint },
    { changedEvents: 0.5 },
    { changedEvents: -1 },
    { idleHours: -1 },
    { idleHours: Infinity },
    { callId: "" },
    { modelRef: "" },
  ])("rejects malformed request fields %o", async (fields) => {
    await expectWait({ ...request, ...fields }, reservation, "invalid_request");
  });

  it("consumes the permit even when sending fails with a retryable error", async () => {
    const attempt = modelAttempt();
    const error = Object.assign(new Error("overloaded"), { retryable: true });
    attempt.send.mockRejectedValueOnce(error);
    const decision = beforeModelCall(request, reservation);

    await expect(sendPermittedModelCall(decision, attempt)).rejects.toBe(error);
    await expect(sendPermittedModelCall(decision, attempt)).resolves.toEqual({
      sent: false,
      reason: "permit_spent",
    });
    expect(attempt.record).toHaveBeenCalledTimes(1);
    expect(attempt.send).toHaveBeenCalledTimes(1);
  });
});

describe("budgeted model call observer", () => {
  it.each([
    {
      retryCall: { ...call, modelId: "m2" },
      retryGate: { request: { ...request, modelRef: "m2" }, committedReservation: reservation },
      reason: "model_switch",
    },
    {
      retryCall: { ...call, callId: "call2" },
      retryGate: {
        request: { ...request, callId: "call2" },
        committedReservation: { ...reservation, callId: "call2", committed: false },
      },
      reason: "uncommitted_reservation",
    },
  ])(
    "checks the gate again after a failed send and refuses $reason",
    async ({ retryCall, retryGate, reason }) => {
      const error = Object.assign(new Error("overloaded"), { retryable: true });
      const beforeCall = vi.fn(async () => {
        throw error;
      });
      const { consume, record } = modelAttempt();
      const gate = vi
        .fn<GoalModelCallBudget["gate"]>()
        .mockResolvedValueOnce({ request, committedReservation: reservation })
        .mockResolvedValueOnce(retryGate);
      const observer = budgetedCallObserver(
        { beforeCall, afterCall: () => {} },
        { gate, consume, record, payers: ["customer"] },
      );

      await expect(observer.beforeCall(call)).rejects.toBe(error);
      const retry = Promise.resolve().then(() => observer.beforeCall(retryCall));
      await expect(retry).rejects.toBeInstanceOf(ModelBudgetWaitError);
      await expect(retry).rejects.toMatchObject({ reason, retryable: true });
      expect(gate).toHaveBeenCalledTimes(2);
      expect(gate).toHaveBeenNthCalledWith(2, {
        callId: retryCall.callId,
        runId: undefined,
        provider: retryCall.provider,
        modelId: retryCall.modelId,
      });
      expect(record).toHaveBeenCalledTimes(1);
      expect(beforeCall).toHaveBeenCalledTimes(1);
    },
  );

  it("refuses a changed actual model even if the gate repeats the original reservation", async () => {
    const { consume, record } = modelAttempt();
    const beforeCall = vi.fn(() => "inner-reservation");
    const observer = budgetedCallObserver(
      { beforeCall, afterCall: () => {} },
      {
        gate: async () => ({ request, committedReservation: reservation }),
        consume,
        record,
        payers: ["customer"],
      },
    );

    await expect(observer.beforeCall({ ...call, modelId: "m2" })).rejects.toMatchObject({
      reason: "model_switch",
    });
    expect(consume).not.toHaveBeenCalled();
    expect(record).not.toHaveBeenCalled();
    expect(beforeCall).not.toHaveBeenCalled();
  });

  it("rejects a second use of the same reservation key", async () => {
    const beforeCall = vi.fn(async () => "inner-reservation");
    const { consume, record } = modelAttempt();
    const gate = vi.fn(async () => ({ request, committedReservation: { ...reservation } }));
    const observer = budgetedCallObserver(
      { beforeCall, afterCall: () => {} },
      { gate, consume, record, payers: ["customer"] },
    );

    await expect(observer.beforeCall(call)).resolves.toBe("inner-reservation");
    const retry = Promise.resolve().then(() => observer.beforeCall(call));
    await expect(retry).rejects.toBeInstanceOf(ModelBudgetWaitError);
    await expect(retry).rejects.toMatchObject({ reason: "permit_spent", retryable: true });
    expect(gate).toHaveBeenCalledTimes(2);
    expect(record).toHaveBeenCalledTimes(1);
    expect(beforeCall).toHaveBeenCalledTimes(1);
  });

  it("rejects a missing runtime call ID even when the gate supplies a reservation", async () => {
    const { callId: _, ...withoutId } = call;
    const { consume, record } = modelAttempt();
    const gate = vi.fn(async () => ({ request, committedReservation: reservation }));
    const beforeCall = vi.fn(async () => "sent");
    const observer = budgetedCallObserver(
      { beforeCall, afterCall: () => {} },
      { gate, consume, record, payers: ["customer"] },
    );

    await expect(observer.beforeCall(withoutId)).rejects.toMatchObject({
      reason: "invalid_request",
    });
    expect(gate).toHaveBeenCalledWith({
      callId: undefined,
      runId: undefined,
      provider: call.provider,
      modelId: call.modelId,
    });
    expect(consume).not.toHaveBeenCalled();
    expect(record).not.toHaveBeenCalled();
    expect(beforeCall).not.toHaveBeenCalled();
  });

  it("rejects a gate request for a different runtime call ID", async () => {
    const { consume, record } = modelAttempt();
    const gate = vi.fn(async () => ({ request, committedReservation: reservation }));
    const observer = budgetedCallObserver(undefined, {
      gate,
      consume,
      record,
      payers: ["customer"],
    });

    await expect(observer.beforeCall({ ...call, callId: "other-call" })).rejects.toMatchObject({
      reason: "reservation_mismatch",
    });
    expect(consume).not.toHaveBeenCalled();
    expect(record).not.toHaveBeenCalled();
  });

  it("rejects a reservation outside the allowed payers", async () => {
    const { consume, record } = modelAttempt();
    const gate = vi.fn(async () => ({ request, committedReservation: reservation }));
    const beforeCall = vi.fn(async () => "sent");
    const observer = budgetedCallObserver(
      { beforeCall, afterCall: () => {} },
      { gate, consume, record, payers: ["operator"] },
    );

    await expect(observer.beforeCall(call)).rejects.toMatchObject({ reason: "payer_out_of_scope" });
    expect(consume).not.toHaveBeenCalled();
    expect(record).not.toHaveBeenCalled();
    expect(beforeCall).not.toHaveBeenCalled();
  });

  it("does not record or send when durable consumption refuses the permit", async () => {
    const attempt = modelAttempt();
    attempt.consume.mockReset().mockResolvedValue(false);
    const decision = beforeModelCall(request, reservation);

    await expect(sendPermittedModelCall(decision, attempt)).resolves.toEqual({
      sent: false,
      reason: "permit_spent",
    });
    expect(attempt.consume).toHaveBeenCalledExactlyOnceWith(decision);
    expect(attempt.record).not.toHaveBeenCalled();
    expect(attempt.send).not.toHaveBeenCalled();
  });

  it("propagates a consume error without recording or sending", async () => {
    const error = new Error("Space paused");
    const { consume, record } = modelAttempt();
    consume.mockReset().mockRejectedValueOnce(error);
    const gate = vi.fn(async () => ({ request, committedReservation: reservation }));
    const beforeCall = vi.fn(async () => "sent");
    const observer = budgetedCallObserver(
      { beforeCall, afterCall: () => {} },
      { gate, consume, record, payers: ["customer"] },
    );

    await expect(observer.beforeCall(call)).rejects.toBe(error);
    expect(consume).toHaveBeenCalledTimes(1);
    expect(record).not.toHaveBeenCalled();
    expect(beforeCall).not.toHaveBeenCalled();
  });

  it("allows one send when two independently built observers compete for the same key", async () => {
    const { consume, record } = modelAttempt();
    const gate = vi.fn(async () => ({ request, committedReservation: { ...reservation } }));
    const beforeCall = vi.fn(async () => "sent");
    const inner = { beforeCall, afterCall: () => {} };
    const budget = { gate, consume, record, payers: ["customer"] } satisfies GoalModelCallBudget;

    const results = await Promise.allSettled([
      budgetedCallObserver(inner, budget).beforeCall(call),
      budgetedCallObserver(inner, budget).beforeCall(call),
    ]);
    expect(results).toEqual([
      { status: "fulfilled", value: "sent" },
      { status: "rejected", reason: expect.objectContaining({ reason: "permit_spent" }) },
    ]);
    expect(consume).toHaveBeenCalledTimes(2);
    expect(record).toHaveBeenCalledTimes(1);
    expect(beforeCall).toHaveBeenCalledTimes(1);
  });

  it("passes an unbudgeted call to the inner observer without recording", async () => {
    const beforeCall = vi.fn(async () => "inner-reservation");
    const { consume, record } = modelAttempt();
    const gate = vi.fn(async () => null);
    const observer = budgetedCallObserver(
      { beforeCall, afterCall: () => {} },
      { gate, consume, record, payers: ["customer"] },
    );

    const { callId: _, ...withoutId } = call;
    await expect(observer.beforeCall(withoutId)).resolves.toBe("inner-reservation");
    expect(gate).toHaveBeenCalledTimes(1);
    expect(beforeCall.mock.calls).toEqual([[withoutId]]);
    expect(record).not.toHaveBeenCalled();
  });
});
