import { goalJobKey } from "@rakazo/adapter-kit";
import { disabledBuiltinToolSet } from "@rakazo/contracts";
import { goalActionRequestDigest } from "@rakazo/core/node/goal-action-key";
import { APPROVAL_EXPIRED_RESULT, Prisma, readMessageBlocks, runAsSystem } from "@rakazo/db";
import type { FrozenApprovalRequest } from "../approvals/goal-preview.js";
import { buildApprovalPreview } from "../approvals/goal-preview.js";
import type { ApprovedGroupGrant } from "./approved-group-grant.js";
import type { OriginalAction } from "./tool-receipt.js";

export type GroupDecision = OriginalAction & {
  batchId: string;
  generation: bigint;
  messageId: string;
  requestHash: string;
  effectKey: string;
  receiptRef: string | null;
  state:
    | "approved"
    | "confirmed"
    | "sending"
    | "uncertain"
    | "denied"
    | "expired"
    | "failed"
    | "invalidated";
  unsentReason?: "expired" | "authorization_changed";
};

export function groupDecisionDeclined(decision: GroupDecision) {
  return decision.state === "denied" || decision.state === "expired";
}

const expiredResult = { outcome: "not_started", reason: "expired" };
const revokedResult = { outcome: "not_started", reason: "authorization_changed" };

