import type { AgentRunModel, ModelCallObserver } from "@rakazo/adapter-kit";

type GoalModelPayer = "customer" | "operator";

export interface ModelCallBudgetRequest {
  callId: string;
  modelRef: string;
  limitMicros: bigint;
  /** Total held in the window, including this call's upper bound. */
  heldMicros: bigint;
  changedEvents: number;
  idleHours: number;
}

export interface CommittedModelReservation {
  callId: string;
  goalId: string;
  priceVersion: string;
  modelRef: string;
  payer: GoalModelPayer;
  /** The concrete payer the server froze on the reservation; `payer` is only its class. */
  payerRef: string;
  upperMicros: bigint;
  committed: boolean;
}

type ModelCallRefusalReason =
  | "invalid_request"
  | "no_change"
  | "uncommitted_reservation"
  | "reservation_mismatch"
  | "model_switch"
  | "budget_wait"
  | "payer_out_of_scope"
  | "permit_spent";

interface ModelCallPermit {
  readonly kind: "permit";
  readonly callId: string;
  readonly goalId: string;
  readonly priceVersion: string;
  readonly modelRef: string;
  readonly payer: GoalModelPayer;
  readonly payerRef: string;
  readonly upperMicros: bigint;
}

export type ReservationBinding = {
  callId: string;
  goalId: string;
  /** The frozen payer of the reservation, as D09 compares it. */
  payerRef: string;
  priceVersion: string;
  upperMicros: bigint;
};

export function reservationBindingOf(permit: ModelCallPermit): ReservationBinding {
  const { callId, goalId, payerRef, priceVersion, upperMicros } = permit;
  return { callId, goalId, payerRef, priceVersion, upperMicros };
}

export interface ModelCallWait {
  readonly kind: "wait";
  readonly reason: Exclude<ModelCallRefusalReason, "permit_spent">;
}

type ModelCallDecision = ModelCallPermit | ModelCallWait;

function nonemptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function nonnegativeBigint(value: unknown): value is bigint {
  return typeof value === "bigint" && value >= 0n;
}

export function beforeModelCall(
  request: ModelCallBudgetRequest,
  committedReservation: CommittedModelReservation | null | undefined,
): ModelCallDecision {
  if (
    !request ||
    !nonemptyString(request.callId) ||
    !nonemptyString(request.modelRef) ||
    !nonnegativeBigint(request.limitMicros) ||
    !nonnegativeBigint(request.heldMicros) ||
    !Number.isInteger(request.changedEvents) ||
    request.changedEvents < 0 ||
    !Number.isFinite(request.idleHours) ||
    request.idleHours < 0
  ) {
    return { kind: "wait", reason: "invalid_request" };
  }
  if (request.changedEvents === 0) return { kind: "wait", reason: "no_change" };
  if (
    committedReservation?.committed !== true ||
    !nonemptyString(committedReservation.callId) ||
    !nonemptyString(committedReservation.goalId) ||
    !nonemptyString(committedReservation.priceVersion) ||
    !nonemptyString(committedReservation.modelRef) ||
    (committedReservation.payer !== "customer" && committedReservation.payer !== "operator") ||
    !nonemptyString(committedReservation.payerRef) ||
    !nonnegativeBigint(committedReservation.upperMicros)
  ) {
    return { kind: "wait", reason: "uncommitted_reservation" };
  }
  if (committedReservation.callId !== request.callId) {
    return { kind: "wait", reason: "reservation_mismatch" };
  }
  if (committedReservation.modelRef !== request.modelRef) {
    return { kind: "wait", reason: "model_switch" };
  }
  if (
    request.heldMicros > request.limitMicros ||
    committedReservation.upperMicros > request.limitMicros
  ) {
    return { kind: "wait", reason: "budget_wait" };
  }
  return Object.freeze({
    kind: "permit",
    callId: request.callId,
    goalId: committedReservation.goalId,
    priceVersion: committedReservation.priceVersion,
    modelRef: request.modelRef,
    payer: committedReservation.payer,
    payerRef: committedReservation.payerRef,
    upperMicros: committedReservation.upperMicros,
  });
}

