import type { AgentContextStrategy, ComputerRef } from "@rakazo/adapter-kit";
import { goalJobKey } from "@rakazo/adapter-kit";
import type { RunStatus } from "@rakazo/contracts";
import { BACKGROUND_HELPER_TRIGGER, canStartGoal, isTerminal } from "@rakazo/core";
import type { ContentKeyRing, PrismaClient } from "@rakazo/db";
import {
  accountDeactivated,
  appendEventInTransaction,
  cancelDeactivatedAccountRuns,
  cancelPausedSpaceRuns,
  cancelRunsInTransaction,
  createPendingSteeringRun,
  databaseOutage,
  Prisma,
  RunHistoryWriteError,
  retryWhileDatabaseUnavailable,
  runAsSystem,
  runTimingFields,
  settleReleasedTakeoverCards,
  spacePaused,
  THREAD_LOCK_TRANSACTION_OPTIONS,
  withTransactionRetry,
} from "@rakazo/db";
import { bestEffort, enrichLogContext, getLogger } from "@rakazo/logging";
import type { ComputerExecutionLease } from "../../computers/computer-lifecycle.js";
import {
  acquireComputerExecutionLease,
  acquireDedicatedScreenLeaseFence,
  ComputerBusyError,
  EXECUTION_LEASE_MS,
  releaseComputerExecutionLease,
  renewComputerExecutionLease,
} from "../../computers/computer-lifecycle.js";
import { runComputerTarget } from "../../computers/member-computers.js";
import { sandboxAllowanceUsedUp } from "../../computers/sandbox/sandbox-allowance.js";
import { groupDecisionDeclined, readGroupDecision } from "../../goals/approved-attempt.js";
import type { ApprovedGroupGrant } from "../../goals/approved-group-grant.js";
import type { ApprovedGroupTool } from "../../goals/approved-group-tool.js";
import { lateRoutineRunDueAt } from "../../routines/routine-lateness.js";
import type {
  RunComputerUseState,
  RunLeaseState,
  RunningHelper,
  RunProviders,
} from "../assembly/run-context.js";
import { settleRunningHelpers } from "../assembly/run-context.js";
import { withRunLease } from "../assembly/run-messages.js";
import type { ExecutorDeps } from "../executor/executor-deps.js";
import type { resolveConnectedRunModel } from "../turn/run-model.js";
import type { TakeoverContinuePlan } from "../turn/takeover-resume.js";
import { takeoverContinuePlan } from "../turn/takeover-resume.js";
import { wakeRun } from "../wakeups/wake-run.js";
import { goalClaimOf } from "./goal-claim.js";
import { claimRun, finishRunAttempt, renewRunLease, requeueComputerRun } from "./run-lifecycle.js";

const RUN_HEARTBEAT_MS = 60_000;

/** What createRunExecutor builds once; every run it continues shares these. */
export interface RunExecutorServices extends Omit<RunProviders, "cloudAgent" | "media"> {
  /** The dependencies as they were passed in, before createRunExecutor wraps run finalization. */
  executorDeps: GoalTrialDeps;
  contextStrategy: AgentContextStrategy;
  resolveConnectedModel: (
    ...args: Parameters<typeof resolveConnectedRunModel> extends [ExecutorDeps, ...infer Rest]
      ? Rest
      : never
  ) => ReturnType<typeof resolveConnectedRunModel>;
}

export interface GoalReadRequest {
  goalId: string;
  sourceId: string;
  bindingRef: string;
  epoch: bigint;
  stepKey: string;
}

export interface GoalRunTrial {
  spaceId: string;
  producer: number;
  api: number;
  worker: number;
  allowedTools: readonly string[];
  /** Uses stored, authorized quote snapshots for a production trial. */
  quoteKeys?: Pick<ContentKeyRing, "all" | "current" | "encryptWrites">;
  read: (request: GoalReadRequest) => Promise<{ quoteMicros: string }>;
  /**
   * False once this trial starts no new work. Its Space, compatible consumers and read-only
   * policy stay, so a run that already held a lease still continues or is recovered, while a
   * run that never started is not claimed.
   */
  producersEnabled?: boolean;
}

/**
 * The batch a goal claim is bound to, as its caller read it. Identity only keeps the claim on
 * the right batch: it never stands in for the trial's authorization.
 */
