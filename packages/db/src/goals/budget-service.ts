import { createHash } from "node:crypto";
import { ClientError } from "@rakazo/core";
import type { MeasuredUsageAttribution } from "../billing/usage.js";
import { recordUsageIn, settleUsageIn, UsageAttributionMismatchError } from "../billing/usage.js";
import type { Prisma, PrismaClient } from "../database/client.js";
import { runAsSystemInTransaction } from "../database/row-security.js";
import { withTransactionRetry } from "../database/transaction-retry.js";
import {
  SpaceDeletionInProgressError,
  SpacePausedError,
  spaceTakesWork,
} from "../spaces/spaces.js";
import type { BudgetWindowInterval } from "./budget-window.js";
import { openBudgetWindowIn } from "./budget-window.js";
import { ReservationConflictError, reserveIn } from "./reserve.js";
import type { ReservationBinding } from "./settle.js";
import { consumeReservationIn, settleIn, withLockedReservation } from "./settle.js";

export type GoalBudgetCall = MeasuredUsageAttribution & { callId: string; runId: string };
export type GoalBudgetRequest = GoalBudgetCall & {
  window: BudgetWindowInterval & { currency: string };
};

function notFound() {
  return new ClientError("NOT_FOUND", "Goal budget not found.", "not_found");
}

async function readGoal(tx: Prisma.TransactionClient, goalId: string) {
  const [goal] = await tx.$queryRaw<
    Array<{
      spaceId: string;
      ownerId: string;
      organizationId: string;
      revision: bigint;
      phase: string;
    }>
  >`
    SELECT g."spaceId", g."ownerId", s."organizationId", g."revision", g."phase"
    FROM "goals" g JOIN "spaces" s ON s."id" = g."spaceId" WHERE g."id" = ${goalId}
  `;
  if (!goal) throw notFound();
  return goal;
}

async function lockRequestGoal(tx: Prisma.TransactionClient, input: GoalBudgetRequest) {
  const goal = await readGoal(tx, input.goalId);
  await runAsSystemInTransaction(tx, "lock goal budget request", async () => {
    await spaceTakesWork(tx, goal.spaceId);
    const [space] = await tx.$queryRaw<Array<{ pausedAt: Date | null; deletingAt: Date | null }>>`
      SELECT "pausedAt", "deletingAt" FROM "spaces" WHERE "id" = ${goal.spaceId} FOR SHARE
    `;
    if (!space) throw notFound();
    if (space.deletingAt) throw new SpaceDeletionInProgressError();
    if (space.pausedAt) throw new SpacePausedError();
    await tx.$queryRaw`SELECT "organizationId" FROM "model_credit_accounts"
      WHERE "organizationId" = ${goal.organizationId} FOR UPDATE`;
    await tx.$queryRaw`SELECT "id" FROM "goals" WHERE "id" = ${input.goalId} FOR UPDATE`;
  });
  const locked = await readGoal(tx, input.goalId);
  if (
    locked.spaceId !== input.spaceId ||
    locked.ownerId !== input.userId ||
    locked.spaceId !== goal.spaceId ||
    locked.organizationId !== goal.organizationId
  ) {
    throw new UsageAttributionMismatchError();
  }
  return locked;
}

async function withOriginalCall<T>(
  tx: Prisma.TransactionClient,
  input: GoalBudgetCall,
  work: () => Promise<T>,
) {
  return withLockedReservation(tx, input.callId, async (reservation, window) => {
    const {
      goalId,
      payerRef,
      upperMicros,
      priceVersion,
      spaceId,
      userId,
      runId,
      provider,
      model,
      fundingSource,
    } = input;
    const usage = await tx.usageRecord.findUnique({ where: { callId: input.callId } });
    if (
      reservation.goalId !== goalId ||
      reservation.payerRef !== payerRef ||
      reservation.upperMicros !== upperMicros ||
      reservation.priceVersion !== priceVersion ||
      reservation.spaceId !== spaceId ||
      reservation.ownerId !== userId ||
      !usage ||
      !runId ||
      usage.runId !== runId ||
      usage.spaceId !== spaceId ||
      usage.userId !== userId ||
      usage.provider !== provider ||
      usage.model !== model ||
      usage.fundingSource !== fundingSource ||
      usage.pricingVersion !== priceVersion ||
      usage.currency !== window.currency.toLowerCase()
    ) {
      throw new UsageAttributionMismatchError();
    }
    return work();
  });
}

