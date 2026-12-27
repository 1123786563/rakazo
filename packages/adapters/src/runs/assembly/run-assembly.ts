import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { Api, Model, Models } from "@earendil-works/pi-ai";
import { ClientError, withAbort } from "@rakazo/core";
import type { ClosedBatch, GoalBudgetRequest, PrismaClient } from "@rakazo/db";
import {
  CheckpointLeaseLostError,
  createGoalBudgetService,
  IsolationError,
  lockGoalForWork,
  Prisma,
  RunHistoryWriteError,
  runAsSystem,
  runAsSystemInTransaction,
  runAsTenant,
} from "@rakazo/db";
import {
  persistPrivateGoalDraftIn,
  preparePrivateGoalDraftKeys,
  readPrivateGoalDraft,
} from "@rakazo/db/goal-private-draft";
import {
  prepareQuoteSnapshotKeys,
  provePreviousQuoteIn,
  readQuoteSnapshotIn,
} from "@rakazo/db/goal-quote-snapshot";
import { bestEffort, getLogger } from "@rakazo/logging";
import { createGoalBackups } from "../../goals/backup.js";
import { createHandoff } from "../../goals/handoff.js";
import type { GoalModelCallBudget } from "../../goals/model-budget.js";
import {
  beforeModelCall,
  ModelBudgetWaitError,
  reservationBindingOf,
  sendPermittedModelCall,
} from "../../goals/model-budget.js";
import { validateReadOnlyOutcome } from "../../goals/read-only-outcome.js";
import { resolveRunMediaSources } from "../../media/media-sources.js";
import { hostedMediaWithinAllowance } from "../../media/media-usage.js";
import { isMeetingChat, recentChatMeetings } from "../../meetings/meeting-chat.js";
import { recentMeetingContext } from "../../meetings/meeting-chat.prompt.js";
import { READ_MEETING_TRANSCRIPT } from "../../meetings/meeting-chat.tool-definition.js";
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
import type { AssemblyTiming } from "./assembly-timing.js";
import { assemblyTiming } from "./assembly-timing.js";
import type {
  ReadOnlyClaim,
  ReadOnlyContext,
  ReadOnlyGoalResult,
  ReadOnlyReceipt,
  ReadOnlyWaitReason,
} from "./goal-read.js";
import {
  executeReadOnlyGoal,
  readOnlyDraftContent,
  readOnlyPreviousFromDraft,
  readOnlyRefusal,
} from "./goal-read.js";
import {
  prepareRunComputer,
  resolveRunCapabilities,
  selectRunTools,
  startTurnModel,
} from "./run-assembly-capabilities.js";
import { buildTurnPrompt, createRunContext } from "./run-assembly-context.js";
import { loadTurnContext, readThreadHistory } from "./run-assembly-history.js";
import type { ConnectedRun } from "./run-assembly-records.js";
import { connectRun, loadRunRecords, loadSavedTurn } from "./run-assembly-records.js";
import { loadComputerInstructions } from "./run-computer-instructions.js";
import { loadModelFallbacks } from "./run-model-fallbacks.js";

type ReadOnlyAssemblyHold = {
  run: Pick<RunHold["run"], "id" | "trigger" | "spaceId" | "userId" | "threadId" | "botId">;
  lease: Pick<RunHold["lease"], "valid">;
};

type ReadOnlyAssemblyInput = { claim: ReadOnlyClaim; context: ReadOnlyContext };

function readOnlyWait(reason: ReadOnlyWaitReason = "missing_checkpoint") {
  return { kind: "wait", reason, usage: { modelCalls: 0, outboundSends: 0 } } as const;
}

function matchesHold(
  hold: ReadOnlyAssemblyHold,
  claim: ReadOnlyClaim,
  context: Pick<ReadOnlyContext, "account" | "chat">,
) {
  const { run } = hold;
  return (
    claim.runId === run.id &&
    context.account.spaceId === run.spaceId &&
    context.account.userId === run.userId &&
    context.chat.id === run.threadId &&
    context.chat.memberBotId === run.botId
  );
}

/** Handles the read-only branch before ordinary run setup. */
export function assembleReadOnlyGoal(
  hold: ReadOnlyAssemblyHold,
  input: ReadOnlyAssemblyInput | null,
): ReadOnlyGoalResult | undefined {
  if (hold.run.trigger !== "goal") return;
  if (!hold.lease.valid) return readOnlyWait("stale_generation");
  if (!input) return readOnlyWait();
  if (!matchesHold(hold, input.claim, input.context)) return readOnlyWait("unauthorized");
  return executeReadOnlyGoal(input.claim, input.context);
}