export interface GoalClaimIdentity {
  readonly runId: string;
  /** Absent only for a backup, which names its run and is bound to the batch it then reads. */
  readonly batchId?: string;
  readonly generation: string;
  /** The key of the attempt backup that guards this run at that generation. */
  readonly backupKey?: string;
}

export type GoalTrialDeps = ExecutorDeps & {
  goalTrial?: GoalRunTrial;
  approvedGroup?: { grant: ApprovedGroupGrant; tools: ApprovedGroupTool };
  /** Per call and immutable; absent for the wake of a new batch's run. */
  goalClaim?: Readonly<GoalClaimIdentity>;
};

/** Why a goal run is not claimed: a refusal before any lease is taken, never a lost race. */
export type GoalClaimRefusal = "trial" | "space" | "policy" | "batch" | "producer" | "unreadable";

export function enabledGoalTrial(trial: GoalRunTrial | undefined): GoalRunTrial | undefined {
  if (trial?.allowedTools.length !== 1 || trial.allowedTools[0] !== "read") return;
  const { producer, api, worker } = trial;
  if (
    canStartGoal(
      { trial: Boolean(trial.spaceId), required: 1 },
      [{ supported: [producer] }],
      [{ supported: [api] }, { supported: [worker] }],
    ).allowed
  )
    return { ...trial, allowedTools: ["read"] };
}

type GoalRunRef = {
  id: string;
  spaceId: string;
  userId: string | null;
  threadId: string;
  botId: string;
  leaseFence: number;
  batch: { batchId: string; generation: bigint; goal: { policyRef: string } } | null;
};

type GoalInputScope = Pick<GoalRunRef, "id" | "spaceId" | "userId" | "threadId" | "botId">;

/**
 * One event of a goal run's batch with the authorization it is read under: the goal's Space,
 * member, account and chat are live, and the event comes from an enabled source over a connected
 * connection of that Space. The claim gate and the read after the claim share this predicate, so
 * a run is claimed only when its batch reads: nothing unreadable is claimed and handed back.
 */
export function goalInputEvents(state: "attached" | "applied") {
  return Prisma.sql`
    FROM "goal_batches" b
    JOIN "goals" g ON g."id" = b."goalId" AND g."generation" = b."generation"
    JOIN "runs" r ON r."id" = b."runId"
    JOIN "spaces" sp ON sp."id" = g."spaceId" AND sp."pausedAt" IS NULL
    JOIN "space_members" m ON m."id" = g."membershipId"
      AND m."spaceId" = g."spaceId" AND m."userId" = g."ownerId"
    JOIN "user" u ON u."id" = m."userId" AND u."deactivatedAt" IS NULL
    JOIN "threads" t ON t."id" = g."threadId" AND t."spaceId" = g."spaceId"
      AND t."memberUserId" = g."ownerId" AND t."memberBotId" = g."botId"
    JOIN "goal_inbox" i ON i."goalId" = g."id" AND i."batchId" = b."batchId"
      AND i."generation" = g."generation" AND i."state" = ${state}
    JOIN "goal_sources" s ON s."goalId" = g."id" AND s."sourceId" = i."sourceId"
      AND s."epoch" = i."epoch" AND s."enabled"
    JOIN "connections" c ON c."id" = s."bindingRef" AND c."spaceId" = g."spaceId"
      AND c."status" = 'connected'`;
}

/** Count every batch event, including events filtered out by the authorization joins. */
export function goalBatchEventCount(state: "attached" | "applied") {
  return Prisma.sql`(SELECT count(*) FROM "goal_inbox" all_events
    WHERE all_events."goalId" = g."id" AND all_events."batchId" = b."batchId"
      AND all_events."state" = ${state})`;
}

/** The batch `run` was opened for, under the goal it was created for and that goal's read policy. */
export function goalBatchScope(run: GoalInputScope, state: "open" | "closed") {
  return Prisma.sql`WHERE b."runId" = ${run.id} AND b."state" = ${state}
    AND g."spaceId" = ${run.spaceId} AND g."ownerId" = ${run.userId}
    AND g."threadId" = ${run.threadId} AND g."botId" = ${run.botId}
    AND g."policyRef" = 'read'
    AND (g."endsAt" IS NULL OR g."endsAt" > (clock_timestamp() AT TIME ZONE 'UTC'))`;
}

