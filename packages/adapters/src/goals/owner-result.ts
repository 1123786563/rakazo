import { createHash, randomUUID } from "node:crypto";
import { ATTACHMENT_MAX_BYTES } from "@rakazo/contracts";
import { createGoalBudgetService, Prisma, runAsSystem } from "@rakazo/db";
import type { OwnerDeliveryApprovalScope } from "@rakazo/db/approved-goal-binding";
import {
  approvedDeliveryBindingsHoldIn,
  hasOnlyDeliveryInput,
  ownerDeliveryHoldsIn,
} from "@rakazo/db/approved-goal-binding";
import type { RunHold } from "../runs/lifecycle/run-attempt.js";
import { pauseGoalForDecision } from "../runs/turn/run-turn-pause.js";
import { WaitDeadlinePassedError, WaitStaleError } from "./wait.js";

type OwnerInput = {
  goalId: string;
  batchId: string;
  generation: bigint;
  grantEpoch: bigint;
  memberId: string;
  sourceId: string;
  bindingRef: string;
  epoch: bigint;
  total: bigint;
  resultVersion: bigint;
};

export type ApprovedResult = {
  effectId: string;
  expiresAt: Date;
  request: Record<string, unknown>;
  attachment: string;
  actionId: string;
  recipientKey: string;
  artifactId: string;
  name: string;
  mimeType: string;
  size: number;
  hash: string;
};

// The trial can finish a previously approved private attachment, never choose a
// recipient or create an approval. T6 rechecks the action and covers both jobs.
export async function approvedResult(
  db: Prisma.TransactionClient,
  hold: RunHold,
  input: OwnerInput,
  closed = false,
  { allowDelivery = true, allowLegacy = true } = {},
) {
  const { runId, run } = hold;
  const results = await db.$queryRaw<ApprovedResult[]>`
    SELECT a."actionId", a."expiresAt", e.id AS "effectId", e.request, e.request->>'attachment' AS attachment, m.id AS "recipientKey", f.id AS "artifactId", f.name, f."mimeType", f.size, f.hash
      FROM goals g JOIN goal_actions a ON a."goalId"=g.id AND a."grantEpoch"=g."grantEpoch"
      JOIN external_effects e ON e.id=a."effectId" AND e."spaceId"=g."spaceId" AND e."runId"=${runId}
      JOIN messaging_identities m ON m.id=e.request->>'recipientKey' AND m."spaceId"=g."spaceId"
        AND m."botId"=g."botId" AND m."userId"=g."ownerId"
      JOIN artifacts f ON f."runId"=e."runId" AND f."spaceId"=g."spaceId" AND f."botId"=g."botId"
        AND f."userId"=g."ownerId" AND f."memberUserId"=g."ownerId" AND f."groupId" IS NULL
      WHERE g.id=${input.goalId} AND g."spaceId"=${run.spaceId} AND g.generation=${input.generation}
        AND g."ownerId"=${run.userId} AND g."botId"=${run.botId} AND g."grantEpoch"=${input.grantEpoch}
        AND a."batchId"=${input.batchId} AND a.state='approved' AND e.kind='send' AND e.status='approved'
        AND e.request->>'audience'='owner'
        AND (${allowLegacy} OR e.request ? 'approvalKind')
        AND e.request->>'attachment'=f.id||'@'||(g."resultVersion"+${closed ? 0n : 1n})
        AND e.request->'inputs'=jsonb_build_array(e.request->>'attachment')
        AND (e.request->>'contentDigest' IS NULL OR e.request->>'contentDigest'=f.hash)
        AND a."expiresAt">clock_timestamp() AT TIME ZONE 'UTC'
      LIMIT 2 ${closed ? Prisma.sql`FOR SHARE OF a,e,m,f` : Prisma.empty}
  `;
  const [result, duplicate] = results;
  if (!result || duplicate || !hasOnlyDeliveryInput(result.request, result.attachment)) {
    if (closed) return;
    // An approved trial is still terminal for interpretation when the attachment
    // or identity has disappeared, the deadline has passed, or the result advanced.
    const [blocked] = await db.$queryRaw<Array<{ blocked: boolean }>>`
      SELECT EXISTS (
        SELECT 1
        FROM goal_actions a
        JOIN external_effects e ON e.id=a."effectId" AND e."runId"=${runId}
          AND e."spaceId"=${run.spaceId}
        WHERE a."goalId"=${input.goalId} AND a."batchId"=${input.batchId}
          AND a.state='approved' AND e.kind='send' AND e.status='approved'
          AND e.request->>'audience'='owner' AND e.request ? 'approvalKind'
      ) AS blocked
    `;
    return blocked?.blocked ? ("unauthorized" as const) : undefined;
  }
  const owner = hold.deps.goalOfflineHost?.ownerDelivery;
  const { request } = result;
  const marked = "approvalKind" in request;
  // Historical approvals used the original binding checks without a server proposal.
  // With a proposal present, check the same scoped legacy shape as the answer path.
  if (marked && (!allowDelivery || !owner)) return "unauthorized" as const;
  if (!allowDelivery || (!marked && owner && owner.runId !== runId)) return;
  if (
    owner &&
    !(await ownerDeliveryHoldsIn(
      db,
      owner,
      { spaceId: run.spaceId, userId: run.userId },
      {
        goalId: input.goalId,
        memberId: input.memberId,
        threadId: run.threadId,
        botId: run.botId,
      },
      {
        runId,
        grantEpoch: input.grantEpoch,
        expiresAt: result.expiresAt,
        resultVersion: input.resultVersion,
      },
      request,
      closed ? "finalize" : "read",
    ))
  )
    return "unauthorized" as const;
  const { effectId, actionId } = result;
  const { goalId, batchId } = input;
  const { spaceId, userId } = run;
  // T6 validates the current binding again while staging in its own transaction.
  if (
    !closed &&
    !(await approvedDeliveryBindingsHoldIn(
      db,
      { spaceId, userId, runId, goalId, batchId, effectId, actionId },
      undefined,
    ))
  )
    return marked ? ("unauthorized" as const) : undefined;
  return result;
}

