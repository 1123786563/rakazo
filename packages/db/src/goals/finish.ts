import { ClientError } from "@rakazo/core";
import type { Prisma } from "../database/client.js";
import { runAsSystemInTransaction } from "../database/row-security.js";
import { IsolationError } from "../database/scope.js";
import type { StepReceipt } from "./checkpoint.js";
import {
  CheckpointConflictError,
  CheckpointLeaseLostError,
  InvalidCheckpointError,
  InvalidReceiptError,
  StaleCheckpointError,
} from "./checkpoint.js";
import { lockGoalForWork } from "./open-batch.js";

/** The batch whose Run ends, and the worker that still holds the Run's lease at this fence. */
export interface FinishFence {
  readonly goalId: string;
  readonly batchId: string;
  readonly runId: string;
  readonly holder: string;
  readonly leaseFence: number;
}

/** The batch a finish closed, its checkpoint and result versions, and the events it confirmed. */
export interface ClosedBatch {
  readonly goalId: string;
  readonly batchId: string;
  readonly runId: string;
  readonly state: "closed";
  readonly checkpointVersion: bigint;
  /** Arrival numbers (goal_inbox.seq) of the events this batch confirmed, ascending. */
  readonly applied: readonly bigint[];
  /** The published result version after the batch closed. Unchanged work preserves it. */
  readonly resultVersion: bigint;
}

/** The server-validated X0201 claim for an unchanged outcome. */
interface UnchangedClaim {
  readonly goalId: string;
  readonly batchId: string;
  readonly runId: string;
  readonly generation: string;
  readonly memberId: string;
  readonly attemptId: string;
  readonly holder: string;
  readonly fence: number;
}

/** What a finishing run brings to the thread finalize: its step evidence and an in-transaction follow-up. */
export interface GoalCompletion {
  /** The goal step's evidence for a draft. */
  readonly goalReceipt?: StepReceipt;
  readonly goalUnchanged?: UnchangedClaim;
  /**
   * Called inside the finalize transaction after the batch and its outcome were recorded,
   * before commit. Throwing rolls the whole finalize back.
   */
  readonly onGoalClosedIn?: (tx: Prisma.TransactionClient, closed: ClosedBatch) => Promise<void>;
}

/** What the finish transaction holds about the run whose goal batch may close. */
interface GoalRunFinish extends Pick<GoalCompletion, "goalReceipt" | "goalUnchanged"> {
  readonly runId: string;
  readonly leaseOwner: string;
  readonly leaseFence: number;
  readonly outcome: "completed" | "failed";
  readonly attemptId: string;
  readonly threadId: string;
  readonly blocks?: readonly unknown[];
}

// A token is 1..N characters, none of them whitespace or a control character.
const TOKEN_256 = /^[^\s\p{Cc}]{1,256}$/u;
const TOKEN_512 = /^[^\s\p{Cc}]{1,512}$/u;
const TOKEN_128 = /^[^\s\p{Cc}]{1,128}$/u;

const RECEIPT_KEYS = ["stepKey", "artifactRef", "digest"] as const;