/** Count all bound events without reading their content. After closing a card,
 * a revoked connection must not start the next batch. */
export async function readableGoalBatch(
  db: Pick<PrismaClient, "$queryRaw">,
  run: GoalInputScope,
  batch: "open" | "closed" = "open",
) {
  const events = batch === "open" ? "attached" : "applied";
  const [row] = await db.$queryRaw<Array<{ readable: bigint; total: bigint; bindings: bigint }>>`
    SELECT count(*) AS "readable", ${goalBatchEventCount(events)} AS "total",
      count(DISTINCT (s."sourceId", s."epoch")) AS "bindings"
    ${goalInputEvents(events)}
    ${goalBatchScope(run, batch)}
      AND ${batch === "open" ? Prisma.sql`g.phase IN ('ready', 'running')` : Prisma.sql`g.phase='idle'`}
    GROUP BY g."id", b."batchId"
  `;
  return row !== undefined && row.readable === row.total && row.bindings === 1n;
}

/**
 * Why a goal run is not claimed through `deps`, or undefined when it may be. Refused: a process
 * without a trial for this Space, a goal under another policy, an identity that names another
 * run, batch or generation, the never-started run of a trial that stopped producing, and a batch
 * whose attached events cannot be read from one authorized binding.
 */
export async function goalClaimRefusal(
  deps: GoalTrialDeps,
  run: GoalRunRef,
): Promise<GoalClaimRefusal | undefined> {
  const trial = enabledGoalTrial(deps.goalTrial);
  // A configured but incompatible trial must never fall back to the private quote reader.
  const reader = deps.goalTrial === undefined ? deps.readOnlyGoal : undefined;
  const group = !deps.goalTrial && !reader ? deps.approvedGroup : undefined;
  if (!trial && !reader && !group) return "trial";
  if ((trial ?? reader ?? group?.grant)?.spaceId !== run.spaceId) return "space";
  if (run.batch?.goal.policyRef !== "read") return "policy";
  const decision = group && (await readGroupDecision(deps.prisma, run.id, group.grant));
  if (group && !decision) return "policy";
  const identity = goalIdentityOf(deps.goalClaim, run.id);
  if (identity) {
    const batch = run.batch;
    if (
      !batch ||
      (identity.batchId !== undefined && identity.batchId !== batch.batchId) ||
      BigInt(identity.generation) !== batch.generation
    )
      return "batch";
  }
  // A trial that stopped producing still hands its started work to a new attempt or a backup.
  if (trial?.producersEnabled === false && run.leaseFence === 0) return "producer";
  // Only close the original Run. A confirmed post is checked against its receipt, never resent.
  if (
    decision &&
    (decision.unsentReason || groupDecisionDeclined(decision) || decision.state === "confirmed")
  )
    return undefined;
  if (
    !(await runAsSystem("check a goal run can be read", () => readableGoalBatch(deps.prisma, run)))
  )
    return "unreadable";
  return undefined;
}

/**
 * A claim's identity, checked before any database work. Refused when it names another run, or a
 * backup key other than the one guarding this run at that generation.
 */
export function goalIdentityOf(
  identity: Readonly<GoalClaimIdentity> | undefined,
  runId: string,
): Readonly<GoalClaimIdentity> | undefined {
  if (identity === undefined) return;
  if (identity.runId !== runId) throw new TypeError("A goal claim's identity names its own run");
  const { key } = goalJobKey({
    stage: "attempt",
    workId: runId,
    generation: identity.generation,
  });
  if (identity.backupKey !== undefined && identity.backupKey !== key) {
    throw new TypeError("A goal claim's backup key guards its run at that generation");
  }
  return identity;
}

