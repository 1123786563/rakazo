import { AGENT_IMPORT_ASK_ACTION_ID, FIRST_BOT_SPAWN_KEY } from "@rakazo/contracts";
import { displayName, redactSecrets, TAKEOVER_COMPUTER_PENDING_STATE } from "@rakazo/core";
import { goalActionRequestDigest } from "@rakazo/core/node/goal-action-key";
import type { Prisma } from "@rakazo/db";
import {
  appendEventInTransaction,
  createThreadMessageInTransaction,
  expireComputerExecutionLeases,
  MEASURED_COST_SOURCE,
  notifyRealtime,
  publishSpaceChange,
  storedMessageBlocks,
} from "@rakazo/db";
import type { OwnerDeliveryApprovalScope } from "@rakazo/db/approved-goal-binding";
import { ownerDeliveryHoldsIn } from "@rakazo/db/approved-goal-binding";
import { MAX_APPROVAL_DETAIL_LENGTH, truncate } from "../../approvals/approval-ask.js";
import type { FrozenApprovalRequest } from "../../approvals/goal-preview.js";
import { buildApprovalPreview } from "../../approvals/goal-preview.js";
import { scheduleComputerSleep } from "../../computers/computer-idle.js";
import { holdComputerExecutionLeaseForTakeover } from "../../computers/computer-lifecycle.js";
import type { WaitClaim } from "../../goals/wait.js";
import {
  createDecisionWait,
  InvalidWaitError,
  WaitConflictError,
  WaitStaleError,
} from "../../goals/wait.js";
import { reportBotMessageWait } from "../../messaging/bot-messages.js";
import { scheduleRunSecretsExpiry } from "../../secrets/run-secrets-expiry.js";
import type { RunContext } from "../assembly/run-context.js";
import { persistTurnCheckpoint } from "../assembly/run-context.js";
import { publishMessage } from "../assembly/run-messages.js";
import { enqueueSteeringContinuation, renewRunLease } from "../lifecycle/run-lifecycle.js";
import { notifyRun } from "../lifecycle/run-notifications.js";
import {
  canPublishDurableNarration,
  publishInterimMessage,
  publishMidTurnNarration,
  publishNarrationBeforeAsk,
} from "../lifecycle/run-progress.js";
import { clampUserProgressMessage } from "../lifecycle/user-progress.js";
import { wakeRun } from "../wakeups/wake-run.js";
import type { RuntimeEvent } from "./run-turn.js";

/** The resume prompt can use ordinary private labels, but a one-time fix expires with the turn. */
export function resumeActions(actions: RuntimeEvent<"ask">["actions"], coordinates?: string[]) {
  if (!coordinates?.length) return actions;
  return actions?.map(({ id, label }) => ({ id, label: redactSecrets(label, coordinates) }));
}

export async function pauseForAnswer(ctx: RunContext, event: RuntimeEvent<"ask">) {
  const { deps, run, runId, bot, thread, workerId, fence } = ctx;
  if (!(await renewRunLease(deps, ctx.run, workerId, fence))) return;
  await publishNarrationBeforeAsk(ctx);
  const safeText = redactSecrets(event.text, ctx.secrets);
  // The bot's own words under its question, capped like an approval card's detail.
  const safeDetail = event.detail
    ? truncate(redactSecrets(event.detail, ctx.secrets), MAX_APPROVAL_DETAIL_LENGTH)
    : event.detail;
  const safeActions = event.actions?.map((action) => ({
    id: action.id,
    label: redactSecrets(action.label, ctx.secrets),
  }));
  await ctx.computer.checkpoint.flush();
  await persistTurnCheckpoint(ctx, event.executionId);
  await ctx.settleRunningHelpers();
  const paused = await deps.events.pauseRunForInput({
    spaceId: run.spaceId,
    threadId: run.threadId,
    botId: run.botId,
    runId,
    attemptId: ctx.attempt.id,
    leaseOwner: workerId,
    leaseFence: fence,
    onPaused: scheduleRunSecretsExpiry(deps.jobs, runId),
    blocks: [
      {
        kind: "ask",
        text: safeText,
        detail: safeDetail,
        // A runtime ask's detail is prose the bot wrote, never tool arguments.
        ...(safeDetail ? { detailFormat: "text" as const } : {}),
        ...(safeDetail && event.detailMarkdown ? { detailMarkdown: true as const } : {}),
        ...(event.multiple ? { multiple: true as const } : {}),
        status: "pending",
        actions: (await isFirstBotOpening(ctx))
          ? [...(safeActions ?? []), IMPORT_ACTION]
          : safeActions,
      },
    ],
    offeredActions: resumeActions(event.actions, ctx.state.locationSecrets),
  });
  if (!paused) return;
  await enqueueSteeringContinuation(deps, paused.continuationRunId);
  await reportBotMessageWait(deps, run, bot, safeText, ctx.attempt.id);
  await notifyRun(deps, run, {
    kind: "help",
    title: `${displayName(bot.name, "Bot")} needs an answer`,
    body: safeText,
    botId: bot.id,
    threadId: thread.id,
  });
}

