import type { Prisma } from "../database/client.js";
import { currentDbContext, runAsSystemInTransaction } from "../database/row-security.js";
import { IsolationError } from "../database/scope.js";
import type { CheckpointBatch, StepReceipt } from "./checkpoint.js";
import { CheckpointLeaseLostError, checkpointIn } from "./checkpoint.js";
import { lockGoalForWork } from "./open-batch.js";

export type ResultClaim = CheckpointBatch & {
  runId: string;
  attemptId: string;
  fence: number;
  generation: bigint;
  grantEpoch: bigint;
};
type PrivateDraft = {
  stepKey: string;
  digest: string;
  artifactId: string;
  contentHash: string;
};

type ResultOwner = { spaceId: string; ownerId: string; botId: string };

export async function withPrivateResultAttempt<T>(
  tx: Prisma.TransactionClient,
  claim: ResultClaim,
  write: (goal: ResultOwner) => Promise<T>,
): Promise<T> {
  const { goalId, batchId, holder, fence, runId, attemptId, generation, grantEpoch } = claim;
  const actor = currentDbContext();
  if (!actor) throw new IsolationError();
  return runAsSystemInTransaction(tx, "lock a private goal result attempt", async () => {
    const threadId = await lockGoalForWork(tx, goalId);
    if (!threadId) throw new IsolationError();

    const [goal] = await tx.$queryRaw<{ spaceId: string; ownerId: string; botId: string }[]>`
      SELECT "spaceId", "ownerId", "botId" FROM goals
      WHERE id = ${goalId} AND "threadId" = ${threadId} AND generation = ${generation}
        AND "grantEpoch" = ${grantEpoch} AND phase = 'running'
      FOR UPDATE
    `;
    if (
      !goal ||
      (actor.kind === "tenant" && (actor.spaceId !== goal.spaceId || actor.userId !== goal.ownerId))
    )
      throw new IsolationError();

    const [batch] = await tx.$queryRaw<{ runId: string }[]>`
      SELECT "runId" FROM goal_batches
      WHERE "goalId" = ${goalId} AND "batchId" = ${batchId}
        AND generation = ${generation} AND "runId" = ${runId} AND state = 'open'
      FOR SHARE
    `;
    if (!batch) throw new CheckpointLeaseLostError();

    const [run] = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM runs
      WHERE id = ${runId} AND trigger = 'goal' AND "spaceId" = ${goal.spaceId}
        AND "userId" = ${goal.ownerId} AND "botId" = ${goal.botId} AND "threadId" = ${threadId}
        AND status = 'running' AND "leaseOwner" = ${holder} AND "leaseFence" = ${fence}
      FOR UPDATE
    `;
    if (!run) throw new CheckpointLeaseLostError();

    const [attempt] = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM attempts
      WHERE id = ${attemptId} AND "runId" = ${runId} AND fence = ${fence} AND status = 'running'
      FOR SHARE
    `;
    if (!attempt) throw new CheckpointLeaseLostError();

    return write(goal);
  });
}

export async function assertPrivateResultDeadline(tx: Prisma.TransactionClient, goalId: string) {
  // The deadline can expire while any of the rows above is locked by another transaction.
  const [timing] = await tx.$queryRaw<{ active: boolean }[]>`
    SELECT "endsAt" IS NULL OR "endsAt" > (clock_timestamp() AT TIME ZONE 'UTC') AS active
    FROM goals WHERE id = ${goalId}
  `;
  if (!timing?.active) throw new IsolationError();
}

/**
 * Binds a materialized private result in the caller's transaction. The trusted executor
 * resolves the read policy and passes the grant epoch it authorized.
 */
export async function persistPrivateGoalResultIn(
  tx: Prisma.TransactionClient,
  claim: ResultClaim,
  expectedVersion: bigint,
  draft: PrivateDraft,
): Promise<{ receipt: StepReceipt; version: bigint }> {
  const { goalId, batchId, holder, fence, runId } = claim;
  const { artifactId, contentHash, stepKey, digest } = draft;
  return withPrivateResultAttempt(tx, claim, async (goal) => {
    const saved = await tx.goalCheckpoint.findUnique({
      where: { goalId_stepKey: { goalId, stepKey } },
      select: { batch: { select: { runId: true } } },
    });
    const artifactRunId = saved ? saved.batch.runId : runId;
    const [artifact] = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM artifacts
      WHERE id = ${artifactId} AND hash = ${contentHash} AND "runId" = ${artifactRunId}
        AND "spaceId" = ${goal.spaceId} AND "userId" = ${goal.ownerId}
        AND "memberUserId" = ${goal.ownerId} AND "botId" = ${goal.botId} AND "groupId" IS NULL
      FOR SHARE
    `;
    if (!artifact) throw new IsolationError();

    await assertPrivateResultDeadline(tx, goalId);

    const receipt = { stepKey, artifactRef: `artifact:${artifact.id}`, digest };
    const version = await checkpointIn(
      tx,
      { goalId, batchId, holder },
      fence,
      expectedVersion,
      receipt,
    );
    return { receipt, version };
  });
}