export async function findContinuableRun(
  deps: GoalTrialDeps,
  endRunConnectorState: (runId: string) => void,
  runId: string,
) {
  // A stopping process must not claim work it cannot finish. The row stays
  // queued or expired for a worker that is still running.
  if (deps.stoppingSignal?.aborted || deps.shutdownSignal?.aborted) return;
  const run = await deps.prisma.run.findUnique({
    where: { id: runId },
    include: {
      batch: { select: { batchId: true, generation: true, goal: { select: { policyRef: true } } } },
      sourceMessage: { select: { createdAt: true } },
      routine: {
        select: { name: true, inChat: true, rememberItems: true, computerPromptHash: true },
      },
    },
  });
  if (!run) return;
  // Logs and security events raised by this run's tools name its account and space.
  enrichLogContext({
    "run.id": runId,
    "bot.id": run.botId,
    "thread.id": run.threadId,
    "space.id": run.spaceId,
    "run.trigger": run.trigger,
    ...(run.routineId ? { "routine.id": run.routineId } : {}),
    ...(run.userId ? { "user.id": run.userId } : {}),
  });
  if (isTerminal(run.status as RunStatus)) {
    // Finalized elsewhere (cancelled while waiting, another worker): this
    // worker's run-scoped state for it may end now; until a next touch, the
    // connector's own idle bound holds it.
    endRunConnectorState(runId);
    return;
  }
  // Check goal-specific access before taking a lease, including settlement-only work.
  if (run.trigger === "goal" && (await goalClaimRefusal(deps, run))) return;
  // Prove all three admission conditions in one tenant-scoped statement.
  // A miss still needs the individual checks and the cancellation locks below.
  if (run.trigger === "user" && run.status === "queued" && run.leaseFence === 0) {
    const eligible = await deps.prisma.spaceMember.findUnique({
      where: {
        spaceId_userId: { spaceId: run.spaceId, userId: run.userId },
        space: { pausedAt: null },
        member: { user: { deactivatedAt: null } },
      },
      select: { id: true },
    });
    if (eligible) return run;
  }
  const membership = () =>
    deps.prisma.spaceMember.findUnique({
      where: { spaceId_userId: { spaceId: run.spaceId, userId: run.userId } },
      select: { id: true },
    });
  const [deactivated, paused, member] = await Promise.all([
    accountDeactivated(deps.prisma, run.userId),
    spacePaused(deps.prisma, run.spaceId),
    membership(),
  ]);
  // Every way work reaches a bot ends here, so a deactivated account's run stops before it starts.
  if (deactivated) {
    // Nothing cancelled: the owner is back (or the run already ended), so carry on.
    if (await cancelDeactivatedAccountRuns(deps.prisma, deps.events, run.userId, runId)) return;
  }
  // A run that slipped in as its Space was paused stops instead of starting.
  if (deactivated ? await spacePaused(deps.prisma, run.spaceId) : paused) {
    if (await cancelPausedSpaceRuns(deps.prisma, deps.events, run.spaceId, runId)) return;
  }
  // Recheck after racing a reactivation or unpause.
  if (!(deactivated || paused ? await membership() : member)) {
    await cancelRunOfFormerMember(deps, run);
    return;
  }
  return run;
}

type ContinuableRun = NonNullable<Awaited<ReturnType<typeof findContinuableRun>>>;

/** The identity a claim verifies in its locks; a backup names no batch, so it names the run's. */
function boundGoalClaim(identity: Readonly<GoalClaimIdentity> | undefined, run: ContinuableRun) {
  if (!identity) return;
  const batchId = identity.batchId ?? run.batch?.batchId;
  // The gate refused an identity whose run holds no open batch; reaching here without one is a bug.
  if (batchId === undefined) throw new TypeError("A goal claim names its run's batch");
  return goalClaimOf({ batchId, generation: identity.generation });
}

