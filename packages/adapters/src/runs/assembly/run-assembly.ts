import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { ClientError, withAbort } from "@rakazo/core";
import type { ClosedBatch } from "@rakazo/db";
import {
  CheckpointLeaseLostError,
  createGoalBudgetService,
  lockGoalAttemptIn,
  Prisma,
  RunHistoryWriteError,
  runAsSystem,
  runAsSystemInTransaction,
  runAsTenant,
} from "@rakazo/db";
import {
  approvedDeliveryBindingsHoldIn,
  hasOnlyDeliveryInput,
} from "@rakazo/db/approved-goal-binding";
import {
  persistPrivateGoalDraftIn,
  preparePrivateGoalDraftKeys,
} from "@rakazo/db/goal-private-draft";
import {
  prepareQuoteSnapshotKeys,
  readOpenBatchQuoteIn,
  readQuoteSnapshotIn,
} from "@rakazo/db/goal-quote-snapshot";
import { bestEffort, getLogger } from "@rakazo/logging";
import { createGoalBackups } from "../../goals/backup.js";
import { budgetWait } from "../../goals/budget-wait.js";
import { createHandoff } from "../../goals/handoff.js";
import { heldApprovalTurn } from "../../goals/held-approval-proposal.js";
import type { GoalModelCallBudget } from "../../goals/model-budget.js";
import {
  budgetedCallObserver,
  ModelBudgetWaitError,
  reservationBindingOf,
} from "../../goals/model-budget.js";
import { offlineMeteringKey, prepareGoalModelTrialInput } from "../../goals/model-trial-input.js";
import { handOffGoalGroupApproval } from "../../goals/tool-proposal.js";
import { resolveRunMediaSources } from "../../media/media-sources.js";
import { hostedMediaWithinAllowance } from "../../media/media-usage.js";
import { isMeetingChat, recentChatMeetings } from "../../meetings/meeting-chat.js";
import { recentMeetingContext } from "../../meetings/meeting-chat.prompt.js";
import { READ_MEETING_TRANSCRIPT } from "../../meetings/meeting-chat.tool-definition.js";
import type { ExecutorDeps } from "../executor/executor-deps.js";
import type {
  GoalReadRequest,
  GoalTrialDeps,
  RunExecutorServices,
  RunHold,
} from "../lifecycle/run-attempt.js";
import {
  bindRunShutdown,
  goalBatchEventCount,
  goalBatchScope,
  goalInputEvents,
} from "../lifecycle/run-attempt.js";
import {
  mayOpenModelStream,
  requeueComputerRun,
  requeueInterruptedRun,
} from "../lifecycle/run-lifecycle.js";
import { runGoalModelTurn } from "../turn/run-model-turn.js";
import { takeoverCheckpointOf } from "../turn/takeover-resume.js";
import { wakeRun } from "../wakeups/wake-run.js";
import { runApprovedGroupAttempt } from "./approved-group-attempt.js";
import type { AssemblyTiming } from "./assembly-timing.js";
import { assemblyTiming } from "./assembly-timing.js";
import type { ReadOnlyGoalResult, ReadOnlyReceipt } from "./goal-read.js";
import { executeReadOnlyGoal, readOnlyDraftContent } from "./goal-read.js";
import {
  prepareRunComputer,
  resolveRunCapabilities,
  selectRunTools,
  startTurnModel,
} from "./run-assembly-capabilities.js";
import { buildTurnPrompt, createRunContext } from "./run-assembly-context.js";
import { loadTurnContext, readThreadHistory } from "./run-assembly-history.js";
import type { ReadOnlyQuoteSelection } from "./run-assembly-read-only.js";
import { assembleReadOnlyGoalQuote, readHeldQuote } from "./run-assembly-read-only.js";
import type { ConnectedRun } from "./run-assembly-records.js";
import { connectRun, loadRunRecords, loadSavedTurn } from "./run-assembly-records.js";
import { loadComputerInstructions } from "./run-computer-instructions.js";
import { loadModelFallbacks } from "./run-model-fallbacks.js";

export type { ReadOnlyGoalRuntime, ReadOnlyQuoteSelection } from "./run-assembly-read-only.js";
export { assembleReadOnlyGoal, assembleReadOnlyGoalQuote } from "./run-assembly-read-only.js";

/** A restricted caller owns the held model turn. Goal runs keep their separate assembly path. */
export function assembleHeldApprovalTurn(
  hold: RunHold,
  budget: GoalModelCallBudget,
  assertDispatch?: () => void,
) {
  return heldApprovalTurn(hold, budget, assertDispatch);
}

