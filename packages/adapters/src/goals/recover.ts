import type { GoalJobStage, JobPublisher } from "@rakazo/adapter-kit";
import { goalJobKey } from "@rakazo/adapter-kit";
import { isTerminal } from "@rakazo/core";
import type { Prisma, PrismaClient } from "@rakazo/db";
import { runAsSystemInTransaction, withTransactionRetry } from "@rakazo/db";
import { createGoalBackups } from "./backup.js";

export type GoalRecoveryOutcome = "rearm" | "claim" | "obsolete";

export interface GoalRecoveryDeps {
  prisma: PrismaClient;
  jobs: Pick<JobPublisher, "enqueueIn" | "cancelIn">;
}

/** A rearmed attempt protection falls due this many seconds after the instant it protects. */
const ATTEMPT_BACKUP_MARGIN_SECONDS = 30;

type GoalRow = { phase: string; generation: bigint };
type BatchRow = { goalId: string; generation: bigint; state: string };

type AttemptDecision =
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

  // Lock order: goal, then batch, then run, all shared; recovery rewrites none of these rows.
  const [goal] = await tx.$queryRaw<GoalRow[]>`
    SELECT "phase", "generation" FROM "goals" WHERE "id" = ${located.goalId} FOR SHARE
  `;
  if (!goal) return obsolete;

  const [batch] = await tx.$queryRaw<BatchRow[]>`
    SELECT "goalId", "generation", "state" FROM "goal_batches"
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
    select: { status: true, leaseExpiresAt: true, wakeAt: true },
  });
  if (!run) return obsolete;

  const wakeAt = run.wakeAt?.getTime() ?? null;
  const leaseUntil = run.leaseExpiresAt?.getTime() ?? null;

  if (goal.generation !== generation || batch.generation !== generation) return obsolete;
  if (goal.phase === "stopped" || batch.state !== "open" || isTerminal(run.status)) {
    return obsolete;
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
    return mayAttempt(goal.phase) ? { outcome: "claim" } : obsolete;
  }

  if (run.status === "leased" || run.status === "running") {
    // The claim flow takes only a run whose lease expiry has passed, so a lease without one has no taker.
    if (leaseUntil === null) return obsolete;
    if (leaseUntil > now) return { outcome: "rearm", until: new Date(leaseUntil) };
    return mayAttempt(goal.phase) ? { outcome: "claim" } : obsolete;
  }

  return obsolete;
}

/**
 * The recovery of a due goal attempt backup, bound once to `prisma` and `jobs`. `recover`
 * re-reads the attempt's goal, batch and run at `dbNow` in one transaction and decides what the
 * job leaves for that stage, work id and generation: `rearm` registers the next protection for
 * the same key, `claim` leaves the due work for the caller's takeover without touching the key,
 * and `obsolete` clears exactly this job's key. A waiting goal, and a lease without an expiry
 * that the claim flow cannot take, are never handed over to claim.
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
      return withTransactionRetry(() =>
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
            return decision.outcome;
          }),
        ),
      );
    },
  };
}
