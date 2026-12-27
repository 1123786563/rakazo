import { createHash } from "node:crypto";
import type { JobPublisher } from "@rakazo/adapter-kit";
import type { MessageBlock } from "@rakazo/contracts";
import { ClientError } from "@rakazo/core";
import { stableJsonValue } from "@rakazo/core/node/approval-effect-key";
import type { Prisma } from "../database/client.js";
import { runAsSystemInTransaction } from "../database/row-security.js";
import { IsolationError } from "../database/scope.js";
import { cancelRunsInTransaction } from "../runs/cancel-runs.js";
import { APPROVAL_EXPIRED_RESULT } from "../threads/ask-queries.js";
import type { appendEventInTransaction } from "../threads/events.js";
import { changeMessageBlocks, pendingAskIn, readMessageBlocks } from "../threads/message-blocks.js";
import { abortBatchIn } from "./abort-batch.js";
import type { ApprovalAction } from "./approval-check.js";
import { databaseNowIn, hasOnlyDeliveryInput, validateApprovalIn } from "./approval-check.js";
import {
  approvalCardPreview,
  isObject,
  lockGroupPostFileIn,
  matchesGroupScope,
} from "./approvals/group-card.js";
import type { GoalApprovalScope, OwnerDeliveryApprovalScope } from "./approvals/owner-card.js";
import {
  isOwnerDeliveryRequest,
  isOwnerDeliveryScope,
  ownerDeliveryHoldsIn,
} from "./approvals/owner-card.js";
import { endUnstartedWorkIn } from "./control.js";
import { IdempotencyConflictError } from "./journal.js";
import type { GoalSession } from "./scope.js";
import { requireGoalScope } from "./scope.js";

export type GoalDecision = Readonly<{
  goalId: string;
  commandId: string;
  runId: string;
  messageId: string;
  actionId: string;
  approvalVersion: string;
  previewDigest: string;
  decision: "approve" | "deny";
}>;

type GoalJob = {
  key: string;
  payload: {
    version: 1;
    stage: "attempt" | "timer" | "delivery";
    workId: string;
    generation: string;
  };
};

export type GoalAnswerSession = GoalSession & {
  readonly approvalScope?: GoalApprovalScope;
  readonly jobs: Pick<JobPublisher, "cancelIn"> & {
    enqueueIn(
      tx: Parameters<JobPublisher["enqueueIn"]>[0],
      job: {
        name: "goal.recover";
        payload: GoalJob["payload"];
        replaceKey: string;
        availableAt: Date;
      },
    ): Promise<void>;
  };
  readonly goalJobKey: (input: { stage: "attempt"; workId: string; generation: string }) => GoalJob;
};

export type GoalAnswerReceipt = Readonly<
  Pick<GoalDecision, "goalId" | "commandId" | "runId" | "messageId" | "actionId" | "decision"> & {
    revision: string;
  }
>;

export type GoalResumeIntent = Readonly<{
  spaceId: string;
  memberId: string;
  threadId: string;
  seq: number;
  goalId: string;
  batchId: string;
  runId: string;
  generation: string;
  backupKey: string;
}>;

export type GoalAnswerResult = Readonly<{
  receipt: GoalAnswerReceipt;
  resume: GoalResumeIntent | null;
}>;

const fields = [
  "goalId",
  "commandId",
  "runId",
  "messageId",
  "actionId",
  "approvalVersion",
  "previewDigest",
  "decision",
] as const;
const uuid = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;
const maxVersion = 9_223_372_036_854_775_807n;

function parseDecision(input: GoalDecision): GoalDecision {
  if (
    !input ||
    typeof input !== "object" ||
    Object.keys(input).length !== fields.length ||
    fields.some((field) => {
      if (!Object.hasOwn(input, field)) return true;
      const value = input[field];
      return typeof value !== "string" || !value || value.trim() !== value;
    }) ||
    !uuid.test(input.goalId) ||
    !uuid.test(input.commandId) ||
    !/^[1-9][0-9]{0,18}$/.test(input.approvalVersion) ||
    BigInt(input.approvalVersion) > maxVersion ||
    (input.decision !== "approve" && input.decision !== "deny")
  ) {
    throw new ClientError("BAD_REQUEST", "Invalid goal decision.", "invalid");
  }
  return { ...input, goalId: input.goalId.toLowerCase(), commandId: input.commandId.toLowerCase() };
}