/** Undefined when setup ended the run or handed it back, so there is no turn to run. */
export async function assembleRunTurn(services: RunExecutorServices, hold: RunHold) {
  if (hold.run.trigger === "goal" && services.executorDeps?.goalTrial) {
    await runGoalRead(services.executorDeps, hold);
    return;
  }
  if (hold.run.trigger === "goal" && services.executorDeps?.approvedGroup) {
    await runApprovedGroupAttempt(hold, services.executorDeps.approvedGroup);
    return;
  }
  const startedAt = Date.now();
  const timing = assemblyTiming();
  let outcome = "failed";
  try {
    const reader = hold.deps.readOnlyGoal;
    if (hold.run.trigger === "goal" && reader && reader.spaceId === hold.run.spaceId) {
      const attempt = {
        runId: hold.runId,
        attemptId: hold.attempt.id,
        workerId: hold.workerId,
        fence: hold.fence,
        spaceId: hold.run.spaceId,
        userId: hold.run.userId,
      };
      const selection = hold.lease.valid ? await reader.select(attempt) : null;
      const result = await assembleReadOnlyGoalQuote(
        hold.deps.prisma,
        hold,
        selection,
        selection
          ? {
              attemptId: attempt.attemptId,
              grantEpoch: selection.grantEpoch,
              memberId: selection.memberId,
              checkpointVersion: selection.checkpointVersion,
            }
          : undefined,
      );
      if (result && hold.lease.valid) await reader.settle(attempt, result);
      outcome = result?.kind ?? "stopped";
      return;
    }
    if (hold.run.trigger === "goal") {
      // Keep the existing attempt backup. An immediate handoff could wake this same host.
      outcome = "wait";
      return;
    }
    const result = await assemble(services, hold, timing);
    outcome = result ? "ready" : "stopped";
    return result;
  } finally {
    getLogger().info("run.assembly_timing", {
      "run.id": hold.runId,
      "run.attempt_id": hold.attempt.id,
      "run.assembly_outcome": outcome,
      "run.assembly_start_unix_ms": startedAt,
      ...timing.finish(),
    });
  }
}

type GoalReadRow = Omit<GoalReadRequest, "stepKey"> & {
  batchId: string;
  generation: bigint;
  seq: bigint;
  total: bigint;
  leaseExpiresAt: Date;
  memberId: string;
  grantEpoch: bigint;
  checkpointVersion: bigint;
};

class GoalReadAuthorizationLost extends Error {}

/** The read-only step produced no draft; the run's bounded setup retries and fenced end apply. */
class GoalReadRefusedError extends Error {
  constructor(readonly refusal: string) {
    super(`A read-only goal step produced no draft: ${refusal}`);
    this.name = "GoalReadRefusedError";
  }
}

/**
 * Hands a claimed goal run back to the queue under its own fence. The wake that follows meets the
 * claim gate again, so a run with nothing readable now takes no lease; a run whose fence moved is
 * left to the attempt that holds it.
 */
async function handBackGoalRun(hold: RunHold) {
  const { deps, runId, workerId, fence, lease } = hold;
  if (!lease.valid) return;
  lease.handedBack = await requeueInterruptedRun(deps, runId, workerId, fence);
}

/** The completion found the run or its batch moved on to another attempt. Nothing restarts it. */
function lostToAnotherAttempt(error: unknown) {
  return (
    error instanceof CheckpointLeaseLostError ||
    error instanceof RunHistoryWriteError ||
    (error instanceof ClientError && error.code === "stale")
  );
}

function readGoalInputs(
  db: Pick<Prisma.TransactionClient, "$queryRaw">,
  hold: RunHold,
  closed?: ClosedBatch,
) {
  const { run, workerId, fence } = hold;
  const batchState = closed ? "closed" : "open";
  const inboxState = closed ? "applied" : "attached";
  return db.$queryRaw<GoalReadRow[]>`
    SELECT g."id" AS "goalId", b."batchId", b."generation",
      s."sourceId", s."bindingRef", s."epoch", i."seq", r."leaseExpiresAt",
      g."membershipId" AS "memberId", g."grantEpoch", g."checkpointVersion",
      ${goalBatchEventCount(inboxState)} AS "total"
    ${goalInputEvents(inboxState)}
    ${goalBatchScope(run, batchState)}
      ${
        closed
          ? Prisma.empty
          : Prisma.sql`
        AND g."phase" = 'running' AND r."status" = 'running'
        AND r."leaseOwner" = ${workerId} AND r."leaseFence" = ${fence}
        AND r."leaseExpiresAt" > (clock_timestamp() AT TIME ZONE 'UTC')`
      }
    ORDER BY i."seq"
    ${closed ? Prisma.sql`FOR SHARE OF s, c` : Prisma.empty}
  `;
}

