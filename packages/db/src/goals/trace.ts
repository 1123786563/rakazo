import { createHash } from "node:crypto";
import { ClientError } from "@rakazo/core";
import { stableJsonValue } from "@rakazo/core/node/approval-effect-key";
import { goalActionRequestDigest } from "@rakazo/core/node/goal-action-key";
import { MEASURED_COST_SOURCE } from "../billing/usage.js";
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
  | { readonly kind: "delivery"; readonly delivery: GoalTraceDelivery; readonly callId?: string }
  | { readonly kind: "budget_wait"; readonly attemptKey: string };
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
      readonly journal: readonly (GoalTraceFact & {
        readonly revision: string;
        readonly commandKey: string;
      })[];
      readonly reservation: GoalTraceFact;
      readonly usage: GoalTraceFact;
    }
  | {
      readonly kind: "budget_wait";
      readonly attemptKey: string;
      readonly refusal: { readonly at: Date; readonly reason: "insufficient_budget" };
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
  | "requestHash"
  | "batchId"
  | "generation"
  | "runId"
  | "ruleVersion"
  | "waitMessageId"
  | "seq"
  | "attemptKey"
  | "commandKey"
  | "callId";

function broken(at: GoalTraceStep, key: TraceKey, reason: GoalTraceReason): Broken {
  return { kind: "broken", at, key, reason };
}

function nonblank(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function fact(
  op: string,
  at: Date | null = null,
  actor: GoalTraceFact["actor"] = null,
  reference: string | null = null,
): GoalTraceFact {
  return { op, at, actor, reference };
}

function decimal(value: unknown): boolean {
  return (
    typeof value === "string" &&
    /^(0|[1-9][0-9]{0,18})$/.test(value) &&
    BigInt(value) <= 9_223_372_036_854_775_807n
  );
}

async function readCallEvidence(
  tx: Prisma.TransactionClient,
  scope: GoalTraceScope,
  callId: string,
  runId: string,
): Promise<Broken | { usage: GoalTraceFact }> {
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

  const usage = await tx.$queryRaw<Array<{ id: string; createdAt: Date }>>`
    SELECT u."id", u."createdAt"
      FROM "usage_records" u
     WHERE u."callId" = ${callId} AND u."spaceId" = ${scope.spaceId}
       AND u."userId" = ${scope.userId} AND u."runId" = ${runId}
       AND u."costSource" = ${MEASURED_COST_SOURCE}
     LIMIT 2
  `;
  if (usage.length === 0) return broken("usage", "callId", "missing");
  if (usage.length > 1) return broken("usage", "callId", "ambiguous");
  return { usage: fact("measured", usage[0]!.createdAt, null, usage[0]!.id) };
}

/**
 * Reads a goal trace from an already-open read-only RepeatableRead or Serializable transaction.
 */
export async function traceGoal(
  tx: Prisma.TransactionClient,
  authorizedScope: GoalTraceScope,
  start: GoalTraceStart,
): Promise<GoalTrace> {
  const scope = authorizedScope;
  if (
    !start ||
    (start.kind !== "delivery" && start.kind !== "budget_wait") ||
    (start.kind === "budget_wait" && !nonblank(start.attemptKey)) ||
    (start.kind === "delivery" &&
      (!start.delivery ||
        !nonblank(start.delivery.deliveryKey) ||
        !nonblank(start.delivery.recipientKey) ||
        !nonblank(start.delivery.channel) ||
        (start.callId !== undefined && !nonblank(start.callId))))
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
  const [settings] = await tx.$queryRaw<Array<{ isolation: string; readOnly: boolean }>>`
    SELECT current_setting('transaction_isolation') AS isolation,
           current_setting('transaction_read_only')::boolean AS "readOnly"
  `;
  if (
    !settings?.readOnly ||
    (settings.isolation !== "repeatable read" && settings.isolation !== "serializable")
  ) {
    throw new ClientError("BAD_REQUEST", "Goal trace requires a read-only, consistent snapshot.");
  }
  const { goalId, spaceId, userId } = scope;
  const [goal] = await tx.$queryRaw<Array<{ threadId: string; botId: string }>>`
    SELECT g."threadId", g."botId" FROM "goals" g
      JOIN "spaces" s ON s."id" = g."spaceId"
      JOIN "space_members" m ON m."id" = g."membershipId"
        AND m."spaceId" = g."spaceId" AND m."userId" = g."ownerId"
      JOIN "threads" t ON t."id" = g."threadId" AND t."spaceId" = g."spaceId"
        AND t."memberUserId" = g."ownerId" AND t."memberBotId" = g."botId"
     WHERE g."id" = ${goalId} AND g."spaceId" = ${spaceId} AND g."ownerId" = ${userId}
       AND s."pausedAt" IS NULL AND s."deletingAt" IS NULL
  `;
  if (!goal) throw new IsolationError();
  if (start.kind === "budget_wait") {
    const refusal = await tx.goalJournal.findFirst({
      where: {
        goalId,
        commandKey: `budget-denied:${start.attemptKey}`,
        actorKind: "system",
        reason: "insufficient_budget",
      },
      select: { subjectRef: true, createdAt: true },
    });
    if (!refusal) return broken("journal", "attemptKey", "missing");
    if (!refusal.subjectRef) return broken("journal", "attemptKey", "mismatch");
    const run = await tx.run.findFirst({
      where: {
        id: refusal.subjectRef,
        spaceId,
        userId,
        threadId: goal.threadId,
        botId: goal.botId,
      },
      select: { id: true },
    });
    if (!run) throw new IsolationError();
    const batch = await tx.goalBatch.findFirst({
      where: { goalId, runId: run.id },
      select: { batchId: true },
    });
    if (!batch) return broken("journal", "attemptKey", "mismatch");
    return {
      kind: "budget_wait",
      attemptKey: start.attemptKey,
      refusal: { at: refusal.createdAt, reason: "insufficient_budget" },
    };
  }
  const { delivery, callId } = start;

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
      state: true,
      batchId: true,
      effectId: true,
      waitMessageId: true,
      intentRef: true,
      requestHash: true,
    },
  });
  if (!action) return broken("action", "actionId", "missing");
  if (action.grantEpoch !== outbox.grantEpoch) return broken("action", "grantEpoch", "mismatch");

  const batch = await tx.goalBatch.findFirst({
    where: { goalId, batchId: action.batchId },
    select: { runId: true, generation: true, state: true },
  });
  if (!batch) return broken("batch", "batchId", "missing");
  if (batch.generation !== outbox.generation) return broken("batch", "generation", "mismatch");
  if (!batch.runId) return broken("batch", "runId", "missing");
  const run = await tx.run.findFirst({
    where: { id: batch.runId, spaceId, userId, threadId: goal.threadId, botId: goal.botId },
    select: { id: true },
  });
  if (!run) return broken("batch", "runId", "mismatch");

  if (!action.effectId) return broken("action", "effectId", "missing");
  const effect = await tx.externalEffect.findFirst({
    where: { id: action.effectId, runId: run.id, spaceId },
    select: { request: true },
  });
  if (!effect) return broken("action", "effectId", "mismatch");
  if (
    !effect.request ||
    typeof effect.request !== "object" ||
    Array.isArray(effect.request) ||
    goalActionRequestDigest(effect.request) !== action.requestHash
  ) {
    return broken("action", "requestHash", "mismatch");
  }

  const decisions = await tx.goalJournal.findMany({
    where: {
      goalId,
      subjectRef: outbox.actionId,
      reason: "approve",
      actorKind: "member",
      disposition: "ready",
    },
    select: {
      ruleVersion: true,
      inputHash: true,
      commandKey: true,
      createdAt: true,
      revision: true,
    },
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
      (block.answer === "allow" || block.answer === "approve") &&
      block.approvalEffectId === action.effectId,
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
    where: { goalId, stepKey: `wait:${outbox.actionId}` },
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
  if (!Array.isArray(progress.inputRefs)) return broken("input", "seq", "missing");
  if (progress.inputRefs.length !== progress.inputs.length)
    return broken("input", "seq", "mismatch");

  const inputs = [];
  const seen = new Set<string>();
  for (const [index, ref] of progress.inputRefs.entries()) {
    if (
      !ref ||
      typeof ref !== "object" ||
      Array.isArray(ref) ||
      typeof ref.seq !== "string" ||
      !decimal(ref.seq) ||
      !nonblank(ref.sourceId) ||
      !decimal(ref.epoch) ||
      (ref.sourceVersion != null && !decimal(ref.sourceVersion)) ||
      seen.has(ref.seq)
    ) {
      return broken("input", "seq", "mismatch");
    }
    seen.add(ref.seq);
    const row = await tx.goalInbox.findFirst({
      where: { goalId, seq: BigInt(ref.seq) },
      select: {
        sourceId: true,
        inputRef: true,
        epoch: true,
        sourceVersion: true,
        generation: true,
        batchId: true,
        state: true,
        receivedAt: true,
      },
    });
    if (!row?.inputRef) return broken("input", "seq", "missing");
    if (
      row.inputRef !== progress.inputs[index] ||
      row.sourceId !== ref.sourceId ||
      row.epoch.toString() !== ref.epoch ||
      (row.sourceVersion?.toString() ?? null) !== (ref.sourceVersion ?? null) ||
      row.batchId !== action.batchId ||
      row.generation !== batch.generation ||
      (row.state !== "attached" && row.state !== "applied")
    ) {
      return broken("input", "seq", "mismatch");
    }
    inputs.push({ ...fact(row.state, row.receivedAt), version: progress.inputs[index]! });
  }

  if (!nonblank(progress.producerCallId)) {
    return broken("reservation", "callId", "unproven");
  }
  if (callId !== undefined && callId !== progress.producerCallId)
    return broken("reservation", "callId", "mismatch");
  const evidence = await readCallEvidence(tx, scope, progress.producerCallId, run.id);
  if ("kind" in evidence) return evidence;
  const approval = fact("approve", decision.createdAt, "member");
  return {
    kind: "chain",
    delivery: fact(outbox.state, null, null, outbox.receiptRef),
    action: { ...fact(action.state), policyVersion: approvalVersion },
    batch: fact(batch.state),
    approval: { ...approval, approvalVersion },
    inputs,
    journal: [
      { ...approval, revision: decision.revision.toString(), commandKey: decision.commandKey },
    ],
    reservation: fact("settled"),
    usage: evidence.usage,
  };
}
