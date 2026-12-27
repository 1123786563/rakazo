import { randomUUID } from "node:crypto";
import type { GoalJobStage, JobPublisher } from "@rakazo/adapter-kit";
import { goalJobKey } from "@rakazo/adapter-kit";
import { isTerminal } from "@rakazo/core";
import type { Prisma, PrismaClient } from "@rakazo/db";
import {
  IsolationError,
  lockGoalForWork,
  runAsSystemInTransaction,
  withTransactionRetry,
} from "@rakazo/db";
import { createGoalBackups } from "./backup.js";
import { expireGoalDecisionIn } from "./expire.js";

export type GoalRecoveryOutcome = "rearm" | "claim" | "obsolete";

export interface GoalRecoveryDeps {
  prisma: PrismaClient;
  jobs: Pick<JobPublisher, "enqueueIn" | "cancelIn">;
}

/** A rearmed attempt protection falls due this many seconds after the instant it protects. */
const ATTEMPT_BACKUP_MARGIN_SECONDS = 30;

type GoalRow = { phase: string; generation: bigint };
type BatchRow = { goalId: string; batchId: string; generation: bigint; state: string };

type Deadline = {
  readonly outcome: "deadline";
  readonly card: Omit<Parameters<typeof expireGoalDecisionIn>[1], "session" | "commandId">;
  readonly spaceId: string;
  readonly userId: string;
};

type AttemptDecision =
  | Deadline
  | { readonly outcome: "claim" | "obsolete" }
  | { readonly outcome: "rearm"; readonly until: Date };

/** A goal in one of these phases may start its next attempt once the run is due. */
function mayAttempt(phase: string): boolean {
  return phase === "ready" || phase === "running";
}

/** The earliest of the instants still ahead of `now`, or null when none is. */
function earliestFuture(now: number, ...instants: Array<number | null>): Date | null {
  let until: number | null = null;
  for (const instant of instants) {
    if (instant === null || instant <= now) continue;
    if (until === null || instant < until) until = instant;
  }
  return until === null ? null : new Date(until);
}