type HeldQuoteRun = ReadOnlyAssemblyHold & Pick<RunHold, "workerId" | "fence">;

export type ReadOnlyQuoteSelection = {
  claim: ReadOnlyClaim;
  seq: bigint;
  context: Omit<ReadOnlyContext, "source" | "receipts" | "previous">;
};

type ReadOnlyDraftPersistence = {
  attemptId: string;
  memberId: string;
  grantEpoch: bigint;
  checkpointVersion: bigint;
  keys: Awaited<ReturnType<typeof preparePrivateGoalDraftKeys>>;
};

type QuoteTx = Parameters<typeof readQuoteSnapshotIn>[1];

async function storedQuoteReceipt(tx: QuoteTx, claim: ReadOnlyClaim, stepKey: string) {
  return runAsSystemInTransaction(tx, "read the held goal step receipt", async () => {
    const row = await tx.goalCheckpoint.findUnique({
      where: { goalId_stepKey: { goalId: claim.goalId, stepKey } },
      select: { batchId: true, generation: true, progress: true },
    });
    if (!row) return null;
    const { progress } = row;
    if (
      row.batchId !== claim.batchId ||
      row.generation !== claim.generation ||
      !progress ||
      typeof progress !== "object" ||
      Array.isArray(progress) ||
      typeof progress.artifactRef !== "string" ||
      typeof progress.digest !== "string"
    )
      return;
    return { stepKey, artifactRef: progress.artifactRef, digest: progress.digest };
  });
}

/** Loads and seals a claimed quote without entering the ordinary model assembly. */
export async function assembleReadOnlyGoalQuote(
  prisma: RunHold["deps"]["prisma"],
  hold: HeldQuoteRun,
  selection: ReadOnlyQuoteSelection | null,
  persistence?: ReadOnlyDraftPersistence,
) {
  const { run } = hold;
  if (run.trigger !== "goal") return;
  if (!hold.lease.valid) return readOnlyWait("stale_generation");
  if (!selection || !persistence) return readOnlyWait();
  const { claim, seq, context } = selection;
  if (!matchesHold(hold, claim, context)) return readOnlyWait("unauthorized");
  const refusal = readOnlyRefusal(claim, context);
  if (refusal) return readOnlyWait(refusal);

  const identity = { userId: run.userId, spaceId: run.spaceId };
  const quoteClaim = {
    ...claim,
    ...identity,
    seq,
    attemptId: persistence.attemptId,
    grantEpoch: persistence.grantEpoch,
    workerId: hold.workerId,
    fence: hold.fence,
  };

  try {
    return await runAsTenant(identity, async () => {
      const keys = await prepareQuoteSnapshotKeys(prisma, identity.spaceId, "read");
      const readQuote = async (tx: QuoteTx) => {
        const proof = await provePreviousQuoteIn(keys, tx, quoteClaim);
        if (proof.kind === "wait") return;
        const source = await readQuoteSnapshotIn(keys, tx, quoteClaim);
        if (source.kind !== "quote") return;
        return { proof, source };
      };
      const snapshot = await prisma.$transaction(readQuote);
      if (!snapshot) return readOnlyWait();
      const anchor = snapshot.proof.kind === "proved" ? snapshot.proof.anchor : null;
      let previous: ReadOnlyContext["previous"] = null;
      if (anchor) {
        // The owner read uses its own transaction. Do not call it while holding the goal lock.
        const content = await readPrivateGoalDraft(
          prisma,
          { all: async () => persistence.keys.keys },
          identity,
          { goalId: claim.goalId, ref: anchor.artifactRef },
        );
        const original = readOnlyPreviousFromDraft(claim.goalId, anchor, content);
        if (!original) return readOnlyWait("checkpoint_conflict");
        previous = original;
      }

      return await prisma.$transaction(async (tx) => {
        if ((await lockGoalForWork(tx, claim.goalId)) !== run.threadId) return readOnlyWait();
        const [goal] = await runAsSystemInTransaction(
          tx,
          "lock the held quote goal",
          () =>
            tx.$queryRaw<{ id: string }[]>`
            SELECT id FROM goals
            WHERE id = ${claim.goalId} AND "spaceId" = ${identity.spaceId}
              AND "ownerId" = ${identity.userId} AND "membershipId" = ${persistence.memberId}
              AND "threadId" = ${run.threadId} AND "botId" = ${run.botId}
              AND generation = ${claim.generation} AND "grantEpoch" = ${persistence.grantEpoch}
            FOR UPDATE
          `,
        );
        if (!goal || !hold.lease.valid) return readOnlyWait();
        const current = await readQuote(tx);
        if (!isDeepStrictEqual(current, snapshot)) return readOnlyWait();
        const { source } = snapshot;
        const saved = await storedQuoteReceipt(tx, claim, source.stepKey);
        if (saved === undefined) return readOnlyWait("checkpoint_conflict");
        const receipts: ReadOnlyReceipt[] = [];
        if (anchor)
          receipts.push({
            stepKey: anchor.stepKey,
            artifactRef: anchor.artifactRef,
            digest: anchor.digest,
          });
        if (saved) receipts.push(saved);
        const result = executeReadOnlyGoal(claim, { ...context, previous, source, receipts });
        if (result.kind !== "draft") return result;

        const attempt = {
          ...claim,
          memberId: persistence.memberId,
          attemptId: persistence.attemptId,
          holder: hold.workerId,
          fence: hold.fence,
        };
        const { receipt, version } = await persistPrivateGoalDraftIn(
          tx,
          { ...attempt, grantEpoch: persistence.grantEpoch },
          persistence.checkpointVersion,
          {
            stepKey: result.stepKey,
            draftDigest: result.reference.digest,
            content: readOnlyDraftContent(claim.goalId, result.stepKey, source.quoteMicros),
          },
          persistence.keys,
        );
        const verifiedStep = await storedQuoteReceipt(tx, claim, source.stepKey);
        const handoff = { ...attempt, generation: claim.generation.toString() };
        const verified = validateReadOnlyOutcome(
          { claim: handoff, verifiedStep: verifiedStep ?? undefined },
          { kind: "draft", claim: handoff, receipt },
        );
        if (verified.kind !== "draft") throw new Error("Expected a verified draft");
        return {
          ...result,
          checkpointVersion: version,
          reference: { artifactRef: verified.receipt.artifactRef, digest: verified.receipt.digest },
        };
      });
    });
  } catch (error) {
    if (error instanceof IsolationError) return readOnlyWait("unauthorized");
    if (error instanceof ClientError) {
      if (error.code === "lease_lost" || error.code === "stale")
        return readOnlyWait("stale_generation");
      if (error.code === "idempotency_conflict") return readOnlyWait("checkpoint_conflict");
    }
    throw error;
  }
}

