import { ACTIVE_RUN_STATUSES, ClientError, isRecord } from "@rakazo/core";
import { Prisma } from "../database/client.js";
import { currentDbContext } from "../database/row-security.js";
import { publishGoalChangeIn } from "./signal.js";

export type GoalRetentionPolicy = {
  readonly removeBody: boolean;
  readonly keepUnsettled: true;
};
export interface GoalRetainedRefs {
  readonly goalId: string;
  readonly actions: readonly {
    readonly actionId: string;
    readonly effectId: string | null;
    readonly receiptRef: string | null;
  }[];
  readonly deliveries: readonly {
    readonly deliveryKey: string;
    readonly recipientKey: string;
    readonly channel: string;
    readonly actionId: string | null;
    readonly receiptRef: string | null;
  }[];
  readonly callIds: readonly string[];
}

type LockedGoal = {
  id: string;
  spaceId: string;
  ownerId: string;
  membershipId: string;
  botId: string | null;
  threadId: string | null;
  phase: string;
};

async function eraseMessageEvents(
  tx: Prisma.TransactionClient,
  goal: LockedGoal,
  refs: { id: string }[],
) {
  if (goal.threadId === null || !refs.length) return;
  const messageIds = new Set(refs.map(({ id }) => id));
  // An event can predate the message's run. Read the same sealed payload as replay:
  // the plaintext messageId alongside it is only a query hint.
  const pageSize = 200;
  let after = -1;
  for (;;) {
    const events = await tx.event.findMany({
      where: {
        spaceId: goal.spaceId,
        threadId: goal.threadId,
        seq: { gt: after },
        type: {
          in: [
            "thread.message.created",
            "thread.message.updated",
            "thread.cloud_agent",
            "thread.call.ended",
            "group.handoff",
          ],
        },
      },
      select: { id: true, seq: true, payload: true },
      orderBy: { seq: "asc" },
      take: pageSize,
    });
    const ids = events.flatMap(({ id, payload }) =>
      isRecord(payload) &&
      typeof payload.messageId === "string" &&
      messageIds.has(payload.messageId)
        ? [id]
        : [],
    );
    if (ids.length) {
      await tx.$executeRaw`
        UPDATE events SET payload = '{}'::jsonb
        WHERE "spaceId" = ${goal.spaceId} AND "threadId" = ${goal.threadId}
          AND id = ANY(${ids}::text[])
      `;
    }
    if (events.length < pageSize) return;
    after = events.at(-1)!.seq;
  }
}

