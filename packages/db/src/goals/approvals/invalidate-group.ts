import { goalJobKey } from "@rakazo/adapter-kit";
import { goalActionRequestDigest } from "@rakazo/core/node/goal-action-key";
import { Prisma } from "../../database/client.js";
import { runAsSystemInTransaction } from "../../database/row-security.js";
import { ContentDecryptionError } from "../../encryption/content-crypto.js";
import { approvalCardPreview } from "./group-card.js";

type GroupApproval = {
  goalId: string;
  actionId: string;
  effectId: string;
  runId: string;
  messageId: string;
  targetId: string;
  attempt: bigint;
  expiresAt: Date;
  approvalVersion: string;
  approvals: string[];
  requestHash: string;
  request: Record<string, unknown>;
  effectKey: string;
};

async function hasOriginalApproval(tx: Prisma.TransactionClient, row: GroupApproval) {
  const { goalId, actionId, runId, messageId, approvalVersion, requestHash } = row;
  const approval = {
    kind: "goal.answer.v1",
    goalId,
    runId,
    messageId,
    actionId,
    approvalVersion,
    previewDigest: `ap1:${requestHash}`,
    decision: "approve",
  };
  if (
    row.approvals.length !== 1 ||
    row.approvals[0] !== goalActionRequestDigest(approval) ||
    row.effectKey !== `goal-wait:${goalActionRequestDigest({ goalId, actionId })}` ||
    goalActionRequestDigest(row.request) !== requestHash
  )
    return false;
  try {
    const card = await tx.message.findUnique({
      where: { id: messageId },
      select: { id: true, blocks: true },
    });
    return !!card && !!approvalCardPreview(card, row, row.request, true);
  } catch (error) {
    if (error instanceof ContentDecryptionError) return false;
    throw error;
  }
}

type GroupRemoval = { groupId: string; botIds: string[] };

/** Answers and dispatch lock the sender's private chat before checking the group.
 * Never wait on that chat while holding the group. A skipped lock aborts the edit,
 * which can wait without the group lock and then read the membership afresh. */
export async function lockGroupApprovalChatsIn(
  tx: Prisma.TransactionClient,
  spaceId: string,
  { groupId, botIds }: GroupRemoval,
  mode: "try" | "wait",
) {
  return runAsSystemInTransaction(tx, "lock private group approval chats", async () => {
    const [busy] = await tx.$queryRaw<Array<{ id: string }>>`
      WITH senders AS (
        SELECT DISTINCT chat.id FROM threads chat
        JOIN goals g ON g."threadId"=chat.id AND g."spaceId"=chat."spaceId"
          AND g."ownerId"=chat."memberUserId" AND g."botId"=chat."memberBotId"
        JOIN chat_group_members gm ON gm."botId"=g."botId" AND gm."groupId"=${groupId}
        JOIN goal_batches b ON b."goalId"=g.id AND b.state='open'
        JOIN goal_actions a ON a."goalId"=g.id AND a."batchId"=b."batchId"
        JOIN external_effects e ON e.id=a."effectId" AND e."spaceId"=g."spaceId" AND e."runId"=b."runId"
        WHERE chat."spaceId"=${spaceId} AND chat."groupId" IS NULL AND g."botId"=ANY(${botIds}::text[])
          AND e.kind='post_to_group' AND e.request->>'recipient'=gm."groupId"
      ), locked AS (
        SELECT t.id FROM threads t JOIN senders s ON s.id=t.id
        ORDER BY t.id FOR UPDATE OF t ${mode === "try" ? Prisma.sql`SKIP LOCKED` : Prisma.empty}
      )
      SELECT id FROM senders s WHERE NOT EXISTS (SELECT 1 FROM locked WHERE id=s.id) LIMIT 1
    `;
    return !busy;
  });
}

/** A settings change covers the bot's chats across groups. A membership removal
 * covers only the removed senders and the group locked by the editing member. */
