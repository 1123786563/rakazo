import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { ATTACHMENT_MAX_BYTES, disabledBuiltinToolSet, GROUP_MEMBER_MIN } from "@rakazo/contracts";
import { BOT_MESSAGE_MAX_LENGTH, messageBlockForArtifact } from "@rakazo/core";
import { goalActionRequestDigest } from "@rakazo/core/node/goal-action-key";
import type { Artifact, Prisma } from "@rakazo/db";
import {
  currentDbContext,
  HIDDEN_ARTIFACT_MIME_TYPES,
  lockGoalForWork,
  readMessageBlocks,
  runAsSystem,
  runAsSystemInTransaction,
  runAsTenant,
} from "@rakazo/db";
import { buildApprovalPreview } from "../approvals/goal-preview.js";
import { postToGroup } from "../bots/group-post.js";
import type { ExecutorDeps } from "../runs/executor/executor-deps.js";
import type { ApprovedGroupGrant } from "./approved-group-grant.js";
import type { DispatchPolicy } from "./dispatch-permission.js";
import { ToolExecutionRefused } from "./tool-execution.js";
import type { OriginalAction } from "./tool-receipt.js";
import { bindToolReceipt } from "./tool-receipt.js";
import type { GoalToolService } from "./tool-service.js";

type Tx = Prisma.TransactionClient;
type Mode = "policy" | "send" | "lookup";
type Approval = OriginalAction & {
  runId: string;
  batchId: string;
  threadId: string;
  messageId: string;
  groupThreadId: string;
  groupName: string;
  grantEpoch: bigint;
  generation: bigint;
  connectionVersion: bigint;
  disabledBuiltinTools: string[];
  request: Prisma.JsonObject;
  requestHash: string;
  expiresAt: Date;
  inputHash: string;
  state: string;
  status: string;
  receiptRef: string | null;
  result: Prisma.JsonObject | null;
  inputRefs: unknown;
};

function keyOf({ goalId, actionId }: Pick<OriginalAction, "goalId" | "actionId">) {
  return `goal-wait:${goalActionRequestDigest({ goalId, actionId })}`;
}

// Hold the room and enough active seats until this read or finalization commits.
export async function lockReadableApprovalGroupIn(
  tx: Tx,
  { spaceId, groupId }: ApprovedGroupGrant,
) {
  const members = await tx.$queryRaw<{ id: string }[]>`
    SELECT b.id FROM chat_groups room
    JOIN chat_group_members gm ON gm."groupId" = room.id
    JOIN bots b ON b.id = gm."botId" AND b."spaceId" = room."spaceId"
    WHERE room.id = ${groupId} AND room."spaceId" = ${spaceId}
      AND room."archivedAt" IS NULL AND b."archivedAt" IS NULL
    ORDER BY b.id LIMIT ${GROUP_MEMBER_MIN} FOR SHARE OF room,gm,b
  `;
  return members.length === GROUP_MEMBER_MIN;
}