async function eraseRunContent(tx: Prisma.TransactionClient, goal: LockedGoal): Promise<void> {
  const runs = await tx.$queryRaw<{ id: string; taskId: string }[]>`
    SELECT r.id, r."taskId" FROM goal_batches b JOIN runs r ON r.id = b."runId"
    WHERE b."goalId" = ${goal.id} AND r.trigger = 'goal'
      AND r."spaceId" = ${goal.spaceId} AND r."threadId" = ${goal.threadId}
      AND r."botId" = ${goal.botId} AND r."userId" = ${goal.ownerId}
  `;
  const runMatch = runs.length
    ? Prisma.sql`m."runId" IN (${Prisma.join(runs.map(({ id }) => id))})`
    : Prisma.sql`false`;
  // An empty message can still have earlier copies in the log. History pruning
  // can also remove the entire row before a newer edit, leaving only the goal's ref.
  const eventRefs = await tx.$queryRaw<{ id: string }[]>`
    WITH refs AS (
      SELECT progress->>'artifactRef' AS id FROM goal_checkpoints WHERE "goalId" = ${goal.id}
      UNION ALL SELECT "inputRef" FROM goal_inbox WHERE "goalId" = ${goal.id}
      UNION ALL SELECT "intentRef" FROM goal_actions WHERE "goalId" = ${goal.id}
      UNION ALL SELECT "waitMessageId" FROM goal_actions WHERE "goalId" = ${goal.id}
      UNION ALL SELECT "bodyRef" FROM goal_outbox WHERE "goalId" = ${goal.id}
    ), targets AS (
      SELECT m.id FROM messages m JOIN threads t ON m."threadId" = t.id
      WHERE t.id = ${goal.threadId} AND t."spaceId" = ${goal.spaceId}
        AND (${runMatch} OR m.id IN (SELECT id FROM refs))
    ), erased AS (
      UPDATE messages m
      SET blocks = '[{"kind":"text","text":""}]'::jsonb, "searchTokens" = '{}',
          "toolHistory" = NULL, "replyQuote" = NULL, "replyQuotes" = NULL,
          "cartedAt" = NULL, "cartEntries" = '[]'::jsonb, "pinnedAt" = NULL
      WHERE m.id IN (SELECT id FROM targets)
        AND (m.blocks IS DISTINCT FROM '[{"kind":"text","text":""}]'::jsonb
          OR m."searchTokens" IS DISTINCT FROM '{}'::integer[]
          OR m."toolHistory" IS NOT NULL OR m."replyQuote" IS NOT NULL
          OR m."replyQuotes" IS NOT NULL OR m."cartedAt" IS NOT NULL
          OR m."cartEntries" IS DISTINCT FROM '[]'::jsonb OR m."pinnedAt" IS NOT NULL)
    )
    SELECT id FROM targets
    UNION SELECT id FROM refs WHERE id IS NOT NULL
  `;
  await eraseMessageEvents(tx, goal, eventRefs);
  if (runs.length === 0) return;

  const runIds = Prisma.join(runs.map(({ id }) => id));
  const taskIds = Prisma.join(runs.map(({ taskId }) => taskId));
  const prompt = `goal:${goal.id}`;
  await tx.$executeRaw`
    UPDATE events SET payload = '{}'::jsonb
    WHERE "spaceId" = ${goal.spaceId} AND "threadId" = ${goal.threadId}
      AND "runId" IN (${runIds}) AND payload IS DISTINCT FROM '{}'::jsonb
  `;
  await tx.$executeRaw`
    UPDATE tasks SET prompt = ${prompt}, "routineScript" = NULL, "codeModeActivity" = NULL
    WHERE id IN (${taskIds})
      AND (prompt IS DISTINCT FROM ${prompt} OR "routineScript" IS NOT NULL OR "codeModeActivity" IS NOT NULL)
  `;
  await tx.$executeRaw`
    UPDATE runs SET checkpoint = NULL, error = NULL
    WHERE id IN (${runIds}) AND (checkpoint IS NOT NULL OR error IS NOT NULL)
  `;
  await tx.$executeRaw`
    UPDATE attempts SET error = NULL WHERE "runId" IN (${runIds}) AND error IS NOT NULL
  `;
}