function isWaitInputRef(value: Prisma.JsonValue): boolean {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const { seq, sourceId, epoch, sourceVersion } = value;
  return (
    typeof sourceId === "string" &&
    sourceId.trim().length > 0 &&
    isWaitVersion(seq) &&
    isWaitVersion(epoch) &&
    (sourceVersion === null || isWaitVersion(sourceVersion))
  );
}

function isConnectionBinding(
  value: Prisma.JsonValue,
): value is ApprovalAction["connectionBindings"][number] {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    typeof value.sourceId === "string" &&
    typeof value.bindingRef === "string"
  );
}

function isWaitVersion(value: Prisma.JsonValue | undefined): boolean {
  return (
    typeof value === "string" && /^(0|[1-9][0-9]{0,18})$/.test(value) && BigInt(value) <= maxVersion
  );
}

function notFound(): never {
  throw new ClientError("NOT_FOUND", "Goal not found.", "not_found");
}

const conflictMessages = {
  stale: "The approval card changed. Read it again.",
  already_resolved: "This approval card was already answered.",
  expired: "This approval card expired.",
  invalidated: "The approval is no longer authorized.",
};

function conflict(code: keyof typeof conflictMessages): never {
  throw new ClientError("CONFLICT", conflictMessages[code], code);
}
async function persistAnsweredAskIn(
  appendEvent: typeof appendEventInTransaction,
  tx: Prisma.TransactionClient,
  message: { id: string; blocks: unknown },
  replaceBlock: (block: MessageBlock) => MessageBlock,
  ids: { spaceId: string; threadId: string; botId: string; runId: string },
): Promise<{ threadId: string; seq: number } | null> {
  const edited = changeMessageBlocks(message, replaceBlock);
  if (!edited) return null;
  await tx.message.update({ where: { id: message.id }, data: { blocks: edited.stored } });
  const updated = await appendEvent(tx, {
    ...ids,
    type: "thread.message.updated",
    payload: { messageId: message.id, role: "bot", blocks: edited.blocks },
  });
  return { threadId: updated.threadId, seq: updated.seq };
}

type GoalExpiryResult =
  | { outcome: "resolved"; receipt: GoalAnswerReceipt | null; resume: null }
  | { outcome: "expired"; receipt: GoalAnswerReceipt; resume: GoalResumeIntent | null };

export function bindGoalAnswerEntries(appendEvent: typeof appendEventInTransaction) {
  /** The caller prepares the Space content keys before opening T5 and consumes the resume after commit. */
  async function commitGoalAnswerRunInput(
    tx: Prisma.TransactionClient,
    session: GoalAnswerSession,
    decision: GoalDecision,
  ): Promise<GoalAnswerResult> {
    const result = await decideGoalAnswerIn(appendEvent, tx, session, decision);
    if ("outcome" in result) throw new Error("Unexpected goal expiry result.");
    return result;
  }

  /** Trusted deadline jobs call this on the original waiting card. */
  async function expireGoalAnswerIn(
    tx: Prisma.TransactionClient,
    session: GoalAnswerSession,
    pending: Omit<GoalDecision, "decision">,
    dbNow = databaseNowIn(tx),
  ): Promise<GoalExpiryResult> {
    const result = await decideGoalAnswerIn(
      appendEvent,
      tx,
      session,
      { ...pending, decision: "deny" },
      dbNow,
    );
    if (!("outcome" in result)) throw new Error("Unexpected goal answer result.");
    return result;
  }

  return { commitGoalAnswerRunInput, expireGoalAnswerIn };
}

