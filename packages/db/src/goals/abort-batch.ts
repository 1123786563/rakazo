import type { Prisma } from "../database/client.js";

type Batch = { goalId: string; batchId: string; runId: string };

/** Lock the goal before the batch and run. A cancelled run must never retire another
 * member's batch, even if a stored link is inconsistent. */
export async function lockCancellableBatchesIn(tx: Prisma.TransactionClient, runIds: string[]) {
  return tx.$queryRaw<Batch[]>`
    SELECT b."goalId",b."batchId",b."runId"
    FROM goals g JOIN goal_batches b ON b."goalId" = g.id
    JOIN runs r ON r.id=b."runId" AND r.trigger='goal'
      AND r."spaceId"=g."spaceId" AND r."userId"=g."ownerId"
      AND r."botId"=g."botId" AND r."threadId"=g."threadId"
    WHERE b."runId"=ANY(${runIds}::text[]) AND b.state='open'
    ORDER BY g.id FOR UPDATE OF g,b
  `;
}

/** Keep the original event association and all evidence of work that might have been sent. */
export async function abortBatchIn(tx: Prisma.TransactionClient, batch: Batch) {
  const { goalId, batchId } = batch;
  const aborted = await tx.goalBatch.updateMany({
    where: { ...batch, state: "open" },
    data: { state: "aborted" },
  });
  if (!aborted.count) return;
  await tx.goalInbox.updateMany({
    where: { goalId, batchId, state: "attached" },
    data: { state: "held" },
  });
  await tx.goalAction.updateMany({
    where: { goalId, batchId, state: { in: ["pending", "approved"] } },
    data: { state: "invalidated" },
  });
}