/** Undefined when setup ended the run or handed it back, so there is no turn to run. */
export async function assembleRunTurn(services: RunExecutorServices, hold: RunHold) {
  if (hold.run.trigger === "goal") {
    await runGoalRead(services.executorDeps, hold);
    return;
  }
  const startedAt = Date.now();
  const timing = assemblyTiming();
  let outcome = "failed";
  try {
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
      s."sourceId", s."bindingRef", s."epoch", i."seq",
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

async function runGoalRead({ goalTrial }: GoalTrialDeps, hold: RunHold) {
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
    let result: ReadOnlyGoalResult | undefined;
    if (goalTrial.quoteKeys) {
      const keys = await preparePrivateGoalDraftKeys(goalTrial.quoteKeys, spaceId);
      if (!lease.valid || signal.aborted) return;
      result = await assembleReadOnlyGoalQuote(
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
      );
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
    if (result.kind === "draft") {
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
        blocks: [],
        goalReceipt: { stepKey: result.stepKey, ...result.reference },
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
            await backups.releaseIn(tx, "attempt", runId, String(generation));
            nextRunId = await handoff.closeAndHandoffIn(tx, closed);
          }),
      });
      if (!finalized) return;
      hold.stopHeartbeatAfterCompletion();
      if (nextRunId) await wakeRun(deps.jobs, nextRunId);
      return;
    }
    throw new GoalReadRefusedError(
      result.kind === "wait" ? `${result.kind}: ${result.reason}` : result.kind,
    );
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

interface GoalTurnCandidate {
  kind: "candidate";
  summary: string;
  step: { stepKey: string; digest: string };
  producerCallId: string;
}

export type AuthorizedGoalTurn =
  | { kind: "unchanged" | "unauthorized" }
  | {
      kind: "interpret";
      source: string;
      stepKey: string;
      input: string;
      systemPrompt: string;
      model: Model<Api>;
      models: Models;
      signal: AbortSignal;
      services: { executorDeps: { prisma: PrismaClient } };
      budget: GoalBudgetRequest;
      payers: GoalModelCallBudget["payers"];
      changedEvents: number;
      idleHours: number;
      limits: { maxOutputTokens: number; timeoutMs: number };
      // Recheck generation and lease when committing the candidate and its receipt.
      commitCandidate(candidate: GoalTurnCandidate): Promise<void>;
    };