/** Runs budget operations using the caller's authorized server-side context. */
export function createGoalBudgetService(db: PrismaClient) {
  const transaction = <T>(work: (tx: Prisma.TransactionClient) => Promise<T>) =>
    withTransactionRetry(() => db.$transaction(work, { timeout: 20_000 }));

  return {
    reserve(input: GoalBudgetRequest) {
      return transaction(async (tx) => {
        const {
          goalId,
          callId,
          payerRef,
          priceVersion,
          upperMicros,
          window,
          runId,
          spaceId,
          userId,
          provider,
          model,
          fundingSource,
        } = input;
        const goal = await lockRequestGoal(tx, input);
        if (!runId || !provider || !model || !["customer", "operator"].includes(fundingSource)) {
          throw new UsageAttributionMismatchError();
        }
        const { startsAt, endsAt, capMicros, currency } = window;
        const start = startsAt.toISOString().replace(/Z$/, "000Z");
        const end = endsAt.toISOString();
        const commandKey = `budget-denied:${callId}`;
        const inputHash = createHash("sha256")
          .update(
            JSON.stringify([
              goalId,
              callId,
              payerRef,
              priceVersion,
              upperMicros.toString(),
              runId,
              spaceId,
              goal.organizationId,
              userId,
              provider,
              model,
              fundingSource,
              start,
              end,
              capMicros.toString(),
              currency,
            ]),
          )
          .digest("hex");
        const prior = await tx.goalJournal.findUnique({
          where: { goalId_commandKey: { goalId, commandKey } },
        });
        const denied = {
          code: "budget_wait",
          reason: "insufficient_budget",
          attemptKey: callId,
        } as const;
        if (prior && (prior.inputHash !== inputHash || prior.subjectRef !== runId))
          throw new ReservationConflictError();

        const [boundRun] = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT r.id FROM "goal_batches" b
          JOIN "runs" r ON r.id = b."runId"
          JOIN "goals" g ON g.id = b."goalId"
          WHERE g.id = ${goalId} AND r.id = ${runId}
            AND b.generation = g.generation
            AND r."spaceId" = g."spaceId" AND r."userId" = g."ownerId"
            AND r."threadId" = g."threadId" AND r."botId" = g."botId"
        `;
        if (!boundRun) throw new UsageAttributionMismatchError();
        if (prior) return denied;

        const [existing] = await tx.$queryRaw<Array<{ matches: boolean }>>`
          SELECT ("endsAt" = ${end}::timestamptz AND "capMicros" = ${capMicros}
            AND "currency" = ${currency}) AS matches
          FROM "goal_budget_windows" WHERE "goalId" = ${goalId} AND "startsAt" = ${start}::timestamptz
        `;
        if (existing && !existing.matches) throw new ReservationConflictError();
        if (!existing)
          await openBudgetWindowIn(tx, goalId, { startsAt, endsAt, capMicros }, currency);
        const [before] = await tx.$queryRaw<[{ t: string }]>`
          SELECT to_char(clock_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS t
        `;
        const reserve = await reserveIn(tx, goalId, callId, payerRef, upperMicros, priceVersion);
        if (reserve.code === "blocked") {
          if (reserve.reason === "no_window") return reserve;
          // Bracket D08's decision so crossing a window boundary cannot journal a denial.
          const [after] = await tx.$queryRaw<[{ covered: boolean }]>`
            SELECT "startsAt" <= ${before.t}::timestamptz
              AND clock_timestamp() < "endsAt" AS covered
            FROM "goal_budget_windows"
            WHERE "goalId" = ${goalId} AND "startsAt" = ${start}::timestamptz
          `;
          if (!after?.covered) throw new ReservationConflictError();
          await runAsSystemInTransaction(tx, "append a goal budget denial", () =>
            tx.goalJournal.create({
              data: {
                goalId,
                commandKey,
                inputHash,
                revision: goal.revision,
                disposition: goal.phase,
                actorKind: "system",
                subjectRef: runId,
                reason: denied.reason,
              },
            }),
          );
          return denied;
        }
        if (reserve.startsAt !== start) throw new ReservationConflictError();
        await recordUsageIn(tx, callId, input);
        if (reserve.replayed) return { ...reserve, replayed: true as const };
        return {
          ...reserve,
          replayed: false as const,
          committedReservation: {
            callId,
            goalId,
            payer: fundingSource,
            payerRef,
            modelRef: model,
            priceVersion,
            upperMicros,
            committed: true as const,
          },
        };
      });
    },
    consume(binding: ReservationBinding) {
      return transaction((tx) => consumeReservationIn(tx, binding));
    },
    markUnknown(input: GoalBudgetCall) {
      return transaction((tx) => withOriginalCall(tx, input, () => settleIn(tx, input.callId)));
    },
    settle(input: GoalBudgetCall, actualMicros: bigint) {
      return transaction((tx) =>
        withOriginalCall(tx, input, () => settleUsageIn(tx, input.callId, input, actualMicros)),
      );
    },
  };
}