export interface RecordedModelCall {
  callId: string;
  goalId: string;
  priceVersion: string;
  modelRef: string;
  payer: GoalModelPayer;
  payerRef: string;
  upperMicros: bigint;
}

interface PermittedModelAttempt {
  consume: (permit: ModelCallPermit) => Promise<boolean>;
  record: (entry: RecordedModelCall) => void | Promise<void>;
  send: () => void | Promise<void>;
}

export class ModelBudgetWaitError extends Error {
  readonly reason: ModelCallRefusalReason;
  readonly retryable = true;

  constructor(reason: ModelCallRefusalReason) {
    super(`Model call is waiting: ${reason}`);
    this.name = "ModelBudgetWaitError";
    this.reason = reason;
  }
}

export async function sendPermittedModelCall(
  decision: ModelCallDecision | undefined,
  attempt: PermittedModelAttempt,
): Promise<{ sent: true } | { sent: false; reason: ModelCallRefusalReason }> {
  if (!decision) return { sent: false, reason: "invalid_request" };
  if (decision.kind === "wait") return { sent: false, reason: decision.reason };
  if (!(await attempt.consume(decision))) return { sent: false, reason: "permit_spent" };

  const { callId, goalId, priceVersion, modelRef, payer, payerRef, upperMicros } = decision;
  await attempt.record({ callId, goalId, priceVersion, modelRef, payer, payerRef, upperMicros });
  await attempt.send();
  return { sent: true };
}

export interface GoalModelCallBudget {
  payers: readonly GoalModelPayer[];
  gate(call: { callId?: string; runId?: string; provider: string; modelId: string }): Promise<{
    request: ModelCallBudgetRequest;
    committedReservation: CommittedModelReservation | null;
  } | null>;
  consume: PermittedModelAttempt["consume"];
  record: (entry: RecordedModelCall) => void | Promise<void>;
}

export function budgetedCallObserver(
  inner: ModelCallObserver | undefined,
  budget: GoalModelCallBudget,
): ModelCallObserver {
  return {
    async beforeCall(call) {
      const { callId, runId, provider, modelId } = call;
      const gated = await budget.gate({ callId, runId, provider, modelId });
      if (gated === null) {
        return inner
          ? await inner.beforeCall(call)
          : (callId ?? `${runId ?? "run"}:${provider}/${modelId}`);
      }
      if (!nonemptyString(callId)) throw new ModelBudgetWaitError("invalid_request");

      const { request, committedReservation } = gated;
      const decision = beforeModelCall(request, committedReservation);
      if (decision.kind === "wait") throw new ModelBudgetWaitError(decision.reason);
      if (decision.callId !== callId) throw new ModelBudgetWaitError("reservation_mismatch");
      if (decision.modelRef !== modelId) throw new ModelBudgetWaitError("model_switch");
      if (!budget.payers.includes(decision.payer)) {
        throw new ModelBudgetWaitError("payer_out_of_scope");
      }

      let reservationId = callId;
      const result = await sendPermittedModelCall(decision, {
        consume: (permit) => budget.consume(permit),
        record: (entry) => budget.record(entry),
        send: async () => {
          if (inner) reservationId = await inner.beforeCall(call);
        },
      });
      if (!result.sent) throw new ModelBudgetWaitError(result.reason);
      return reservationId;
    },
    afterCall(reservationId, usage) {
      return inner ? inner.afterCall(reservationId, usage) : (usage ?? undefined);
    },
    onRequestId(reservationId, providerRequestId) {
      return inner?.onRequestId?.(reservationId, providerRequestId);
    },
  };
}

export function budgetedRunModel(model: AgentRunModel, budget: GoalModelCallBudget): AgentRunModel {
  return { ...model, callObserver: budgetedCallObserver(model.callObserver, budget) };
}
