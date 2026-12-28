import type { JobPublisher } from "@rakazo/adapter-kit";
import { GOAL_DELIVERY_PROTECTION } from "@rakazo/adapter-kit";
import type {
  ActionRef,
  ClosedBatch,
  DeliveryAudience,
  DeliveryState,
  Prisma,
  StepReceipt,
} from "@rakazo/db";
import {
  openBatchIn,
  publishGoalChangeIn,
  runAsSystemInTransaction,
  stageDeliveryIn,
} from "@rakazo/db";
import { createGoalBackups } from "./backup.js";

interface FinishResult {
  readonly closed: ClosedBatch;
  readonly receipt: StepReceipt;
}

export interface DeliveryRequest {
  readonly audience: DeliveryAudience;
  readonly action?: ActionRef;
}

export interface DeliveryIntent {
  readonly code: "staged" | "replayed";
  readonly workId: string;
  readonly deliveryKey: string;
  readonly generation: string;
  readonly channel: string;
  readonly state: DeliveryState;
}

export interface FinishAfterCommit {
  readonly closed: ClosedBatch;
  readonly wakeRun?: string;
  readonly deliveries: readonly DeliveryIntent[];
  readonly send: () => Promise<void>;
}

export function createHandoff(
  jobs: Pick<JobPublisher, "enqueueIn" | "cancelIn">,
  now?: () => Date,
  deliver?: (deliveries: readonly DeliveryIntent[]) => void | Promise<void>,
) {
  const backups = createGoalBackups(jobs, now);
  const handoff = {
    /**
     * Call from finalizeRun's onGoalClosedIn hook while the goal is still locked.
     * Only wake the returned run once that transaction commits.
     */
    async closeAndHandoffIn(
      tx: Prisma.TransactionClient,
      closingBatch: ClosedBatch,
      options?: { singleRead: true },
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
      const next = await openBatchIn(tx, goalId, generation, {
        separateQuotes: true,
        ...(options?.singleRead && { singleReadAfter: batchId }),
      });
      if (next.code === "noWork") return undefined;
      await backups.coverIn(tx, "attempt", next.runId, generation, 300, 30);
      return next.runId;
    },

    /** Call in finalizeRun's onGoalClosedIn hook. Send and wake only after commit. */
    async finishWithDeliveryIn(
      tx: Prisma.TransactionClient,
      { closed, receipt }: FinishResult,
      request?: DeliveryRequest,
    ): Promise<FinishAfterCommit> {
      const { goalId, resultVersion } = closed;
      const goal = await runAsSystemInTransaction(
        tx,
        "record the goal result revision",
        async () => {
          const goal = await tx.goal.findUniqueOrThrow({
            where: { id: goalId },
            select: { revision: true, spaceId: true, membershipId: true },
          });
          let nextRevision = goal.revision + 1n;
          if (nextRevision < resultVersion) nextRevision = resultVersion;
          await tx.goal.update({
            where: { id: goalId },
            data: { revision: nextRevision },
          });
          return goal;
        },
      );
      const rows = [...(closed.deliveries ?? [])];
      if (request) {
        const requested = await stageDeliveryIn(
          tx,
          { goalId, artifactRef: receipt.artifactRef, version: resultVersion.toString() },
          request.audience,
          request.action,
        );
        for (const row of requested) {
          if (!rows.some((prior) => prior.workId === row.workId)) rows.push(row);
        }
      }
      for (const row of rows) {
        if (row.code === "staged") {
          await backups.coverIn(
            tx,
            "delivery",
            row.workId,
            row.generation.toString(),
            GOAL_DELIVERY_PROTECTION.timeoutSeconds,
            GOAL_DELIVERY_PROTECTION.marginSeconds,
          );
        }
      }
      const wakeRun = await handoff.closeAndHandoffIn(tx, closed);
      await publishGoalChangeIn(tx, { spaceId: goal.spaceId, memberId: goal.membershipId });
      const deliveries = rows.map(({ code, workId, deliveryKey, generation, channel, state }) => ({
        code,
        workId,
        deliveryKey,
        generation: generation.toString(),
        channel,
        state,
      }));
      return {
        closed,
        wakeRun,
        deliveries,
        send: async () => {
          if (deliveries.length > 0) await deliver?.(deliveries);
        },
      };
    },
  };
  return handoff;
}