type GoalTurnWait =
  | {
      kind: "wait";
      reason:
        | "unchanged"
        | "unauthorized"
        | "step_limit"
        | "no_permit"
        | "interrupted"
        | "model_unavailable"
        | "invalid_candidate";
    }
  | {
      kind: "wait";
      reason: "budget_wait";
      budgetReason: ModelBudgetWaitError["reason"];
      attemptKey?: string;
    };

export async function runGoalTurn(
  authorizedContext: AuthorizedGoalTurn,
  stepLimit: number,
): Promise<GoalTurnCandidate | GoalTurnWait> {
  if (authorizedContext.kind !== "interpret") {
    return { kind: "wait", reason: authorizedContext.kind };
  }
  if (!Number.isSafeInteger(stepLimit) || stepLimit < 1) {
    return { kind: "wait", reason: "step_limit" };
  }

  const { signal, model, budget, changedEvents, idleHours, payers, stepKey } = authorizedContext;
  if (signal.aborted) return { kind: "wait", reason: "interrupted" };
  const { maxOutputTokens, timeoutMs } = authorizedContext.limits ?? {};
  if (
    maxOutputTokens === undefined ||
    !Number.isSafeInteger(maxOutputTokens) ||
    maxOutputTokens < 1 ||
    timeoutMs === undefined ||
    !Number.isSafeInteger(timeoutMs) ||
    timeoutMs < 1 ||
    timeoutMs > 2_147_483_647
  ) {
    return { kind: "wait", reason: "no_permit" };
  }
  const limits = Object.freeze({ maxOutputTokens, timeoutMs });
  if (model.provider !== budget.provider || model.id !== budget.model) {
    return { kind: "wait", reason: "budget_wait", budgetReason: "reservation_mismatch" };
  }
  if (!payers.includes(budget.fundingSource)) {
    return { kind: "wait", reason: "budget_wait", budgetReason: "payer_out_of_scope" };
  }
  const request = {
    callId: budget.callId,
    modelRef: model.id,
    limitMicros: budget.window.capMicros,
    heldMicros: 0n,
    changedEvents,
    idleHours,
  };
  const preflight = beforeModelCall(request, null);
  if (preflight.kind === "wait" && preflight.reason === "invalid_request") {
    return { kind: "wait", reason: "budget_wait", budgetReason: preflight.reason };
  }
  if (changedEvents === 0) return { kind: "wait", reason: "unchanged" };

  const service = createGoalBudgetService(authorizedContext.services.executorDeps.prisma);
  const reserved = await service.reserve(budget);
  if (signal.aborted) return { kind: "wait", reason: "interrupted" };
  if (reserved.code === "budget_wait") {
    return {
      kind: "wait",
      reason: "budget_wait",
      budgetReason: "budget_wait",
      attemptKey: reserved.attemptKey,
    };
  }
  if (reserved.code === "blocked") {
    return { kind: "wait", reason: "budget_wait", budgetReason: "uncommitted_reservation" };
  }
  const decision = beforeModelCall(
    { ...request, heldMicros: reserved.heldMicros },
    reserved.replayed ? null : reserved.committedReservation,
  );
  if (decision.kind === "wait") {
    return { kind: "wait", reason: "budget_wait", budgetReason: decision.reason };
  }
  if (!payers.includes(decision.payer)) {
    return { kind: "wait", reason: "budget_wait", budgetReason: "payer_out_of_scope" };
  }

  let result: Awaited<ReturnType<typeof runGoalModelTurn>> | undefined;
  try {
    const dispatched = await sendPermittedModelCall(decision, {
      async consume(permit) {
        try {
          return await service.consume(reservationBindingOf(permit));
        } catch (error) {
          if (error instanceof ClientError) throw error;
          return false;
        }
      },
      // D25 records the call's usage attribution in the reservation transaction.
      record() {},
      async send() {
        if (!signal.aborted) result = await runGoalModelTurn(authorizedContext, limits);
      },
    });
    if (signal.aborted) return { kind: "wait", reason: "interrupted" };
    if (!dispatched.sent) {
      return { kind: "wait", reason: "budget_wait", budgetReason: dispatched.reason };
    }
  } catch (error) {
    if (!(error instanceof ModelBudgetWaitError)) throw error;
    return { kind: "wait", reason: "budget_wait", budgetReason: error.reason };
  }

  if (!result) return { kind: "wait", reason: "no_permit" };
  if (result.kind === "wait") return result;
  const candidate: GoalTurnCandidate = {
    kind: "candidate",
    summary: result.summary,
    step: { stepKey, digest: createHash("sha256").update(result.summary).digest("hex") },
    producerCallId: decision.callId,
  };
  await authorizedContext.commitCandidate(candidate);
  if (signal.aborted) return { kind: "wait", reason: "interrupted" };
  return candidate;
}