type GoalRow = {
  generation: bigint;
  membershipId: string;
  checkpointVersion: bigint;
  resultVersion: bigint;
};
type BatchRow = { state: string; generation: bigint; runId: string | null };
type RunRow = {
  status: string;
  leaseOwner: string | null;
  leaseFence: number;
  leaseLive: boolean | null;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isToken(value: unknown, pattern: RegExp): value is string {
  return typeof value === "string" && pattern.test(value);
}

function isValidFence(value: unknown): value is FinishFence {
  return (
    isRecord(value) &&
    isToken(value.goalId, TOKEN_256) &&
    isToken(value.batchId, TOKEN_256) &&
    isToken(value.runId, TOKEN_256) &&
    isToken(value.holder, TOKEN_256) &&
    typeof value.leaseFence === "number" &&
    Number.isSafeInteger(value.leaseFence) &&
    value.leaseFence >= 1
  );
}

function validatedReceipt(value: unknown): StepReceipt {
  if (
    !isRecord(value) ||
    Reflect.ownKeys(value).length !== RECEIPT_KEYS.length ||
    !RECEIPT_KEYS.every((key) => Object.hasOwn(value, key))
  ) {
    throw new InvalidReceiptError();
  }

  // The caller may change the original receipt while we wait for row locks.
  const { stepKey, artifactRef, digest } = value;
  if (
    !isToken(stepKey, TOKEN_256) ||
    !isToken(artifactRef, TOKEN_512) ||
    !isToken(digest, TOKEN_128)
  ) {
    throw new InvalidReceiptError();
  }
  return { stepKey, artifactRef, digest };
}

function isJsonObject(value: Prisma.JsonValue): value is Prisma.JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function sameProgress(progress: Prisma.JsonValue, receipt: StepReceipt): boolean {
  return (
    isJsonObject(progress) &&
    progress.artifactRef === receipt.artifactRef &&
    progress.digest === receipt.digest
  );
}

/**
 * Closes one batch and records its result by reference, inside the caller's transaction: the
 * receipt is saved as the goal's next checkpoint, or the saved one is reused when the same step
 * came again with the same content; exactly the events the batch attached are confirmed, and the
 * batch is closed with the goal back to idle and its result version incremented once. The goal
 * must be claimed (running); otherwise nothing is written and the batch stays open. The
 * run, its task and the completion event stay the caller's to end, and a rollback leaves none of
 * this behind. Like `checkpointIn`, the caller runs in the system context.
 */
export async function finalizeRun(
  tx: Prisma.TransactionClient,
  fence: FinishFence,
  receipt: StepReceipt,
): Promise<ClosedBatch> {
  if (!isValidFence(fence)) throw new InvalidCheckpointError();
  return closeBatch(tx, fence, { receipt: validatedReceipt(receipt) });
}

async function closeBatch(
  tx: Prisma.TransactionClient,
  fence: FinishFence,
  result: { receipt: StepReceipt } | { unchanged: UnchangedClaim },
): Promise<ClosedBatch> {
  const snapshot = "receipt" in result ? result.receipt : undefined;
  const { goalId, batchId, runId, holder, leaseFence } = fence;

  // Lock order: goal, then batch, then run.
  const [goal] = await tx.$queryRaw<GoalRow[]>`
    SELECT "generation", "membershipId", "checkpointVersion", "resultVersion"
    FROM "goals" WHERE "id" = ${goalId} FOR UPDATE
  `;
  if (!goal) throw new ClientError("NOT_FOUND", "Goal not found.", "not_found");

  const [batchRow] = await tx.$queryRaw<BatchRow[]>`
    SELECT "state", "generation", "runId" FROM "goal_batches"
    WHERE "goalId" = ${goalId} AND "batchId" = ${batchId} FOR SHARE
  `;
  if (
    batchRow?.state !== "open" ||
    batchRow.generation !== goal.generation ||
    batchRow.runId !== runId
  ) {
    throw new StaleCheckpointError();
  }

  if (
    "unchanged" in result &&
    (result.unchanged.generation !== goal.generation.toString() ||
      result.unchanged.memberId !== goal.membershipId)
  ) {
    throw new StaleCheckpointError();
  }

  // A lease can expire while waiting for the row lock. Read the clock after acquiring it.
  const [run] = await tx.$queryRaw<RunRow[]>`
    WITH locked_run AS MATERIALIZED (
      SELECT "status", "leaseOwner", "leaseFence", "leaseExpiresAt"
      FROM "runs" WHERE "id" = ${runId} FOR UPDATE
    )
    SELECT "status", "leaseOwner", "leaseFence",
           "leaseExpiresAt" > (clock_timestamp() AT TIME ZONE 'UTC') AS "leaseLive"
    FROM locked_run
  `;
  if (
    run?.status !== "running" ||
    run.leaseOwner !== holder ||
    run.leaseFence !== leaseFence ||
    run.leaseLive !== true
  ) {
    throw new CheckpointLeaseLostError();
  }

  const saved = snapshot
    ? await tx.goalCheckpoint.findUnique({
        where: { goalId_stepKey: { goalId, stepKey: snapshot.stepKey } },
        select: { version: true, progress: true },
      })
    : null;
  if (snapshot && saved && !sameProgress(saved.progress, snapshot)) {
    throw new CheckpointConflictError();
  }
  const version = saved?.version ?? goal.checkpointVersion + (snapshot ? 1n : 0n);
  const resultVersion = goal.resultVersion + (snapshot ? 1n : 0n);
  const advanced = await tx.goal.updateMany({
    where: {
      id: goalId,
      checkpointVersion: goal.checkpointVersion,
      generation: batchRow.generation,
      phase: "running",
      resultVersion: goal.resultVersion,
    },
    data: {
      phase: "idle",
      ...(snapshot && { resultVersion }),
      ...(snapshot && !saved && { checkpointVersion: version }),
    },
  });
  if (advanced.count !== 1) throw new StaleCheckpointError();
  if (snapshot && !saved) {
    await tx.goalCheckpoint.create({
      data: {
        goalId,
        version,
        generation: batchRow.generation,
        batchId,
        stepKey: snapshot.stepKey,
        progress: { artifactRef: snapshot.artifactRef, digest: snapshot.digest },
      },
    });
  }

  // Confirm exactly the events this batch attached; other rows of the inbox do not move.
  const confirmed = await tx.$queryRaw<Array<{ seq: bigint }>>`
    UPDATE "goal_inbox" SET "state" = 'applied'
    WHERE "goalId" = ${goalId} AND "batchId" = ${batchId} AND "state" = 'attached'
    RETURNING "seq"
  `;
  const applied = confirmed
    .map((row) => row.seq)
    .sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));

  const closed = await tx.goalBatch.updateMany({
    where: { goalId, batchId, state: "open" },
    data: { state: "closed" },
  });
  if (closed.count !== 1) throw new StaleCheckpointError();

  return {
    goalId,
    batchId,
    runId,
    state: "closed",
    checkpointVersion: version,
    applied,
    resultVersion,
  };
}

