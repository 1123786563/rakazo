import { isDeepStrictEqual } from "node:util";
import { goalActionRequestDigest } from "@rakazo/core/node/goal-action-key";
import { Prisma } from "../database/client.js";
import { IsolationError } from "../database/scope.js";
import { ContentDecryptionError } from "../encryption/content-crypto.js";
import type { ContentEncryption, GoalDisplayTitleSpace } from "../encryption/content-encryption.js";
import { openGoalDisplayTitle } from "../encryption/content-encryption.js";
import { readMessageBlocks } from "../threads/message-blocks.js";
import type { SourceMode } from "./bind.js";
import type { GoalActivity } from "./projections/activity.js";
import { readGoalActivity } from "./projections/activity.js";
import type { GoalOverview, WithOverview } from "./projections/overview.js";
import { goalOverviewColumns, overviewOf } from "./projections/overview.js";
import type { GoalSession } from "./scope.js";
import { requireGoalScope } from "./scope.js";

/** A source of a goal as a reader may see it: no binding, routine or cursor reference. */
export interface GoalSourceView {
  readonly sourceId: string;
  readonly mode: SourceMode;
  readonly epoch: bigint;
  readonly enabled: boolean;
}

interface PendingGoalApproval {
  readonly kind: "approval";
  readonly actionId: string;
  readonly runId: string;
  readonly messageId: string;
  readonly approvalVersion: string;
  readonly previewDigest: string;
  readonly expiresAt: string;
  readonly preview: string;
}

/** The whitelisted projection of one goal. */
export interface GoalSnapshot extends GoalActivity, GoalOverview {
  readonly id: string;
  readonly revision: bigint;
  readonly phase: string;
  readonly displayTitle: string | null;
  readonly sources: readonly GoalSourceView[];
  readonly pendingApproval?: PendingGoalApproval;
}

/** Either the current snapshot, or word that the caller's known revision is still current. */
export type GoalRead =
  | { readonly unchanged: true; readonly revision: bigint }
  | { readonly unchanged: false; readonly snapshot: GoalSnapshot };

/**
 * Reads a goal as `session` may see it. The session's scope is proven again before a known
 * revision can match, so a revoked reader is refused rather than told nothing changed.
 */
