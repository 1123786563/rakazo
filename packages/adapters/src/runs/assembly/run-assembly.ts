import { isDeepStrictEqual } from "node:util";
import { ClientError } from "@rakazo/core";
import {
  contentEncryptionOf,
  IsolationError,
  lockGoalForWork,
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
import { validateReadOnlyOutcome } from "../../goals/read-only-outcome.js";
import { resolveRunMediaSources } from "../../media/media-sources.js";
import { hostedMediaWithinAllowance } from "../../media/media-usage.js";
import { isMeetingChat, recentChatMeetings } from "../../meetings/meeting-chat.js";
import { recentMeetingContext } from "../../meetings/meeting-chat.prompt.js";
import { READ_MEETING_TRANSCRIPT } from "../../meetings/meeting-chat.tool-definition.js";
import type { RunExecutorServices, RunHold } from "../lifecycle/run-attempt.js";
import { mayOpenModelStream, requeueComputerRun } from "../lifecycle/run-lifecycle.js";
import { takeoverCheckpointOf } from "../turn/takeover-resume.js";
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

/** Undefined when setup ended the run or handed it back, so there is no turn to run. */
export async function assembleRunTurn(services: RunExecutorServices, hold: RunHold) {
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