/** Only a server-recorded decision in the claimed batch can select this path. */
export async function readGroupDecision(
  db: Pick<Prisma.TransactionClient, "$queryRaw">,
  runId: string,
  grant: ApprovedGroupGrant,
  batch: "open" | "closed" | "aborted" = "open",
) {
  const { goalId, spaceId, ownerId, membershipId, botId, groupId, grantEpoch } = grant;
  // Cancelling a Run can abort its batch without changing the goal or grant epoch.
  const scope =
    batch === "aborted"
      ? Prisma.sql`b.generation <= g.generation AND a."grantEpoch" <= g."grantEpoch"
        AND r.status='cancelled' AND r."leaseOwner" IS NULL AND r."leaseExpiresAt" IS NULL`
      : Prisma.sql`b.generation=g.generation AND a."grantEpoch"=g."grantEpoch"`;
  const [row, duplicate] = await runAsSystem(
    "read the answered group card",
    () =>
      db.$queryRaw<
        Array<
          GroupDecision & {
            inputHash: string;
            disabledBuiltinTools: string[];
            expired: boolean;
            unsent: boolean;
          }
        >
      >`
      SELECT a."goalId", a."batchId", b.generation, a."actionId", a."effectId", a.attempt,
        a."waitMessageId" AS "messageId", a."requestHash", a."receiptRef", a.state,
        e."idempotencyKey" AS "effectKey", j."inputHash",
        bot."disabledBuiltinTools", a."expiresAt" <= clock_timestamp() AS expired,
        (a."receiptRef" IS NULL
          AND a."intentRef"='ap1:' || a."requestHash" AND e."batchActions" IS NULL
          AND e.request->>'tool'='post_to_group' AND e.request->'args'->>'group_id'=${groupId}
          AND e.request->'destination'->>'id'=${groupId} AND e.request->'devices'='[]'::jsonb
          AND e.request->'quoteMicros'='0'::jsonb AND e.request->'amountMicros'='"0"'::jsonb
          AND (
            (a.state='approved' AND e.status='approved' AND a.attempt=0 AND e.result IS NULL)
            OR (a.state='sending' AND e.status='executing' AND a.attempt>0 AND e.result IS NULL)
            OR a.state IN ('failed','invalidated')
          )) IS TRUE AS unsent
      FROM goals g
      JOIN bots bot ON bot.id=g."botId" AND bot."spaceId"=g."spaceId"
      JOIN goal_batches b ON b."goalId"=g.id
      JOIN runs r ON r.id=b."runId" AND r."threadId"=g."threadId" AND r.trigger='goal'
        AND r."spaceId"=g."spaceId" AND r."botId"=g."botId" AND r."userId"=g."ownerId"
      JOIN goal_actions a ON a."goalId"=g.id AND a."batchId"=b."batchId"
      JOIN external_effects e ON e.id=a."effectId" AND e."runId"=r.id AND e."spaceId"=g."spaceId"
      JOIN goal_journal j ON j."goalId"=g.id AND j."subjectRef"=a."actionId"
        AND j.disposition='ready' AND j."ruleVersion"=a."grantEpoch"::text
      WHERE b."runId"=${runId} AND b.state=${batch} AND g.id=${goalId}
        AND g."ownerId"=${ownerId} AND g."botId"=${botId} AND g."membershipId"=${membershipId}
        AND g."spaceId"=${spaceId} AND a."grantEpoch"::text=${grantEpoch} AND g."policyRef"='read' AND ${scope}
        AND e.kind='post_to_group' AND e.request->>'recipient'=${groupId} AND a."waitMessageId" IS NOT NULL
        AND ((j.reason='approve' AND j."actorKind"='member'
          AND (a.state IN ('approved','sending','uncertain')
            OR (a.state='confirmed' AND a.attempt>0 AND a."receiptRef" IS NOT NULL
              AND e.status='completed' AND e.result->>'outcome'='applied')
            OR (a.state='invalidated' AND e.status='denied' AND a."receiptRef" IS NULL
              AND e.result=${JSON.stringify(revokedResult)}::jsonb)
            OR (a.state='failed' AND e.status='completed' AND a.attempt>0 AND a."receiptRef" IS NULL
              AND e.result=${JSON.stringify(expiredResult)}::jsonb)))
          OR (e.status='denied' AND a.attempt=0 AND a."receiptRef" IS NULL
            AND a."intentRef"='ap1:' || a."requestHash" AND (
              (a.state='denied' AND e.result IS NULL AND j.reason='deny' AND j."actorKind"='member')
              OR (a.state='expired' AND e.result=${JSON.stringify(APPROVAL_EXPIRED_RESULT)}::jsonb
                AND j.reason='expired' AND j."actorKind"='system'))))
      LIMIT 2
      ${batch === "open" ? Prisma.empty : Prisma.sql`FOR UPDATE OF a,e FOR SHARE OF bot,g,b,r`}
    `,
  );
  if (!row || duplicate) return;
  const { inputHash, disabledBuiltinTools, expired, unsent, ...decision } = row;
  // A disabled tool is a definitive refusal. A missing file or a failed read is not.
  if (unsent) {
    if (decision.state === "invalidated" || batch === "aborted")
      decision.unsentReason = "authorization_changed";
    else if (expired) decision.unsentReason = "expired";
    else if (disabledBuiltinToolSet(disabledBuiltinTools).has("post_to_group"))
      decision.unsentReason = "authorization_changed";
  }
  if (decision.state === "failed" && decision.unsentReason !== "expired") return;
  if (decision.state === "invalidated" && !decision.unsentReason) return;
  const { actionId, messageId, requestHash, effectKey } = decision;
  if (effectKey !== `goal-wait:${goalActionRequestDigest({ goalId, actionId })}`) return;
  const declined = groupDecisionDeclined(decision);
  if (decision.unsentReason || declined || decision.state === "confirmed") {
    const answer = {
      kind: decision.state === "expired" ? "goal.expire.v1" : "goal.answer.v1",
      goalId,
      runId,
      messageId,
      actionId,
      approvalVersion: grantEpoch,
      previewDigest: `ap1:${requestHash}`,
      decision: declined ? "deny" : "approve",
    };
    if (inputHash !== goalActionRequestDigest(answer)) return;
  }
  return decision;
}

/** The caller locked the original decision. Only a live successor or a permanently
 * cancelled Run can settle a free post, and only in the absence of dispatch evidence. */
