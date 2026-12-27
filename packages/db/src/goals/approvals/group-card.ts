import { isDeepStrictEqual } from "node:util";
import { ATTACHMENT_MAX_BYTES } from "@rakazo/contracts";
import { goalActionRequestDigest } from "@rakazo/core/node/goal-action-key";
import { HIDDEN_ARTIFACT_MIME_TYPES } from "../../artifacts/artifact-versions.js";
import { Prisma } from "../../database/client.js";
import { readMessageBlocks } from "../../threads/message-blocks.js";

import type { GoalScope, GoalSession } from "../scope.js";

export type GroupApprovalScope = Readonly<{
  goalId: string;
  spaceId: string;
  ownerId: string;
  membershipId: string;
  botId: string;
  groupId: string;
  grantEpoch: string;
}>;

export function matchesGroupScope(
  grant: GroupApprovalScope,
  session: GoalSession,
  scope: GoalScope,
  epoch: bigint,
  request: unknown,
) {
  return (
    grant.spaceId === session.spaceId &&
    grant.ownerId === session.userId &&
    grant.goalId === scope.goalId &&
    grant.membershipId === scope.memberId &&
    grant.botId === scope.botId &&
    grant.grantEpoch === String(epoch) &&
    isGroupPost(request) &&
    request.recipient === grant.groupId
  );
}

export function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

// An input revision names a frozen input and its version: `name@version` (e.g. "p1@2"), read the
// way the approval preview reads an artifact revision: a non-empty name before the last `@` and a
// positive whole version within the safe integer range.
const MAX_SAFE_VERSION = 9007199254740991n;

export function isInputRevision(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const version = value.slice(value.lastIndexOf("@") + 1);
  return (
    value.lastIndexOf("@") > 0 &&
    /^[1-9][0-9]{0,18}$/.test(version) &&
    BigInt(version) <= MAX_SAFE_VERSION
  );
}

function previewRecipient(value: unknown) {
  if (!isObject(value) || typeof value.id !== "string" || typeof value.label !== "string") return;
  return { id: value.id, label: value.label };
}

function matchesFrozenPreview(
  preview: string,
  request: Record<string, unknown>,
  expiresAt: Date,
  artifactName?: string,
) {
  const destination = previewRecipient(request.destination);
  if (!destination || !isInputRevision(request.artifact)) return false;
  const at = request.artifact.lastIndexOf("@");
  const version = Number(request.artifact.slice(at + 1));
  if (
    typeof request.amountMicros !== "string" ||
    typeof request.currency !== "string" ||
    typeof request.reversible !== "boolean" ||
    typeof request.expiresAt !== "string" ||
    Date.parse(request.expiresAt) !== expiresAt.getTime()
  )
    return false;
  const recipients = Array.isArray(request.recipients)
    ? request.recipients.map(previewRecipient)
    : null;
  if (
    recipients?.some((recipient) => !recipient) ||
    (!recipients && request.recipients !== undefined)
  )
    return false;
  try {
    return isDeepStrictEqual(JSON.parse(preview), {
      destination,
      impact: recipients
        ? { kind: "recipients", recipients }
        : { kind: "destination", label: destination.label },
      artifact: { name: artifactName ?? request.artifact.slice(0, at), version },
      amount: { micros: request.amountMicros, currency: request.currency },
      expiresAt: request.expiresAt,
      reversible: request.reversible,
    });
  } catch {
    return false;
  }
}

export function isGroupPost(
  request: unknown,
): request is Record<string, unknown> & { tool: "post_to_group" } {
  return isObject(request) && request.tool === "post_to_group";
}