function singleReadInput(rows: readonly GoalReadRow[]) {
  const [first] = rows;
  // One read covers a batch from one binding. Never apply events from an unread binding.
  if (
    !first ||
    first.total !== BigInt(rows.length) ||
    rows.some((row) => row.sourceId !== first.sourceId || row.epoch !== first.epoch)
  )
    return;
  return first;
}

type ApprovedResult = {
  effectId: string;
  request: unknown;
  attachment: string;
  actionId: string;
  recipientKey: string;
  artifactId: string;
  name: string;
  mimeType: string;
  size: number;
  hash: string;
};

// The trial can finish a previously approved private attachment, never choose a
// recipient or create an approval. T6 rechecks the action and covers both jobs.
async function approvedResult(
  db: Prisma.TransactionClient,
  hold: RunHold,
  input: GoalReadRow,
  closed = false,
) {
  const { runId, run } = hold;
  const results = await db.$queryRaw<ApprovedResult[]>`
    SELECT a."actionId", e.id AS "effectId", e.request, e.request->>'attachment' AS attachment, m.id AS "recipientKey", f.id AS "artifactId", f.name, f."mimeType", f.size, f.hash
      FROM goals g JOIN goal_actions a ON a."goalId"=g.id AND a."grantEpoch"=g."grantEpoch"
      JOIN external_effects e ON e.id=a."effectId" AND e."spaceId"=g."spaceId" AND e."runId"=${runId}
      JOIN messaging_identities m ON m.id=e.request->>'recipientKey' AND m."spaceId"=g."spaceId"
        AND m."botId"=g."botId" AND m."userId"=g."ownerId"
      JOIN artifacts f ON f."runId"=e."runId" AND f."spaceId"=g."spaceId" AND f."botId"=g."botId"
        AND f."userId"=g."ownerId" AND f."memberUserId"=g."ownerId" AND f."groupId" IS NULL
      WHERE g.id=${input.goalId} AND g."spaceId"=${run.spaceId} AND g.generation=${input.generation}
        AND g."ownerId"=${run.userId} AND g."botId"=${run.botId} AND g."grantEpoch"=${input.grantEpoch}
        AND a."batchId"=${input.batchId} AND a.state='approved' AND e.kind='send' AND e.status='approved'
        AND e.request->>'audience'='owner' AND e.request->>'attachment'=f.id||'@'||(g."resultVersion"+${closed ? 0n : 1n})
        AND e.request->'inputs'=jsonb_build_array(e.request->>'attachment')
        AND (e.request->>'contentDigest' IS NULL OR e.request->>'contentDigest'=f.hash)
        AND a."expiresAt">clock_timestamp() AT TIME ZONE 'UTC'
      LIMIT 2 ${closed ? Prisma.sql`FOR SHARE OF a,e,m,f` : Prisma.empty}
  `;
  const [result, duplicate] = results;
  if (!result || duplicate || !hasOnlyDeliveryInput(result.request, result.attachment)) return;
  const { effectId, actionId } = result;
  const { goalId, batchId } = input;
  const { spaceId, userId } = run;
  // T6 validates the current binding again while staging in its own transaction.
  if (
    !closed &&
    !(await approvedDeliveryBindingsHoldIn(
      db,
      { spaceId, userId, runId, goalId, batchId, effectId, actionId },
      undefined,
    ))
  )
    return;
  return result;
}

