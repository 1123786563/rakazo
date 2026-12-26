import type { GoalView } from "@rakazo/contracts";
import { deliveryKey } from "@rakazo/core";
import type { Prisma } from "../database/client.js";
import { readMessageBlocks } from "../threads/message-blocks.js";
import type { GoalScope } from "./scope.js";

export type GoalActivity = Partial<Pick<GoalView, "upcoming" | "waiting" | "delivery">>;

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
  const next = await tx.goalTimer.findFirst({
    where: { goalId, state: "armed", source: { enabled: true } },
    orderBy: [{ dueAt: "asc" }, { timerId: "asc" }],
    select: { dueAt: true, zone: true },
  });
  if (next) activity.upcoming = { at: next.dueAt.toISOString(), timezone: next.zone };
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
        recipientKey: goal.ownerId,
        deliveryKey: {
          in: ["external", "inbox"].map((channel) =>
            deliveryKey(goalId, version, goal.ownerId, channel),
          ),
        },
      },
      select: { state: true, channel: true, receiptRef: true },
    });
    const row = rows.find((r) => r.channel === "external") ?? rows[0];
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