/**
 * Takes, before the finalize locks the thread, the locks a goal run's finish needs: the Space's
 * work lock, then the goal's member and chat. Does nothing unless the finish is a completed run
 * carrying a goal outcome. Refuses when the run's open batch belongs to a goal that may no longer
 * work here (its Space is paused or being deleted, or its anchor is gone).
 */
export async function lockGoalForRunEnd(
  tx: Prisma.TransactionClient,
  finish: GoalRunFinish,
): Promise<void> {
  if (
    finish.goalUnchanged &&
    (finish.outcome !== "completed" || finish.goalReceipt !== undefined || finish.blocks?.length)
  ) {
    throw new InvalidReceiptError();
  }
  if (finish.outcome !== "completed" || (!finish.goalReceipt && !finish.goalUnchanged)) return;
  await runAsSystemInTransaction(tx, "lock a goal before finalizing its run", async () => {
    const [batch] = await tx.$queryRaw<Array<{ goalId: string }>>`
      SELECT "goalId" FROM "goal_batches" WHERE "runId" = ${finish.runId} AND state = 'open'
    `;
    if (batch) {
      const anchor = await lockGoalForWork(tx, batch.goalId);
      if (!anchor || (finish.goalUnchanged && anchor !== finish.threadId)) {
        throw new IsolationError();
      }
    }
  });
}

/**
 * Closes the open goal batch a completed run owns, recording its outcome: called inside the
 * thread finalize transaction before the run ends. Answers null when the run owns no open batch;
 * a completed run that owns one must supply a receipt or a verified unchanged claim.
 */
export async function finishGoalBatchAtRunEnd(
  tx: Prisma.TransactionClient,
  finish: GoalRunFinish,
  trigger: string | undefined,
): Promise<ClosedBatch | null> {
  if (finish.outcome !== "completed" || (trigger !== "goal" && !finish.goalUnchanged)) {
    return null;
  }
  return runAsSystemInTransaction(tx, "finish a goal batch at run end", async () => {
    const [batch] = await tx.$queryRaw<Array<{ goalId: string; batchId: string }>>`
      SELECT "goalId", "batchId" FROM "goal_batches"
      WHERE "runId" = ${finish.runId} AND state = 'open'
    `;
    const unchanged = finish.goalUnchanged;
    if (
      unchanged &&
      (trigger !== "goal" ||
        unchanged.goalId !== batch?.goalId ||
        unchanged.batchId !== batch?.batchId ||
        unchanged.runId !== finish.runId ||
        unchanged.attemptId !== finish.attemptId ||
        unchanged.holder !== finish.leaseOwner ||
        unchanged.fence !== finish.leaseFence)
    ) {
      throw new StaleCheckpointError();
    }
    if (!batch) return null;
    const fence = {
      goalId: batch.goalId,
      batchId: batch.batchId,
      runId: finish.runId,
      holder: finish.leaseOwner,
      leaseFence: finish.leaseFence,
    };
    if (unchanged) return closeBatch(tx, fence, { unchanged });
    if (!finish.goalReceipt) throw new InvalidReceiptError();
    return finalizeRun(tx, fence, finish.goalReceipt);
  });
}