async function runGoalRead(
  { goalTrial, approvedDeliverySpaceId }: GoalTrialDeps & { approvedDeliverySpaceId?: string },
  hold: RunHold,
) {
  const { deps, run, runId, workerId, fence, lease } = hold;
  if (!lease.valid) return;
  // The claim gate admitted this run for a trial of its Space. Anything else hands it back at
  // once instead of holding its lease until the lease runs out.
  if (goalTrial?.spaceId !== run.spaceId) return handBackGoalRun(hold);
  const rows = await runAsSystem("read the claimed goal's authorized inputs", () =>
    readGoalInputs(deps.prisma, hold),
  );
  const input = singleReadInput(rows);
  // The batch lost its one readable binding, or its goal's authorization, after the claim.
  if (!input) return handBackGoalRun(hold);
  if (!lease.valid) return;
  const { goalId, batchId, generation, sourceId, bindingRef, epoch, seq } = input;
  const stepKey = `read:${seq}`;
  const controller = new AbortController();
  hold.abort.controller = controller;
  bindRunShutdown(hold, deps.shutdownSignal);
  const { signal } = controller;
  if (signal.aborted) return;

  try {
    const { userId, spaceId, threadId, botId } = run;
    const claim = { goalId, batchId, generation, runId };
    const context: ReadOnlyQuoteSelection["context"] = {
      account: { userId, spaceId },
      goal: { ownerId: userId, spaceId, threadId, botId },
      chat: { id: threadId, spaceId, memberUserId: userId, memberBotId: botId },
      generation,
      scope: {
        goal: ["read"],
        member: ["read"],
        connection: ["read"],
        tool: goalTrial.allowedTools,
      },
      capabilities: { model: false, writeTools: false },
    };
    let result: ReadOnlyGoalResult | { kind: "approved"; file: ApprovedResult } | undefined;
    let candidate: ReadOnlyReceipt | undefined;
    const trial = deps.goalModelTrial ?? deps.goalOfflineHost?.nextClaim;
    const interpret =
      trial?.scope?.runId === runId ||
      (!trial &&
        (deps.heldApprovalProposal?.goalId === goalId ||
          Boolean(deps.goalOfflineHost?.authorizeHeldTrial)));
    const approved =
      approvedDeliverySpaceId === spaceId && !interpret && !deps.heldApprovalProposal
        ? await runAsSystem("locate the run's approved owner result", () =>
            deps.prisma.$transaction((tx) => approvedResult(tx, hold, input)),
          )
        : undefined;
    if (approved) result = { kind: "approved", file: approved };
    else if (interpret && !goalTrial.quoteKeys) return await waitForGoalModel(hold, input);
    else if (goalTrial.quoteKeys && rows.length > 1) {
      if (interpret) return handBackGoalRun(hold);
      const keys = await preparePrivateGoalDraftKeys(goalTrial.quoteKeys, spaceId);
      const quoteKeys = await runAsTenant({ spaceId, userId }, () =>
        prepareQuoteSnapshotKeys(deps.prisma, spaceId, "read"),
      );
      const authority = {
        ...claim,
        spaceId,
        userId,
        threadId,
        botId,
        memberId: input.memberId,
        grantEpoch: input.grantEpoch,
        attemptId: hold.attempt.id,
        workerId,
        fence,
      };
      for (const row of rows) {
        if (!lease.valid || signal.aborted) return;
        const step = await runAsTenant({ spaceId, userId }, () =>
          deps.prisma.$transaction(async (tx): Promise<ReadOnlyReceipt | undefined> => {
            const quote = await readOpenBatchQuoteIn(quoteKeys, tx, { ...authority, seq: row.seq });
            if (quote.kind === "wait" || !lease.valid || signal.aborted) return;
            if (quote.kind === "committed") return quote.receipt;
            if (
              quote.sourceId !== sourceId ||
              quote.bindingRef !== bindingRef ||
              quote.epoch !== epoch
            )
              return;
            const draft = executeReadOnlyGoal(claim, {
              ...context,
              source: quote,
              previous: null,
              receipts: [],
            });
            if (draft.kind !== "draft") return;
            const { receipt } = await persistPrivateGoalDraftIn(
              tx,
              { ...authority, holder: workerId },
              quote.checkpointVersion,
              {
                stepKey: draft.stepKey,
                draftDigest: draft.reference.digest,
                content: readOnlyDraftContent(goalId, draft.stepKey, quote.quoteMicros),
              },
              keys,
            );
            return receipt;
          }),
        );
        if (!step) return;
        candidate = step;
      }
      if (!candidate) return;
      result = {
        kind: "draft",
        stepKey: candidate.stepKey,
        reference: { artifactRef: candidate.artifactRef, digest: candidate.digest },
        reused: false,
        usage: { modelCalls: 0, outboundSends: 0 },
      };
    } else if (goalTrial.quoteKeys) {
      const keys = await preparePrivateGoalDraftKeys(goalTrial.quoteKeys, spaceId);
      if (!lease.valid || signal.aborted) return;
      const read = await readHeldQuote(
        deps.prisma,
        hold,
        { claim, seq, context },
        {
          attemptId: hold.attempt.id,
          memberId: input.memberId,
          grantEpoch: input.grantEpoch,
          checkpointVersion: input.checkpointVersion,
          keys,
        },
        interpret,
      );
      result = read;
      if (interpret && read?.kind === "draft" && !read.reused) {
        const turn = await runGoalTurn(hold, input, read, keys, signal);
        if (turn.kind === "approval") return hold.stopHeartbeatAfterCompletion();
        if (turn.kind === "wait") {
          if (!lease.valid || signal.aborted) return;
          const denial = "wait" in turn && turn.wait === "exhausted" ? turn.attemptKey : undefined;
          return await waitForGoalModel(hold, input, denial);
        }
        candidate = turn.receipt;
      }
    } else {
      const { quoteMicros } = await withAbort(
        goalTrial.read({ goalId, sourceId, bindingRef, epoch, stepKey }),
        signal,
      );
      if (!lease.valid || signal.aborted) return;
      result = executeReadOnlyGoal(claim, {
        ...context,
        source: { stepKey, quoteMicros },
        previous: null,
        receipts: [],
      });
    }
    if (!result || !lease.valid || signal.aborted) return;
    if (result.kind === "approved" || result.kind === "draft" || result.kind === "unchanged") {
      const file = result.kind === "approved" ? result.file : undefined;
      const evidence =
        result.kind === "approved"
          ? {}
          : result.kind === "draft"
            ? { goalReceipt: candidate ?? { stepKey: result.stepKey, ...result.reference } }
            : {
                unchangedQuote: {
                  seq,
                  grantEpoch: input.grantEpoch,
                  keys: await prepareQuoteSnapshotKeys(deps.prisma, spaceId, "read"),
                },
              };
      const backups = createGoalBackups(deps.jobs);
      const handoff = createHandoff(deps.jobs);
      let nextRunId: string | undefined;
      const finalized = await deps.events.finalizeRun({
        spaceId,
        threadId,
        botId,
        runId,
        taskId: run.taskId,
        attemptId: hold.attempt.id,
        leaseOwner: workerId,
        leaseFence: fence,
        outcome: "completed",
        blocks: file
          ? [
              {
                kind: "file",
                artifactId: file.artifactId,
                name: file.name,
                size: file.size,
                mimeType: file.mimeType,
              },
            ]
          : [],
        ...evidence,
        onGoalClosedIn: (tx: Prisma.TransactionClient, closed: ClosedBatch) =>
          runAsSystemInTransaction(tx, "confirm the goal read and hand off", async () => {
            nextRunId = undefined;
            const latest = await readGoalInputs(tx, hold, closed);
            const current = singleReadInput(latest);
            if (
              !current ||
              closed.goalId !== goalId ||
              closed.batchId !== batchId ||
              closed.runId !== runId ||
              current.generation !== generation ||
              current.bindingRef !== bindingRef ||
              current.epoch !== epoch ||
              latest.length !== rows.length ||
              latest.length !== closed.applied.length ||
              latest.some(
                (row, index) =>
                  row.seq !== rows[index]?.seq ||
                  row.seq !== closed.applied[index] ||
                  row.sourceId !== sourceId,
              )
            )
              throw new GoalReadAuthorizationLost();
            if (file) {
              const delivered = closed.deliveries?.filter((row) => row.channel === "external");
              if (
                delivered?.length !== 1 ||
                delivered[0]?.actionId !== file.actionId ||
                delivered[0]?.recipientKey !== file.recipientKey ||
                !isDeepStrictEqual(await approvedResult(tx, hold, current, true), file)
              )
                throw new GoalReadAuthorizationLost();
            }
            if ("goalReceipt" in evidence && evidence.goalReceipt)
              await tx.goal.update({
                where: { id: goalId },
                data: { revision: { increment: 1n } },
              });
            await backups.releaseIn(tx, "attempt", runId, String(generation));
            nextRunId = await handoff.closeAndHandoffIn(tx, closed);
          }),
      });
      if (!finalized) return;
      hold.stopHeartbeatAfterCompletion();
      if (nextRunId) await wakeRun(deps.jobs, nextRunId);
      return;
    }
    throw new GoalReadRefusedError(`${result.kind}: ${result.reason}`);
  } catch (error) {
    if (lostToAnotherAttempt(error)) return;
    // The authorization went away while the read ran. The whole completion rolled back; the run
    // goes back to the queue and is claimed again only once its batch is readable.
    if (error instanceof GoalReadAuthorizationLost) return handBackGoalRun(hold);
    if (signal.aborted || !lease.valid) return;
    throw error;
  }
}