type TrustedGoalDecision = {
  attachmentEvidence?: { inputRef: string; runId: string; attemptId: string; fence: number };
  actionId: string;
  producerCallId: string;
  grantEpoch: bigint;
  connectionVersion: bigint;
  request: FrozenApprovalRequest & {
    artifactId: string;
    artifactFamilyId: string;
    artifactVersion: number;
    contentDigest: string;
    recipient: string;
    attachment: string;
    devices: string[];
    quoteMicros: number;
    message: string;
    inputs: string[];
    connectionBindings: Array<{ sourceId: string; bindingRef: string }>;
  };
} & (
  | { kind: "post_to_group" }
  | { kind: "send"; owner: OwnerDeliveryApprovalScope; request: { artifactName: string } }
);

/** Only a server-side goal tool gate with a frozen, authorized proposal may call this. */
export async function pauseGoalForDecision(
  deps: Pick<RunContext["deps"], "prisma" | "realtime"> & {
    jobs: Pick<RunContext["deps"]["jobs"], "enqueueIn" | "cancelIn">;
  },
  claim: WaitClaim,
  decision: TrustedGoalDecision,
): Promise<{ messageId: string; outcome: "waiting_input" }> {
  const { request, preview: original, previewDigest } = buildApprovalPreview(decision.request);
  const preview =
    decision.kind === "send"
      ? { ...original, artifact: { name: decision.request.artifactName, version: 1 } }
      : original;
  const { actionId, producerCallId, kind, grantEpoch, connectionVersion } = decision;
  const { inputs, connectionBindings } = decision.request;
  const evidence = decision.attachmentEvidence && { ...decision.attachmentEvidence };
  const inputCount = new Set(inputs).size;
  const bindingCount = new Set(connectionBindings.map(({ sourceId }) => sourceId)).size;
  if (
    !producerCallId.trim() ||
    (kind !== "post_to_group" && kind !== "send") ||
    (kind === "send" && !!evidence) ||
    decision.request.recipient !== preview.destination.id ||
    decision.request.attachment !== decision.request.artifact ||
    String(decision.request.quoteMicros) !== preview.amount.micros ||
    !decision.request.message.trim() ||
    (evidence
      ? evidence.inputRef !== `sha256:${decision.request.contentDigest}` ||
        !inputs.includes(evidence.inputRef) ||
        evidence.runId !== claim.runId ||
        evidence.attemptId !== claim.attemptId ||
        evidence.fence !== claim.leaseFence
      : !inputs.includes(decision.request.attachment)) ||
    !connectionBindings.length ||
    inputCount !== inputs.length ||
    bindingCount !== connectionBindings.length
  ) {
    throw new InvalidWaitError();
  }
  const requestHash = goalActionRequestDigest(request);
  const idempotencyKey = `goal-wait:${goalActionRequestDigest({ goalId: claim.goalId, actionId })}`;
  const committed = await deps.prisma.$transaction(async (tx) => {
    let card: { messageId: string; threadId: string; spaceId: string; seq: number } | undefined;
    const outcome = await createDecisionWait(deps.jobs).waitForDecisionIn(tx, claim, {
      actionId,
      previewDigest,
      intentRef: previewDigest,
      grantEpoch,
      connectionVersion,
      expiresAt: new Date(preview.expiresAt),
      async stageIn(tx, run) {
        if (decision.kind === "send") {
          const { owner } = decision;
          const current = await tx.goal.findUniqueOrThrow({
            where: { id: claim.goalId },
            select: { membershipId: true, resultVersion: true },
          });
          if (
            !run.userId ||
            !current.membershipId ||
            !(await ownerDeliveryHoldsIn(
              tx,
              owner,
              { spaceId: run.spaceId, userId: run.userId },
              {
                goalId: claim.goalId,
                memberId: current.membershipId,
                botId: run.botId,
                threadId: run.threadId,
              },
              {
                grantEpoch,
                runId: claim.runId,
                expiresAt: new Date(preview.expiresAt),
                resultVersion: current.resultVersion,
              },
              request,
              "answer",
            ))
          )
            throw new WaitStaleError();
          const usage = await tx.usageRecord.findFirst({
            where: {
              spaceId: run.spaceId,
              userId: run.userId,
              runId: claim.runId,
              callId: producerCallId,
            },
            select: { costSource: true },
          });
          const reservation = await tx.goalReservation.findUnique({
            where: { callId: producerCallId },
            select: { goalId: true, state: true },
          });
          if (
            !usage ||
            reservation?.goalId !== claim.goalId ||
            !(
              (reservation.state === "unknown" && usage.costSource === null) ||
              (reservation.state === "settled" && usage.costSource === MEASURED_COST_SOURCE)
            )
          )
            throw new WaitStaleError();
        } else {
          const { artifactId, artifactFamilyId, artifactVersion, contentDigest } = decision.request;
          const [group] = await tx.$queryRaw<Array<{ id: string; name: string }>>`
          SELECT g.id, g.name FROM chat_groups g
          JOIN chat_group_members m ON m."groupId" = g.id AND m."botId" = ${run.botId}
          JOIN threads t ON t."groupId" = g.id
          JOIN bots b ON b.id = m."botId" AND b."archivedAt" IS NULL
          WHERE g.id = ${preview.destination.id} AND g."spaceId" = ${run.spaceId}
            AND g."archivedAt" IS NULL AND t.id <> ${run.threadId}
          FOR SHARE OF g, m, t, b
        `;
          const [artifact] = await tx.$queryRaw<
            Array<{
              name: string;
              version: number;
              runId: string | null;
              botId: string | null;
              userId: string;
            }>
          >`
          SELECT name, version, "runId", "botId", "userId" FROM artifacts
          WHERE id = ${artifactId} AND "spaceId" = ${run.spaceId}
            AND COALESCE("rootArtifactId", id) = ${artifactFamilyId}
            AND version = ${artifactVersion} AND hash = ${contentDigest}
            AND "memberUserId" IS NULL
            AND ("groupId" = ${preview.destination.id} OR
              ("groupId" IS NULL AND "userId" = ${run.userId}))
          FOR SHARE
        `;
          if (
            !group ||
            group.name !== preview.destination.label ||
            !artifact ||
            (evidence &&
              (artifact.runId !== claim.runId ||
                artifact.botId !== run.botId ||
                artifact.userId !== run.userId)) ||
            `${artifact.name}@${artifact.version}` !== decision.request.artifact
          )
            throw new WaitStaleError();
        }
        const sources = await tx.$queryRaw<
          Array<{ sourceId: string; bindingRef: string; epoch: bigint; connected: boolean }>
        >`
          SELECT s."sourceId", s."bindingRef", s.epoch,
                 (c."spaceId" = ${run.spaceId} AND c."userId" = ${run.userId}
                  AND c.status = 'connected') AS connected
          FROM goal_sources s
          JOIN connections c ON c.id = s."bindingRef"
          WHERE s."goalId" = ${claim.goalId} AND s.enabled
          ORDER BY s."sourceId" FOR SHARE OF s, c
        `;
        const bindings = new Map(
          connectionBindings.map(({ sourceId, bindingRef }) => [sourceId, bindingRef]),
        );
        if (
          sources.length !== connectionBindings.length ||
          sources.some(
            ({ sourceId, bindingRef, epoch, connected }) =>
              !connected || bindings.get(sourceId) !== bindingRef || epoch !== connectionVersion,
          )
        )
          throw new WaitStaleError();

        const events = await tx.goalInbox.findMany({
          where: {
            goalId: claim.goalId,
            batchId: claim.batchId,
            state: "attached",
            inputRef: { in: inputs },
          },
          orderBy: { seq: "asc" },
          select: {
            payloadHash: true,
            inputRef: true,
            seq: true,
            sourceId: true,
            epoch: true,
            sourceVersion: true,
          },
        });
        if (
          events.length !== inputs.length ||
          (kind === "send" && events[0]?.payloadHash !== decision.request.contentDigest) ||
          (evidence &&
            !events.some(
              ({ inputRef, payloadHash }) =>
                inputRef === evidence.inputRef && payloadHash === decision.request.contentDigest,
            )) ||
          events.some(
            ({ inputRef, sourceId, epoch }, index) =>
              inputRef !== inputs[index] || !bindings.has(sourceId) || epoch !== connectionVersion,
          )
        )
          throw new WaitStaleError();

        const [existing] = await tx.$queryRaw<
          Array<{
            id: string;
            spaceId: string;
            runId: string;
            kind: string;
            status: string;
          }>
        >`
          SELECT id, "spaceId", "runId", kind, status FROM external_effects
          WHERE "idempotencyKey" = ${idempotencyKey} FOR UPDATE
        `;
        const effect = existing
          ? await tx.externalEffect.findUniqueOrThrow({ where: { id: existing.id } })
          : await tx.externalEffect.create({
              data: {
                idempotencyKey,
                spaceId: run.spaceId,
                runId: claim.runId,
                kind,
                status: "intended",
                request: request as Prisma.InputJsonObject,
              },
            });
        if (
          effect.spaceId !== run.spaceId ||
          effect.runId !== claim.runId ||
          effect.kind !== kind ||
          effect.status !== "intended" ||
          !effect.request ||
          typeof effect.request !== "object" ||
          Array.isArray(effect.request) ||
          goalActionRequestDigest(effect.request) !== requestHash
        )
          throw new WaitConflictError();

        const blocks = [
          {
            kind: "ask",
            text: preview.destination.label,
            detail: JSON.stringify(preview),
            detailFormat: "text",
            status: "pending",
            approvalEffectId: effect.id,
            actions: [
              { id: "allow", label: "Approve" },
              { id: "deny", label: "Deny" },
            ],
          },
        ] satisfies Parameters<typeof createThreadMessageInTransaction>[1]["blocks"];
        const message = await createThreadMessageInTransaction(tx, {
          threadId: run.threadId,
          role: "bot",
          blocks,
          botId: run.botId,
          runId: claim.runId,
          lease: { owner: claim.holder, fence: claim.leaseFence },
        });
        await appendEventInTransaction(tx, {
          spaceId: run.spaceId,
          threadId: run.threadId,
          botId: run.botId,
          type: "thread.message.created",
          runId: claim.runId,
          payload: { messageId: message.id, role: "bot", blocks },
        });
        const waiting = await appendEventInTransaction(tx, {
          spaceId: run.spaceId,
          threadId: run.threadId,
          botId: run.botId,
          type: "run.waiting_input",
          runId: claim.runId,
          payload: { ...(run.userId ? { userId: run.userId } : {}) },
        });
        await expireComputerExecutionLeases(tx, { runId: claim.runId });
        card = {
          messageId: message.id,
          threadId: run.threadId,
          spaceId: run.spaceId,
          seq: waiting.seq,
        };
        return {
          waitMessageId: message.id,
          effectId: effect.id,
          progress: {
            producerCallId,
            inputs,
            connectionBindings,
            inputRefs: events.map(({ seq, sourceId, epoch, sourceVersion }) => ({
              sourceId,
              seq: seq.toString(),
              epoch: epoch.toString(),
              sourceVersion: sourceVersion?.toString() ?? null,
            })),
          },
        };
      },
    });
    if (!card) throw new InvalidWaitError();
    return { ...card, outcome };
  });
  await notifyRealtime(deps.realtime, committed.threadId, committed.seq);
  await publishSpaceChange(deps.realtime, committed.spaceId, "runs");
  return { messageId: committed.messageId, outcome: committed.outcome };
}