// Only a scoped approval must be dispatchable. Lock the selected version against a change of
// producer and its root against new versions before groupPostInputHoldsIn checks the latest
// revision and inbox digest in a fresh statement.
export async function lockGroupPostFileIn(
  tx: Prisma.TransactionClient,
  grant: GroupApprovalScope,
  runId: string,
  request: unknown,
): Promise<boolean> {
  if (!isGroupPost(request) || typeof request.artifactId !== "string") return false;
  const [file] = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT f.id FROM artifacts f
    JOIN artifacts root ON root.id = COALESCE(f."rootArtifactId", f.id)
      AND root."rootArtifactId" IS NULL AND root.version = 1 AND root."memberUserId" IS NULL
      AND root."spaceId" = f."spaceId" AND root."groupId" = f."groupId" AND root."botId" = f."botId"
    WHERE f.id = ${request.artifactId} AND f."runId" = ${runId} AND f."botId" = ${grant.botId}
      AND f."spaceId" = ${grant.spaceId} AND f."groupId" = ${grant.groupId}
      AND f."userId" = ${grant.ownerId} AND f."memberUserId" IS NULL
      AND f.size BETWEEN 0 AND ${ATTACHMENT_MAX_BYTES}
      AND f."mimeType" NOT IN (${Prisma.join(HIDDEN_ARTIFACT_MIME_TYPES)})
    FOR UPDATE OF root FOR SHARE OF f
  `;
  return !!file;
}

export function approvalCardPreview(
  card: { id: string; blocks: unknown },
  wait: { effectId: string; expiresAt: Date },
  request: Record<string, unknown>,
  answered: boolean,
  artifactName?: string,
): string | undefined {
  const { blocks, intact } = readMessageBlocks(card);
  const [ask] = blocks;
  if (
    !intact ||
    blocks.length !== 1 ||
    ask?.kind !== "ask" ||
    ask.approvalEffectId !== wait.effectId ||
    typeof ask.detail !== "string" ||
    !matchesFrozenPreview(ask.detail, request, wait.expiresAt, artifactName)
  )
    return;
  if (
    isGroupPost(request) &&
    (!isObject(request.destination) ||
      ask.text !== request.destination.label ||
      ask.detailFormat !== "text" ||
      ask.input !== undefined ||
      !Array.isArray(ask.actions) ||
      ask.actions.length !== 2 ||
      ask.actions[0]?.id !== "allow" ||
      ask.actions[1]?.id !== "deny")
  )
    return;
  if (answered) {
    if (
      ask.status !== "answered" ||
      ask.answer !== "allow" ||
      !isDeepStrictEqual(ask.selectedIds, ["allow"])
    )
      return;
  } else if (ask.status !== "pending") return;
  return ask.detail;
}

/**
 * A group card names one attachment twice. The inbox identifies the received bytes while the
 * preview names their stored revision. Prove the correspondence again before each state change.
 * Callers check the request digest, grant and the full set of live source bindings.
 */
export async function groupPostInputHoldsIn(
  tx: Prisma.TransactionClient,
  goalId: string,
  actionId: string,
  request: Record<string, unknown>,
  stage: "read" | "answer" | "dispatch",
): Promise<boolean> {
  const { message, currency, expiresAt, connectionBindings, inputs } = request;
  if (
    typeof message !== "string" ||
    !message ||
    message.trim() !== message ||
    typeof currency !== "string" ||
    !/^[A-Z]{3}$/.test(currency) ||
    typeof expiresAt !== "string" ||
    !Array.isArray(inputs) ||
    inputs.length !== 1 ||
    !Array.isArray(connectionBindings) ||
    !connectionBindings.every((entry) => isObject(entry) && Object.keys(entry).length === 2)
  )
    return false;

  // A member upload remains readable and deniable. A scoped approval has already locked a
  // run-produced file, so only the branch requiring the inbox digest can match it.
  const key = `goal-wait:${goalActionRequestDigest({ goalId, actionId })}`;
  const state =
    stage === "dispatch"
      ? Prisma.sql`a.state IN ('approved', 'sending')`
      : Prisma.sql`a.state = 'pending' AND e.status = 'intended' AND r.status = 'waiting_input'
        AND r."leaseOwner" IS NULL AND r."leaseExpiresAt" IS NULL`;
  const [row] = await tx.$queryRaw<
    Array<{
      messageId: string;
      effectId: string;
      runId: string;
      grantEpoch: bigint;
      expiresAt: Date;
      groupId: string;
      label: string;
      name: string;
      version: number;
      artifactId: string;
      family: string;
      hash: string;
      inputRef: string | null;
    }>
  >`
    SELECT m.id AS "messageId", e.id AS "effectId", r.id AS "runId", a."grantEpoch",
           a."expiresAt" AT TIME ZONE 'UTC' AS "expiresAt", t.id AS "groupId", t.name AS label,
           f.id AS "artifactId", COALESCE(f."rootArtifactId", f.id) AS family, f.name, f.version,
           f.hash, i."inputRef"
    FROM goal_actions a
    JOIN goals g ON g.id = a."goalId"
    JOIN goal_batches b ON b."goalId" = g.id AND b."batchId" = a."batchId"
      AND b.generation = g.generation AND b.state = 'open'
    JOIN runs r ON r.id = b."runId" AND r.trigger = 'goal' AND r."spaceId" = g."spaceId"
      AND r."userId" = g."ownerId" AND r."botId" = g."botId" AND r."threadId" = g."threadId"
    JOIN messages m ON m.id = a."waitMessageId" AND m."runId" = r.id AND m.role = 'bot'
      AND m."threadId" = r."threadId" AND m."botId" = r."botId"
    JOIN external_effects e ON e.id = a."effectId" AND e."runId" = r.id AND e."spaceId" = g."spaceId"
      AND e.kind = 'post_to_group' AND e."idempotencyKey" = ${key}
    JOIN goal_checkpoints c ON c."goalId" = g.id AND c."batchId" = b."batchId"
      AND c.generation = b.generation AND c."stepKey" = 'wait:' || a."actionId" AND c."schemaVersion" = 1
    JOIN goal_inbox i ON i."goalId" = g.id AND i."batchId" = b."batchId" AND i.generation = b.generation
      AND i.state = 'attached' AND i.kind = 'change'
    JOIN goal_sources s ON s."goalId" = g.id AND s."sourceId" = i."sourceId" AND s.enabled
      AND s.epoch = i.epoch AND s.epoch = a."connectionVersion"
    JOIN artifacts f ON f.id = e.request->>'artifactId' AND f."spaceId" = r."spaceId"
      AND f."userId" = r."userId" AND f."memberUserId" IS NULL
      AND ((f."runId" = r.id AND f."botId" = r."botId" AND f.hash = i."payloadHash")
        OR (${stage !== "dispatch"} AND f."runId" IS NULL AND f."botId" IS NULL
          AND i."inputRef" = f.name || '@' || f.version::text))
    JOIN chat_groups t ON t.id = f."groupId" AND t."spaceId" = g."spaceId" AND t."archivedAt" IS NULL
    JOIN chat_group_members gm ON gm."groupId" = t.id AND gm."botId" = r."botId"
    WHERE a."goalId" = ${goalId} AND a."actionId" = ${actionId}
      AND a."intentRef" = 'ap1:' || a."requestHash"
      AND ${state}
      AND i.seq > 0 AND ((s.mode = 'append' AND i."sourceVersion" IS NULL)
        OR (s.mode IN ('snapshot', 'delta') AND i."sourceVersion" > 0))
      AND c.progress->>'artifactRef' = m.id AND c.progress->>'digest' = a."intentRef"
      AND jsonb_typeof(c.progress->'producerCallId') = 'string' AND btrim(c.progress->>'producerCallId') <> ''
      AND c.progress->'connectionBindings' = e.request->'connectionBindings'
      AND c.progress->'inputs' = jsonb_build_array(i."inputRef")
      AND c.progress->'inputRefs' = jsonb_build_array(jsonb_build_object(
        'sourceId', i."sourceId", 'seq', i.seq::text, 'epoch', i.epoch::text,
        'sourceVersion', i."sourceVersion"::text))
      AND NOT EXISTS (
        SELECT 1 FROM artifacts newer WHERE newer."rootArtifactId" = COALESCE(f."rootArtifactId", f.id)
          AND newer.version > f.version
      )
      AND NOT EXISTS (
        SELECT 1 FROM goal_inbox other WHERE other."goalId" = g.id AND other."batchId" = b."batchId"
          AND other.state = 'attached' AND other.seq <> i.seq
      )
      ${stage === "read" ? Prisma.empty : Prisma.sql`FOR SHARE OF i, f, m, t, gm`}
  `;
  if (!row || row.version < 1 || !row.name || !/^[0-9a-f]{64}$/.test(row.hash)) return false;
  const revision = `${row.name}@${row.version}`;
  if (row.inputRef !== `sha256:${row.hash}` && row.inputRef !== revision) return false;
  if (
    !isDeepStrictEqual(request, {
      tool: "post_to_group",
      args: { group_id: row.groupId, message },
      destination: { id: row.groupId, label: row.label },
      recipient: row.groupId,
      artifact: revision,
      attachment: revision,
      artifactId: row.artifactId,
      artifactFamilyId: row.family,
      artifactVersion: row.version,
      contentDigest: row.hash,
      inputs: [row.inputRef],
      connectionBindings,
      message,
      devices: [],
      amountMicros: "0",
      quoteMicros: 0,
      currency,
      expiresAt,
      reversible: false,
    })
  )
    return false;

  // The read projection opens and checks the pending card itself. SQL cannot see sealed blocks.
  if (stage === "read") return true;
  const card = await tx.message.findUnique({
    where: { id: row.messageId },
    select: { id: true, blocks: true },
  });
  if (!card) return false;
  if (!approvalCardPreview(card, row, request, stage === "dispatch")) return false;
  if (stage === "answer") return true;
  const decisions = await tx.goalJournal.findMany({
    where: {
      goalId,
      subjectRef: actionId,
      actorKind: "member",
      disposition: "ready",
      reason: "approve",
    },
    select: { ruleVersion: true, inputHash: true },
    take: 2,
  });
  const approvalVersion = String(row.grantEpoch);
  return (
    decisions.length === 1 &&
    decisions[0]?.ruleVersion === approvalVersion &&
    decisions[0].inputHash ===
      goalActionRequestDigest({
        kind: "goal.answer.v1",
        goalId,
        runId: row.runId,
        messageId: row.messageId,
        actionId,
        approvalVersion,
        previewDigest: `ap1:${goalActionRequestDigest(request)}`,
        decision: "approve",
      })
  );
}
