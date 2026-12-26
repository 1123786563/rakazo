import type { JobPublisher } from "@rakazo/adapter-kit";
import { ClientError } from "@rakazo/core";
import type { Prisma } from "@rakazo/db";
import { runAsSystemInTransaction } from "@rakazo/db";
import { createGoalBackups } from "./backup.js";

/** The claim a worker holds on the goal work a wait freezes: the run and the attempt it pauses. */
export interface WaitClaim {
  readonly goalId: string;
  readonly batchId: string;
  readonly runId: string;
  /** The current attempt, which holds the run's lease at `leaseFence`. */
  readonly attemptId: string;
  /** The worker that holds the lease: the run's `leaseOwner`. */
  readonly holder: string;
  readonly leaseFence: number;
}

/** The frozen decision a wait binds, once, to the real card a member answers on. */
export interface FrozenDecision {
  /** The stable number of the action, the same on every attempt. */
  readonly actionId: string;
  /** The card row the pause inserted in this very transaction. */
  readonly waitMessageId: string;
  /** Digest of the frozen request and the preview the member is shown. */
  readonly previewDigest: string;
  /** Controlled reference to the frozen request and its proof. */
  readonly intentRef: string;
  /** The policy version the action was authorized under, kept as the goal's grant epoch. */
  readonly grantEpoch: bigint;
  readonly connectionVersion: bigint;
  /** The last moment the action may be decided. */
  readonly expiresAt: Date;
}

/** A wait that names no card of its run, no digest, no intent or no live claim. */
export class InvalidWaitError extends ClientError {
  constructor() {
    super(
      "BAD_REQUEST",
      "A wait needs its run's own card, a frozen digest, an intent and a live claim on the goal's open batch.",
      "invalid_wait",
    );
    this.name = "InvalidWaitError";
  }
}

/** An action whose deadline has passed waits on no card. */
export class WaitDeadlinePassedError extends ClientError {
  constructor() {
    super("CONFLICT", "The action's deadline has passed, so it cannot wait.", "expired");
    this.name = "WaitDeadlinePassedError";
  }
}

/** The goal's open batch is not the one the claim names, or its generation moved on. */
export class WaitStaleError extends ClientError {
  constructor() {
    super("CONFLICT", "The goal has moved past this wait.", "stale");
    this.name = "WaitStaleError";
  }
}

/** The named attempt no longer holds the run's lease at the fence the claim names. */
export class WaitLeaseLostError extends ClientError {
  constructor() {
    super("CONFLICT", "The attempt no longer holds the run's lease.", "lease_lost");
    this.name = "WaitLeaseLostError";
  }
}

/** The action, its card or its waiting step is recorded already, or the batch waits already. */
export class WaitConflictError extends ClientError {
  constructor() {
    super(
      "CONFLICT",
      "The batch waits already, or this action, card or waiting step is recorded already.",
      "idempotency_conflict",
    );
    this.name = "WaitConflictError";
  }
}

/** What the caller sees once its transaction commits: the run waits for a member's decision. */
export type WaitOutcome = "waiting_input";

// A token is 1..N characters, none of them whitespace or a control character.
const TOKEN_256 = /^[^\s\p{Cc}]{1,256}$/u;
const TOKEN_512 = /^[^\s\p{Cc}]{1,512}$/u;
const TOKEN_128 = /^[^\s\p{Cc}]{1,128}$/u;

/** The checkpoint of a waiting step is keyed by the action it waits on. */
const WAIT_STEP_PREFIX = "wait:";

