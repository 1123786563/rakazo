import type { JobPublisher } from "@rakazo/adapter-kit";
import { ClientError } from "@rakazo/core";
import type { Prisma } from "@rakazo/db";
import { lockGoalForWork, runAsSystemInTransaction, withUtcDatesIn } from "@rakazo/db";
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

interface StagedDecision extends Omit<FrozenDecision, "waitMessageId"> {
  readonly stageIn: (
    tx: Prisma.TransactionClient,
    run: { threadId: string; spaceId: string; botId: string; userId: string | null },
  ) => Promise<{ waitMessageId: string; effectId: string; progress: Prisma.InputJsonObject }>;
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

type GoalRow = {
  generation: bigint;
  checkpointVersion: bigint;
  grantEpoch: bigint;
  phase: string;
  endsAt: Date | null;
  spaceId: string;
  ownerId: string;
  botId: string;
};
type BatchRow = { state: string; generation: bigint; runId: string | null };
type RunRow = {
  status: string;
  trigger: string;
  leaseOwner: string | null;
  leaseFence: number;
  threadId: string;
  spaceId: string;
  botId: string;
  userId: string | null;
};
type AttemptRow = { runId: string; fence: number; status: string };
/** What the database clock says once every lock is held. */
type Judged = { base: Date; leaseLive: boolean; expired: boolean };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isToken(value: unknown, pattern: RegExp): value is string {
  return typeof value === "string" && pattern.test(value);
}

function isValidInstant(value: unknown): value is Date {
  return value instanceof Date && !Number.isNaN(value.getTime());
}

function assertValidWait(claim: WaitClaim, frozen: FrozenDecision | StagedDecision): void {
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
    !("stageIn" in frozen
      ? typeof frozen.stageIn === "function"
      : isToken(frozen.waitMessageId, TOKEN_256)) ||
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
 * here reaches the network or wakes a run. Time is the database clock, read once every lock is
 * held: a lease that ran out or a deadline that passed while the wait waited for a lock is refused.
 */
export function createDecisionWait(jobs: Pick<JobPublisher, "enqueueIn" | "cancelIn">): {
  waitForDecisionIn(
    tx: Prisma.TransactionClient,
    claim: WaitClaim,
    frozenAction: FrozenDecision | StagedDecision,
  ): Promise<WaitOutcome>;
} {
  return {
    async waitForDecisionIn(
      tx: Prisma.TransactionClient,
      claim: WaitClaim,
      frozenAction: FrozenDecision | StagedDecision,
    ): Promise<WaitOutcome> {
      assertValidWait(claim, frozenAction);
      const { goalId, batchId, runId, attemptId, holder, leaseFence } = claim;
      const { actionId, previewDigest, intentRef, grantEpoch, connectionVersion, expiresAt } =
        frozenAction;
      const stepKey = WAIT_STEP_PREFIX + actionId;

      return runAsSystemInTransaction(
        tx,
        "freeze a goal wait on its decision card",
        async (): Promise<WaitOutcome> => {
          const staged = "stageIn" in frozenAction ? frozenAction : undefined;
          const threadId = staged ? await lockGoalForWork(tx, goalId) : undefined;
          if (staged) {
            if (!threadId) throw new WaitStaleError();
            // The message updates the thread. Fail on a competing anchor holder before taking
            // Goal or Run locks, so two transactions never wait to upgrade shared thread locks.
            await tx.$queryRaw`SELECT id FROM threads WHERE id = ${threadId} FOR NO KEY UPDATE NOWAIT`;
          }
          // Lock order: goal, then batch, then run, then the attempt.
          const [goal] = await tx.$queryRaw<GoalRow[]>`
            SELECT "generation", "checkpointVersion", "grantEpoch", phase, "endsAt", "spaceId", "ownerId", "botId"
            FROM "goals" WHERE "id" = ${goalId} FOR UPDATE
          `;
          if (!goal) throw new ClientError("NOT_FOUND", "Goal not found.", "not_found");

          if (
            staged &&
            (goal.grantEpoch !== grantEpoch || (goal.phase !== "ready" && goal.phase !== "running"))
          )
            throw new WaitStaleError();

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
            SELECT "status", "trigger", "leaseOwner", "leaseFence", "threadId", "spaceId", "botId", "userId"
            FROM "runs" WHERE "id" = ${runId} FOR UPDATE
          `;
          if (
            run?.status !== "running" ||
            run.leaseOwner !== holder ||
            run.leaseFence !== leaseFence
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

          // Every lock is held. One reading of the database clock now judges the lease and the
          // deadline, so neither can have run out unnoticed while a lock was waited for. The
          // lease comes first: a worker that lost it stops, whatever the deadline says.
          const judge = () => tx.$queryRaw<Judged[]>`
            SELECT clock."now" AT TIME ZONE 'UTC' AS "base",
                   (SELECT "leaseExpiresAt" AT TIME ZONE 'UTC' FROM "runs" WHERE "id" = ${runId})
                     > clock."now" AS "leaseLive",
                   ${expiresAt.toISOString()}::timestamptz <= clock."now" AS "expired"
            FROM (SELECT clock_timestamp()) AS clock("now")
          `;
          const [judged] = await judge();
          if (judged?.leaseLive !== true) throw new WaitLeaseLostError();
          if (judged.expired || (staged && goal.endsAt && goal.endsAt <= judged.base))
            throw new WaitDeadlinePassedError();

          // The card the action waits on is the one this run inserted in this transaction.
          if (
            staged &&
            (run.trigger !== "goal" ||
              run.threadId !== threadId ||
              run.spaceId !== goal.spaceId ||
              run.userId !== goal.ownerId ||
              run.botId !== goal.botId)
          )
            throw new WaitStaleError();
          const created = staged ? await staged.stageIn(tx, run) : undefined;
          const waitMessageId =
            created?.waitMessageId ??
            ("waitMessageId" in frozenAction ? frozenAction.waitMessageId : undefined);
          if (!waitMessageId) throw new InvalidWaitError();
          const [afterStage] = staged ? await judge() : [judged];
          if (afterStage?.leaseLive !== true) throw new WaitLeaseLostError();
          if (afterStage.expired || (staged && goal.endsAt && goal.endsAt <= afterStage.base))
            throw new WaitDeadlinePassedError();
          const { base } = afterStage;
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
            data: {
              checkpointVersion: version,
              ...(staged && { phase: "waiting_input", revision: { increment: 1n } }),
            },
          });
          if (advanced.count !== 1) throw new WaitStaleError();
          await tx.goalCheckpoint.create({
            data: {
              goalId,
              version,
              generation: batch.generation,
              batchId,
              stepKey,
              progress: { ...created?.progress, artifactRef: waitMessageId, digest: previewDigest },
            },
          });

          await withUtcDatesIn(tx, () =>
            tx.goalAction.create({
              data: {
                goalId,
                actionId,
                batchId,
                requestHash: created ? previewDigest.slice("ap1:".length) : previewDigest,
                effectId: created?.effectId,
                intentRef,
                grantEpoch,
                connectionVersion,
                expiresAt,
                waitMessageId,
                state: "pending",
              },
            }),
          );

          // The deadline protection takes over the ordinary attempt backup's key: due at the
          // deadline, with no margin.
          const deadline =
            staged && goal.endsAt && goal.endsAt < expiresAt ? goal.endsAt : expiresAt;
          await createGoalBackups(jobs, () => base).coverIn(
            tx,
            "attempt",
            runId,
            batch.generation.toString(),
            (deadline.getTime() - base.getTime()) / 1000,
            0,
          );

          const released = await tx.run.updateMany({
            where: { id: runId, status: "running", leaseOwner: holder, leaseFence },
            data: { status: "waiting_input", leaseOwner: null, leaseExpiresAt: null, wakeAt: null },
          });
          if (released.count !== 1) throw new WaitLeaseLostError();
          const finished = await tx.attempt.updateMany({
            where: { id: attemptId, runId, fence: leaseFence, status: "running" },
            data: { status: "waiting_input", finishedAt: base },
          });
          if (finished.count !== 1) throw new WaitLeaseLostError();
          return "waiting_input";
        },
      );
    },
  };
}
