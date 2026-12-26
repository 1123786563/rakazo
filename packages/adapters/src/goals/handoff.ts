import type { JobPublisher } from "@rakazo/adapter-kit";
import type { ClosedBatch, Prisma } from "@rakazo/db";
import { openBatchIn, runAsSystemInTransaction } from "@rakazo/db";
import { createGoalBackups } from "./backup.js";

export function createHandoff(
  jobs: Pick<JobPublisher, "enqueueIn" | "cancelIn">,
  now?: () => Date,
) {
  const backups = createGoalBackups(jobs, now);
  return {
    /**
     * Call from finalizeRun's onGoalClosedIn hook while the goal is still locked.
     * Only wake the returned run once that transaction commits.
     */
    async closeAndHandoffIn(
      tx: Prisma.TransactionClient,
      closingBatch: ClosedBatch,
    ): Promise<string | undefined> {
      const { goalId, batchId } = closingBatch;
      // Keep the closing batch's generation even if the goal has since moved on.
      const closed = await runAsSystemInTransaction(
        tx,
        "read the closed goal batch generation",
        () =>
          tx.goalBatch.findUniqueOrThrow({
            where: {
              goalId_batchId: { goalId, batchId },
              state: "closed",
              runId: closingBatch.runId,
            },
            select: { generation: true },
          }),
      );
      const generation = closed.generation.toString();
      const next = await openBatchIn(tx, goalId, generation);
      if (next.code === "noWork") return undefined;
      await backups.coverIn(tx, "attempt", next.runId, generation, 300, 30);
      return next.runId;
    },
  };
}
