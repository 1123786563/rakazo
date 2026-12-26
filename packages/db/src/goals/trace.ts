import { createHash } from "node:crypto";
import { ClientError } from "@rakazo/core";
import { stableJsonValue } from "@rakazo/core/node/approval-effect-key";
import { currentDbContext } from "../database/row-security.js";
import { IsolationError } from "../database/scope.js";
import type { Prisma } from "../generated/prisma/client.js";
import { readMessageBlocks } from "../threads/message-blocks.js";

export interface GoalTraceScope {
  readonly spaceId: string;
  readonly userId: string;
  readonly goalId: string;
}
export interface GoalTraceDelivery {
  readonly deliveryKey: string;
  readonly recipientKey: string;
  readonly channel: string;
}
export type GoalTraceStart =
  | readonly [delivery: GoalTraceDelivery, callId?: string]
  | readonly [delivery: undefined, callId: string];
export type GoalTraceStep =
  | "delivery"
  | "receipt"
  | "action"
  | "batch"
  | "approval"
  | "input"
  | "journal"
  | "reservation"
  | "usage";
export type GoalTraceReason = "missing" | "mismatch" | "ambiguous" | "unsettled" | "unproven";
export type GoalTraceFact = {
  readonly at: Date | null;
  readonly actor: "member" | "system" | null;
  readonly op: string;
  readonly reference: string | null;
};
export type GoalTrace =
  | {
      readonly kind: "chain";
      readonly delivery: GoalTraceFact;
      readonly action: GoalTraceFact & { readonly policyVersion: string };
      readonly batch: GoalTraceFact;
      readonly approval: GoalTraceFact & { readonly approvalVersion: string };
      readonly inputs: readonly (GoalTraceFact & { readonly version: string })[];
      readonly journal: readonly (GoalTraceFact & { readonly revision: string })[];
      readonly reservation: GoalTraceFact;
      readonly usage: GoalTraceFact;
    }
  | {
      readonly kind: "broken";
      readonly at: GoalTraceStep;
      readonly key: string;
      readonly reason: GoalTraceReason;
    };

type Broken = Extract<GoalTrace, { kind: "broken" }>;
type TraceKey =
  | "deliveryKey"
  | "receiptRef"
  | "actionId"
  | "grantEpoch"
  | "effectId"
  | "batchId"
  | "generation"
  | "runId"
  | "ruleVersion"
  | "waitMessageId"
  | "seq"
  | "commandKey"
  | "callId";

function broken(at: GoalTraceStep, key: TraceKey, reason: GoalTraceReason): Broken {
  return { kind: "broken", at, key, reason };
}