// Only the member's answer to this exact card grants approval. In particular a reused effect
// key or an "answered" ask on its own says nothing about what the member decided.
async function originalApproval(tx: Tx, grant: ApprovedGroupGrant, key: string, lookup: boolean) {
  const { spaceId, ownerId, membershipId, botId, groupId, goalId, grantEpoch } = grant;
  if (!lookup && !(await lockGoalForWork(tx, goalId))) return;
  const [row, other] = await tx.$queryRaw<Approval[]>`
    SELECT a."goalId", a."actionId", a."effectId", a.attempt, a."batchId", a.state, a."receiptRef",
      a."requestHash", a."grantEpoch", a."connectionVersion", a."expiresAt" AT TIME ZONE 'UTC' AS "expiresAt",
      b.generation, r.id AS "runId", r."threadId", m.id AS "messageId", e.status, e.result, e.request,
      j."inputHash", p.progress->'inputRefs' AS "inputRefs", bot."disabledBuiltinTools",
      room.name AS "groupName", target.id AS "groupThreadId"
    FROM goals g
    JOIN space_members sm ON sm.id=g."membershipId" AND sm."spaceId"=g."spaceId" AND sm."userId"=g."ownerId"
    JOIN "member" org ON org."organizationId"=sm."organizationId" AND org."userId"=sm."userId"
    JOIN "user" u ON u.id=sm."userId" AND u."deactivatedAt" IS NULL AND NOT u."accountTeardownStarted"
    JOIN threads chat ON chat.id=g."threadId" AND chat."spaceId"=g."spaceId"
      AND chat."memberUserId"=g."ownerId" AND chat."memberBotId"=g."botId" AND chat."groupId" IS NULL
    JOIN goal_batches b ON b."goalId"=g.id
    JOIN runs r ON r.id=b."runId" AND r."spaceId"=g."spaceId" AND r."userId"=g."ownerId"
      AND r."threadId"=chat.id AND r."botId"=g."botId" AND r.trigger='goal'
    JOIN goal_actions a ON a."goalId"=g.id AND a."batchId"=b."batchId"
    JOIN external_effects e ON e.id=a."effectId" AND e."spaceId"=g."spaceId" AND e."runId"=r.id
    JOIN messages m ON m.id=a."waitMessageId" AND m."runId"=r.id AND m."threadId"=chat.id
      AND m."botId"=g."botId" AND m.role='bot' AND m."authorUserId" IS NULL
    JOIN goal_checkpoints p ON p."goalId"=g.id AND p."batchId"=b."batchId" AND p.generation=b.generation
      AND p."stepKey"='wait:' || a."actionId" AND p.progress->>'artifactRef'=m.id
      AND p.progress->>'digest'=a."intentRef" AND p.progress->'inputs'=e.request->'inputs'
      AND p.progress->'connectionBindings'=e.request->'connectionBindings'
    JOIN goal_journal j ON j."goalId"=g.id AND j."subjectRef"=a."actionId"
      AND j."ruleVersion"=a."grantEpoch"::text AND j."actorKind"='member'
      AND j.reason='approve' AND j.disposition='ready'
    JOIN bots bot ON bot.id=g."botId" AND bot."spaceId"=g."spaceId"
    JOIN chat_groups room ON room.id=${groupId} AND room."spaceId"=g."spaceId"
    JOIN threads target ON target."groupId"=room.id AND target."spaceId"=g."spaceId"
      AND target.id<>chat.id AND target."memberUserId" IS NULL AND target."memberBotId" IS NULL
    WHERE g.id=${goalId} AND g."spaceId"=${spaceId} AND g."ownerId"=${ownerId}
      AND g."membershipId"=${membershipId} AND g."botId"=${botId} AND a."grantEpoch"::text=${grantEpoch}
      AND a."intentRef"='ap1:' || a."requestHash" AND e."idempotencyKey"=${key}
      AND NOT EXISTS (SELECT 1 FROM pruned_message_nonces n
        WHERE n."threadId"=target.id AND n."clientNonce"='group-post:' || e."idempotencyKey")
      AND e.kind='post_to_group' AND e.request->>'tool'='post_to_group' AND e."batchActions" IS NULL
      -- A removed sender cannot post or resolve an uncertain attempt. The owner can
      -- still verify an already confirmed receipt in a group they can open.
      AND ((${lookup} AND a.state='confirmed') OR EXISTS (
        SELECT 1 FROM chat_group_members gm
        WHERE gm."botId"=bot.id AND gm."groupId"=room.id FOR SHARE
      ))
      AND (${lookup} OR (g."grantEpoch"=a."grantEpoch" AND g."policyRef"='read'
        AND b.state='open' AND g.generation=b.generation AND g.phase IN ('ready','running')
        AND bot.access='space' AND bot."archivedAt" IS NULL AND room."archivedAt" IS NULL))
    LIMIT 2 FOR SHARE OF sm,org,u,chat,g,b,r,a,e,m,bot,room,target
  `;
  if (!row || other || keyOf(row) !== key) return;
  const { runId, messageId, actionId, requestHash } = row;
  const decision = {
    kind: "goal.answer.v1",
    goalId,
    runId,
    messageId,
    actionId,
    approvalVersion: grantEpoch,
    previewDigest: `ap1:${requestHash}`,
    decision: "approve",
  };
  if (
    goalActionRequestDigest(decision) !== row.inputHash ||
    goalActionRequestDigest(row.request) !== requestHash
  )
    return;
  return row;
}