async function decideGoalAnswerIn(
  appendEvent: typeof appendEventInTransaction,
  tx: Prisma.TransactionClient,
  session: GoalAnswerSession,
  decision: GoalDecision,
  expiryClock?: () => Promise<Date>,
): Promise<GoalAnswerResult | GoalExpiryResult> {
  const { commandId, ...command } = parseDecision(decision);
  const { goalId, runId, messageId, actionId, approvalVersion, previewDigest } = command;
  const inputHash = createHash("sha256")
    .update(
      stableJsonValue({ kind: expiryClock ? "goal.expire.v1" : "goal.answer.v1", ...command }),
    )
    .digest("hex");
  const scope = await requireGoalScope(tx, session, goalId).catch((error: unknown) => {
    if (error instanceof IsolationError) notFound();
    throw error;
  });
  const { spaceId, userId } = session;
  const { threadId, botId, memberId } = scope;
  return runAsSystemInTransaction(tx, "record a member's goal approval decision", async () => {
    const [goal] = await tx.$queryRaw<
      Array<{
        revision: bigint;
        generation: bigint;
        grantEpoch: bigint;
        resultVersion: bigint;
        phase: string;
        endsAt: Date | null;
      }>
    >`
      SELECT revision, generation, "grantEpoch", "resultVersion", phase, "endsAt" FROM goals
      WHERE id = ${goalId} AND "spaceId" = ${spaceId} AND "ownerId" = ${userId}
        AND "membershipId" = ${memberId} AND "threadId" = ${threadId} AND "botId" = ${botId}
      FOR UPDATE
    `;
    if (!goal) notFound();

    const recorded = await tx.goalJournal.findUnique({
      where: { goalId_commandKey: { goalId, commandKey: commandId } },
      select: { revision: true, inputHash: true },
    });
    const receipt = (
      revision: bigint,
      key = commandId,
      choice = command.decision,
    ): GoalAnswerReceipt => ({
      goalId,
      commandId: key,
      runId,
      messageId,
      actionId,
      decision: choice,
      revision: revision.toString(),
    });
    if (recorded && !expiryClock) {
      if (recorded.inputHash !== inputHash) throw new IdempotencyConflictError();
      return { receipt: receipt(recorded.revision), resume: null };
    }

    const location = await tx.goalAction.findUnique({
      where: { waitMessageId: messageId },
      select: { goalId: true, actionId: true, batchId: true },
    });
    if (location?.goalId !== goalId || location.actionId !== actionId) conflict("stale");
    const { batchId } = location;

    const [batch] = await tx.$queryRaw<
      Array<{ runId: string | null; generation: bigint; state: string }>
    >`
      SELECT "runId", generation, state FROM goal_batches
      WHERE "goalId" = ${goalId} AND "batchId" = ${batchId} FOR UPDATE
    `;
    if (batch?.runId !== runId) conflict("stale");
    const runWhere = { id: runId, spaceId, threadId, botId, userId };
    const [run] = await tx.$queryRaw<
      Array<{
        taskId: string;
        trigger: string;
        status: string;
        leaseOwner: string | null;
        leaseExpiresAt: Date | null;
      }>
    >`
      SELECT "taskId", trigger, status, "leaseOwner", "leaseExpiresAt" FROM runs
      WHERE id = ${runId} AND "spaceId" = ${spaceId} AND "threadId" = ${threadId}
        AND "botId" = ${botId} AND "userId" = ${userId} FOR UPDATE
    `;
    if (!run) conflict("stale");

    const [action] = await tx.$queryRaw<
      Array<{
        batchId: string;
        effectId: string | null;
        waitMessageId: string | null;
        intentRef: string | null;
        grantEpoch: bigint;
        connectionVersion: bigint;
        expiresAt: Date;
        state: string;
      }>
    >`
      SELECT "batchId", "effectId", "waitMessageId", "intentRef", "grantEpoch",
        "connectionVersion", ("expiresAt" AT TIME ZONE 'UTC') AS "expiresAt", state FROM goal_actions
      WHERE "goalId" = ${goalId} AND "actionId" = ${actionId} FOR UPDATE
    `;
    if (
      !action ||
      action.batchId !== batchId ||
      action.waitMessageId !== messageId ||
      action.intentRef !== previewDigest ||
      action.grantEpoch.toString() !== approvalVersion
    )
      conflict("stale");
    const priorDecision =
      action.state !== "pending" &&
      (await tx.goalJournal.findFirst({
        where: {
          goalId,
          subjectRef: actionId,
          ruleVersion: approvalVersion,
          disposition: { in: ["ready", "stopped"] },
          OR: [
            { actorKind: "member", reason: { in: ["approve", "deny"] } },
            { actorKind: "system", reason: "expired" },
          ],
        },
        select: { commandKey: true, revision: true, reason: true },
      }));
    if (expiryClock && action.state !== "pending") {
      return {
        outcome: "resolved",
        resume: null,
        receipt: priorDecision
          ? receipt(
              priorDecision.revision,
              priorDecision.commandKey,
              priorDecision.reason === "approve" ? "approve" : "deny",
            )
          : null,
      };
    }
    if (
      action.state === "approved" ||
      action.state === "denied" ||
      (priorDecision && priorDecision.reason !== "expired")
    )
      conflict("already_resolved");
    if (action.state === "expired") conflict("expired");
    if (!expiryClock && (action.state === "invalidated" || action.grantEpoch !== goal.grantEpoch))
      conflict("invalidated");
    if (
      action.state !== "pending" ||
      !["ready", "running", "waiting_input"].includes(goal.phase) ||
      batch.state !== "open" ||
      batch.generation !== goal.generation ||
      run.status !== "waiting_input" ||
      run.leaseOwner !== null ||
      run.leaseExpiresAt !== null
    )
      conflict("stale");

    const grant = session.approvalScope;
    let ownerDelivery:
      | { grant: OwnerDeliveryApprovalScope; request: Record<string, unknown>; effectId: string }
      | undefined;
    if (grant && action.effectId === null) conflict("invalidated");
    if (action.effectId !== null) {
      const [effect] = await tx.$queryRaw<Array<{ kind: string; request: unknown }>>`
        SELECT kind, request FROM external_effects
        WHERE id = ${action.effectId} AND "spaceId" = ${spaceId} AND "runId" = ${runId}
        FOR UPDATE
      `;
      if (!effect) conflict("stale");
      const marked = isOwnerDeliveryRequest(effect.request);
      if (marked || (isOwnerDeliveryScope(grant) && !expiryClock)) {
        if (!expiryClock) {
          if (
            !isOwnerDeliveryScope(grant) ||
            effect.kind !== "send" ||
            run.trigger !== "goal" ||
            !isObject(effect.request) ||
            effect.request.audience !== "owner"
          )
            conflict("invalidated");
          ownerDelivery = { grant, request: effect.request, effectId: action.effectId };
        }
      } else if (grant) {
        if (
          isOwnerDeliveryScope(grant) ||
          effect.kind !== "post_to_group" ||
          !matchesGroupScope(grant, session, scope, action.grantEpoch, effect.request)
        )
          conflict("invalidated");
        if (
          command.decision === "approve" &&
          !(await lockGroupPostFileIn(tx, grant, runId, effect.request))
        )
          conflict("invalidated");
      }
    }

    const generation = batch.generation.toString();
    let decidedAt: Date;
    if (expiryClock) {
      // An expiry claims the same rows as approval before reading the deadline.
      const sources = await tx.$queryRaw<Array<{ bindingRef: string; enabled: boolean }>>`
        SELECT "bindingRef", enabled FROM goal_sources WHERE "goalId" = ${goalId}
        ORDER BY "sourceId" FOR SHARE
      `;
      const connectionIds = sources
        .filter(({ enabled }) => enabled)
        .map(({ bindingRef }) => bindingRef);
      await tx.$queryRaw`
        SELECT id FROM connections WHERE id = ANY(${connectionIds}::text[]) ORDER BY id FOR SHARE
      `;
      decidedAt = await expiryClock();
      if (!Number.isFinite(decidedAt.getTime())) throw new TypeError("Invalid goal expiry clock.");
      if (decidedAt < action.expiresAt && (!goal.endsAt || decidedAt < goal.endsAt))
        return { outcome: "resolved", receipt: null, resume: null };
      if (recorded) throw new IdempotencyConflictError();
    } else {
      if (ownerDelivery && isOwnerDeliveryRequest(ownerDelivery.request)) {
        const [current] = await tx.$queryRaw<Array<{ version: bigint }>>`
          SELECT c.version FROM goal_checkpoints c
          JOIN goals g ON g.id = c."goalId" AND g."checkpointVersion" = c.version
          WHERE c."goalId" = ${goalId} AND c."stepKey" = ${`wait:${actionId}`}
          FOR SHARE OF c
        `;
        if (!current) conflict("stale");
      }
      const checkpoint = await tx.goalCheckpoint.findUnique({
        where: { goalId_stepKey: { goalId, stepKey: `wait:${actionId}` } },
        select: { progress: true, generation: true, batchId: true },
      });
      const progress = checkpoint?.progress;
      if (
        checkpoint?.generation !== batch.generation ||
        checkpoint.batchId !== batchId ||
        !progress ||
        typeof progress !== "object" ||
        Array.isArray(progress) ||
        progress.artifactRef !== messageId ||
        progress.digest !== previewDigest ||
        !Array.isArray(progress.inputs) ||
        progress.inputs.length === 0 ||
        !Array.isArray(progress.inputRefs) ||
        progress.inputRefs.length !== progress.inputs.length ||
        !Array.isArray(progress.connectionBindings)
      )
        conflict("stale");
      const inputs = progress.inputs.filter(
        (value): value is string => typeof value === "string" && value.trim().length > 0,
      );
      if (
        inputs.length !== progress.inputs.length ||
        !progress.inputRefs.every(isWaitInputRef) ||
        action.connectionVersion < 1n
      )
        conflict("stale");

      const { connectionBindings } = progress;
      if (!connectionBindings.every(isConnectionBinding)) conflict("invalidated");

      const now = databaseNowIn(tx);
      const checkOwnerDelivery = async () => {
        if (ownerDelivery) {
          const { grant, request, effectId } = ownerDelivery;
          const wait = {
            effectId,
            runId,
            grantEpoch: action.grantEpoch,
            expiresAt: action.expiresAt,
            resultVersion: goal.resultVersion,
          };
          if (!(await ownerDeliveryHoldsIn(tx, grant, session, scope, wait, request, "answer")))
            conflict("invalidated");
          if (!isOwnerDeliveryRequest(request)) {
            if (
              typeof request.attachment !== "string" ||
              !hasOnlyDeliveryInput(request, request.attachment)
            )
              conflict("invalidated");
            return now();
          }
          await tx.$queryRaw`
            SELECT id FROM messages WHERE id = ${messageId} FOR UPDATE
          `;
          const card = await tx.message.findFirst({
            where: { id: messageId, threadId, runId, botId, role: "bot" },
            select: { id: true, blocks: true },
          });
          if (
            !card ||
            !approvalCardPreview(card, wait, request, false, String(request.artifactName))
          )
            conflict("stale");
        }
        return now();
      };
      const permit = await validateApprovalIn(
        tx,
        session,
        { member: memberId, messageId, actionId, previewDigest },
        {
          inputs,
          connectionBindings,
          generation,
          grantEpoch: action.grantEpoch.toString(),
          connectionVersion: action.connectionVersion.toString(),
        },
        checkOwnerDelivery,
      );
      if (permit.outcome === "invalidated") {
        if (permit.reason === "expired") conflict("expired");
        if (["grant_changed", "connection_changed", "member_changed"].includes(permit.reason))
          conflict("invalidated");
        conflict("stale");
      }
      if (
        permit.goalId !== goalId ||
        permit.batchId !== batchId ||
        permit.runId !== runId ||
        permit.actionId !== actionId ||
        permit.messageId !== messageId ||
        permit.threadId !== threadId ||
        permit.memberId !== memberId ||
        permit.generation !== batch.generation ||
        permit.grantEpoch !== action.grantEpoch ||
        permit.connectionVersion !== action.connectionVersion ||
        permit.previewDigest !== previewDigest ||
        (ownerDelivery && previewDigest !== `ap1:${permit.requestHash}`) ||
        permit.expiresAt.getTime() !== action.expiresAt.getTime()
      )
        conflict("stale");

      decidedAt = permit.decidedAt;
    }

    const message = await tx.message.findFirst({
      where: { id: messageId, threadId, runId, botId, role: "bot" },
      select: { id: true, blocks: true },
    });
    if (!message) conflict("stale");
    const pending = pendingAskIn(message);
    if (
      !pending ||
      pending.ask.approvalEffectId !== (action.effectId ?? undefined) ||
      readMessageBlocks(message).blocks.filter(
        (block) => block.kind === "ask" && block.status !== "answered",
      ).length !== 1
    )
      conflict("stale");
    const option =
      pending.ask.actions?.find(({ id }) => id === command.decision) ??
      pending.ask.actions?.find(({ id }) => command.decision === "approve" && id === "allow");
    if (!option || pending.ask.input === "secret") conflict("stale");

    if (action.effectId !== null) {
      const effect = await tx.externalEffect.updateMany({
        where: { id: action.effectId, spaceId, runId, status: "intended" },
        data: {
          status: !expiryClock && command.decision === "approve" ? "approved" : "denied",
          ...(expiryClock ? { result: APPROVAL_EXPIRED_RESULT } : {}),
        },
      });
      if (effect.count !== 1) conflict("stale");
    }

    const { count } = await tx.goalAction.updateMany({
      where: { goalId, actionId, state: "pending" },
      data: {
        state: expiryClock ? "expired" : command.decision === "approve" ? "approved" : "denied",
      },
    });
    if (count !== 1) conflict("stale");
    const updated = await persistAnsweredAskIn(
      appendEvent,
      tx,
      message,
      (block) =>
        block === pending.entry
          ? { ...pending.entry, status: "answered", answer: option.id, selectedIds: [option.id] }
          : block,
      { spaceId, threadId, botId, runId },
    );
    if (!updated) conflict("stale");
    const ended = !!(expiryClock && goal.endsAt && decidedAt >= goal.endsAt);
    if (ended) {
      // This is the exact linked run already checked under the answer locks. A deadline
      // can resolve a card after the goal ends but cannot restart the expired delegation.
      await abortBatchIn(tx, { goalId, batchId, runId });
      const cancelled = await cancelRunsInTransaction(
        tx,
        [{ id: runId, taskId: run.taskId, spaceId, userId }],
        decidedAt,
      );
      if (!cancelled.length) conflict("stale");
      await endUnstartedWorkIn(tx, goalId);
    } else {
      const queued = await tx.run.updateMany({
        where: { ...runWhere, status: "waiting_input", leaseOwner: null, leaseExpiresAt: null },
        data: { status: "queued", wakeAt: null },
      });
      if (queued.count !== 1) conflict("stale");
    }

    const revision = goal.revision + 1n;
    const phase = ended ? "stopped" : "ready";
    await tx.goal.update({
      where: { id: goalId },
      data: {
        phase,
        revision,
        ...(ended && { generation: { increment: 1n }, grantEpoch: { increment: 1n } }),
      },
    });
    await tx.goalJournal.create({
      data: {
        goalId,
        commandKey: commandId,
        revision,
        inputHash,
        actorKind: expiryClock ? "system" : "member",
        disposition: phase,
        subjectRef: actionId,
        reason: expiryClock ? "expired" : command.decision,
        ruleVersion: approvalVersion,
      },
    });

    const { key, payload } = session.goalJobKey({ stage: "attempt", workId: runId, generation });
    await session.jobs.cancelIn(tx, key);
    if (ended) return { outcome: "expired", receipt: receipt(revision), resume: null };
    await session.jobs.enqueueIn(tx, {
      name: "goal.recover",
      payload,
      replaceKey: key,
      availableAt: new Date(decidedAt.getTime() + 330_000),
    });
    const resume = {
      spaceId,
      memberId,
      ...updated,
      goalId,
      batchId,
      runId,
      generation,
      backupKey: key,
    };
    return expiryClock
      ? { outcome: "expired", receipt: receipt(revision), resume }
      : { receipt: receipt(revision), resume };
  });
}