async function assemble(services: RunExecutorServices, hold: RunHold, timing: AssemblyTiming) {
  const saved = await loadSavedTurn(services, hold);
  timing.stage("records");
  const records = await loadRunRecords(services, hold, { saved, timing });
  // These reads depend only on the authorized records. Start them alongside
  // connector setup. Observe early failures even if setup stops before the join.
  const meetingChat = isMeetingChat(hold.run, records.thread, records.sourceMessage);
  const auxiliary = Promise.all([
    meetingChat
      ? timing.measure("meetings", () =>
          bestEffort(
            "load recent meetings for direct chat",
            recentChatMeetings(hold.deps.prisma, hold.run),
          ).then((rows) => rows ?? []),
        )
      : Promise.resolve([]),
    hold.deps.artifacts
      ? timing.measure("media", () =>
          hostedMediaWithinAllowance(hold.deps.prisma, services.mediaGeneration).then(
            (mediaGeneration) =>
              resolveRunMediaSources({ ...hold.deps, mediaGeneration }, hold.run),
          ),
        )
      : Promise.resolve({}),
  ]);
  void bestEffort("prepare meeting and media context", auxiliary);
  timing.stage("connect_history");
  const history = timing.measure("history", () => readThreadHistory(hold, { records }));
  void bestEffort("prepare thread history", history);
  const connected = await timing.measure("connect", () =>
    connectRun(services, hold, { records, timing }),
  );
  const thread = await history;
  timing.stage("turn_context");
  const turnContext = await loadTurnContext(hold, { records, connected, thread, timing });
  timing.stage("model");
  const model = await startTurnModel(hold, { saved, records });
  if (!model) return;
  timing.stage("computer");
  const computer = await prepareRunComputer(hold, { records, connected, turnContext, model });
  timing.stage("capabilities_media");
  const [capabilities, [meetings, media]] = await Promise.all([
    timing.measure("capability_resolution", () =>
      resolveRunCapabilities(services, hold, {
        saved,
        records,
        connected,
        thread,
        model,
        computer,
      }),
    ),
    auxiliary,
  ]);
  timing.stage("tools");
  const tools = await selectRunTools(services, hold, {
    media,
    saved,
    records,
    connected,
    turnContext,
    capabilities,
    meetingTranscriptsAvailable: meetings.some(({ status }) => status === "ready"),
  });
  timing.stage("computer_instructions");
  const computerInstructions = await loadComputerInstructions(hold, {
    records,
    connected,
    computer,
    capabilities,
    tools,
  });
  timing.stage("context");
  const ctx = await createRunContext(services, hold, {
    saved,
    records,
    connected,
    turnContext,
    model,
    computer,
    capabilities,
    tools,
    computerInstructions,
    meetingChat,
    media,
  });
  timing.stage("prompt_fallbacks");
  const [prompt, fallbacks] = await Promise.all([
    timing.measure("prompt_build", () =>
      buildTurnPrompt(hold, {
        timing,
        saved,
        records,
        connected,
        thread,
        turnContext,
        model,
        computer,
        capabilities,
        tools,
        ctx,
        meetingContext: recentMeetingContext(
          meetings,
          tools.tools.some(({ name }) => name === READ_MEETING_TRANSCRIPT),
        ),
      }),
    ),
    timing.measure("fallbacks", () => loadModelFallbacks(hold, { records, model, capabilities })),
  ]);
  timing.stage("lease_check");
  if (!(await turnMayStillStart(hold, { connected }))) return;
  return {
    saved,
    records,
    connected,
    thread,
    turnContext,
    model,
    computer,
    capabilities,
    tools,
    computerInstructions,
    ctx,
    prompt,
    fallbacks,
  };
}