async function decideAttempt(
  tx: Prisma.TransactionClient,
  workId: string,
  generation: bigint,
  now: number,
): Promise<AttemptDecision> {
  const obsolete: AttemptDecision = { outcome: "obsolete" };

  const [located] = await tx.$queryRaw<Array<{ goalId: string }>>`
    SELECT "goalId" FROM "goal_batches" WHERE "runId" = ${workId}
  `;
  if (!located) return obsolete;

  // A goal whose Space takes no work, or whose member, chat or bot is gone, has no taker: the
  // claim flow refuses it under these same locks, which come first. Its future protection
  // stays until it falls due.
  const chatId = await lockGoalForWork(tx, located.goalId).catch((error) => {
    // The goal may have disappeared since the batch lookup.
    if (error instanceof IsolationError) return null;
    throw error;
  });

  // Lock order: the goal's Space, member and chat, then goal, batch and run, all shared;
  // recovery rewrites none of these rows.
  const [goal] = await tx.$queryRaw<GoalRow[]>`
    SELECT "phase", "generation" FROM "goals" WHERE "id" = ${located.goalId} FOR SHARE
  `;
  if (!goal) return obsolete;

  const [batch] = await tx.$queryRaw<BatchRow[]>`
    SELECT "goalId", "batchId", "generation", "state" FROM "goal_batches"
    WHERE "runId" = ${workId} FOR SHARE
  `;
  if (!batch || batch.goalId !== located.goalId) return obsolete;

  const [lockedRun] = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT "id" FROM "runs" WHERE "id" = ${workId} FOR SHARE
  `;
  if (!lockedRun) return obsolete;

  // Typed Prisma reads decode these timestamps in UTC; raw SQL would read them in the local zone.
  const run = await tx.run.findUnique({
    where: { id: workId },
    select: {
      status: true,
      leaseExpiresAt: true,
      wakeAt: true,
      spaceId: true,
      botId: true,
      threadId: true,
    },
  });
  if (!run) return obsolete;
  const placed = await tx.goal.findUnique({
    where: { id: located.goalId },
    select: { endsAt: true, spaceId: true, ownerId: true, botId: true, threadId: true },
  });
  if (!placed) return obsolete;

  const wakeAt = run.wakeAt?.getTime() ?? null;
  const leaseUntil = run.leaseExpiresAt?.getTime() ?? null;

  if (goal.generation !== generation || batch.generation !== generation) return obsolete;
  if (goal.phase === "stopped" || batch.state !== "open" || isTerminal(run.status)) {
    return obsolete;
  }
  // The goal may have moved before its row was locked. Recheck the same membership and chat
  // binding as lockGoalForWork without acquiring any more locks.
  const [anchor] = await tx.$queryRaw<Array<{ id: string; botId: string }>>`
    SELECT t."id", t."memberBotId" AS "botId"
    FROM "goals" g
    JOIN "space_members" m
      ON m."id" = g."membershipId" AND m."spaceId" = g."spaceId" AND m."userId" = g."ownerId"
    JOIN "threads" t
      ON t."id" = g."threadId" AND t."spaceId" = g."spaceId"
      AND t."memberUserId" = g."ownerId" AND t."memberBotId" = g."botId"
    WHERE g."id" = ${located.goalId}
  `;
  // The claim flow takes due work only while the goal may attempt, its grant has not ended, the
  // run sits at the goal's anchor and the goal may work here. Past any of these nobody takes the
  // work once it falls due; until then a protection still in the future stays where it is.
  const claimable =
    mayAttempt(goal.phase) &&
    chatId !== null &&
    anchor?.id === chatId &&
    (placed.endsAt === null || placed.endsAt.getTime() > now) &&
    placed.spaceId === run.spaceId &&
    placed.botId === run.botId &&
    placed.threadId === chatId &&
    run.threadId === chatId;

  if (run.status === "waiting_input" && chatId !== null) {
    const action = await tx.goalAction.findFirst({
      where: { goalId: batch.goalId, batchId: batch.batchId, state: "pending" },
      select: { actionId: true, waitMessageId: true, intentRef: true, grantEpoch: true },
    });
    if (action?.waitMessageId && action.intentRef) {
      return {
        outcome: "deadline",
        spaceId: placed.spaceId,
        userId: placed.ownerId,
        card: {
          goalId: batch.goalId,
          runId: workId,
          actionId: action.actionId,
          messageId: action.waitMessageId,
          approvalVersion: String(action.grantEpoch),
          previewDigest: action.intentRef,
        },
      };
    }
  }

  if (
    run.status === "waiting_input" ||
    run.status === "waiting_takeover" ||
    goal.phase === "waiting_input"
  ) {
    const until = earliestFuture(now, wakeAt, leaseUntil);
    return until === null ? obsolete : { outcome: "rearm", until };
  }

  if (run.status === "queued") {
    if (wakeAt !== null && wakeAt > now) return { outcome: "rearm", until: new Date(wakeAt) };
    return claimable ? { outcome: "claim" } : obsolete;
  }

  if (run.status === "leased" || run.status === "running") {
    // The claim flow takes only a run whose lease expiry has passed, so a lease without one has no taker.
    if (leaseUntil === null) return obsolete;
    if (leaseUntil > now) return { outcome: "rearm", until: new Date(leaseUntil) };
    return claimable ? { outcome: "claim" } : obsolete;
  }

  return obsolete;
}

/**
 * The recovery of a due goal attempt backup, bound once to `prisma` and `jobs`. `recover`
 * re-reads the attempt's goal, batch and run at `dbNow` in one transaction and decides what the
 * job leaves for that stage, work id and generation: `rearm` registers the next protection for
 * the same key, `claim` leaves the due work for the caller's takeover without touching the key,
 * and `obsolete` clears exactly this job's key. A protection still in the future stays until it
 * falls due. Work that is due is handed over to `claim` only when the claim flow would take it:
 * never for a waiting goal, a lease without an expiry, a goal past its grant, a run away from the
 * goal's anchor, or a goal whose Space, member, chat or bot cannot work. A pending card owns
 * the attempt key until its deadline. Only a committed expiry can wake that waiting run.
 */
export function createGoalRecovery(deps: GoalRecoveryDeps): {
  recover(
    stage: GoalJobStage,
    workId: string,
    generation: string,
    dbNow: Date,
  ): Promise<GoalRecoveryOutcome>;
} {
  return {
    async recover(stage, workId, generation, dbNow) {
      const { key } = goalJobKey({ stage, workId, generation });
      if (stage !== "attempt") {
        throw new TypeError("Only the attempt stage is recovered here");
      }
      if (!(dbNow instanceof Date) || Number.isNaN(dbNow.getTime())) {
        throw new TypeError("A goal recovery needs a valid database time");
      }
      const now = dbNow.getTime();
      const result = await withTransactionRetry(() =>
        deps.prisma.$transaction((tx) =>
          runAsSystemInTransaction(tx, "recover a goal attempt", async () => {
            const decision = await decideAttempt(tx, workId, BigInt(generation), now);
            if (decision.outcome === "obsolete") {
              await deps.jobs.cancelIn(tx, key);
            } else if (decision.outcome === "rearm") {
              await createGoalBackups(deps.jobs, () => decision.until).coverIn(
                tx,
                "attempt",
                workId,
                generation,
                0,
                ATTEMPT_BACKUP_MARGIN_SECONDS,
              );
            }
            return decision;
          }),
        ),
      );
      if (result.outcome !== "deadline") return result.outcome;

      // Release shared attempt locks before the decision takes exclusive Space and member
      // locks. It rechecks the exact card and reads the database clock under the answer locks.
      const { card, userId, spaceId } = result;
      return withTransactionRetry(() =>
        deps.prisma.$transaction((tx) =>
          runAsSystemInTransaction<GoalRecoveryOutcome>(
            tx,
            "recover a waiting goal decision",
            async () => {
              const expiry = await expireGoalDecisionIn(tx, {
                ...card,
                commandId: randomUUID(),
                session: { userId, spaceId, jobs: deps.jobs, goalJobKey },
              });
              if (expiry.resume) return "claim";
              const [pending] = await tx.$queryRaw<{ expiresAt: Date }[]>`
                SELECT least(a."expiresAt" AT TIME ZONE 'UTC',g."endsAt") AS "expiresAt"
                FROM goal_actions a JOIN goals g ON g.id=a."goalId"
                WHERE a."waitMessageId"=${card.messageId} AND a.state='pending'
              `;
              if (!pending) return "obsolete";
              await createGoalBackups(deps.jobs, () => pending.expiresAt).coverIn(
                tx,
                "attempt",
                workId,
                generation,
                0,
                0,
              );
              return "rearm";
            },
          ),
        ),
      );
    },
  };
}
