import type { JobPublisher } from "@rakazo/adapter-kit";
import type { Prisma } from "@rakazo/db";
import { IsolationError, lockGoalForWork, runAsSystemInTransaction } from "@rakazo/db";
import { createGoalBackups } from "../../goals/backup.js";
import { continueRunClaimFence } from "../turn/takeover-resume.js";

/**
 * The open batch and delegation generation a goal-run claim is for, as its caller read them.
 * A caller that read another batch or an older generation gets no lease.
 */
export interface GoalRunClaim {
  readonly batchId: string;
  readonly generation: string;
}

/** How long a goal run's lease lasts, counted from the database clock. */
export const GOAL_RUN_LEASE_SECONDS = 300;
/** How long after a goal run's lease ends its `goal.recover` backup takes the run over. */
export const GOAL_RUN_TAKEOVER_MARGIN_SECONDS = 30;
const MAX_GENERATION = 9223372036854775807n;
const GENERATION = /^[1-9][0-9]{0,18}$/;

/** The caller's claim, refused before any database work when it names no batch or generation. */
export function goalClaimOf(goal: GoalRunClaim | undefined): GoalRunClaim | undefined {
  if (goal === undefined) return undefined;
  const { batchId, generation } = goal ?? {};
  if (typeof batchId !== "string" || batchId === "") {
    throw new TypeError("A goal run claim needs a batch id");
  }
  if (
    typeof generation !== "string" ||
    !GENERATION.test(generation) ||
    BigInt(generation) > MAX_GENERATION
  ) {
    throw new TypeError("A goal run claim's generation is whole digits from 1");
  }
  return { batchId, generation };
}

type GoalClaimResult =
  | { kind: "ordinary" }
  | { kind: "lost" }
  | { kind: "claimed"; backupKey: string; stage: "claim" | "takeover" };

type GoalRun = {
  id: string;
  spaceId: string;
  botId: string;
  threadId: string;
  trigger: string;
  status: string;
  checkpoint: string | null;
  leaseFence: number;
};

type GoalRow = {
  phase: string;
  generation: bigint;
  spaceId: string;
  botId: string | null;
  threadId: string | null;
  endsAt: Date | null;
};

type BatchRow = { state: string; generation: bigint; runId: string | null };

/**
 * The caller holds the Space lock. Lock the member and chat before the goal, batch and run.
 * Read the database clock only after the last lock, since a lease can expire while waiting.
 */
