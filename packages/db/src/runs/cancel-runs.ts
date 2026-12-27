import { BACKGROUND_HELPER_TRIGGER, runStatusSources } from "@rakazo/core";
import type { Prisma } from "../database/client.js";
import { runAsSystemInTransaction } from "../database/row-security.js";
import { abortBatchIn, lockCancellableBatchesIn } from "../goals/abort-batch.js";
import { clearEndedRunState } from "./run-secrets.js";

/**
 * The caller selects authorized runs and owns the surrounding transaction and cleanup. Returns
 * the runs this cancelled: one that finished after the caller's read keeps its outcome.
 */
export async function cancelRunsInTransaction<
  Run extends { id: string; taskId: string; userId: string; spaceId: string; trigger?: string },
>(tx: Prisma.TransactionClient, runs: ReadonlyArray<Run>, cancelledAt: Date): Promise<Run[]> {
  if (runs.length === 0) return [];
  const goalRunIds = runs.filter((run) => run.trigger === "goal").map((run) => run.id);
  const batches = goalRunIds.length
    ? await runAsSystemInTransaction(tx, "lock batches of runs selected for cancellation", () =>
        lockCancellableBatchesIn(tx, goalRunIds),
      )
    : [];
  const cancelledIds = new Set(
    (
      await tx.run.updateManyAndReturn({
        where: { id: { in: runs.map((run) => run.id) }, status: runStatusSources("cancelled") },
        data: {
          status: "cancelled",
          completedAt: cancelledAt,
          leaseOwner: null,
          leaseExpiresAt: null,
        },
        select: { id: true },
      })
    ).map((run) => run.id),
  );
  const cancelled = runs.filter((run) => cancelledIds.has(run.id));
  if (cancelled.length === 0) return [];
  const runIds = cancelled.map((run) => run.id);
  if (batches.length) {
    await runAsSystemInTransaction(tx, "retire only the cancelled runs' batches", async () => {
      for (const batch of batches) {
        if (!cancelledIds.has(batch.runId)) continue;
        await abortBatchIn(tx, batch);
        await tx.goal.updateMany({
          where: {
            id: batch.goalId,
            phase: { in: ["ready", "running", "waiting_input", "waiting_resource"] },
          },
          data: { phase: "idle", revision: { increment: 1n } },
        });
      }
    });
  }
  await clearEndedRunState(tx, runIds);
  await tx.attempt.updateMany({
    where: { runId: { in: runIds }, status: "running" },
    data: { status: "cancelled", finishedAt: cancelledAt },
  });
  await tx.task.updateMany({
    where: { id: { in: cancelled.map((run) => run.taskId) } },
    data: { status: "cancelled" },
  });
  return cancelled;
}

/** The command holds the goal lock and owns its phase and revision. This also retires
 * a still-open batch whose run an older release already ended. */
export async function cancelOpenGoalRunIn(tx: Prisma.TransactionClient, goalId: string) {
  const [work] = await tx.$queryRaw<
    Array<{ id: string; taskId: string; userId: string; spaceId: string; batchId: string }>
  >`
    SELECT r.id,r."taskId",r."userId",r."spaceId",b."batchId"
    FROM goals g JOIN goal_batches b ON b."goalId"=g.id
    JOIN runs r ON r.id=b."runId" AND r.trigger='goal'
      AND r."spaceId"=g."spaceId" AND r."userId"=g."ownerId"
      AND r."botId"=g."botId" AND r."threadId"=g."threadId"
    WHERE g.id=${goalId} AND b.state='open' FOR UPDATE OF b
  `;
  if (!work) return false;
  await abortBatchIn(tx, { goalId, batchId: work.batchId, runId: work.id });
  await cancelRunsInTransaction(tx, [work], new Date());
  return true;
}

/** Work in a conversation, including delegates whose execution history lives elsewhere. */
export function conversationRunsWhere(threadId: string): Prisma.RunWhereInput {
  return {
    OR: [{ threadId }, { trigger: BACKGROUND_HELPER_TRIGGER, sourceMessage: { threadId } }],
  };
}

/** Clearing messages also deletes the side chats anchored to them and cancels their helpers. */
export async function runsForChatClear(
  tx: Prisma.TransactionClient,
  input: { threadId: string; spaceId: string },
) {
  const sideChats = await tx.thread.findMany({
    where: { sideChatOfMessage: { threadId: input.threadId } },
    select: { id: true },
  });
  const threadIds = [input.threadId, ...sideChats.map(({ id }) => id)];
  const activeRuns = await tx.run.findMany({
    where: {
      spaceId: input.spaceId,
      OR: threadIds.flatMap((id) => conversationRunsWhere(id).OR ?? []),
      status: { in: ["queued", "leased", "running", "waiting_input", "waiting_takeover"] },
    },
    select: { id: true, taskId: true, trigger: true, userId: true, spaceId: true },
  });
  return { threadIds, activeRuns };
}