export type AssembledTurn = NonNullable<Awaited<ReturnType<typeof assembleRunTurn>>>;

/** False when the run was released from a takeover, stopped or reclaimed while it was set up. */
async function turnMayStillStart(
  hold: RunHold,
  parts: { connected: ConnectedRun },
): Promise<boolean> {
  const { deps, runId, workerId, fence, lease } = hold;
  const { heldForTakeover } = hold.takeover;
  const { runAbortController } = parts.connected;
  if (heldForTakeover) {
    const releasedCheckpoint = takeoverCheckpointOf(
      (
        await deps.prisma.run.findUnique({
          where: { id: runId },
          select: { checkpoint: true },
        })
      )?.checkpoint,
    );
    if (releasedCheckpoint) {
      await requeueComputerRun(deps, runId, workerId, fence, releasedCheckpoint, false);
      return false;
    }
  }

  // Stop during setup must not still open the model. A reclaimed lease can
  // leave status "running" under a new owner, and the stream loop only
  // notices cancellation after the provider request has started.
  const beforeModel = await deps.prisma.run.findUnique({
    where: { id: runId },
    select: { status: true, leaseOwner: true, leaseFence: true },
  });
  if (
    !mayOpenModelStream(
      beforeModel,
      workerId,
      fence,
      !lease.valid || Boolean(runAbortController?.signal.aborted),
    )
  ) {
    return false;
  }
  return true;
}

