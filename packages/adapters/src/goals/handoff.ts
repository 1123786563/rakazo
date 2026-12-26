import type { JobPublisher } from "@rakazo/adapter-kit";
import { ClientError } from "@rakazo/core";
import type {
  ActionRef,
  ClosedBatch,
  DeliveryAudience,
  DeliveryState,
  FinishFence,
  Prisma,
  StepReceipt,
} from "@rakazo/db";
import { finalizeGoalRun, openBatchIn, publishGoalChangeIn, stageDeliveryIn } from "@rakazo/db";
import { createGoalBackups } from "./backup.js";

const DELIVERY_TIMEOUT_SECONDS = 300;
const DELIVERY_MARGIN_SECONDS = 30;

export interface FinishResult {
  readonly fence: FinishFence;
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
  readonly channel: string;
  readonly state: DeliveryState;
}

export interface FinishAfterCommit {
  readonly closed: ClosedBatch | Omit<ClosedBatch, "resultVersion">;
  readonly wakeRun?: string;
  readonly deliveries: readonly DeliveryIntent[];
  readonly send: () => Promise<void>;
}

async function finishOrReplayIn(
  tx: Prisma.TransactionClient,
  { fence, receipt }: FinishResult,
): Promise<
  | { closed: ClosedBatch; replay: false }
  | { closed: Omit<ClosedBatch, "resultVersion">; replay: true }
> {
  const { goalId, batchId, runId } = fence;
  const batch = await tx.goalBatch.findUnique({
    where: { goalId_batchId: { goalId, batchId } },
    select: { state: true, runId: true },
  });
  if (batch?.state === "open") {
    const closed = await finalizeGoalRun(tx, fence, receipt);
    const { revision } = await tx.goal.findUniqueOrThrow({
      where: { id: goalId },
      select: { revision: true },
    });
    let nextRevision = revision + 1n;
    // Intermediate checkpoints can outpace revision, and B20 requires version <= revision.
    if (nextRevision < closed.checkpointVersion) nextRevision = closed.checkpointVersion;
    await tx.goal.update({
      where: { id: goalId },
      data: { revision: nextRevision },
    });
    return { closed, replay: false };
  }
  if (batch?.state === "closed" && batch.runId === runId) {
    const saved = await tx.goalCheckpoint.findUnique({
      where: { goalId_stepKey: { goalId, stepKey: receipt.stepKey } },
      select: { version: true, progress: true, batchId: true },
    });
    const progress = saved?.progress;
    if (
      saved?.batchId === batchId &&
      progress &&
      typeof progress === "object" &&
      !Array.isArray(progress) &&
      progress.artifactRef === receipt.artifactRef &&
      progress.digest === receipt.digest
    ) {
      return {
        replay: true,
        closed: {
          goalId,
          batchId,
          runId,
          state: "closed",
          checkpointVersion: saved.version,
          applied: [],
        },
      };
    }
  }
  throw new ClientError("CONFLICT", "The batch already closed with another result.", "stale");
}

export function createHandoff(
  jobs: Pick<JobPublisher, "enqueueIn" | "cancelIn">,
  now?: () => Date,
  deliver?: (deliveries: readonly DeliveryIntent[]) => void | Promise<void>,
) {
  const backups = createGoalBackups(jobs, now);
  const handoff = {
    /**
     * Call after lockGoalForWork and finalizeRun in the same system transaction.
     * Only wake the returned run once that transaction commits.
     */
    async closeAndHandoffIn(
      tx: Prisma.TransactionClient,
      closingBatch: ClosedBatch,
    ): Promise<string | undefined> {
      const { goalId, batchId } = closingBatch;
      // Keep the closing batch's generation even if the goal has since moved on.
      const closed = await tx.goalBatch.findUniqueOrThrow({
        where: { goalId_batchId: { goalId, batchId }, state: "closed", runId: closingBatch.runId },
        select: { generation: true },
      });
      const generation = closed.generation.toString();
      const next = await openBatchIn(tx, goalId, generation);
      if (next.code === "noWork") return undefined;
      await backups.coverIn(tx, "attempt", next.runId, generation, 300, 30);
      return next.runId;
    },

    /** Call under lockGoalForWork. Send and wake only after the transaction commits. */
    async finishWithDeliveryIn(
      tx: Prisma.TransactionClient,
      result: FinishResult,
      request?: DeliveryRequest,
    ): Promise<FinishAfterCommit> {
      const finish = await finishOrReplayIn(tx, result);
      const { closed } = finish;
      const { goalId, checkpointVersion } = closed;
      const rows = request
        ? await stageDeliveryIn(
            tx,
            {
              goalId,
              artifactRef: result.receipt.artifactRef,
              version: checkpointVersion.toString(),
            },
            request.audience,
            request.action,
          )
        : [];
      let wakeRun: string | undefined;
      if (finish.replay) {
        const action = request?.action;
        if (
          rows.some(
            (row) =>
              row.code !== "replayed" ||
              (action && row.channel === "external" && row.actionId !== action.actionId),
          )
        ) {
          throw new ClientError("CONFLICT", "A closed batch cannot stage a new delivery.", "stale");
        }
      } else {
        for (const row of rows) {
          if (row.code === "staged") {
            await backups.coverIn(
              tx,
              "delivery",
              row.workId,
              row.generation.toString(),
              DELIVERY_TIMEOUT_SECONDS,
              DELIVERY_MARGIN_SECONDS,
            );
          }
        }
        wakeRun = await handoff.closeAndHandoffIn(tx, finish.closed);
        const goal = await tx.goal.findUniqueOrThrow({
          where: { id: goalId },
          select: { spaceId: true, membershipId: true },
        });
        await publishGoalChangeIn(tx, { spaceId: goal.spaceId, memberId: goal.membershipId });
      }
      const deliveries = rows.map(({ code, workId, deliveryKey, channel, state }) => ({
        code,
        workId,
        deliveryKey,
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
