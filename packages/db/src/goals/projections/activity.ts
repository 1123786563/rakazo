import type { GoalView } from "@rakazo/contracts";
import { deliveryKey } from "@rakazo/core";
import type { Prisma } from "../../database/client.js";
import { readMessageBlocks } from "../../threads/message-blocks.js";
import { deliveryPayloadHash } from "../outbox.js";
import type { GoalScope } from "../scope.js";

export type GoalActivity = Partial<Pick<GoalView, "latestResult" | "waiting" | "delivery">>;

/** Only called after readGoal has checked the member, bot and private thread. */
export async function readGoalActivity(
  tx: Prisma.TransactionClient,
  scope: GoalScope,
  goal: {
    ownerId: string;
    generation: bigint;
    grantEpoch: bigint;
    resultVersion: bigint;
    phase: string;
  },
): Promise<GoalActivity> {
  const { goalId, threadId } = scope;
  const activity: GoalActivity = {};
  if (goal.phase === "waiting_input") {
    const action = await tx.goalAction.findFirst({
      where: {
        goalId,
        state: "pending",
        grantEpoch: goal.grantEpoch,
        batch: { state: "open", generation: goal.generation },
      },
      select: {
        actionId: true,
        waitMessageId: true,
        intentRef: true,
        expiresAt: true,
        effectId: true,
        batch: { select: { runId: true } },
      },
    });
    const runId = action?.batch.runId;
    if (runId && action?.waitMessageId && action.intentRef && action.effectId) {
      const message = await tx.message.findFirst({
        where: { id: action.waitMessageId, threadId, runId, role: "bot", botId: scope.botId },
        select: { id: true, blocks: true },
      });
      const ask =
        message &&
        readMessageBlocks(message).blocks.find(
          (block) =>
            block.kind === "ask" &&
            block.status === "pending" &&
            block.approvalEffectId === action.effectId,
        );
      if (ask?.kind === "ask" && typeof ask.text === "string") {
        activity.waiting = [
          {
            kind: "approval",
            runId,
            messageId: action.waitMessageId,
            actionId: action.actionId,
            approvalVersion: String(goal.grantEpoch),
            previewDigest: action.intentRef,
            expiresAt: action.expiresAt.toISOString(),
            preview: ask.text,
          },
        ];
      }
    }
  }
  if (goal.resultVersion > 0n) {
    const version = String(goal.resultVersion);
    const rows = await tx.goalOutbox.findMany({
      where: {
        goalId,
        OR: [
          {
            channel: "inbox",
            recipientKey: goal.ownerId,
            deliveryKey: deliveryKey(goalId, version, goal.ownerId, "inbox"),
          },
          {
            channel: "external",
            generation: goal.generation,
            grantEpoch: goal.grantEpoch,
            actionId: { not: null },
          },
        ],
      },
      orderBy: { deliveryKey: "asc" },
      select: {
        state: true,
        recipientKey: true,
        actionId: true,
        channel: true,
        receiptRef: true,
        bodyRef: true,
        payloadHash: true,
        deliveryKey: true,
        generation: true,
      },
    });
    const inbox = rows.find(
      (r) =>
        r.channel === "inbox" &&
        r.deliveryKey === deliveryKey(goalId, version, goal.ownerId, "inbox"),
    );
    if (inbox?.bodyRef && inbox.payloadHash === deliveryPayloadHash(inbox.bodyRef, version)) {
      // A reference alone does not prove that a file still belongs to this result or this chat.
      const [file] = await tx.$queryRaw<Array<{ id: string; name: string }>>`
        SELECT f.id, f.name FROM goals g
        JOIN goal_checkpoints c ON c."goalId" = g.id AND c."stepKey" = ${`result@${version}`}
          AND c."schemaVersion" = 1 AND c.generation = ${inbox.generation}
        JOIN goal_batches b ON b."goalId" = g.id AND b."batchId" = c."batchId"
          AND b.generation = c.generation AND b.state = 'closed'
        JOIN runs r ON r.id = b."runId" AND r."spaceId" = g."spaceId" AND r."threadId" = g."threadId"
          AND r."userId" = g."ownerId" AND r."botId" = g."botId" AND r.trigger = 'goal' AND r.status = 'completed'
        JOIN artifacts f ON f."runId" = r.id AND f."spaceId" = g."spaceId" AND f."botId" = g."botId"
          AND f."userId" = g."ownerId" AND f."memberUserId" = g."ownerId" AND f."groupId" IS NULL
          AND c.progress->'artifactRef' = to_jsonb(f.id) AND c.progress->'digest' = to_jsonb(f.hash)
        WHERE g.id = ${goalId} AND g."resultVersion" = ${goal.resultVersion} AND f.id = ${inbox.bodyRef}
      `;
      if (file) activity.latestResult = { version, title: file.name, artifactRef: file.id };
    }
    const external = rows.filter(
      (r) =>
        r.channel === "external" &&
        r.bodyRef &&
        r.deliveryKey === deliveryKey(goalId, version, r.recipientKey, "external") &&
        r.payloadHash === deliveryPayloadHash(r.bodyRef, version),
    );
    // Number the full current audience so resolving one recipient never renumbers another.
    for (const [index, delivery] of external.entries()) {
      if (delivery.state !== "uncertain" || !delivery.actionId) continue;
      activity.waiting ??= [];
      activity.waiting.push({
        kind: "uncertain",
        actionId: delivery.actionId,
        ...(external.length > 1 && { recipientNumber: index + 1 }),
        lastEvidence: null,
      });
    }
    const row =
      external.find((r) => r.state === "uncertain") ??
      external.find((r) => r.state === "failed") ??
      external.find((r) => r.state !== "confirmed" && r.state !== "accepted") ??
      external.find((r) => r.state === "accepted") ??
      external[0] ??
      inbox;
    switch (row?.state) {
      case "confirmed":
      case "accepted":
        activity.delivery = row.receiptRef ? row.state : "uncertain";
        break;
      case "pending":
      case "deferred":
      case "sending":
      case "cancelled":
      case "uncertain":
      case "failed":
        activity.delivery = row.state;
    }
  }
  return activity;
}