export async function claimRunAttempt(deps: GoalTrialDeps, run: ContinuableRun, workerId: string) {
  const takeover = takeoverContinuePlan(run);
  // The run was looked up a moment ago; a process that began stopping since then claims nothing.
  if (deps.stoppingSignal?.aborted || deps.shutdownSignal?.aborted) return;
  const claimed = await claimRun(deps, run, workerId, boundGoalClaim(deps.goalClaim, run));
  if (!claimed) return;
  const claim = { run, runId: run.id, workerId, ...claimed, takeover };
  let started: Awaited<ReturnType<typeof startClaimedAttempt>>;
  let setupFailure: { error: unknown } | undefined;
  try {
    started = await startClaimedAttempt(deps, claim);
    if (!started) return;
  } catch (error) {
    // The failed write may have committed with its reply lost.
    const attempt = await retryWhileDatabaseUnavailable(
      async () =>
        run.trigger === "goal"
          ? startAttempt(deps.prisma, run.id, { workerId, fence: claimed.fence, started: false })
          : ((await deps.prisma.attempt.findFirst({
              where: { runId: run.id, fence: claimed.fence },
            })) ??
            (await deps.prisma.attempt.create({
              data: { runId: run.id, fence: claimed.fence, status: "running" },
            }))),
      { source: "run setup", signal: deps.shutdownSignal },
    );
    if (!attempt) return;
    setupFailure = { error };
    started = {
      computerLease: null,
      attempt,
      executionStartedAt:
        claimed.current.startedAt ?? (run.trigger === "goal" ? attempt.startedAt : new Date()),
      firstLateSince: undefined,
    };
  }
  const helperConversation =
    run.trigger === BACKGROUND_HELPER_TRIGGER && run.sourceMessageId
      ? await deps.prisma.message.findFirst({
          where: { id: run.sourceMessageId, botId: run.botId, thread: { spaceId: run.spaceId } },
          select: { threadId: true },
        })
      : null;
  return {
    ...claim,
    ...started,
    setupFailure,
    helperConversationThreadId: helperConversation?.threadId,
  };
}

type ClaimedRun = NonNullable<Awaited<ReturnType<typeof claimRun>>> & {
  run: ContinuableRun;
  runId: string;
  workerId: string;
  takeover: TakeoverContinuePlan;
};

/**
 * Registers the attempt for a goal Run's current, server-owned lease. Undefined when that lease
 * no longer holds the Run. `started` is false for the record of a setup that failed before the Run
 * began: the attempt is opened, but the Run keeps its first start for a start that really began.
 */
export function startAttempt(
  prisma: PrismaClient,
  runId: string,
  { workerId, fence, started = true }: { workerId: string; fence: number; started?: boolean },
) {
  return withTransactionRetry(() =>
    prisma.$transaction(async (tx) => {
      const [run] = await tx.$queryRaw<
        { status: string; leaseOwner: string | null; leaseFence: number; startedAt: Date | null }[]
      >`
        SELECT status, "leaseOwner", "leaseFence", "startedAt" FROM runs
        WHERE id = ${runId} AND trigger = 'goal' FOR NO KEY UPDATE
      `;
      if (
        (run?.status !== "leased" && run?.status !== "running") ||
        run.leaseOwner !== workerId ||
        run.leaseFence !== fence
      ) {
        return;
      }

      // This separate statement samples the database clock after any wait on the Run row. The
      // sample is a UTC wall time: the driver would read a timestamptz in the session's zone as
      // UTC, and these times are written back to columns that hold UTC.
      const [clock] = await tx.$queryRaw<{ now: Date; leaseLive: boolean | null }[]>`
        SELECT clock.now, "leaseExpiresAt" > clock.now AS "leaseLive"
        FROM runs CROSS JOIN (SELECT clock_timestamp() AT TIME ZONE 'UTC' AS now) clock
        WHERE id = ${runId}
      `;
      if (!clock?.leaseLive) return;

      // The Run lock serializes repeated calls under the same fence, including a lost commit reply.
      const current = await tx.attempt.findFirst({ where: { runId, fence } });
      if (current) return current.status === "running" ? current : undefined;

      // The row is held by this transaction, so the status just read still holds; naming the
      // statuses it moves from keeps the write off a Run some other writer already moved.
      const moved = await tx.run.updateMany({
        where: { id: runId, status: run.status, leaseOwner: workerId, leaseFence: fence },
        data: {
          status: "running",
          ...(started ? { startedAt: run.startedAt ?? clock.now } : {}),
          ...(run.status === "leased" ? { computerUseStartedAt: null } : {}),
        },
      });
      if (moved.count !== 1) return undefined;
      await tx.attempt.updateMany({
        where: { runId, fence: { lt: fence }, status: "running" },
        data: { status: "interrupted", finishedAt: clock.now },
      });
      return tx.attempt.create({ data: { runId, fence, status: "running", startedAt: clock.now } });
    }),
  );
}