/** Keep the attempt backup, but neither a lease nor a runnable goal, until authorization changes. */
async function waitForGoalModel(hold: RunHold, input: GoalReadRow, deniedCallId?: string) {
  const { deps, runId, workerId, fence } = hold;
  const { goalId, batchId, generation, grantEpoch, memberId } = input;
  const released = await deps.prisma.$transaction(async (tx) => {
    const active = await lockGoalAttemptIn(tx, runId, workerId, fence);
    if (
      !active ||
      active.goalId !== goalId ||
      active.batchId !== batchId ||
      active.generation !== generation
    )
      return false;
    return runAsSystemInTransaction(tx, "release a waiting goal model attempt", async () => {
      if (deniedCallId) {
        const denial = await tx.goalJournal.findUnique({
          where: { goalId_commandKey: { goalId, commandKey: `budget-denied:${deniedCallId}` } },
          select: { subjectRef: true, actorKind: true, reason: true },
        });
        if (
          denial?.subjectRef !== runId ||
          denial.actorKind !== "system" ||
          denial.reason !== "insufficient_budget"
        )
          return false;
      }
      const paused = await tx.goal.updateMany({
        where: { id: goalId, phase: "running", generation, grantEpoch, membershipId: memberId },
        data: { phase: deniedCallId ? "budget" : "waiting_resource", revision: { increment: 1n } },
      });
      if (paused.count !== 1) return false;
      await tx.run.update({
        where: { id: runId, leaseOwner: workerId, leaseFence: fence, status: "running" },
        data: { status: "queued", leaseOwner: null, leaseExpiresAt: null, wakeAt: null },
      });
      return true;
    });
  });
  if (released) {
    hold.lease.handedBack = true;
    hold.stopHeartbeatAfterCompletion();
  }
}