/** Only an existing, private result can be proposed by the held server-side trial. */
export async function pauseOwnerResult(
  hold: RunHold,
  input: OwnerInput,
  owner: OwnerDeliveryApprovalScope,
  producerCallId: string,
  signal: AbortSignal,
  current: () => boolean,
) {
  const { runId, run, deps, attempt, workerId, fence } = hold;
  const { spaceId, userId, botId } = run;
  const { goalId, batchId, grantEpoch, sourceId, bindingRef, epoch } = input;
  const { artifactId, recipientKey, expiresAt, contentDigest } = owner;
  const { artifacts } = deps;
  const authorized = deps.goalOfflineHost?.nextClaim?.scope;
  if (
    !authorized ||
    authorized.runId !== runId ||
    authorized.batchId !== batchId ||
    authorized.generation !== input.generation ||
    createGoalBudgetService(deps.prisma).offlineCallId(
      runId,
      attempt.id,
      authorized.source.stepKey,
    ) !== producerCallId
  )
    return false;
  if (
    !artifacts ||
    !current() ||
    input.total !== 1n ||
    input.resultVersion !== 0n ||
    owner.runId !== runId ||
    owner.botId !== botId ||
    owner.ownerId !== userId ||
    owner.spaceId !== spaceId ||
    owner.goalId !== goalId ||
    owner.membershipId !== input.memberId ||
    owner.grantEpoch !== String(grantEpoch)
  )
    return false;
  const [identity, file] = await runAsSystem("check the owner's authorized delivery proposal", () =>
    Promise.all([
      deps.prisma.messagingIdentity.findFirst({
        where: { id: recipientKey, spaceId, userId, botId },
        select: { id: true, address: true, provider: true, installationId: true },
      }),
      deps.prisma.artifact.findFirst({
        where: {
          id: artifactId,
          spaceId,
          userId,
          memberUserId: userId,
          botId,
          runId,
          groupId: null,
          version: 1,
          rootArtifactId: null,
          hash: contentDigest,
        },
        select: { storageKey: true, name: true, size: true },
      }),
    ]),
  );
  if (!identity || !file || file.size < 1 || file.size > ATTACHMENT_MAX_BYTES || !current())
    return false;
  const scope = {
    spaceId,
    userId,
    botId,
    runId,
    operationId: producerCallId,
    traceId: runId,
    signal,
  };
  const bytes = artifacts.getBounded
    ? await artifacts.getBounded(file.storageKey, scope, file.size)
    : await artifacts.get(file.storageKey, scope);
  if (
    !current() ||
    !bytes ||
    bytes.byteLength !== file.size ||
    createHash("sha256").update(bytes).digest("hex") !== contentDigest
  )
    return false;
  const attachment = `${artifactId}@1`;
  const request = {
    tool: "send",
    audience: "owner",
    approvalKind: "owner-delivery",
    recipientKey,
    destination: { ...identity, label: identity.address },
    recipient: recipientKey,
    attachment,
    artifact: attachment,
    artifactId,
    artifactFamilyId: artifactId,
    artifactVersion: 1,
    artifactName: file.name,
    contentDigest,
    inputs: [attachment],
    connectionBindings: [{ sourceId, bindingRef }],
    devices: [],
    quoteMicros: 0,
    amountMicros: "0",
    currency: "USD",
    expiresAt,
    reversible: false,
    message: file.name,
  };
  try {
    await pauseGoalForDecision(
      deps,
      { goalId, batchId, runId, attemptId: attempt.id, holder: workerId, leaseFence: fence },
      {
        kind: "send",
        owner,
        actionId: randomUUID(),
        producerCallId,
        grantEpoch,
        connectionVersion: epoch,
        request,
      },
    );
  } catch (error) {
    // The wait transaction rolled back. A live attempt must still release its lease.
    if (error instanceof WaitStaleError || error instanceof WaitDeadlinePassedError) return false;
    throw error;
  }
  return true;
}