/** Undefined when the run went back to waiting for its computer, or a newer claim owns it. */
async function startClaimedAttempt(
  deps: ExecutorDeps,
  { run, runId, workerId, fence, current, takeover }: ClaimedRun,
) {
  const { resumeCheckpoint, heldForTakeover, takeoverResume } = takeover;
  // Only takeover resumes need the computer before model work starts.
  const needsComputerNow = heldForTakeover || Boolean(takeoverResume);
  const [leaseTarget] = await Promise.all([
    needsComputerNow
      ? runComputerTarget(deps.prisma, run)
      : deps.prisma.bot
          .findUniqueOrThrow({
            where: { id: run.botId },
            select: { computerSwitching: true },
          })
          .then(({ computerSwitching }) => ({ computerSwitching, computerId: null, scope: null })),
    deps.events.publishSpaceChange?.(run.spaceId, "runs"),
  ]);
  if (!leaseTarget.computerId && needsComputerNow) throw new Error("Bot has no computer");
  if (leaseTarget.computerSwitching) {
    await requeueComputerRun(deps, runId, workerId, fence, resumeCheckpoint, heldForTakeover);
    return;
  }
  if (takeoverResume) {
    try {
      await settleReleasedTakeoverCards(
        deps.prisma,
        {
          spaceId: run.spaceId,
          threadId: run.threadId,
          botId: run.botId,
          runId,
          reason: takeoverResume.checkpoint,
          lease: { owner: workerId, fence },
        },
        (threadId, seq) => deps.events.notify(threadId, seq),
      );
    } catch (error) {
      // A newer claim owns the run and its takeover cards.
      if (error instanceof RunHistoryWriteError) return;
      throw error;
    }
  }
  let computerLease: ComputerExecutionLease | null = null;
  try {
    computerLease = !(needsComputerNow && leaseTarget.computerId)
      ? null
      : await acquireComputerExecutionLease(deps.prisma, {
          computerId: leaseTarget.computerId,
          runId,
          botId: run.botId,
          workerId,
          runFence: fence,
        });
    if (
      !computerLease &&
      needsComputerNow &&
      leaseTarget.computerId &&
      leaseTarget.scope !== "team"
    ) {
      computerLease = await acquireDedicatedScreenLeaseFence(deps.prisma, {
        computerId: leaseTarget.computerId,
        runId,
        botId: run.botId,
        workerId,
        runFence: fence,
      });
    }
  } catch (error) {
    if (!(error instanceof ComputerBusyError)) throw error;
    // Maintenance or suspension sends no release, so only a held lease waits for one.
    const heldByAnotherRun = await deps.prisma.computerExecutionLease.findFirst({
      where: {
        computerId: leaseTarget.computerId ?? undefined,
        botId: run.botId,
        runId: { not: runId },
        expiresAt: { gt: new Date() },
      },
      select: { id: true },
    });
    await requeueComputerRun(
      deps,
      runId,
      workerId,
      fence,
      resumeCheckpoint,
      heldForTakeover,
      Boolean(heldByAnotherRun),
    );
    return;
  }
  let attempt: { id: string };
  // Resumed attempts keep the first start, so lateness reflects when the run began.
  let executionStartedAt = current.startedAt ?? new Date();
  // Classified with the first start, so a retry, resume or later schedule edit keeps it.
  let firstLateSince: Date | undefined;
  if (!current.startedAt && run.trigger === "routine" && run.routineId && run.clientNonce) {
    try {
      const routine = await deps.prisma.routine.findUnique({
        where: { id: run.routineId },
        select: { crons: true, timezone: true },
      });
      if (routine) firstLateSince = lateRoutineRunDueAt(run, routine, executionStartedAt);
    } catch {
      // Lateness is optional context; a lookup failure must not prevent a run.
    }
  }
  try {
    const goalRun = run.trigger === "goal";
    const goalAttempt = goalRun
      ? await startAttempt(deps.prisma, runId, { workerId, fence })
      : undefined;
    // Ordinary turns start now and claim their computer when a tool first needs it.
    const executionStarted = goalRun
      ? Boolean(goalAttempt)
      : (
          await deps.prisma.run.updateMany({
            where: { id: runId, status: "running", leaseOwner: workerId, leaseFence: fence },
            data: { startedAt: executionStartedAt, lateSince: firstLateSince },
          })
        ).count === 1;
    if (!executionStarted) {
      await bestEffort(
        "release computer execution lease",
        releaseComputerExecutionLease(deps.prisma, computerLease),
      );
      return;
    }
    if (goalAttempt) executionStartedAt = current.startedAt ?? goalAttempt.startedAt;
    getLogger().info("run.execution_started", {
      ...(run.createdAt ? runTimingFields({ ...run, startedAt: executionStartedAt }) : {}),
    });
    attempt =
      goalAttempt ??
      (await deps.prisma.attempt.create({
        data: { runId, fence, status: "running" },
      }));
  } catch (error) {
    await bestEffort(
      "release computer execution lease",
      releaseComputerExecutionLease(deps.prisma, computerLease),
    );
    throw error;
  }
  return { computerLease, attempt, executionStartedAt, firstLateSince };
}

