import { ClientError } from "@rakazo/core";
import type { Goal, Prisma, Run } from "../database/client.js";

import { runAsSystemInTransaction } from "../database/row-security.js";
import { IsolationError } from "../database/scope.js";
import { lockGoalForWork } from "./open-batch.js";

/** The batch a checkpoint is appended to, and the worker that holds its Run's lease. */
export interface CheckpointBatch {
  readonly goalId: string;
  readonly batchId: string;
  readonly holder: string;
}

/** The evidence of one finished step: its business key and, by reference, its result. */
export interface StepReceipt {
  /** The step with its own version, e.g. "p1@2". */
  readonly stepKey: string;
  /** Where the result lives, e.g. "f1". */
  readonly artifactRef: string;
  /** Digest of that result, e.g. "h1" or a sha256 hex. */
  readonly digest: string;
}

export class InvalidCheckpointError extends ClientError {
  constructor() {
    super("BAD_REQUEST", "The checkpoint request is invalid.", "invalid_checkpoint");
    this.name = "InvalidCheckpointError";
  }
}

export class InvalidReceiptError extends ClientError {
  constructor() {
    super(
      "BAD_REQUEST",
      "A step receipt names only stepKey, artifactRef and digest.",
      "invalid_receipt",
    );
    this.name = "InvalidReceiptError";
  }
}

export class CheckpointLeaseLostError extends ClientError {
  constructor() {
    super("CONFLICT", "The batch lease is no longer held.", "lease_lost");
    this.name = "CheckpointLeaseLostError";
  }
}

export class StaleCheckpointError extends ClientError {
  constructor() {
    super("CONFLICT", "The goal has moved past this checkpoint request.", "stale");
    this.name = "StaleCheckpointError";
  }
}

export class CheckpointConflictError extends ClientError {
  constructor() {
    super("CONFLICT", "This step already saved a different result.", "idempotency_conflict");
    this.name = "CheckpointConflictError";
  }
}

// A token is 1..N characters, none of them whitespace or a control character.
const TOKEN_256 = /^[^\s\p{Cc}]{1,256}$/u;
const TOKEN_512 = /^[^\s\p{Cc}]{1,512}$/u;
const TOKEN_128 = /^[^\s\p{Cc}]{1,128}$/u;

const RECEIPT_KEYS = ["stepKey", "artifactRef", "digest"] as const;
type ReceiptKey = (typeof RECEIPT_KEYS)[number];

const RECEIPT_TOKENS: Record<ReceiptKey, RegExp> = {
  stepKey: TOKEN_256,
  artifactRef: TOKEN_512,
  digest: TOKEN_128,
};

type GoalRow = Pick<
  Goal,
  | "generation"
  | "checkpointVersion"
  | "resultVersion"
  | "phase"
  | "endsAt"
  | "spaceId"
  | "threadId"
  | "ownerId"
  | "botId"
>;
type BatchRow = { state: string; generation: bigint; runId: string | null };
type RunRow = Pick<
  Run,
  | "status"
  | "leaseOwner"
  | "leaseFence"
  | "leaseExpiresAt"
  | "trigger"
  | "spaceId"
  | "userId"
  | "threadId"
  | "botId"
> & { now: Date };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isToken(value: unknown, pattern: RegExp): value is string {
  return typeof value === "string" && pattern.test(value);
}

function isValidBatch(value: unknown): value is CheckpointBatch {
  return (
    isRecord(value) &&
    isToken(value.goalId, TOKEN_256) &&
    isToken(value.batchId, TOKEN_256) &&
    isToken(value.holder, TOKEN_256)
  );
}

function isValidReceipt(value: unknown): value is StepReceipt {
  if (!isRecord(value) || Reflect.ownKeys(value).length !== RECEIPT_KEYS.length) return false;
  return RECEIPT_KEYS.every(
    (key) => Object.hasOwn(value, key) && isToken(value[key], RECEIPT_TOKENS[key]),
  );
}