export async function readGoal(
  tx: Prisma.TransactionClient,
  session: GoalSession,
  goalId: string,
  knownRevision?: bigint,
  encryption?: ContentEncryption,
): Promise<GoalRead> {
  const scope = await requireGoalScope(tx, session, goalId);

  type GoalRow = WithOverview<{
    id: string;
    revision: bigint;
    phase: string;
    generation: bigint;
    grantEpoch: bigint;
    resultVersion: bigint;
    spaceId: string;
    ownerId: string;
    displayTitleCiphertext: string | null;
    dynamic: boolean;
  }>;
  // Control revisions do not advance on every timer, budget, delivery or batch transition.
  // An inactive timer/window matters too: the reader may still have the old active one cached.
  const [goal] = await tx.$queryRaw<GoalRow[]>(Prisma.sql`
    SELECT g.id, g.revision, g.phase, g.generation, g."grantEpoch", g."resultVersion",
           g."spaceId", g."ownerId", g."displayTitleCiphertext", ${goalOverviewColumns},
           (g."resultVersion" > 0 OR g.phase = 'waiting_input'
            OR EXISTS (SELECT 1 FROM goal_batches WHERE "goalId" = g.id)
            OR EXISTS (SELECT 1 FROM goal_timers WHERE "goalId" = g.id)
            OR EXISTS (SELECT 1 FROM goal_budget_windows WHERE "goalId" = g.id)) AS dynamic
      FROM goals g
     WHERE g.id = ${goalId} AND g."spaceId" = ${session.spaceId} AND g."ownerId" = ${session.userId}
       AND g."membershipId" = ${scope.memberId} AND g."threadId" = ${scope.threadId}
       AND g."botId" = ${scope.botId}
  `);
  if (!goal) throw new IsolationError();

  const pendingApproval = await readPendingApproval(tx, session, scope);
  // Approval availability can change without changing the goal's revision.
  if (
    knownRevision !== undefined &&
    knownRevision === goal.revision &&
    !goal.dynamic &&
    !pendingApproval &&
    !(await tx.goalAction.findFirst({
      where: { goalId, waitMessageId: { not: null } },
      select: { actionId: true },
    }))
  ) {
    return { unchanged: true, revision: goal.revision };
  }

  let displayTitle: string | null = null;
  if (goal.displayTitleCiphertext !== null) {
    if (!encryption) {
      throw new ContentDecryptionError(
        "Goal display title cannot be opened without content encryption",
      );
    }
    const titleSpace: GoalDisplayTitleSpace = {
      goalId: goal.id,
      spaceId: goal.spaceId,
      ownerId: goal.ownerId,
      encryption,
    };
    displayTitle = await openGoalDisplayTitle(titleSpace, goal.displayTitleCiphertext);
  }

  const rows = await tx.goalSource.findMany({
    where: { goalId },
    select: { sourceId: true, mode: true, epoch: true, enabled: true },
  });
  const sources: GoalSourceView[] = rows
    .map((row) => ({
      sourceId: row.sourceId,
      mode: row.mode as SourceMode,
      epoch: row.epoch,
      enabled: row.enabled,
    }))
    .sort((a, b) => (a.sourceId < b.sourceId ? -1 : a.sourceId > b.sourceId ? 1 : 0));

  return {
    unchanged: false,
    snapshot: {
      id: goal.id,
      revision: goal.revision,
      phase: goal.phase,
      displayTitle,
      sources,
      ...overviewOf(goal),
      ...(await readGoalActivity(tx, scope, goal)),
      ...(pendingApproval ? { pendingApproval } : {}),
    },
  };
}

type FrozenWait = {
  actionId: string;
  runId: string;
  messageId: string;
  effectId: string;
  grantEpoch: bigint;
  requestHash: string;
  expiresAt: Date;
  request: Prisma.JsonValue;
};