type GoalRow = { generation: bigint; checkpointVersion: bigint };
type BatchRow = { state: string; generation: bigint; runId: string | null };
type RunRow = {
  status: string;
  leaseOwner: string | null;
  leaseFence: number;
  threadId: string;
  leaseLive: boolean | null;
};
type AttemptRow = { runId: string; fence: number; status: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isToken(value: unknown, pattern: RegExp): value is string {
  return typeof value === "string" && pattern.test(value);
}

function isValidInstant(value: unknown): value is Date {
  return value instanceof Date && !Number.isNaN(value.getTime());
}

function assertValidWait(claim: WaitClaim, frozen: FrozenDecision): void {
  if (
    !isRecord(claim) ||
    !isRecord(frozen) ||
    !isToken(claim.goalId, TOKEN_256) ||
    !isToken(claim.batchId, TOKEN_256) ||
    !isToken(claim.runId, TOKEN_256) ||
    !isToken(claim.attemptId, TOKEN_256) ||
    !isToken(claim.holder, TOKEN_256) ||
    typeof claim.leaseFence !== "number" ||
    !Number.isSafeInteger(claim.leaseFence) ||
    claim.leaseFence < 1 ||
    !isToken(frozen.actionId, TOKEN_256) ||
    !isToken(frozen.waitMessageId, TOKEN_256) ||
    !isToken(frozen.intentRef, TOKEN_512) ||
    !isToken(frozen.previewDigest, TOKEN_128) ||
    typeof frozen.grantEpoch !== "bigint" ||
    frozen.grantEpoch < 0n ||
    typeof frozen.connectionVersion !== "bigint" ||
    frozen.connectionVersion < 0n ||
    !isValidInstant(frozen.expiresAt)
  ) {
    throw new InvalidWaitError();
  }
}

/**
 * Freezes a goal's pending decision in the caller's transaction: the waiting step's checkpoint, the
 * action bound to its real card, the deadline protection that replaces the run's ordinary takeover
 * backup, and the release of the ordinary lease. The batch stays open. The caller commits; nothing
 * here reaches the network or wakes a run.
 */
export function createDecisionWait(
  jobs: Pick<JobPublisher, "enqueueIn" | "cancelIn">,
  now: () => Date = () => new Date(),
): {
  waitForDecisionIn(
    tx: Prisma.TransactionClient,
    claim: WaitClaim,
    frozenAction: FrozenDecision,
  ): Promise<WaitOutcome>;
} {
  return {
    async waitForDecisionIn(
      tx: Prisma.TransactionClient,
      claim: WaitClaim,
      frozenAction: FrozenDecision,
    ): Promise<WaitOutcome> {
      assertValidWait(claim, frozenAction);
      const { goalId, batchId, runId, attemptId, holder, leaseFence } = claim;
      const {
        actionId,
        waitMessageId,
        previewDigest,
        intentRef,
        grantEpoch,
        connectionVersion,
        expiresAt,
      } = frozenAction;
      // The deadline is judged by the injected clock, before any lock and again once the locks
      // are held: a wait that crossed its deadline while it waited is refused as well. Only the
      // lease uses the database clock.
      let at = now();
      if (!isValidInstant(at)) {
        throw new TypeError("now is a valid Date");
      }
      if (expiresAt.getTime() <= at.getTime()) throw new WaitDeadlinePassedError();
      const stepKey = WAIT_STEP_PREFIX + actionId;

      return runAsSystemInTransaction(
        tx,
        "freeze a goal wait on its decision card",
        async (): Promise<WaitOutcome> => {
          // Lock order: goal, then batch, then run, then the attempt.
          const [goal] = await tx.$queryRaw<GoalRow[]>`
            SELECT "generation", "checkpointVersion" FROM "goals" WHERE "id" = ${goalId} FOR UPDATE
          `;
          if (!goal) throw new ClientError("NOT_FOUND", "Goal not found.", "not_found");

          const [batch] = await tx.$queryRaw<BatchRow[]>`
            SELECT "state", "generation", "runId" FROM "goal_batches"
            WHERE "goalId" = ${goalId} AND "batchId" = ${batchId} FOR SHARE
          `;
          if (
            batch?.state !== "open" ||
            batch.generation !== goal.generation ||
            batch.runId !== runId
          ) {
            throw new WaitStaleError();
          }

          const [run] = await tx.$queryRaw<RunRow[]>`
            SELECT "status", "leaseOwner", "leaseFence", "threadId",
                   "leaseExpiresAt" > (clock_timestamp() AT TIME ZONE 'UTC') AS "leaseLive"
            FROM "runs" WHERE "id" = ${runId} FOR UPDATE
          `;
          if (
            run?.status !== "running" ||
            run.leaseOwner !== holder ||
            run.leaseFence !== leaseFence ||
            run.leaseLive !== true
          ) {
            throw new WaitLeaseLostError();
          }

          const [attempt] = await tx.$queryRaw<AttemptRow[]>`
            SELECT "runId", "fence", "status" FROM "attempts" WHERE "id" = ${attemptId} FOR UPDATE
          `;
          if (
            attempt?.runId !== runId ||
            attempt.fence !== leaseFence ||
            attempt.status !== "running"
          ) {
            throw new WaitLeaseLostError();
          }

          // The locks were waited for: the deadline is read again now that they are held.
          const held = now();
          if (!isValidInstant(held)) {
            throw new TypeError("now is a valid Date");
          }
          if (expiresAt.getTime() <= held.getTime()) throw new WaitDeadlinePassedError();
          at = held;

          // The card the action waits on is the one this run inserted in this transaction.
          const card = await tx.message.findUnique({
            where: { id: waitMessageId },
            select: { threadId: true, runId: true },
          });
          if (!card || card.threadId !== run.threadId || card.runId !== runId) {
            throw new InvalidWaitError();
          }

          const sameNumber = await tx.goalAction.findUnique({
            where: { goalId_actionId: { goalId, actionId } },
            select: { actionId: true },
          });
          const sameCard = await tx.goalAction.findUnique({
            where: { waitMessageId },
            select: { actionId: true },
          });
          const sameStep = await tx.goalCheckpoint.findUnique({
            where: { goalId_stepKey: { goalId, stepKey } },
            select: { version: true },
          });
          // A batch waits on one decision at a time: a second pending card would leave two to
          // settle where the run waits on one.
          const waiting = await tx.goalAction.findFirst({
            where: { goalId, batchId, state: "pending" },
            select: { actionId: true },
          });
          if (sameNumber || sameCard || sameStep || waiting) throw new WaitConflictError();

          const version = goal.checkpointVersion + 1n;
          const advanced = await tx.goal.updateMany({
            where: {
              id: goalId,
              checkpointVersion: goal.checkpointVersion,
              generation: batch.generation,
            },
            data: { checkpointVersion: version },
          });
          if (advanced.count !== 1) throw new WaitStaleError();
          await tx.goalCheckpoint.create({
            data: {
              goalId,
              version,
              generation: batch.generation,
              batchId,
              stepKey,
              progress: { artifactRef: waitMessageId, digest: previewDigest },
            },
          });

          await tx.goalAction.create({
            data: {
              goalId,
              actionId,
              batchId,
              requestHash: previewDigest,
              intentRef,
              grantEpoch,
              connectionVersion,
              expiresAt,
              waitMessageId,
              state: "pending",
            },
          });

          // The deadline protection takes over the ordinary attempt backup's key: due at the
          // deadline, with no margin. The protection takes seconds and turns them back into
          // whole milliseconds; half a millisecond keeps that rounding from landing one
          // millisecond before the deadline.
          await createGoalBackups(jobs, () => at).coverIn(
            tx,
            "attempt",
            runId,
            batch.generation.toString(),
            (expiresAt.getTime() - at.getTime() + 0.5) / 1000,
            0,
          );

          const released = await tx.run.updateMany({
            where: { id: runId, status: "running", leaseOwner: holder, leaseFence },
            data: { status: "waiting_input", leaseOwner: null, leaseExpiresAt: null, wakeAt: null },
          });
          if (released.count !== 1) throw new WaitLeaseLostError();
          const finished = await tx.attempt.updateMany({
            where: { id: attemptId, runId, fence: leaseFence, status: "running" },
            data: { status: "waiting_input", finishedAt: at },
          });
          if (finished.count !== 1) throw new WaitLeaseLostError();
          return "waiting_input";
        },
      );
    },
  };
}