export async function purgeGoalIn(
  tx: Prisma.TransactionClient,
  goalId: string,
  policy: GoalRetentionPolicy,
  asOf: Date,
): Promise<GoalRetainedRefs> {
  const context = currentDbContext();
  if (!context) throw new Error("purgeGoalIn requires system context");
  if (context.kind !== "system")
    throw new ClientError("FORBIDDEN", "System context required", "FORBIDDEN");
  if (
    !policy ||
    typeof policy !== "object" ||
    Array.isArray(policy) ||
    typeof policy.removeBody !== "boolean" ||
    policy.keepUnsettled !== true
  ) {
    throw new ClientError("BAD_REQUEST", "Invalid retention policy", "invalid_retention_policy");
  }
  if (!(asOf instanceof Date) || !Number.isFinite(asOf.getTime())) {
    throw new ClientError("BAD_REQUEST", "Invalid retention cutoff", "invalid_as_of");
  }

  // Take the chat before the goal, so event appends cannot race the paged replay scan.
  if (policy.removeBody) {
    await tx.$queryRaw`
      SELECT t.id FROM threads t JOIN goals g ON g."threadId" = t.id AND g."spaceId" = t."spaceId"
      WHERE g.id = ${goalId} FOR NO KEY UPDATE OF t
    `;
  }
  const [goal] = await tx.$queryRaw<LockedGoal[]>`
    SELECT id, "spaceId", "ownerId", "membershipId", "botId", "threadId", phase
    FROM goals WHERE id = ${goalId} FOR UPDATE
  `;
  if (!goal) throw new ClientError("NOT_FOUND", "Goal not found", "goal_not_found");

  const stop =
    goal.phase === "stopped"
      ? await tx.goalJournal.findFirst({
          where: { goalId, disposition: "stopped" },
          orderBy: { createdAt: "asc" },
          select: { createdAt: true },
        })
      : null;
  if (!stop) throw new ClientError("CONFLICT", "Goal is not stopped", "goal_not_stopped");
  if (stop.createdAt > asOf) {
    throw new ClientError("CONFLICT", "Goal retention is not due", "retention_not_due");
  }

  const [activity] = await tx.$queryRaw<{ busy: boolean }[]>`
    SELECT EXISTS (
      SELECT 1 FROM goal_batches b LEFT JOIN runs r ON r.id = b."runId"
      WHERE b."goalId" = ${goalId}
        AND (b.state = 'open' OR r.status IN (${Prisma.join([...ACTIVE_RUN_STATUSES])}))
      UNION ALL SELECT 1 FROM goal_timers WHERE "goalId" = ${goalId} AND state = 'armed'
      UNION ALL SELECT 1 FROM goal_actions WHERE "goalId" = ${goalId} AND state IN ('pending', 'approved')
      UNION ALL SELECT 1 FROM goal_outbox WHERE "goalId" = ${goalId}
        AND (state IN ('pending', 'deferred') OR (state = 'sending' AND "leaseUntil" > clock_timestamp()))
    ) AS busy
  `;
  if (activity?.busy) throw new ClientError("CONFLICT", "Goal still has active work", "goal_busy");

  await tx.$executeRaw`
    UPDATE goal_sources SET enabled = false, "cursorRef" = NULL, "ruleRef" = NULL, "replayUntil" = NULL
    WHERE "goalId" = ${goalId}
      AND (enabled OR "cursorRef" IS NOT NULL OR "ruleRef" IS NOT NULL OR "replayUntil" IS NOT NULL)
  `;
  if (await tx.goalSource.count({ where: { goalId, enabled: true } })) {
    throw new ClientError("CONFLICT", "Goal still has enabled sources", "goal_busy");
  }

  if (policy.removeBody) {
    if (goal.threadId !== null) await eraseRunContent(tx, goal);
    await tx.$executeRaw`
      UPDATE goal_inbox SET "inputRef" = NULL,
        state = CASE WHEN state IN ('gap', 'ready', 'held') THEN 'obsolete' ELSE state END
      WHERE "goalId" = ${goalId} AND ("inputRef" IS NOT NULL OR state IN ('gap', 'ready', 'held'))
    `;
    await tx.$executeRaw`
      DELETE FROM goal_inbox_quote_snapshots WHERE "goalId" = ${goalId}
    `;
    await tx.$executeRaw`
      UPDATE goals SET "instructionRef" = 'purged:v1', "displayTitleCiphertext" = NULL
      WHERE id = ${goalId}
        AND ("instructionRef" IS DISTINCT FROM 'purged:v1' OR "displayTitleCiphertext" IS NOT NULL)
    `;
    if (goal.threadId !== null) {
      await tx.$executeRaw`
        UPDATE threads
        SET "historyCompactionSummary" = NULL, "historyCompactedUpToSeq" = NULL,
          "historyCompactionRetryAfterSeq" = NULL,
          "historyCompactionGeneration" = "historyCompactionGeneration" + 1
        WHERE id = ${goal.threadId} AND "spaceId" = ${goal.spaceId}
      `;
      await tx.$executeRaw`UPDATE goals SET "threadId" = NULL WHERE id = ${goalId}`;
      await publishGoalChangeIn(tx, {
        spaceId: goal.spaceId,
        memberId: goal.membershipId,
      });
    }
  }

  const actions = await tx.$queryRaw<GoalRetainedRefs["actions"]>`
    SELECT "actionId", "effectId", "receiptRef" FROM goal_actions
    WHERE "goalId" = ${goalId} AND (state IN ('sending', 'uncertain') OR "receiptRef" IS NOT NULL)
    ORDER BY "actionId"
  `;
  const deliveries = await tx.$queryRaw<GoalRetainedRefs["deliveries"]>`
    SELECT "deliveryKey", "recipientKey", channel, "actionId", "receiptRef" FROM goal_outbox
    WHERE "goalId" = ${goalId}
      AND (state IN ('sending', 'uncertain', 'accepted', 'confirmed') OR "receiptRef" IS NOT NULL)
    ORDER BY "deliveryKey", "recipientKey", channel
  `;
  const calls = await tx.$queryRaw<{ callId: string }[]>`
    SELECT "callId" FROM goal_reservations
    WHERE "goalId" = ${goalId} AND state IN ('held', 'unknown') ORDER BY "callId"
  `;
  return {
    goalId,
    actions,
    deliveries,
    callIds: calls.map(({ callId }) => callId),
  };
}