async function readPendingApproval(
  tx: Prisma.TransactionClient,
  session: GoalSession,
  scope: Awaited<ReturnType<typeof requireGoalScope>>,
): Promise<PendingGoalApproval | undefined> {
  const rows = await tx.$queryRaw<FrozenWait[]>`
    SELECT a."actionId", r.id AS "runId", m.id AS "messageId", e.id AS "effectId",
           a."grantEpoch", a."requestHash", (a."expiresAt" AT TIME ZONE 'UTC') AS "expiresAt", e.request
    FROM goals g
    JOIN goal_actions a ON a."goalId" = g.id
    JOIN goal_batches b ON b."goalId" = g.id AND b."batchId" = a."batchId"
    JOIN runs r ON r.id = b."runId"
    JOIN goal_checkpoints c ON c."goalId" = g.id AND c."batchId" = b."batchId"
      AND c."stepKey" = 'wait:' || a."actionId" AND c.version = g."checkpointVersion"
    JOIN messages m ON m.id = a."waitMessageId" AND m."runId" = r.id
    JOIN external_effects e ON e.id = a."effectId" AND e."runId" = r.id
    WHERE g.id = ${scope.goalId} AND g."membershipId" = ${scope.memberId}
      AND g."spaceId" = ${session.spaceId} AND g."ownerId" = ${session.userId}
      AND g."threadId" = ${scope.threadId} AND g."botId" = ${scope.botId}
      AND g.phase IN ('ready', 'running', 'waiting_input')
      AND (g."endsAt" IS NULL OR g."endsAt" > clock_timestamp())
      AND a.state = 'pending' AND a."grantEpoch" = g."grantEpoch" AND a."grantEpoch" > 0
      AND a."expiresAt" > clock_timestamp()
      AND b.state = 'open' AND b.generation = g.generation AND c.generation = b.generation
      AND r.trigger = 'goal' AND r.status = 'waiting_input'
      AND r."leaseOwner" IS NULL AND r."leaseExpiresAt" IS NULL
      AND r."threadId" = g."threadId" AND r."spaceId" = g."spaceId"
      AND r."userId" = g."ownerId" AND r."botId" = g."botId"
      AND m."threadId" = r."threadId" AND m."botId" = r."botId" AND m.role = 'bot'
      AND e."spaceId" = g."spaceId" AND e.kind = 'post_to_group' AND e.status = 'intended'
      AND c.progress->>'artifactRef' = m.id
      AND c.progress->>'digest' = 'ap1:' || a."requestHash"
      AND a."intentRef" = c.progress->>'digest'
      AND EXISTS (
        SELECT 1
        FROM goal_sources s
        WHERE s."goalId" = g.id AND s.enabled
        HAVING jsonb_agg(jsonb_build_object('sourceId', s."sourceId", 'bindingRef', s."bindingRef")
                         ORDER BY s."sourceId") @> (c.progress->'connectionBindings')
           AND jsonb_agg(jsonb_build_object('sourceId', s."sourceId", 'bindingRef', s."bindingRef")
                         ORDER BY s."sourceId") <@ (c.progress->'connectionBindings')
           AND count(*) = CASE WHEN jsonb_typeof(c.progress->'connectionBindings') = 'array'
                               THEN jsonb_array_length(c.progress->'connectionBindings') END
      )
      AND NOT EXISTS (
        SELECT 1
        FROM goal_sources s
        LEFT JOIN connections conn ON conn.id = s."bindingRef"
          AND conn.status = 'connected' AND conn."userId" = g."ownerId"
        WHERE s."goalId" = g.id AND s.enabled
          AND (conn.id IS NULL OR s.epoch <> a."connectionVersion")
      )
      AND e.request->'connectionBindings' = c.progress->'connectionBindings'
    LIMIT 2
  `;
  const [wait] = rows;
  if (!wait || rows.length !== 1 || !isObject(wait.request)) return;
  if (goalActionRequestDigest(wait.request) !== wait.requestHash) return;
  const message = await tx.message.findFirst({
    where: {
      id: wait.messageId,
      runId: wait.runId,
      threadId: scope.threadId,
      botId: scope.botId,
      role: "bot",
    },
    select: { id: true, blocks: true },
  });
  if (!message) return;
  const { blocks, intact } = readMessageBlocks(message);
  if (!intact || blocks.length !== 1) return;
  const [ask] = blocks;
  if (
    ask?.kind !== "ask" ||
    ask.status !== "pending" ||
    ask.approvalEffectId !== wait.effectId ||
    typeof ask.detail !== "string" ||
    !matchesFrozenPreview(ask.detail, wait.request, wait.expiresAt)
  )
    return;
  return {
    kind: "approval",
    actionId: wait.actionId,
    runId: wait.runId,
    messageId: wait.messageId,
    approvalVersion: wait.grantEpoch.toString(),
    previewDigest: `ap1:${wait.requestHash}`,
    expiresAt: wait.expiresAt.toISOString(),
    preview: ask.detail,
  };
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function previewRecipient(value: unknown) {
  if (!isObject(value) || typeof value.id !== "string" || typeof value.label !== "string") return;
  return { id: value.id, label: value.label };
}

function matchesFrozenPreview(preview: string, request: Record<string, unknown>, expiresAt: Date) {
  const destination = previewRecipient(request.destination);
  if (!destination || typeof request.artifact !== "string") return false;
  const at = request.artifact.lastIndexOf("@");
  const version = Number(request.artifact.slice(at + 1));
  if (
    at < 1 ||
    !Number.isSafeInteger(version) ||
    version <= 0 ||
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
      artifact: { name: request.artifact.slice(0, at), version },
      amount: { micros: request.amountMicros, currency: request.currency },
      expiresAt: request.expiresAt,
      reversible: request.reversible,
    });
  } catch {
    return false;
  }
}
