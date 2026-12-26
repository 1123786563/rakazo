import type { Prisma } from "../database/client.js";
import type { FinalizeRunInput } from "../threads/events.js";
import { checkpointIn } from "./checkpoint.js";
import { lockGoalForWork } from "./open-batch.js";
import { ResultNotReadyError, stageDeliveryIn } from "./outbox.js";

/** A single final attachment identifies the result. Never choose among several files or
 * publish a silent turn. The run and goal, not block metadata, establish ownership. */
export async function finishGoalResultIn(tx: Prisma.TransactionClient, input: FinalizeRunInput) {
  if (input.outcome !== "completed" || input.explicitSilence) return true;
  const files = input.blocks.filter((block) => block.kind === "file" || block.kind === "image");
  const file = files[0];
  if (!file || files.length !== 1) return true;
  const batch = await tx.goalBatch.findUnique({
    where: { runId: input.runId },
    select: { goalId: true, batchId: true },
  });
  if (!batch) return true;

  const { goalId, batchId } = batch;
  if ((await lockGoalForWork(tx, goalId)) !== input.threadId) return false;
  const [goal] = await tx.$queryRaw<
    Array<{ ownerId: string; resultVersion: bigint; checkpointVersion: bigint }>
  >`
    SELECT g."ownerId", g."resultVersion", g."checkpointVersion"
    FROM goals g JOIN goal_batches b ON b."goalId"=g.id AND b.generation=g.generation
    JOIN runs r ON r.id=b."runId"
    WHERE g.id=${goalId} AND b."batchId"=${batchId} AND b.state='open'
      AND g.phase IN ('ready','running') AND g."spaceId"=${input.spaceId} AND g."botId"=${input.botId}
      AND r.id=${input.runId} AND r.trigger='goal' AND r.status='running'
      AND r."taskId"=${input.taskId} AND r."threadId"=g."threadId"
      AND r."spaceId"=g."spaceId" AND r."botId"=g."botId" AND r."userId"=g."ownerId"
      AND r."leaseOwner"=${input.leaseOwner} AND r."leaseFence"=${input.leaseFence}
    FOR UPDATE OF g,b,r
  `;
  if (!goal) return false;
  const [artifact] = await tx.$queryRaw<Array<{ hash: string }>>`
    SELECT hash FROM artifacts WHERE id=${file.artifactId} AND "spaceId"=${input.spaceId}
      AND "runId"=${input.runId} AND "botId"=${input.botId} AND "groupId" IS NULL
      AND "userId"=${goal.ownerId} AND "memberUserId"=${goal.ownerId} FOR SHARE
  `;
  if (!artifact) throw new ResultNotReadyError();
  const version = String(goal.resultVersion + 1n);
  const result = { goalId, artifactRef: file.artifactId, version };
  const checkpoint = await checkpointIn(
    tx,
    { goalId, batchId, holder: input.leaseOwner },
    input.leaseFence,
    goal.checkpointVersion,
    {
      stepKey: `result@${version}`,
      artifactRef: file.artifactId,
      digest: artifact.hash,
    },
  );
  if (checkpoint !== goal.checkpointVersion + 1n) throw new ResultNotReadyError();
  await tx.goal.update({
    where: { id: goalId },
    data: { resultVersion: { increment: 1 }, revision: { increment: 1 }, phase: "idle" },
  });
  await stageDeliveryIn(tx, result, { recipientKey: goal.ownerId, channels: ["inbox"] });
  const binding = `${file.artifactId}@${version}`;
  const approvals = await tx.$queryRaw<Array<{ actionId: string; recipientKey: string }>>`
    SELECT a."actionId", e.request->>'recipientKey' AS "recipientKey"
    FROM goal_actions a JOIN external_effects e ON e.id=a."effectId"
    WHERE a."goalId"=${goalId} AND a."batchId"=${batchId} AND a.state='approved'
      AND e."runId"=${input.runId} AND e.kind='send' AND e.status='approved'
      AND e.request->'inputs'=jsonb_build_array(${binding}::text)
    FOR SHARE OF a,e
  `;
  for (const { actionId, recipientKey } of approvals) {
    await stageDeliveryIn(tx, result, { recipientKey, channels: ["external"] }, { actionId });
  }
  await tx.goalInbox.updateMany({
    where: { goalId, batchId, state: "attached" },
    data: { state: "applied" },
  });
  await tx.goalBatch.update({
    where: { goalId_batchId: { goalId, batchId } },
    data: { state: "closed" },
  });
  return true;
}
