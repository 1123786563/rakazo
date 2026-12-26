import type { AgentRuntimeEvent, UsageOperationKind } from "@rakazo/adapter-kit";
import { ClientError } from "@rakazo/core";
import { createRowId } from "../database/row-id.js";
import { withTransactionRetry } from "../database/transaction-retry.js";
import type { PrismaClient } from "../generated/prisma/client.js";
import { Prisma } from "../generated/prisma/client.js";
import type { Settled } from "../goals/settle.js";
import { InvalidSettlementError, settleIn, withLockedReservation } from "../goals/settle.js";
import {
  hasFinalModelCost,
  RECONCILED_ESTIMATE_COST_SOURCE,
  settleModelCreditsTx,
} from "./model-credits.js";

// Settling a call waits for the organization's wallet lock, which its other calls hold in turn.
// Prisma's 5s default counts that wait, and expiring fails a run whose reply already finished.
const USAGE_TRANSACTION_OPTIONS = { timeout: 20_000 };

type UsageEvent = Extract<AgentRuntimeEvent, { type: "usage" }>;
export interface UsageAttribution {
  fundingSource?: "customer" | "operator";
  spaceId: string;
  userId: string;
  botId?: string;
  runId?: string;
  parentRunId?: string;
  operationId?: string;
  operationKind?: UsageOperationKind;
}

/** Usage is financial history, independent from message clearing or bot deletion. */
export async function recordUsage(
  prisma: Pick<PrismaClient, "$transaction">,
  event: UsageEvent,
  attribution: UsageAttribution,
  reconcile = false,
) {
  const observation = {
    providerRequestId: event.providerRequestId ?? null,
    inputTokens: event.inputTokens,
    outputTokens: event.outputTokens,
    cacheReadTokens: event.cacheReadTokens ?? null,
    cacheWriteTokens: event.cacheWriteTokens ?? null,
    cacheWrite1hTokens: event.cacheWrite1hTokens ?? null,
    reasoningTokens: event.reasoningTokens ?? null,
    totalTokens: event.totalTokens ?? null,
    costUsd: event.costUsd ?? null,
    costSource: event.costSource ?? null,
    pricingVersion: event.pricingVersion ?? null,
    pricingSnapshot: event.pricingSnapshot
      ? JSON.parse(JSON.stringify(event.pricingSnapshot))
      : undefined,
    usageSource: event.usageSource ?? null,
    ...(event.billing ? { billing: event.billing } : {}),
  };
  const data = {
    fundingSource: attribution.fundingSource ?? "customer",
    provider: event.provider,
    model: event.model,
    spaceId: attribution.spaceId,
    userId: attribution.userId,
    botId: attribution.botId,
    runId: attribution.runId,
    operationId: attribution.operationId,
    parentRunId: attribution.parentRunId ?? attribution.runId,
    ...observation,
    callId: event.callId ?? null,
    operationKind: attribution.operationKind ?? event.operationKind ?? "answer",
    agentId: event.agentId ?? null,
  };
  return withTransactionRetry(() =>
    prisma.$transaction(async (tx) => {
      await tx.usageRecord.createMany({ data: [data], skipDuplicates: true });
      if (attribution.fundingSource === "operator") {
        if (reconcile && event.callId)
          await tx.usageRecord.updateMany({
            where: {
              callId: event.callId,
              fundingSource: "operator",
              userId: attribution.userId,
              spaceId: attribution.spaceId,
            },
            data: observation,
          });
        return;
      }
      const entry = event.callId
        ? await tx.modelCreditEntry.findUnique({ where: { callId: event.callId } })
        : null;
      if (!entry) return;
      if (
        entry.userId !== attribution.userId ||
        entry.spaceId !== attribution.spaceId ||
        entry.provider !== event.provider ||
        entry.model !== event.model
      )
        throw new Error("Usage attribution does not match its credit reservation");
      let usage = await tx.usageRecord.findUniqueOrThrow({ where: { callId: event.callId! } });
      // A call that outlived the reconciler's patience replaces its fallback with real usage.
      const correctsEstimate =
        !reconcile &&
        usage.costSource === RECONCILED_ESTIMATE_COST_SOURCE &&
        event.costUsd != null &&
        event.costSource !== RECONCILED_ESTIMATE_COST_SOURCE;
      // Real usage recorded before the reconciler's fallback beats it: a final cost stands, and a
      // measured estimate is finalized as recorded rather than replaced.
      const keepsRecordedCost =
        reconcile &&
        event.costSource === RECONCILED_ESTIMATE_COST_SOURCE &&
        usage.costUsd != null &&
        usage.costSource !== RECONCILED_ESTIMATE_COST_SOURCE;
      if (
        (keepsRecordedCost && hasFinalModelCost(usage)) ||
        (!entry.pending &&
          entry.reconciliationState === "complete" &&
          !reconcile &&
          !correctsEstimate)
      )
        return;
      if (keepsRecordedCost) {
        usage = await tx.usageRecord.update({
          where: { id: usage.id },
          data: { costSource: RECONCILED_ESTIMATE_COST_SOURCE },
        });
      } else if (reconcile || correctsEstimate) {
        usage = await tx.usageRecord.update({
          where: { id: usage.id },
          data: observation,
        });
      }
      await settleModelCreditsTx(tx, entry.id, usage.costUsd, reconcile || correctsEstimate);
      const complete = correctsEstimate || hasFinalModelCost(usage);
      await tx.modelCreditEntry.update({
        where: { id: entry.id },
        data: {
          reconciliationState: complete ? "complete" : "pending",
          ...(usage.providerRequestId ? { providerRequestId: usage.providerRequestId } : {}),
          ...(complete ? { nextReconcileAt: null } : {}),
        },
      });
    }, USAGE_TRANSACTION_OPTIONS),
  );
}