function assertInputs(
  batch: CheckpointBatch,
  leaseFence: number,
  expectedVersion: bigint,
  receipt: StepReceipt,
): void {
  if (!isValidBatch(batch)) throw new InvalidCheckpointError();
  if (typeof leaseFence !== "number" || !Number.isSafeInteger(leaseFence) || leaseFence < 1) {
    throw new InvalidCheckpointError();
  }
  if (typeof expectedVersion !== "bigint" || expectedVersion < 0n) {
    throw new InvalidCheckpointError();
  }
  if (!isValidReceipt(receipt)) throw new InvalidReceiptError();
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

/** All writers lock goal, batch and run in that order. Evaluate the clock only after
 * the last lock: both the lease and the delegation can expire while we wait. */
export async function lockBatchLeaseIn(
  tx: Prisma.TransactionClient,
  batch: CheckpointBatch,
  leaseFence: number,
  expectedRunId?: string,
) {
  const { goalId, batchId, holder } = batch;
  const [goal] = await tx.$queryRaw<GoalRow[]>`
    SELECT "generation", "checkpointVersion", "resultVersion", phase, "endsAt",
           "spaceId", "threadId", "ownerId", "botId"
    FROM "goals" WHERE "id" = ${goalId} FOR UPDATE
  `;
  if (!goal) throw new ClientError("NOT_FOUND", "Goal not found.", "not_found");
  const [link] = await tx.$queryRaw<BatchRow[]>`
    SELECT "state", "generation", "runId" FROM "goal_batches"
    WHERE "goalId" = ${goalId} AND "batchId" = ${batchId} FOR SHARE
  `;
  if (
    link?.state !== "open" ||
    link.generation !== goal.generation ||
    (expectedRunId !== undefined && link.runId !== expectedRunId)
  ) {
    throw new StaleCheckpointError();
  }
  if (!link.runId) throw new CheckpointLeaseLostError();

  const [run] = await tx.$queryRaw<RunRow[]>`
    WITH locked_run AS MATERIALIZED (
      SELECT status, "leaseOwner", "leaseFence", "leaseExpiresAt", trigger,
             "spaceId", "userId", "botId", "threadId"
      FROM "runs" WHERE "id" = ${link.runId} FOR UPDATE
    )
    SELECT *, clock_timestamp() AT TIME ZONE 'UTC' AS now FROM locked_run
  `;
  if (
    run?.status !== "running" ||
    run.leaseOwner !== holder ||
    run.leaseFence !== leaseFence ||
    !run.leaseExpiresAt ||
    run.leaseExpiresAt <= run.now
  ) {
    throw new CheckpointLeaseLostError();
  }
  if (
    (goal.endsAt && goal.endsAt <= run.now) ||
    (run.trigger === "goal" &&
      (goal.phase !== "running" ||
        run.spaceId !== goal.spaceId ||
        run.userId !== goal.ownerId ||
        run.threadId !== goal.threadId ||
        run.botId !== goal.botId))
  ) {
    throw new StaleCheckpointError();
  }
  return { goal, run };
}

/** Renewals and retries originate with a run id and have no trusted batch supplied by the caller. */
export async function lockGoalAttemptIn(
  tx: Prisma.TransactionClient,
  runId: string,
  holder: string,
  leaseFence: number,
) {
  const link = await tx.goalBatch.findUnique({
    where: { runId },
    select: { goalId: true, batchId: true },
  });
  if (!link) return null;
  try {
    const threadId = await lockGoalForWork(tx, link.goalId);
    if (!threadId) return null;
    // A tenant can read its batch. Taking a write lock on its goal requires the system role.
    const { goal, run } = await runAsSystemInTransaction(tx, "lock the active goal lease", () =>
      lockBatchLeaseIn(tx, { ...link, holder }, leaseFence, runId),
    );
    if (run.trigger !== "goal" || threadId !== run.threadId) return null;
    return { ...link, generation: goal.generation, now: run.now };
  } catch (error) {
    if (
      error instanceof IsolationError ||
      error instanceof StaleCheckpointError ||
      error instanceof CheckpointLeaseLostError
    )
      return null;
    throw error;
  }
}

/**
 * Appends the receipt of one finished step to the goal's checkpoints as the next version, while
 * `batch.holder` still holds the batch Run's lease at `leaseFence` and the caller read the goal's
 * current checkpoint version. A repeated step with the same content returns its saved version and
 * writes nothing; any other refusal leaves no row and the goal version unchanged.
 */
export async function checkpointIn(
  tx: Prisma.TransactionClient,
  batch: CheckpointBatch,
  leaseFence: number,
  expectedVersion: bigint,
  receipt: StepReceipt,
): Promise<bigint> {
  assertInputs(batch, leaseFence, expectedVersion, receipt);
  const { goalId, batchId } = batch;
  const { goal } = await lockBatchLeaseIn(tx, batch, leaseFence);
  const saved = await tx.goalCheckpoint.findUnique({
    where: { goalId_stepKey: { goalId, stepKey: receipt.stepKey } },
    select: { version: true, progress: true },
  });
  if (saved) {
    if (sameProgress(saved.progress, receipt)) return saved.version;
    throw new CheckpointConflictError();
  }

  if (expectedVersion !== goal.checkpointVersion) throw new StaleCheckpointError();

  const version = expectedVersion + 1n;
  const advanced = await tx.goal.updateMany({
    where: { id: goalId, checkpointVersion: expectedVersion, generation: goal.generation },
    data: { checkpointVersion: version },
  });
  if (advanced.count !== 1) throw new StaleCheckpointError();
  await tx.goalCheckpoint.create({
    data: {
      goalId,
      version,
      generation: goal.generation,
      batchId,
      stepKey: receipt.stepKey,
      progress: { artifactRef: receipt.artifactRef, digest: receipt.digest },
    },
  });
  return version;
}