/** A claim may opt into one offline interpretation after the deterministic read changed. */
async function runGoalTurn(
  hold: RunHold,
  input: GoalReadRow,
  read: Extract<ReadOnlyGoalResult, { kind: "draft" }> & { checkpointVersion: bigint },
  keys: Awaited<ReturnType<typeof preparePrivateGoalDraftKeys>>,
  signal: AbortSignal,
) {
  const { deps, runId, workerId, fence, attempt, run, lease } = hold;
  const { prisma, goalOfflineHost: host } = deps;
  const grant = deps.goalModelTrial;
  const next = host?.nextClaim;
  const explicitPermit =
    grant ??
    (next?.scope &&
      !("attemptId" in next.scope) && { ...next, scope: { ...next.scope, attemptId: attempt.id } });
  const { goalId, batchId, generation, grantEpoch, memberId, seq, leaseExpiresAt } = input;
  const { spaceId, userId } = run;
  const wait = { kind: "wait" } as const;
  if (!host || signal.aborted || !lease.valid) return wait;
  const proposal = deps.heldApprovalProposal && structuredClone(deps.heldApprovalProposal);
  if (
    proposal &&
    (!host.resolveApproval || proposal.goalId !== goalId || proposal.grantEpoch !== grantEpoch)
  )
    return wait;
  const meterKey = offlineMeteringKey(spaceId, goalId);
  const metering = host.currentOfflineMetering.get(meterKey);
  if (!metering) return wait;

  const claim = {
    goalId,
    batchId,
    generation,
    grantEpoch,
    memberId,
    runId,
    attemptId: attempt.id,
    workerId,
    fence,
    spaceId,
    userId,
  };
  const snapshotKeys = await prepareQuoteSnapshotKeys(prisma, spaceId, "read");
  const quote = await prisma.$transaction((tx) =>
    readQuoteSnapshotIn(snapshotKeys, tx, { ...claim, seq }),
  );
  if (quote.kind !== "quote" || quote.stepKey !== read.stepKey) return wait;
  const source = { seq, stepKey: quote.stepKey, payloadHash: quote.payloadHash };
  const scope = { ...claim, source };
  if (!lease.valid || signal.aborted) return wait;
  const authorization =
    !grant && !next && host.authorizeHeldTrial?.(structuredClone({ scope, metering }));
  const permit =
    explicitPermit ?? (authorization && { ...authorization, kind: "offline" as const, scope });
  if (!permit) return wait;
  const trial = {
    ...permit,
    scope: structuredClone(permit.scope),
    metering: structuredClone(permit.metering),
  };
  const prepared = await prepareGoalModelTrialInput(
    { prisma, goalOfflineHost: host, goalModelTrial: trial },
    {
      scope,
      leaseExpiresAt,
      metering,
      decision: { kind: "interpret", input: quote.quoteMicros },
    },
    signal,
  );
  if (!prepared || !lease.valid || signal.aborted) return wait;

  const { budget, model, payers, limits } = prepared;
  const held = { ...claim, ...source };
  const service = createGoalBudgetService(prisma);
  const { callId, provider, window } = budget;
  const current = () =>
    lease.valid &&
    !signal.aborted &&
    isDeepStrictEqual(host.currentOfflineMetering.get(meterKey), trial.metering);
  if (!current()) return wait;
  const assertDispatch = () => {
    if (!current()) throw new ModelBudgetWaitError("reservation_mismatch");
  };
  const reservation = await service.reserve(budget, held);
  if (reservation.code === "budget_wait")
    return {
      kind: "wait",
      attemptKey: reservation.attemptKey,
      ...budgetWait("exhausted"),
    } as const;
  if (reservation.code === "blocked" || reservation.replayed) return wait;

  let producerCallId: string | undefined;
  const gate: GoalModelCallBudget = {
    payers,
    async gate(call) {
      if (
        !current() ||
        call.runId !== runId ||
        call.callId !== callId ||
        call.provider !== provider ||
        call.modelId !== model.id
      )
        throw new ModelBudgetWaitError("reservation_mismatch");
      return {
        request: {
          callId,
          modelRef: model.id,
          limitMicros: window.capMicros,
          heldMicros: reservation.heldMicros,
          changedEvents: 1,
          idleHours: 0,
        },
        committedReservation: reservation.committedReservation,
      };
    },
    consume: (permit) => service.consume(reservationBindingOf(permit), held, assertDispatch),
    record(entry) {
      // D25 has already persisted the usage attribution in its reservation transaction.
      producerCallId = entry.callId;
    },
  };
  const approval =
    proposal &&
    assembleHeldApprovalTurn(
      {
        ...hold,
        deps: {
          ...deps,
          goalModelTrial: trial,
          heldApprovalProposal: proposal,
          resolveGoalTool: host.resolveApproval,
        },
      },
      gate,
      assertDispatch,
    );
  const observer = approval
    ? approval.wrap({ provider, id: model.id }).callObserver!
    : budgetedCallObserver(undefined, gate);
  let reservationId: string;
  try {
    if ((proposal && !approval) || !current()) return wait;
    reservationId = await observer.beforeCall({
      callId,
      runId,
      provider,
      modelId: model.id,
      inputTokensEstimate: prepared.input.length,
      maxOutputTokens: limits.maxOutputTokens,
    });
  } catch (error) {
    if (error instanceof ModelBudgetWaitError) return wait;
    throw error;
  } finally {
    if (!producerCallId) await reservation.releaseUnconsumed?.();
  }
  if (!current() || !producerCallId || producerCallId !== callId) return wait;
  const result = await runGoalModelTurn(prepared, signal);
  if (!result || !current()) return wait;
  await observer.afterCall(reservationId, result.usage);

  // Only the independently configured action can enter the approval gate. Text is never a tool request.
  if (approval && proposal) {
    const args = { group_id: proposal.groupId, message: proposal.message };
    const grant = await approval.resolve({
      runId,
      workerId,
      attemptId: attempt.id,
      fence,
      name: "post_to_group",
      args,
      executionId: callId,
    });
    if (
      !grant?.groupApproval ||
      grant.groupApproval.producerCallId !== producerCallId ||
      !current()
    )
      return wait;
    const paused = await handOffGoalGroupApproval(
      { ...hold, context: { operationId: callId, traceId: runId, runId, spaceId, userId, signal } },
      {
        name: "post_to_group",
        args,
        goalApproval: true,
        nextApprovedTool: undefined,
        approvedEffectKey: undefined,
      },
      "ask",
      grant.groupApproval,
    );
    return paused ? ({ kind: "approval" } as const) : wait;
  }

  const content = JSON.stringify([
    goalId,
    read.stepKey,
    quote.quoteMicros,
    result.summary,
    producerCallId,
  ]);
  if (Buffer.byteLength(content, "utf8") > 8192) return wait;
  const draft = {
    stepKey: read.stepKey,
    draftDigest: createHash("sha256").update(content).digest("hex"),
    content,
  };
  return prisma.$transaction(async (tx) => {
    const latest = await readQuoteSnapshotIn(snapshotKeys, tx, { ...claim, seq });
    if (!current() || !isDeepStrictEqual(latest, quote)) return wait;
    const attempt = { ...claim, holder: workerId };
    const { receipt } = await persistPrivateGoalDraftIn(
      tx,
      attempt,
      read.checkpointVersion,
      draft,
      keys,
    );
    return { kind: "candidate", receipt } as const;
  });
}