type RunClaim = NonNullable<Awaited<ReturnType<typeof claimRunAttempt>>>;

/**
 * What this process holds for one attempt, from the claim until its release: the run and
 * computer leases, the heartbeat that renews them, and what setup has done so far.
 */
export interface RunHold extends RunClaim {
  /** Carries the attempt's lease, so a newer claim of the run rejects this attempt's history writes. */
  deps: ExecutorDeps;
  lease: RunLeaseState;
  computerUse: RunComputerUseState;
  runningHelpers: Map<string, RunningHelper>;
  settleHelpers: () => Promise<void>;
  heartbeat: ReturnType<typeof setInterval>;
  stopHeartbeatAfterCompletion: () => void;
  /** Stops renewing the computer's lease and waits out any renewal already started. */
  pauseComputerLeaseRenewal: () => Promise<void>;
  /** Every value redacted from what the run shows or stores. Grows during setup and the turn. */
  secrets: string[];
  /** Replaced when a takeover is released while the turn is being assembled. */
  takeover: TakeoverContinuePlan;
  /** Empty until assembly opens the run's abort signal; a lost lease aborts whatever is there. */
  abort: { controller: AbortController | null };
  detachShutdown: (() => void) | undefined;
  dispatchHandedOff: boolean;
}

// Only the drain deadline changes. Lease loss and cancellation still abort the same controller.
export function bindRunShutdown(hold: RunHold, signal: AbortSignal | undefined) {
  hold.detachShutdown?.();
  hold.deps.shutdownSignal = signal;
  if (!signal) return;
  const onShutdown = () => hold.abort.controller?.abort(signal.reason);
  if (signal.aborted) onShutdown();
  else signal.addEventListener("abort", onShutdown, { once: true });
  hold.detachShutdown = () => signal.removeEventListener("abort", onShutdown);
}

export function holdRun(baseDeps: ExecutorDeps, claim: RunClaim): RunHold {
  const { run, runId, workerId, fence } = claim;
  // A newer claim of this run now rejects this attempt's history writes.
  const deps = withRunLease(
    baseDeps,
    runId,
    { owner: workerId, fence },
    claim.helperConversationThreadId,
  );
  const lease: RunLeaseState = {
    valid: true,
    completed: false,
    retainComputer: false,
    renewedAt: Date.now(),
    handedBack: false,
  };
  const computerUse: RunComputerUseState = {
    reason: "none",
    tool: undefined,
    screenRelease: undefined,
  };
  const abort: RunHold["abort"] = { controller: null };
  const runningHelpers = new Map<string, RunningHelper>();
  const settleHelpers = () => settleRunningHelpers(deps, run, runningHelpers);

  const renewProvider = async (ref: ComputerRef) => {
    if (await sandboxAllowanceUsedUp(deps, { ...ref, spaceId: run.spaceId })) return;
    if (
      lease.valid &&
      !lease.completed &&
      !computerRenewalPaused &&
      computerUse.screenRelease?.computer === ref
    )
      await deps.sandbox.keepAlive?.(ref);
  };
  let lastProviderHeartbeat = Date.now();
  let computerRenewalPaused = false;
  let computerRenewals = Promise.resolve();
  const renewComputerLease = () => {
    if (computerRenewalPaused) return true;
    const renewal = renewComputerExecutionLease(deps.prisma, hold.computerLease);
    // Renewals overlap when the database is slow, so wait for the earlier ones too.
    computerRenewals = Promise.allSettled([computerRenewals, renewal]).then(() => undefined);
    return renewal;
  };
  const pauseComputerLeaseRenewal = () => {
    computerRenewalPaused = true;
    return computerRenewals;
  };

  const heartbeat = setInterval(() => {
    if (lease.completed) return;
    void Promise.all([renewRunLease(deps, run, workerId, fence), renewComputerLease()])
      .then(([runRenewed, computerRenewed]) => {
        if (lease.completed) return;
        if (runRenewed && computerRenewed) {
          lease.renewedAt = Date.now();
          const ref = computerUse.screenRelease?.computer;
          // A single command can outlast a provider deadline even with idle sleep disabled.
          if (
            ref &&
            hold.computerLease &&
            !computerRenewalPaused &&
            lease.renewedAt - lastProviderHeartbeat >= 10 * 60_000
          ) {
            lastProviderHeartbeat = lease.renewedAt;
            void bestEffort("extend executing computer", renewProvider(ref));
          }
          return;
        }
        lease.valid = false;
        abort.controller?.abort();
      })
      .catch((error) => {
        if (lease.completed) return;
        // Both leases outlast a short failover; the next beat renews them. Once they could
        // have expired, another worker may claim the run, so this attempt stops.
        if (
          databaseOutage.failed(error, "run lease renewal") &&
          Date.now() < lease.renewedAt + EXECUTION_LEASE_MS - RUN_HEARTBEAT_MS
        )
          return;
        lease.valid = false;
        abort.controller?.abort();
      });
  }, RUN_HEARTBEAT_MS);
  heartbeat.unref?.();
  const stopHeartbeatAfterCompletion = () => {
    lease.completed = true;
    clearInterval(heartbeat);
  };

  const runSecrets = [...deps.secrets];
  const hold: RunHold = {
    ...claim,
    deps,
    lease,
    computerUse,
    runningHelpers,
    settleHelpers,
    heartbeat,
    stopHeartbeatAfterCompletion,
    pauseComputerLeaseRenewal,
    secrets: runSecrets,
    abort,
    detachShutdown: undefined,
    dispatchHandedOff: false,
  };
  return hold;
}