// New versions reference the root by foreign key. Its update lock conflicts with their key-share
// lock. Read the latest version in a fresh statement after waiting for any prior writer.
async function groupFile(tx: Tx, grant: ApprovedGroupGrant, row: Approval, historical: boolean) {
  const { spaceId, ownerId, groupId, botId } = grant;
  const { artifactId, artifactFamilyId } = row.request;
  if (typeof artifactId !== "string" || typeof artifactFamilyId !== "string") return;
  const [root] = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM artifacts WHERE id=${artifactFamilyId} AND "rootArtifactId" IS NULL
      AND "spaceId"=${spaceId} AND "groupId"=${groupId} AND "memberUserId" IS NULL
      AND "botId"=${botId} AND version=1 FOR UPDATE
  `;
  if (!root) return;
  type File = Pick<
    Artifact,
    "id" | "name" | "version" | "mimeType" | "size" | "hash" | "storageKey"
  >;
  const [file] = await tx.$queryRaw<File[]>`
    SELECT id, name, version, "mimeType", size, hash, "storageKey"
    FROM artifacts WHERE "runId"=${row.runId} AND id=${artifactId} AND COALESCE("rootArtifactId", id)=${root.id}
      AND "spaceId"=${spaceId} AND "groupId"=${groupId} AND "memberUserId" IS NULL
      AND "botId"=${botId} AND "userId"=${ownerId}
      AND (${historical} OR id=(SELECT id FROM artifacts WHERE COALESCE("rootArtifactId",id)=${root.id}
        ORDER BY version DESC LIMIT 1))
    FOR SHARE
  `;
  if (
    !file ||
    file.size < 0 ||
    file.size > ATTACHMENT_MAX_BYTES ||
    HIDDEN_ARTIFACT_MIME_TYPES.some((type) => type === file.mimeType)
  )
    return;
  return file;
}

async function currentInputs(tx: Tx, grant: ApprovedGroupGrant, row: Approval) {
  const { goalId, spaceId, ownerId } = grant;
  const { inputs, connectionBindings } = row.request;
  if (
    !Array.isArray(inputs) ||
    !inputs.every((ref): ref is string => typeof ref === "string") ||
    !Array.isArray(connectionBindings)
  )
    return;
  const sources = await tx.$queryRaw<
    Array<{ sourceId: string; bindingRef: string; epoch: bigint; connected: boolean }>
  >`
    SELECT s."sourceId", s."bindingRef", s.epoch, EXISTS (
      SELECT 1 FROM connections c WHERE c.id=s."bindingRef" AND c."spaceId"=${spaceId}
        AND c."userId"=${ownerId} AND c.status='connected' FOR SHARE
    ) AS connected
    FROM goal_sources s WHERE s."goalId"=${goalId} AND s.enabled ORDER BY s."sourceId" FOR SHARE
  `;
  const version = sources[0]?.epoch;
  if (
    !version ||
    version !== row.connectionVersion ||
    connectionBindings.length !== sources.length ||
    sources.some(
      ({ sourceId, bindingRef, epoch, connected }) =>
        !connected ||
        epoch !== version ||
        !connectionBindings.some((binding) => isDeepStrictEqual(binding, { sourceId, bindingRef })),
    )
  )
    return;
  const events = await tx.$queryRaw<Array<{ inputRef: string; payloadHash: string; ref: unknown }>>`
    SELECT "inputRef", "payloadHash", jsonb_build_object(
      'sourceId', "sourceId", 'seq', seq::text, 'epoch', epoch::text, 'sourceVersion', "sourceVersion"::text
    ) AS ref FROM goal_inbox
    WHERE "goalId"=${goalId} AND "batchId"=${row.batchId} AND generation=${row.generation}
      AND state='attached' AND "inputRef"=ANY(${inputs}::text[]) AND epoch=${version}
      AND "sourceId"=ANY(${sources.map((source) => source.sourceId)}::text[])
    ORDER BY seq FOR SHARE
  `;
  if (
    !isDeepStrictEqual(
      events.map((event) => event.inputRef),
      inputs,
    ) ||
    !isDeepStrictEqual(
      events.map((event) => event.ref),
      row.inputRefs,
    ) ||
    !events.some(
      ({ inputRef, payloadHash }) =>
        (inputRef === row.request.attachment || inputRef === `sha256:${payloadHash}`) &&
        payloadHash === row.request.contentDigest,
    )
  )
    return;
  return version;
}

async function currentLease(tx: Tx, row: Approval, sending: boolean) {
  const [lease, duplicate] = await tx.$queryRaw<
    Array<{ owner: string; fence: number; attemptId: string }>
  >`
    SELECT r."leaseOwner" AS owner, r."leaseFence" AS fence, t.id AS "attemptId"
    FROM runs r JOIN attempts t ON t."runId"=r.id AND t.fence=r."leaseFence"
    WHERE r.id=${row.runId} AND r.status='running' AND t.status='running'
      AND r."leaseOwner" IS NOT NULL AND t."finishedAt" IS NULL
      AND EXISTS (SELECT 1 FROM attempts prior WHERE prior."runId"=r.id
        AND prior.fence<t.fence AND prior.status='waiting_input' AND prior."finishedAt" IS NOT NULL)
    LIMIT 2 FOR SHARE OF r,t
  `;
  if (
    !lease?.owner ||
    duplicate ||
    (sending &&
      (row.result?.runFence !== lease.fence || row.result.runAttemptId !== lease.attemptId))
  )
    return;
  const [live] = await tx.$queryRaw<{ id: string }[]>`
    SELECT r.id FROM runs r JOIN goals g ON g.id=${row.goalId}
    WHERE r.id=${row.runId} AND r."leaseExpiresAt" > (clock_timestamp() AT TIME ZONE 'UTC')
      AND (g."endsAt" IS NULL OR g."endsAt" > (clock_timestamp() AT TIME ZONE 'UTC'))
      AND (${row.state === "confirmed"} OR ${row.expiresAt.toISOString()}::timestamptz > clock_timestamp())
  `;
  return live && lease;
}

function stateMatches(row: Approval, mode: Mode) {
  const { state, status, result, receiptRef, attempt } = row;
  if (state === "approved")
    return (
      mode === "policy" &&
      status === "approved" &&
      attempt === 0n &&
      result === null &&
      receiptRef === null
    );
  if (attempt <= 0n) return false;
  if (state === "confirmed")
    return (
      (mode === "policy" || mode === "lookup") &&
      status === "completed" &&
      !!receiptRef &&
      result?.outcome === "applied"
    );
  if (receiptRef !== null) return false;
  // An inconclusive lookup may already have replaced the dispatch marker with the generic
  // uncertain result. Only a matching durable message can settle it, never another send.
  if ((mode === "lookup" || mode === "policy") && state === "uncertain" && status === "uncertain")
    return (
      result?.dispatchedAttempt === String(attempt) ||
      (result?.uncertain === true && result.dispatchedAttempt === undefined)
    );
  if (state !== "sending" || status !== "executing") return false;
  return mode === "send" || mode === "lookup"
    ? result?.dispatchedAttempt === String(attempt)
    : result === null;
}

async function checkedPost(tx: Tx, grant: ApprovedGroupGrant, key: string, mode: Mode) {
  const lookup = mode === "lookup";
  const row = await originalApproval(tx, grant, key, lookup);
  if (!row || !stateMatches(row, mode)) return;
  const { goalId, actionId, effectId, attempt, runId, threadId, request, requestHash } = row;
  const { spaceId, botId, groupId } = grant;
  const { message, currency, inputs, connectionBindings } = request;
  if (
    typeof message !== "string" ||
    !message ||
    message.trim() !== message ||
    message.length > BOT_MESSAGE_MAX_LENGTH ||
    typeof currency !== "string" ||
    !/^[A-Z]{3}$/.test(currency)
  )
    return;

  // A later revision cannot replace the bytes that were already posted.
  const historical = lookup || row.state === "confirmed" || row.state === "uncertain";
  if (historical && !(await lockReadableApprovalGroupIn(tx, grant))) return;
  // Disabling new posts must not prevent checking a previous delivery.
  if (!historical && disabledBuiltinToolSet(row.disabledBuiltinTools).has("post_to_group")) return;
  const file = await groupFile(tx, grant, row, historical);
  if (!file) return;
  const attachment = `${file.name}@${file.version}`;
  const { destination } = request;
  if (
    !destination ||
    typeof destination !== "object" ||
    Array.isArray(destination) ||
    typeof destination.label !== "string" ||
    !destination.label.trim()
  )
    return;
  // Verify the recorded label on readback. A new post still requires the current group name.
  const group = { id: groupId, name: historical ? destination.label : row.groupName };
  // Rebuild only the one supported product request. Extra arguments (including payment, device
  // or recipient overrides) have no meaning here and cannot survive this comparison.
  const expected = {
    tool: "post_to_group",
    args: { group_id: group.id, message },
    destination: { id: group.id, label: group.name },
    recipient: group.id,
    message,
    attachment,
    artifact: attachment,
    artifactId: file.id,
    artifactFamilyId: request.artifactFamilyId,
    artifactVersion: file.version,
    contentDigest: file.hash,
    inputs,
    connectionBindings,
    devices: [],
    amountMicros: "0",
    quoteMicros: 0,
    currency,
    expiresAt: row.expiresAt.toISOString().replace(".000Z", "Z"),
    reversible: false,
  };
  if (!isDeepStrictEqual(request, expected)) return;
  // The approvalEffectId is sealed in storage. Only the Prisma read opens the original ask.
  const card = await tx.message.findUnique({
    where: { id: row.messageId },
    select: { id: true, blocks: true },
  });
  if (!card) return;
  const { blocks, intact } = readMessageBlocks(card);
  const [ask] = blocks;
  if (
    !intact ||
    blocks.length !== 1 ||
    ask?.kind !== "ask" ||
    ask.status !== "answered" ||
    ask.approvalEffectId !== effectId ||
    ask.answer !== "allow" ||
    !isDeepStrictEqual(ask.selectedIds, ["allow"]) ||
    ask.text !== group.name ||
    ask.detail !== JSON.stringify(buildApprovalPreview(expected).preview)
  )
    return;

  const connectionVersion = lookup ? row.connectionVersion : await currentInputs(tx, grant, row);
  if (!connectionVersion) return;
  const policy: DispatchPolicy = {
    grantEpoch: row.grantEpoch,
    connectionVersion,
    recipient: group.id,
    attachment,
    devices: [],
    quoteMicros: 0n,
    remainingMicros: 0n,
  };
  const needsLease = !lookup && row.state !== "uncertain";
  const lease = needsLease ? await currentLease(tx, row, mode === "send") : undefined;
  if (needsLease && !lease) return;
  return {
    original: { goalId, actionId, effectId, attempt },
    requestHash,
    effectKey: key,
    run: { id: runId, threadId, spaceId, botId },
    lease,
    group,
    message,
    file,
    groupThreadId: row.groupThreadId,
    policy,
    receiptRef: row.receiptRef,
  };
}

type CheckedPost = NonNullable<Awaited<ReturnType<typeof checkedPost>>>;

async function readPostId(db: Pick<Tx, "message">, post: CheckedPost) {
  const { groupThreadId: threadId, effectKey, run, group, file, message } = post;
  const stored = await db.message.findUnique({
    where: {
      threadId_clientNonce: { threadId, clientNonce: `group-post:${effectKey}` },
      role: "bot",
      botId: run.botId,
      runId: null,
      authorUserId: null,
      thread: { spaceId: run.spaceId, groupId: group.id },
    },
    select: { id: true, blocks: true },
  });
  if (
    !stored ||
    (post.receiptRef !== null && post.receiptRef !== stored.id) ||
    !isDeepStrictEqual(stored.blocks, [
      { kind: "text", text: message },
      messageBlockForArtifact(file),
    ])
  )
    return;
  return stored.id;
}

function matchesAction({ original }: CheckedPost, action: OriginalAction) {
  return (
    original.goalId === action.goalId &&
    original.actionId === action.actionId &&
    original.attempt === action.attempt &&
    original.effectId === action.effectId
  );
}

function receipt(post: CheckedPost, source: "lookup" | "send", receiptRef: string) {
  const { original, requestHash, effectKey } = post;
  return bindToolReceipt(source, {
    ...original,
    requestHash,
    effectKey,
    outcome: "applied",
    receiptRef,
  });
}

/** This host can finish the owner's existing approval. It cannot propose new group actions. */
export interface ApprovedGroupTool extends GoalToolService {
  verifyAttachment(action: OriginalAction, signal: AbortSignal): Promise<boolean>;
}
export function createApprovedGroupTool(
  grant: ApprovedGroupGrant,
  deps: Pick<ExecutorDeps, "prisma" | "events" | "artifacts">,
): ApprovedGroupTool {
  const { prisma, events, artifacts } = deps;
  const scope = { ...grant };
  const { spaceId, ownerId: userId, botId, goalId } = scope;
  const owner = { spaceId, userId };

  function inScope() {
    const caller = currentDbContext();
    return caller?.kind !== "tenant" || (caller.spaceId === spaceId && caller.userId === userId);
  }

  async function snapshot(
    key: string,
    mode: "send" | "lookup" | "policy",
    signal: AbortSignal,
    matches: (post: CheckedPost) => boolean,
  ) {
    if (!inScope() || !artifacts?.getBounded) return;
    signal.throwIfAborted();
    const post = await runAsSystem("verify the original approved group post", () =>
      prisma.$transaction((tx) => checkedPost(tx, scope, key, mode)),
    );
    if (!post || !matches(post)) return;
    signal.throwIfAborted();
    const { run, file } = post;
    const context = { ...owner, botId, runId: run.id, operationId: key, traceId: run.id, signal };
    const bytes = await runAsTenant(owner, () =>
      artifacts.getBounded!(file.storageKey, context, file.size),
    );
    signal.throwIfAborted();
    if (
      bytes.length !== file.size ||
      createHash("sha256").update(bytes).digest("hex") !== file.hash
    )
      return;
    return post;
  }

  return {
    spaceId,
    async verifyAttachment(action, signal) {
      return !!(await snapshot(keyOf(action), "policy", signal, (candidate) =>
        matchesAction(candidate, action),
      ));
    },
    async readCurrentPolicy(tx, identity) {
      if (!inScope() || identity.goalId !== goalId || !artifacts?.getBounded) return null;
      const post = await checkedPost(tx, scope, keyOf(identity), "policy");
      if (
        !post ||
        post.original.effectId !== identity.effectId ||
        post.original.actionId !== identity.actionId
      )
        return null;
      if (post.receiptRef && !(await readPostId(tx, post))) return null;
      return post.policy;
    },
    async authorizeRecovered() {
      // A claim job has no Run lease of its own.
      return false;
    },
    async send({ effectKey, input }, signal) {
      const hash = goalActionRequestDigest(input);
      const post = await snapshot(
        effectKey,
        "send",
        signal,
        (candidate) => candidate.requestHash === hash,
      );
      if (!post?.lease) return;
      const runLease = { runId: post.run.id, owner: post.lease.owner, fence: post.lease.fence };
      return runAsTenant(owner, async () => {
        const result = await postToGroup(
          { prisma, events, runLease },
          post.run,
          post.group,
          {
            deliveryKey: effectKey,
            message: post.message,
            files: [messageBlockForArtifact(post.file)],
          },
          async (tx, threadId) => {
            signal.throwIfAborted();
            const current = await runAsSystemInTransaction(
              tx,
              "authorize the exact group message before writing",
              () => checkedPost(tx, scope, effectKey, "send"),
            );
            if (threadId !== post.groupThreadId || !isDeepStrictEqual(current, post))
              throw new ToolExecutionRefused("authorization_changed");
            signal.throwIfAborted();
          },
        );
        if ("error" in result || signal.aborted) return;
        const id = await readPostId(prisma, post);
        if (!id || id !== result.messageId) return;
        const verified = receipt(post, "send", id);
        if (verified.outcome === "applied") return verified;
      });
    },
    async lookup(action) {
      if (action.goalId !== goalId) return;
      const post = await snapshot(
        keyOf(action),
        "lookup",
        AbortSignal.timeout(60_000),
        (candidate) => matchesAction(candidate, action),
      );
      if (!post) return;
      // Attachment I/O ran outside the transaction. Check the group again before reading the post.
      const id = await runAsTenant(owner, () =>
        prisma.$transaction(async (tx) => {
          if (!(await lockReadableApprovalGroupIn(tx, scope))) return;
          return readPostId(tx, post);
        }),
      );
      if (id) return receipt(post, "lookup", id);
    },
  };
}
