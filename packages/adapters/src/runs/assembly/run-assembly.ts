import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { ClientError, withAbort } from "@rakazo/core";
import type { ClosedBatch } from "@rakazo/db";
import {
  CheckpointLeaseLostError,
  contentEncryptionOf,
  createGoalBudgetService,
  IsolationError,
  lockGoalAttemptIn,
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
import { validateReadOnlyOutcome } from "../../goals/read-only-outcome.js";
import { handOffGoalGroupApproval } from "../../goals/tool-proposal.js";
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
  keys?: Awaited<ReturnType<typeof preparePrivateGoalDraftKeys>>;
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
  return readHeldQuote(prisma, hold, selection, persistence, false);
}

async function readHeldQuote(
  prisma: RunHold["deps"]["prisma"],
  hold: HeldQuoteRun,
  selection: ReadOnlyQuoteSelection | null,
  persistence: ReadOnlyDraftPersistence | undefined,
  interpret: boolean,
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
      const ring = contentEncryptionOf(prisma)?.ring;
      if (!persistence.keys && !ring) return readOnlyWait("unauthorized");
      const draftKeys =
        persistence.keys ?? (await preparePrivateGoalDraftKeys(ring!, identity.spaceId));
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
          { all: async () => draftKeys.keys },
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
        const unresolved = await runAsSystemInTransaction(
          tx,
          "check outstanding actions before a goal read",
          () =>
            tx.goalAction.findFirst({
              where: {
                goalId: claim.goalId,
                batchId: claim.batchId,
                state: { in: ["pending", "approved", "sending", "uncertain"] },
              },
              select: { actionId: true },
            }),
        );
        const result = executeReadOnlyGoal(claim, {
          ...context,
          previous,
          source,
          receipts,
          unresolvedAction: unresolved?.actionId,
        });
        if (result.kind !== "draft") return result;
        // A new interpretation and its quote must commit together. A recovered receipt
        // already completed this step and must not authorize a second model call.
        if (interpret && !result.reused)
          return { ...result, checkpointVersion: persistence.checkpointVersion };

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
          draftKeys,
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

type QuoteAttempt = {
  runId: string;
  attemptId: string;
  workerId: string;
  fence: number;
  spaceId: string;
  userId: string;
};

/** Only the host selects an authorized batch and settles its fenced outcome. */
export interface ReadOnlyGoalRuntime {
  readonly spaceId: string;
  select(
    attempt: QuoteAttempt,
  ): Promise<
    (ReadOnlyQuoteSelection & Omit<ReadOnlyDraftPersistence, "keys" | "attemptId">) | null
  >;
  settle(attempt: QuoteAttempt, result: ReadOnlyGoalResult): Promise<void>;
}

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
  if (!input || (goalTrial.quoteKeys && rows.length !== 1)) return handBackGoalRun(hold);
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
    let candidate: ReadOnlyReceipt | undefined;
    const trial = deps.goalModelTrial ?? deps.goalOfflineHost?.nextClaim;
    const interpret =
      trial?.scope?.runId === runId || (!trial && deps.heldApprovalProposal?.goalId === goalId);
    if (interpret && !goalTrial.quoteKeys) return await waitForGoalModel(hold, input);
    if (goalTrial.quoteKeys) {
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
    if (result.kind === "draft" || result.kind === "unchanged") {
      const evidence =
        result.kind === "draft"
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
        blocks: [],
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
            if (evidence.goalReceipt)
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
  const permit =
    grant ??
    (next?.scope &&
      !("attemptId" in next.scope) && { ...next, scope: { ...next.scope, attemptId: attempt.id } });
  const { goalId, batchId, generation, grantEpoch, memberId, seq, leaseExpiresAt } = input;
  const { spaceId, userId } = run;
  const wait = { kind: "wait" } as const;
  if (!host || !permit || signal.aborted || !lease.valid) return wait;
  const trial = {
    ...permit,
    scope: structuredClone(permit.scope),
    metering: structuredClone(permit.metering),
  };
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
  const prepared = await prepareGoalModelTrialInput(
    { prisma, goalOfflineHost: host, goalModelTrial: trial },
    {
      scope: { ...claim, source },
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

  const content = JSON.stringify({ source: read.stepKey, summary: result.summary, producerCallId });
  if (Buffer.byteLength(content, "utf8") > 8192) return wait;
  const draft = {
    stepKey: `interpret:${createHash("sha256").update(read.stepKey).digest("hex")}`,
    draftDigest: createHash("sha256").update(content).digest("hex"),
    content,
  };
  return prisma.$transaction(async (tx) => {
    const latest = await readQuoteSnapshotIn(snapshotKeys, tx, { ...claim, seq });
    if (!current() || !isDeepStrictEqual(latest, quote)) return wait;
    const attempt = { ...claim, holder: workerId };
    const candidate = await persistPrivateGoalDraftIn(
      tx,
      attempt,
      read.checkpointVersion,
      draft,
      keys,
    );
    // C32 proves an unchanged successor against the last published quote receipt.
    const { receipt } = await persistPrivateGoalDraftIn(
      tx,
      attempt,
      candidate.version,
      {
        stepKey: read.stepKey,
        draftDigest: read.reference.digest,
        content: readOnlyDraftContent(goalId, read.stepKey, quote.quoteMicros),
      },
      keys,
    );
    return { kind: "candidate", receipt } as const;
  });
}