export async function invalidateGroupApprovalsIn(
  tx: Prisma.TransactionClient,
  spaceId: string,
  scope: string | GroupRemoval,
) {
  const sender =
    typeof scope === "string"
      ? Prisma.sql`g."botId"=${scope}`
      : Prisma.sql`g."botId"=ANY(${scope.botIds}::text[]) AND target."groupId"=${scope.groupId}`;
  await runAsSystemInTransaction(tx, "revoke unsent group approvals", async () => {
    const rows = await tx.$queryRaw<GroupApproval[]>`
      SELECT g.id AS "goalId", a."actionId", a."effectId", r.id AS "runId", m.id AS "messageId",
        target.id AS "targetId", a.attempt, a."expiresAt" AT TIME ZONE 'UTC' AS "expiresAt",
        a."grantEpoch"::text AS "approvalVersion", a."requestHash", e.request, e."idempotencyKey" AS "effectKey",
        ARRAY(SELECT CASE WHEN j."actorKind"='member' AND j.reason='approve' THEN j."inputHash" ELSE '' END
          FROM goal_journal j
          WHERE j."goalId"=g.id AND j."subjectRef"=a."actionId" AND j."ruleVersion"=a."grantEpoch"::text
            AND j.disposition='ready' AND j.reason IN ('approve','deny','expired') LIMIT 2) AS approvals
      FROM goals g
      JOIN space_members sm ON sm.id=g."membershipId" AND sm."spaceId"=g."spaceId" AND sm."userId"=g."ownerId"
      JOIN threads chat ON chat.id=g."threadId" AND chat."spaceId"=g."spaceId"
        AND chat."memberUserId"=g."ownerId" AND chat."memberBotId"=g."botId" AND chat."groupId" IS NULL
      JOIN goal_batches b ON b."goalId"=g.id AND b.generation=g.generation AND b.state='open'
      JOIN runs r ON r.id=b."runId" AND r.trigger='goal' AND r."threadId"=chat.id
        AND r."spaceId"=g."spaceId" AND r."userId"=g."ownerId" AND r."botId"=g."botId"
      JOIN goal_actions a ON a."goalId"=g.id AND a."batchId"=b."batchId" AND a."grantEpoch"=g."grantEpoch"
      JOIN external_effects e ON e.id=a."effectId" AND e."runId"=r.id AND e."spaceId"=g."spaceId"
      JOIN messages m ON m.id=a."waitMessageId" AND m."runId"=r.id AND m."threadId"=chat.id
        AND m."botId"=r."botId" AND m.role='bot' AND m."authorUserId" IS NULL
      JOIN goal_checkpoints p ON p."goalId"=g.id AND p."batchId"=b."batchId" AND p.generation=b.generation
        AND p."stepKey"='wait:' || a."actionId" AND p."schemaVersion"=1
        AND p.progress->>'artifactRef'=m.id AND p.progress->>'digest'=a."intentRef"
        AND p.progress->'inputs'=e.request->'inputs' AND p.progress->'connectionBindings'=e.request->'connectionBindings'
      JOIN threads target ON target."groupId"=e.request->>'recipient' AND target."spaceId"=g."spaceId"
      WHERE g."spaceId"=${spaceId} AND ${sender} AND g."policyRef"='read'
        AND g.phase IN ('ready','running') AND r.status IN ('queued','leased','running')
        AND EXISTS (SELECT 1 FROM attempts t WHERE t."runId"=r.id AND t.fence<=r."leaseFence"
          AND t.status='waiting_input' AND t."finishedAt" IS NOT NULL)
        AND a."intentRef"='ap1:' || a."requestHash" AND a."receiptRef" IS NULL AND e.result IS NULL
        AND ((a.state='approved' AND a.attempt=0 AND e.status='approved')
          OR (a.state='sending' AND a.attempt>0 AND e.status='executing'))
        AND e.kind='post_to_group' AND e."batchActions" IS NULL AND e.request->>'tool'='post_to_group'
        AND e.request->'destination'->>'id'=target."groupId" AND e.request->'recipients' IS NULL
        AND e.request->'args'=jsonb_build_object('group_id', target."groupId", 'message', e.request->'message')
        AND e.request->>'attachment'=e.request->>'artifact' AND e.request->'payment' IS NULL
        AND e.request->'devices'='[]'::jsonb AND e.request->'quoteMicros'='0'::jsonb
        AND e.request->'amountMicros'='"0"'::jsonb
      ORDER BY g.id, a."actionId" FOR SHARE OF g,b,r FOR UPDATE OF a,e FOR SHARE OF m
    `;
    for (const row of rows) {
      if (!(await hasOriginalApproval(tx, row))) continue;
      const { effectId, attempt } = row;

      // Check again after locking. Even before claim, a dispatch job for the first
      // attempt would contradict the recorded state.
      let key: string;
      try {
        key = goalJobKey({
          stage: "attempt",
          workId: `tool/${effectId}`,
          generation: String(attempt || 1n),
        }).key;
      } catch (error) {
        if (error instanceof TypeError) continue;
        throw error;
      }
      const nonce = `group-post:${row.effectKey}`;
      const [sent] = await tx.$queryRaw<{ sent: number }[]>`
        SELECT 1 AS sent FROM graphile_worker._private_jobs WHERE key=${key}
        UNION ALL SELECT 1 FROM messages WHERE "threadId"=${row.targetId} AND "clientNonce"=${nonce}
        UNION ALL SELECT 1 FROM pruned_message_nonces WHERE "threadId"=${row.targetId} AND "clientNonce"=${nonce}
        LIMIT 1
      `;
      if (sent) continue;
      await tx.goalAction.update({
        where: {
          effectId,
          attempt,
          state: attempt === 0n ? "approved" : "sending",
          receiptRef: null,
        },
        data: { state: "invalidated" },
      });
      await tx.externalEffect.update({
        where: {
          id: effectId,
          runId: row.runId,
          idempotencyKey: row.effectKey,
          status: attempt === 0n ? "approved" : "executing",
          result: { equals: Prisma.DbNull },
        },
        data: {
          status: "denied",
          result: { outcome: "not_started", reason: "authorization_changed" },
        },
      });
    }
  });
}
