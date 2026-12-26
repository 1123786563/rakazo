import type { Prisma } from "../database/client.js";
import { runAsSystemInTransaction } from "../database/row-security.js";
import type { StepReceipt } from "./checkpoint.js";
import { InvalidReceiptError } from "./checkpoint.js";
import type { ClosedBatch } from "./finish.js";
import { finalizeRun } from "./finish.js";

/** What the finish transaction holds about the run whose goal batch may close. */
export interface GoalRunFinish {
  readonly runId: string;
  readonly leaseOwner: string;
  readonly leaseFence: number;
  readonly outcome: "completed" | "failed";
  /** The finished step's evidence; required when the run still owns an open goal batch. */
  readonly goalReceipt?: StepReceipt;
}

export async function finishGoalBatchAtRunEnd(
  tx: Prisma.TransactionClient,
  finish: GoalRunFinish,
): Promise<ClosedBatch | null> {
  if (finish.outcome !== "completed") return null;
  return runAsSystemInTransaction(tx, "finish a goal batch at run end", async () => {
    const [batch] = await tx.$queryRaw<Array<{ goalId: string; batchId: string }>>`
      SELECT "goalId", "batchId" FROM "goal_batches"
      WHERE "runId" = ${finish.runId} AND state = 'open'
    `;
    if (!batch) return null;
    if (!finish.goalReceipt) throw new InvalidReceiptError();
    return finalizeRun(
      tx,
      {
        goalId: batch.goalId,
        batchId: batch.batchId,
        runId: finish.runId,
        holder: finish.leaseOwner,
        leaseFence: finish.leaseFence,
      },
      finish.goalReceipt,
    );
  });
}