export type RecordedUsage = "inserted" | "filled" | "duplicate";

export interface MeasuredUsageAttribution {
  readonly goalId: string;
  readonly payerRef: string;
  readonly priceVersion: string;
  readonly upperMicros: bigint;
  readonly spaceId: string;
  readonly userId: string;
  readonly runId?: string;
  readonly provider: string;
  readonly model: string;
  readonly fundingSource: "customer" | "operator";
}

export const MEASURED_COST_SOURCE = "goal-measured";

export class InvalidUsageError extends ClientError {
  constructor() {
    super("BAD_REQUEST", "The measured usage is invalid.", "invalid_usage");
    this.name = "InvalidUsageError";
  }
}

export class UsageAttributionMismatchError extends ClientError {
  constructor() {
    super("CONFLICT", "Measured usage attribution does not match.", "attribution_mismatch");
    this.name = "UsageAttributionMismatchError";
  }
}

export class UsageConflictError extends ClientError {
  constructor() {
    super("CONFLICT", "This call already has a different usage cost.", "idempotency_conflict");
    this.name = "UsageConflictError";
  }
}

const TOKEN = /^[^\s\p{Cc}\p{Cs}]{1,256}$/u;

type LockedUsage = Pick<
  MeasuredUsageAttribution,
  "spaceId" | "userId" | "provider" | "model" | "fundingSource"
> & {
  id: string;
  runId: string | null;
  costSource: string | null;
  currency: string;
  pricingVersion: string | null;
};