const IMPORT_ACTION = { id: AGENT_IMPORT_ASK_ACTION_ID, label: "Move from another assistant" };

/** The first question the bot a new account starts with asks, as it introduces itself. */
async function isFirstBotOpening({ deps, run, bot }: RunContext): Promise<boolean> {
  if (run.trigger !== "created" || bot.spawnKey !== FIRST_BOT_SPAWN_KEY) return false;
  // A new bot's chat holds only its introduction so far, so the whole thread is a short read.
  const messages = await deps.prisma.message.findMany({
    where: { threadId: run.threadId },
    select: { id: true, role: true, blocks: true },
  });
  return !messages.some(
    (message) =>
      message.role === "user" || storedMessageBlocks(message).some((block) => block.kind === "ask"),
  );
}

export async function pauseForTakeover(ctx: RunContext, event: RuntimeEvent<"takeover">) {
  const { deps, run, runId, bot, thread, workerId, fence } = ctx;
  const { reply } = ctx.state;
  if (!(await renewRunLease(deps, ctx.run, workerId, fence))) return;
  // The user takes over the computer's screen, so it must be up before the run waits.
  await ctx.computer.get("takeover");
  const safeReason = redactSecrets(event.reason, ctx.secrets);
  // Publish pending narration as tagged mid-turn progress so reconciliation
  // does not treat pre-takeover text as the delegated final result.
  await publishMidTurnNarration(ctx);
  if (reply.assembled.trim()) {
    const narration = clampUserProgressMessage(redactSecrets(reply.assembled, ctx.secrets));
    if (narration && canPublishDurableNarration(ctx)) {
      await publishInterimMessage(ctx, narration);
    } else if (narration) {
      reply.discardedMidTurnNarration = true;
      reply.lastDiscardedMidTurnNarration = narration;
    }
    reply.assembled = "";
    reply.hasStreamedText = false;
    reply.pendingProgress = "";
  }
  // Give the user a full idle period to answer before the computer may suspend.
  scheduleComputerSleep(deps.jobs, ctx.computer.stored.id);
  // The workspace is not saved here: a save closes the browsers and can make the computer refuse
  // control, and the user is about to need both. The resumed run saves it.
  await ctx.settleRunningHelpers();
  // A heartbeat renewal landing after the hold would shorten it to an ordinary lease.
  await ctx.pauseComputerLeaseRenewal();
  if (!(await holdComputerExecutionLeaseForTakeover(deps.prisma, ctx.computer.lease))) {
    throw new Error("Computer lease expired before takeover");
  }
  // The card lets the user take over at once, so the hold comes first; an answer before the pause finds it.
  await publishMessage(
    deps,
    run,
    "bot",
    [{ kind: "computer", state: TAKEOVER_COMPUTER_PENDING_STATE, text: safeReason }],
    true,
  );
  // A restart resumes past the saved request, so the card must already be posted.
  await persistTurnCheckpoint(ctx, event.executionId);
  const paused = await deps.events.pauseRunForTakeover({
    spaceId: run.spaceId,
    threadId: run.threadId,
    botId: run.botId,
    runId,
    attemptId: ctx.attempt.id,
    leaseOwner: workerId,
    leaseFence: fence,
    reason: safeReason,
  });
  if (!paused) return;
  ctx.stopHeartbeatAfterCompletion();
  if (typeof paused === "object" && !paused.waiting) {
    await wakeRun(deps.jobs, paused.continuationRunId);
    return;
  }
  ctx.state.lease.retainComputer = true;
  await notifyRun(deps, run, {
    kind: "takeover",
    title: `${displayName(bot.name, "Bot")} needs you on the screen`,
    body: safeReason,
    botId: bot.id,
    threadId: thread.id,
  });
  if (typeof paused === "object") {
    await wakeRun(deps.jobs, paused.continuationRunId);
  }
}