export async function settleUnsentGroupIn(
  tx: Prisma.TransactionClient,
  decision: GroupDecision,
  grant: ApprovedGroupGrant,
  holder:
    | { runId: string; attemptId: string; workerId: string; fence: number }
    | { runId: string; cancelled: true },
) {
  const { goalId, batchId, generation, actionId, effectId, messageId, requestHash, attempt } =
    decision;
  const { runId } = holder;
  // A takeover can commit its fence and be cancelled before startAttempt inserts a row.
  const authorized =
    "cancelled" in holder
      ? Prisma.sql`r.status='cancelled' AND r."leaseOwner" IS NULL AND r."leaseExpiresAt" IS NULL`
      : Prisma.sql`r.status='running' AND r."leaseOwner"=${holder.workerId} AND r."leaseFence"=${holder.fence}
        AND r."leaseExpiresAt" > (clock_timestamp() AT TIME ZONE 'UTC')
        AND EXISTS (SELECT 1 FROM attempts t WHERE t."runId"=r.id AND t.fence=r."leaseFence"
          AND t.id=${holder.attemptId} AND t.status='running' AND t."finishedAt" IS NULL FOR SHARE OF t)`;
  const revoked = decision.unsentReason === "authorization_changed";
  const dispatchKey =
    attempt > 0n
      ? goalJobKey({ stage: "attempt", workId: `tool/${effectId}`, generation: String(attempt) })
          .key
      : null;
  const [bound, duplicate] = await tx.$queryRaw<Array<{ request: FrozenApprovalRequest }>>`
    SELECT e.request FROM goal_actions a
    JOIN external_effects e ON e.id=a."effectId" AND e."runId"=${runId}
    JOIN runs r ON r.id=e."runId"
    JOIN messages m ON m.id=a."waitMessageId" AND m."runId"=r.id AND m."threadId"=r."threadId"
      AND m."botId"=r."botId" AND m.role='bot' AND m."authorUserId" IS NULL
    JOIN goal_checkpoints p ON p."goalId"=a."goalId" AND p."batchId"=a."batchId" AND p.generation=${generation}
      AND p."stepKey"='wait:' || a."actionId" AND p.progress->>'artifactRef'=m.id
      AND p.progress->>'digest'=a."intentRef" AND p."schemaVersion"=1
    WHERE a."goalId"=${goalId} AND a."batchId"=${batchId} AND a."actionId"=${actionId}
      AND a."effectId"=${effectId} AND a."waitMessageId"=${messageId} AND a."requestHash"=${requestHash}
      AND (${revoked} OR a."expiresAt" <= clock_timestamp())
      AND ${authorized}
      AND EXISTS (SELECT 1 FROM attempts prior WHERE prior."runId"=r.id AND prior.fence<r."leaseFence"
        AND prior.status='waiting_input' AND prior."finishedAt" IS NOT NULL)
      AND NOT EXISTS (SELECT 1 FROM graphile_worker._private_jobs WHERE key=${dispatchKey})
      AND NOT EXISTS (SELECT 1 FROM threads target
        WHERE target."groupId"=${grant.groupId} AND target."spaceId"=r."spaceId"
        AND (EXISTS (SELECT 1 FROM messages post WHERE post."threadId"=target.id
          AND post."clientNonce"='group-post:' || e."idempotencyKey")
          OR EXISTS (SELECT 1 FROM pruned_message_nonces n WHERE n."threadId"=target.id
            AND n."clientNonce"='group-post:' || e."idempotencyKey")))
    LIMIT 2 FOR SHARE OF m
  `;
  if (
    !decision.unsentReason ||
    !bound ||
    duplicate ||
    goalActionRequestDigest(bound.request) !== requestHash
  )
    return false;
  const { preview } = buildApprovalPreview(bound.request);
  const card = await tx.message.findUniqueOrThrow({
    where: { id: messageId },
    select: { id: true, blocks: true },
  });
  const { blocks, intact } = readMessageBlocks(card);
  const [ask] = blocks;
  if (
    !intact ||
    blocks.length !== 1 ||
    ask?.kind !== "ask" ||
    ask.status !== "answered" ||
    ask.approvalEffectId !== effectId ||
    ask.answer !== "allow" ||
    ask.selectedIds?.length !== 1 ||
    ask.selectedIds[0] !== "allow" ||
    ask.text !== preview.destination.label ||
    ask.detail !== JSON.stringify(preview)
  )
    return false;
  if (decision.state === "failed" || decision.state === "invalidated") return true;
  await tx.goalAction.update({
    where: { effectId, goalId, batchId, attempt, state: decision.state, receiptRef: null },
    data: { state: revoked ? "invalidated" : "failed" },
  });
  await tx.externalEffect.update({
    where: {
      id: effectId,
      runId,
      idempotencyKey: decision.effectKey,
      status: decision.state === "sending" ? "executing" : "approved",
      result: { equals: Prisma.DbNull },
    },
    data: revoked
      ? { status: "denied", result: revokedResult }
      : { status: "completed", result: expiredResult },
  });
  return true;
}