function nonblank(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

async function traceCall(
  tx: Prisma.TransactionClient,
  scope: GoalTraceScope,
  callId: string,
  threadId: string,
  botId: string,
): Promise<Broken> {
  const [reservation] = await tx.$queryRaw<
    Array<{
      state: string;
      actualMicros: bigint | null;
      hasWindow: boolean;
    }>
  >`
    SELECT r."state", r."actualMicros", EXISTS (
      SELECT 1 FROM "goal_budget_windows" w
       WHERE w."goalId" = r."goalId" AND w."startsAt" = r."startsAt"
    ) AS "hasWindow"
      FROM "goal_reservations" r
     WHERE r."goalId" = ${scope.goalId} AND r."callId" = ${callId}
  `;
  if (!reservation) return broken("reservation", "callId", "missing");
  if (reservation.state === "released" || !reservation.hasWindow) {
    return broken("reservation", "callId", "mismatch");
  }
  if (reservation.state !== "settled" || reservation.actualMicros === null) {
    return broken("reservation", "callId", "unsettled");
  }

  const usage = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT u."id"
      FROM "usage_records" u
      JOIN "runs" r ON r."id" = u."runId"
      JOIN "goal_batches" b ON b."runId" = r."id" AND b."goalId" = ${scope.goalId}
     WHERE u."callId" = ${callId} AND u."spaceId" = ${scope.spaceId}
       AND u."userId" = ${scope.userId} AND r."userId" = ${scope.userId}
       AND r."spaceId" = ${scope.spaceId} AND r."threadId" = ${threadId}
       AND r."botId" = ${botId}
     LIMIT 2
  `;
  if (usage.length === 0) return broken("usage", "callId", "missing");
  if (usage.length > 1) return broken("usage", "callId", "ambiguous");
  // The settled call and measured usage do not identify a delivery.
  return broken("delivery", "deliveryKey", "unproven");
}

export async function traceGoal(
  tx: Prisma.TransactionClient,
  scope: GoalTraceScope,
  ...start: GoalTraceStart
): Promise<GoalTrace> {
  const [delivery, callId] = start;
  if (
    (callId !== undefined && !nonblank(callId)) ||
    (delivery === undefined && callId === undefined) ||
    (delivery !== undefined &&
      (!delivery ||
        !nonblank(delivery.deliveryKey) ||
        !nonblank(delivery.recipientKey) ||
        !nonblank(delivery.channel)))
  ) {
    throw new ClientError("BAD_REQUEST", "Invalid goal trace lookup");
  }

  const context = currentDbContext();
  if (
    !scope ||
    (context?.kind === "tenant" &&
      (context.userId !== scope.userId || context.spaceId !== scope.spaceId))
  ) {
    throw new IsolationError();
  }
  const { goalId, spaceId, userId } = scope;
  const [goal] = await tx.$queryRaw<
    Array<{ threadId: string; botId: string; checkpointVersion: bigint }>
  >`
    SELECT g."threadId", g."botId", g."checkpointVersion" FROM "goals" g
      JOIN "spaces" s ON s."id" = g."spaceId"
      JOIN "space_members" m ON m."id" = g."membershipId"
        AND m."spaceId" = g."spaceId" AND m."userId" = g."ownerId"
      JOIN "threads" t ON t."id" = g."threadId" AND t."spaceId" = g."spaceId"
        AND t."memberUserId" = g."ownerId" AND t."memberBotId" = g."botId"
     WHERE g."id" = ${goalId} AND g."spaceId" = ${spaceId} AND g."ownerId" = ${userId}
       AND s."pausedAt" IS NULL AND s."deletingAt" IS NULL
  `;
  if (!goal) throw new IsolationError();
  if (delivery === undefined) return traceCall(tx, scope, callId, goal.threadId, goal.botId);

  if (callId !== undefined) {
    const reservation = await tx.goalReservation.findFirst({
      where: { goalId, callId },
      select: { callId: true },
    });
    if (!reservation) return broken("reservation", "callId", "mismatch");
  }

  const outbox = await tx.goalOutbox.findFirst({
    where: {
      goalId,
      deliveryKey: delivery.deliveryKey,
      recipientKey: delivery.recipientKey,
      channel: delivery.channel,
    },
    select: { state: true, receiptRef: true, actionId: true, grantEpoch: true, generation: true },
  });
  if (!outbox) return broken("delivery", "deliveryKey", "missing");
  if ((outbox.state !== "accepted" && outbox.state !== "confirmed") || !outbox.receiptRef) {
    return broken("receipt", "receiptRef", "missing");
  }
  if (!outbox.actionId) return broken("action", "actionId", "missing");
  const action = await tx.goalAction.findFirst({
    where: { goalId, actionId: outbox.actionId },
    select: {
      grantEpoch: true,
      batchId: true,
      effectId: true,
      waitMessageId: true,
      intentRef: true,
    },
  });
  if (!action) return broken("action", "actionId", "missing");
  if (action.grantEpoch !== outbox.grantEpoch) return broken("action", "grantEpoch", "mismatch");

  const batch = await tx.goalBatch.findFirst({
    where: { goalId, batchId: action.batchId },
    select: { runId: true, generation: true },
  });
  if (!batch) return broken("batch", "batchId", "missing");
  if (action.effectId) {
    const effect =
      batch.runId &&
      (await tx.externalEffect.findFirst({
        where: { id: action.effectId, runId: batch.runId, spaceId },
        select: { id: true },
      }));
    if (!effect) return broken("action", "effectId", "mismatch");
  }
  if (batch.generation !== outbox.generation) return broken("batch", "generation", "mismatch");
  if (!batch.runId) return broken("batch", "runId", "missing");
  const run = await tx.run.findFirst({
    where: { id: batch.runId, spaceId, userId, threadId: goal.threadId, botId: goal.botId },
    select: { id: true },
  });
  if (!run) return broken("batch", "runId", "mismatch");

  const decisions = await tx.goalJournal.findMany({
    where: {
      goalId,
      subjectRef: outbox.actionId,
      reason: "approve",
      actorKind: "member",
      disposition: "ready",
    },
    select: { ruleVersion: true, inputHash: true },
    take: 2,
  });
  if (decisions.length > 1) return broken("approval", "waitMessageId", "ambiguous");
  const [decision] = decisions;
  const messageId = action.waitMessageId;
  if (!decision || !messageId) return broken("approval", "waitMessageId", "missing");
  const approvalVersion = action.grantEpoch.toString();
  if (decision.ruleVersion !== approvalVersion)
    return broken("approval", "ruleVersion", "mismatch");

  const message = await tx.message.findFirst({
    where: {
      id: messageId,
      threadId: goal.threadId,
      runId: run.id,
      botId: goal.botId,
      role: "bot",
    },
    select: { id: true, blocks: true },
  });
  if (!message) return broken("approval", "waitMessageId", "missing");
  const { blocks, intact } = readMessageBlocks(message);
  const accepted = blocks.filter(
    (block) =>
      block.kind === "ask" &&
      block.status === "answered" &&
      (block.answer === "allow" || block.answer === "approve"),
  );
  if (!intact || accepted.length !== 1 || !action.intentRef) {
    return broken("approval", "waitMessageId", "mismatch");
  }

  // T5 stores commandId as the journal key and hashes the remaining command fields.
  const inputHash = createHash("sha256")
    .update(
      stableJsonValue({
        kind: "goal.answer.v1",
        goalId,
        runId: run.id,
        messageId,
        actionId: outbox.actionId,
        approvalVersion,
        previewDigest: action.intentRef,
        decision: "approve",
      }),
    )
    .digest("hex");
  if (decision.inputHash !== inputHash) return broken("approval", "waitMessageId", "mismatch");

  const checkpoint = await tx.goalCheckpoint.findFirst({
    where: { goalId, version: goal.checkpointVersion },
    select: { batchId: true, generation: true, progress: true },
  });
  if (!checkpoint) return broken("input", "seq", "missing");
  const { progress } = checkpoint;
  if (
    checkpoint.batchId !== action.batchId ||
    checkpoint.generation !== batch.generation ||
    !progress ||
    typeof progress !== "object" ||
    Array.isArray(progress) ||
    progress.artifactRef !== messageId ||
    progress.digest !== action.intentRef
  ) {
    return broken("input", "seq", "mismatch");
  }
  if (
    !Array.isArray(progress.inputs) ||
    progress.inputs.length === 0 ||
    !progress.inputs.every(nonblank)
  ) {
    return broken("input", "seq", "missing");
  }
  // T5 accepts opaque input versions. No persisted contract maps them to inbox rows.
  return broken("input", "seq", "unproven");
}