export async function claimGoalRunIn(
  tx: Prisma.TransactionClient,
  run: GoalRun,
  owner: string,
  fence: number,
  goal: GoalRunClaim | undefined,
  jobs: Pick<JobPublisher, "enqueueIn" | "cancelIn">,
  readOnly = false,
): Promise<GoalClaimResult> {
  // Goal batch creation sets the run trigger to "goal".
  if (goal === undefined && run.trigger !== "goal") return { kind: "ordinary" };
  return runAsSystemInTransaction(tx, "claim a goal run", async (): Promise<GoalClaimResult> => {
    const batch = await tx.goalBatch.findUnique({
      where: { runId: run.id },
      select: { goalId: true, batchId: true },
    });
    if (!batch) return { kind: "lost" };
    const chatId = await lockGoalForWork(tx, batch.goalId).catch((error) => {
      // The goal may have disappeared since the batch lookup.
      if (error instanceof IsolationError) return null;
      throw error;
    });
    if (!chatId) return { kind: "lost" };
    const [goalRow] = await tx.$queryRaw<GoalRow[]>`
        SELECT "phase", "generation", "spaceId", "botId", "threadId", "endsAt"
        FROM "goals" WHERE "id" = ${batch.goalId} FOR UPDATE
      `;
    if (!goalRow) return { kind: "lost" };
    // Answering a card takes the same goal lock. Only the approval host may finish
    // that batch, even after dispatch or denial, while a later batch is still readable.
    const [batchRow] = await tx.$queryRaw<BatchRow[]>`
        SELECT b."state", b."generation", b."runId" FROM "goal_batches" b
        WHERE b."goalId" = ${batch.goalId} AND b."batchId" = ${batch.batchId}
          AND (NOT ${readOnly} OR NOT EXISTS (
            SELECT 1 FROM goal_actions a JOIN external_effects e ON e.id = a."effectId"
            WHERE a."goalId" = b."goalId" AND a."batchId" = b."batchId"
              AND a."waitMessageId" IS NOT NULL AND a.state <> 'pending' AND e.kind = 'post_to_group'
          ))
        FOR SHARE OF b
      `;
    if (!batchRow) return { kind: "lost" };
    if (
      (goalRow.phase !== "ready" && goalRow.phase !== "running") ||
      batchRow.state !== "open" ||
      batchRow.generation !== goalRow.generation ||
      batchRow.runId !== run.id ||
      goalRow.spaceId !== run.spaceId ||
      goalRow.botId !== run.botId ||
      goalRow.threadId !== chatId ||
      chatId !== run.threadId ||
      (goal !== undefined &&
        (goal.batchId !== batch.batchId || BigInt(goal.generation) !== batchRow.generation))
    ) {
      return { kind: "lost" };
    }
    const [lockedRun] = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT "id" FROM "runs" WHERE "id" = ${run.id} FOR UPDATE
      `;
    if (!lockedRun) return { kind: "lost" };
    // Prisma can decode a raw timestamptz as the session's wall time. Read explicit UTC text.
    const [{ now }] = await tx.$queryRaw<[{ now: string }]>`
        SELECT to_char(clock_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "now"
      `;
    const base = new Date(now);
    const current = await tx.run.findUnique({
      where: { id: run.id },
      select: { status: true, leaseExpiresAt: true, wakeAt: true },
    });
    if (!current) return { kind: "lost" };
    const due =
      current.status === "queued"
        ? current.wakeAt === null || current.wakeAt <= base
        : (current.status === "leased" || current.status === "running") &&
          current.leaseExpiresAt !== null &&
          current.leaseExpiresAt <= base;
    if (!due || (goalRow.endsAt !== null && goalRow.endsAt <= base)) return { kind: "lost" };
    const claimed = await tx.run.updateMany({
      where: {
        id: run.id,
        // The run may have moved since the caller read it.
        spaceId: goalRow.spaceId,
        botId: goalRow.botId,
        threadId: chatId,
        ...continueRunClaimFence(run),
        // A goal claim never takes waiting_input or waiting_takeover: an approval wait advances
        // only by a valid decision or a deadline, never by a backup.
        OR: [
          { status: "queued", OR: [{ wakeAt: null }, { wakeAt: { lte: base } }] },
          { status: { in: ["leased", "running"] }, leaseExpiresAt: { lte: base } },
        ],
      },
      data: {
        // Goal runs are never firstChat: the lease is published as leased.
        status: "leased",
        leaseOwner: owner,
        leaseFence: fence,
        leaseExpiresAt: new Date(base.getTime() + GOAL_RUN_LEASE_SECONDS * 1000),
        error: null,
        checkpoint: null,
        wakeAt: null,
      },
    });
    if (claimed.count !== 1) return { kind: "lost" };
    // A crashed worker never reaches finishRunAttempt. Retire the attempts this claim fences
    // out, in the same transaction.
    await tx.attempt.updateMany({
      where: { runId: run.id, fence: { lt: fence }, status: "running" },
      data: { status: "interrupted", finishedAt: base },
    });
    await tx.goal.update({ where: { id: batch.goalId }, data: { phase: "running" } });
    const backupKey = await createGoalBackups(jobs, () => base).coverIn(
      tx,
      "attempt",
      run.id,
      batchRow.generation.toString(),
      GOAL_RUN_LEASE_SECONDS,
      GOAL_RUN_TAKEOVER_MARGIN_SECONDS,
    );
    return {
      kind: "claimed",
      backupKey,
      stage: current.status === "queued" ? "claim" : "takeover",
    };
  });
}
