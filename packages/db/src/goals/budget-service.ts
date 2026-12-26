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
import { lockGoalForWork } from "./open-batch.js";
import { prepareQuoteSnapshotKeys, readQuoteSnapshotIn } from "./quote-snapshot-entry.js";
import { ReservationConflictError, reserveIn } from "./reserve.js";
import type { ReservationBinding } from "./settle.js";
import { consumeReservationIn, settleIn, withLockedReservation } from "./settle.js";

export type GoalBudgetCall = MeasuredUsageAttribution & { callId: string; runId: string };
export type GoalBudgetRequest = GoalBudgetCall & {
  window: BudgetWindowInterval & { currency: string };
};

type HeldBudgetQuote = Parameters<typeof readQuoteSnapshotIn>[2] & {
  memberId: string;
  payloadHash: string;
  stepKey: string;
};

function staleHold() {
  return new ClientError("CONFLICT", "The goal model authority changed.", "stale");
}

async function prepareHeldBudgetCheck(db: PrismaClient, hold: HeldBudgetQuote) {
  const keys = await prepareQuoteSnapshotKeys(db, hold.spaceId, "read");
  return async (tx: Prisma.TransactionClient) => {
    const goal = await runAsSystemInTransaction(tx, "read the held budget member", () =>
      tx.goal.findUnique({ where: { id: hold.goalId }, select: { membershipId: true } }),
    );
    if (goal?.membershipId !== hold.memberId) throw staleHold();
    // This reacquires the anchor and checks the database clock after locking the claim and source.
    const quote = await readQuoteSnapshotIn(keys, tx, hold);
    if (
      quote.kind !== "quote" ||
      quote.payloadHash !== hold.payloadHash ||
      quote.stepKey !== hold.stepKey
    )
      throw staleHold();
  };
}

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

/** The goal is already locked. Lock the exact run before judging the clock, both
 * when reserving and when a committed reservation first authorizes a dispatch. */
async function requireLiveBudgetRun(
  tx: Prisma.TransactionClient,
  goalId: string,
  runId: string,
  callId?: string,
) {
  return runAsSystemInTransaction(tx, "check active work before spending goal budget", async () => {
    const [run] = await tx.$queryRaw<Array<{ live: boolean }>>`
      WITH locked AS MATERIALIZED (
        SELECT g.phase,g."endsAt", b.state,b.generation=g.generation AS current,
               r.status,r."leaseExpiresAt",r."leaseOwner"
        FROM goals g JOIN goal_batches b ON b."goalId"=g.id
        JOIN runs r ON r.id=b."runId" AND r."spaceId"=g."spaceId" AND r."userId"=g."ownerId"
          AND r."threadId"=g."threadId" AND r."botId"=g."botId" AND r.trigger='goal'
        WHERE g.id=${goalId} AND r.id=${runId}
        FOR SHARE OF b,r
      ), checked AS (
        SELECT *,clock_timestamp() AS stamp FROM locked
      )
      SELECT phase IN ('idle','ready','running') AND state='open' AND current AND status='running'
        AND ("endsAt" IS NULL OR "endsAt" > (stamp AT TIME ZONE 'UTC'))
        AND (("leaseOwner" IS NULL AND "leaseExpiresAt" IS NULL)
          OR "leaseExpiresAt" > (stamp AT TIME ZONE 'UTC'))
        AND (${callId ?? null}::text IS NULL OR EXISTS (
          SELECT 1 FROM goal_reservations h JOIN goal_budget_windows w USING ("goalId","startsAt")
          WHERE h."callId"=${callId ?? null}::text AND h."goalId"=${goalId}
            AND w."startsAt"<=stamp AND w."endsAt">stamp
        )) AS live FROM checked
    `;
    if (!run) throw new UsageAttributionMismatchError();
    if (!run.live) throw staleHold();
  });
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
    async reserve(input: GoalBudgetRequest, hold?: HeldBudgetQuote) {
      const assertHeld = hold && (await prepareHeldBudgetCheck(db, hold));
      const reserveCallIn = async (tx: Prisma.TransactionClient) => {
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

        await requireLiveBudgetRun(tx, goalId, runId);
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
        if (!reserve.replayed) await requireLiveBudgetRun(tx, goalId, runId, callId);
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
      };
      return transaction(async (tx) => {
        if (
          hold &&
          (hold.goalId !== input.goalId ||
            hold.runId !== input.runId ||
            hold.spaceId !== input.spaceId ||
            hold.userId !== input.userId ||
            !(await lockGoalForWork(tx, hold.goalId)))
        )
          throw staleHold();
        const result = await reserveCallIn(tx);
        if (assertHeld) await assertHeld(tx);
        return result;
      });
    },
    async consume(binding: ReservationBinding, hold?: HeldBudgetQuote) {
      const assertHeld = hold && (await prepareHeldBudgetCheck(db, hold));
      return transaction(async (tx) => {
        if (hold && (binding.goalId !== hold.goalId || !(await lockGoalForWork(tx, hold.goalId))))
          throw staleHold();
        if (!(await consumeReservationIn(tx, binding))) return false;
        const usage = await tx.usageRecord.findUnique({ where: { callId: binding.callId } });
        if (
          !usage?.runId ||
          (hold &&
            (usage.runId !== hold.runId ||
              usage.spaceId !== hold.spaceId ||
              usage.userId !== hold.userId))
        )
          throw staleHold();
        // The tentative update has acquired the budget locks. Failure rolls back consumption.
        if (assertHeld) await assertHeld(tx);
        await requireLiveBudgetRun(tx, binding.goalId, usage.runId, binding.callId);
        return true;
      });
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