export async function releaseRunHold(hold: RunHold, endRunConnectorState: (runId: string) => void) {
  const {
    deps,
    run,
    runId,
    workerId,
    fence,
    attempt,
    lease,
    computerUse,
    computerLease,
    heartbeat,
    settleHelpers,
  } = hold;
  getLogger().info("run.computer", {
    "run.id": runId,
    trigger: run.trigger,
    reason: computerUse.reason,
    tool: computerUse.tool,
    ready: Boolean(computerUse.screenRelease),
    leaseWaitMs: computerUse.leaseWaitMs,
    firstUseMs: computerUse.firstUseMs,
    afterProvisionMs: computerUse.afterProvisionMs,
  });
  hold.detachShutdown?.();
  clearInterval(heartbeat);
  await finishRunAttempt(
    deps,
    run,
    { id: attempt.id, workerId, fence },
    { lease, computerUse, computerLease },
    { endRunConnectorState, settleHelpers },
  );
}

/**
 * A run acts with its sender's accounts, so it must not start or resume once they have left
 * the Space. Leaving cancels their runs; this closes the gap for anything that slipped past.
 */
async function cancelRunOfFormerMember(
  deps: ExecutorDeps,
  run: {
    id: string;
    spaceId: string;
    userId: string;
    threadId: string;
    botId: string;
  },
): Promise<void> {
  const cancelled = await deps.prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM threads WHERE id = ${run.threadId} FOR NO KEY UPDATE`;
    const current = await tx.run.findUnique({
      where: { id: run.id },
      select: {
        id: true,
        taskId: true,
        trigger: true,
        userId: true,
        spaceId: true,
        status: true,
      },
    });
    if (!current || isTerminal(current.status as RunStatus)) return null;
    const [stopped] = await cancelRunsInTransaction(tx, [current], new Date());
    if (!stopped) return null;
    const event = await appendEventInTransaction(tx, {
      spaceId: run.spaceId,
      threadId: run.threadId,
      botId: run.botId,
      runId: run.id,
      type: "run.cancelled",
      payload: {},
    });
    // Remaining members' messages waited behind this run; give them their own.
    const continuationId = await createPendingSteeringRun(tx, run);
    return { seq: event.seq, continuationId };
  }, THREAD_LOCK_TRANSACTION_OPTIONS);
  if (!cancelled) return;
  await deps.events.notify(run.threadId, cancelled.seq);
  if (cancelled.continuationId) await wakeRun(deps.jobs, cancelled.continuationId);
}