export async function recordUsageIn(
  tx: Prisma.TransactionClient,
  callId: string,
  attribution: MeasuredUsageAttribution,
  actualMicros?: bigint,
): Promise<RecordedUsage> {
  if (typeof attribution !== "object" || attribution === null) throw new InvalidUsageError();
  const {
    goalId,
    payerRef,
    priceVersion,
    upperMicros,
    spaceId,
    userId,
    runId,
    provider,
    model,
    fundingSource,
  } = attribution;
  if (
    ![
      callId,
      goalId,
      payerRef,
      priceVersion,
      spaceId,
      userId,
      provider,
      model,
      fundingSource,
    ].every((value) => typeof value === "string" && TOKEN.test(value)) ||
    (fundingSource !== "customer" && fundingSource !== "operator") ||
    typeof upperMicros !== "bigint" ||
    (runId !== undefined && (typeof runId !== "string" || !TOKEN.test(runId))) ||
    (actualMicros !== undefined &&
      (typeof actualMicros !== "bigint" ||
        actualMicros < 0n ||
        actualMicros > 9_223_372_036_854_775_807n))
  ) {
    throw new InvalidUsageError();
  }

  type LockedWork = Parameters<typeof withLockedReservation<unknown>>[2];
  const checkBinding = async (reservation: Parameters<LockedWork>[0]) => {
    if (
      reservation.goalId !== goalId ||
      reservation.payerRef !== payerRef ||
      reservation.priceVersion !== priceVersion ||
      reservation.upperMicros !== upperMicros ||
      reservation.spaceId !== spaceId ||
      reservation.ownerId !== userId
    ) {
      throw new UsageAttributionMismatchError();
    }
    const credit = await tx.modelCreditEntry.findUnique({
      where: { callId },
      select: { organizationId: true, spaceId: true, userId: true, provider: true, model: true },
    });
    if (
      credit &&
      (credit.organizationId !== reservation.organizationId ||
        credit.spaceId !== spaceId ||
        credit.userId !== userId ||
        credit.provider !== provider ||
        credit.model !== model)
    ) {
      throw new UsageAttributionMismatchError();
    }
  };

  if (actualMicros !== undefined) {
    const state = await withLockedReservation(tx, callId, async (reservation) => {
      await checkBinding(reservation);
      if (
        reservation.state === "held" ||
        reservation.state === "released" ||
        (reservation.state === "settled" && reservation.actualMicros !== actualMicros)
      ) {
        throw new UsageConflictError();
      }
      return reservation.state;
    });
    if (state === "unknown") {
      const result = await settleIn(tx, callId, { actualMicros });
      if (result.code !== "settled") throw new InvalidSettlementError();
    }
  }

  return withLockedReservation<RecordedUsage>(
    tx,
    callId,
    async (reservation, window) => {
      await checkBinding(reservation);
      if (reservation.state === "released") throw new UsageConflictError();

      const currency = window.currency.toLowerCase();
      const costSource = actualMicros === undefined ? null : MEASURED_COST_SOURCE;
      const usd =
        actualMicros !== undefined && currency === "usd" ? Number(actualMicros) / 1e6 : null;
      const lockUsage = () => tx.$queryRaw<LockedUsage[]>`
      SELECT "id", "spaceId", "userId", "runId", "provider", "model", "fundingSource", "costSource", "currency", "pricingVersion"
      FROM "usage_records" WHERE "callId" = ${callId} FOR UPDATE
    `;
      let [usage] = await lockUsage();
      if (!usage) {
        const inserted = await tx.$executeRaw`
        INSERT INTO "usage_records"
          ("id", "callId", "spaceId", "userId", "runId", "provider", "model", "fundingSource",
            "costUsd", "costSource", "pricingVersion", "currency", "operationKind")
        VALUES
          (${createRowId()}, ${callId}, ${spaceId}, ${userId}, ${runId ?? null}, ${provider}, ${model}, ${fundingSource},
            ${usd}, ${costSource}, ${reservation.priceVersion}, ${currency}, 'answer')
        ON CONFLICT ("callId") DO NOTHING
      `;
        if (inserted === 1) return "inserted";
        [usage] = await lockUsage();
        if (!usage) throw new UsageConflictError();
      }

      if (
        usage.spaceId !== spaceId ||
        usage.userId !== userId ||
        (runId !== undefined && usage.runId !== null && usage.runId !== runId) ||
        usage.provider !== provider ||
        usage.model !== model ||
        usage.fundingSource !== fundingSource ||
        (usage.pricingVersion !== null && usage.pricingVersion !== reservation.priceVersion) ||
        usage.currency !== currency
      ) {
        throw new UsageAttributionMismatchError();
      }
      const updates: Prisma.Sql[] = [];
      if (runId !== undefined && usage.runId === null) {
        updates.push(Prisma.sql`"runId" = ${runId}`);
      }
      if (costSource !== null && usage.costSource !== MEASURED_COST_SOURCE) {
        updates.push(Prisma.sql`
          "costUsd" = COALESCE("costUsd", ${usd}), "costSource" = ${costSource},
          "pricingVersion" = ${reservation.priceVersion}, "currency" = ${currency}
        `);
      }
      if (updates.length === 0) return "duplicate";

      await tx.$executeRaw`
        UPDATE "usage_records" SET ${Prisma.join(updates)} WHERE "id" = ${usage.id}
      `;
      return "filled";
    },
    actualMicros === undefined,
  );
}

/** Records usage and settles it in one transaction, with idempotent replay on redelivery. */
export async function settleUsageIn(
  tx: Prisma.TransactionClient,
  callId: string,
  attribution: MeasuredUsageAttribution,
  actualMicros: bigint,
): Promise<Settled> {
  await recordUsageIn(tx, callId, attribution, actualMicros);
  const result = await settleIn(tx, callId, { actualMicros });
  if (result.code !== "settled") throw new InvalidSettlementError();
  return result;
}
