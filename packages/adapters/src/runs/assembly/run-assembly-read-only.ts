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
import { validateReadOnlyOutcome } from "../../goals/read-only-outcome.js";
import type { RunHold } from "../lifecycle/run-attempt.js";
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

export async function readHeldQuote(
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
