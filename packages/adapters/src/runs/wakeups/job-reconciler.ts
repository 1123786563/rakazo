import { AsyncResource } from "node:async_hooks";
import { setImmediate } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import type { GoalJobStage, JobPublisher, NotificationProvider } from "@rakazo/adapter-kit";
import { goalJobKey, runContinueJob } from "@rakazo/adapter-kit";
import {
  BACKGROUND_HELPER_TRIGGER,
  mapConcurrent,
  settleWithTimeout,
  stuckWorkStatusMessages,
} from "@rakazo/core";
import type { DatabaseOutage, Pool, PrismaClient, ThreadEvents } from "@rakazo/db";
import {
  databaseOutage,
  IsolationError,
  lockGoalForWork,
  reconcileComputerRuns,
  runAsSystem,
  runAsSystemInTransaction,
  storedMessageBlocks,
  withTransactionRetry,
} from "@rakazo/db";
import { createRecoveryGapReader } from "@rakazo/db/goal-recovery-gaps";
import { getLogContext, getLogger, runWithLogContext, unwrapJobPayload } from "@rakazo/logging";
import type { PoolClient } from "pg";
import { reconcileCallRequests } from "../../calls/call-request.js";
import { scheduleComputerControlExpiry } from "../../computers/screens/computer-control.js";
import { createGoalBackups } from "../../goals/backup.js";
import { observeGoalRuntime } from "../../goals/metrics.js";
import { returnBotMessageOutcome } from "../../messaging/bot-messages.js";
import { returnHelperOutcome } from "../../tasks/background-helpers.js";
import { messageBlocksText } from "../assembly/run-replies.prompt.js";
import { findRunRecoveryBlockers } from "../lifecycle/run-recovery.js";
import { reconcileStuckWork } from "../lifecycle/stuck-work.js";
import { isUserProgressClientNonce } from "../lifecycle/user-progress.js";
import { isLoopGuardStopText } from "../turn/tool-loop.js";
import { enqueueCurrentRoutineWake } from "./routine-wakeup.js";
import { RunJobPublisher } from "./run-wakeup.js";
import { GraphileJobPublisher } from "./wakeup.js";

const DEFAULT_INTERVAL_MS = 30_000;
/** The longest a pass waits while the database is unavailable. */
const MAX_OUTAGE_BACKOFF_MS = 2 * 60_000;
const DEFAULT_BATCH_SIZE = 100;
const ROUTINE_LOOKAHEAD_MS = 60_000;
const CONTROL_LOOKAHEAD_MS = 60_000;
/**
 * A queued run's job lock older than a run lease is abandoned. A live worker
 * finishing a failed attempt holds it for seconds before Graphile unlocks it.
 */
const ABANDONED_QUEUED_LOCK_MS = 5 * 60_000;
// Two keys give Rakazo's lock a namespace without relying on a hash that might collide
// with an application using the one-key advisory-lock API.
const RECONCILIATION_LOCK_NAMESPACE = 1_380_019_075;
const RECONCILIATION_LOCK_ID = 1;

type CoverRepairResult = "repaired" | "skipped";
type Cursor = { at: Date; id: string };
type ControlCursor = { at: Date | null; id: string };

type GoalHealthObservations = {
  missing: number;
  unknown: number;
  healthy: number;
  waitingInput: number;
  rejected?: number;
};

function goalHealthScope() {
  return Reflect.ownKeys(getLogContext()).length === 0
    ? runWithLogContext({}, () => new AsyncResource("goal.health"))
    : undefined;
}

let goalHealthOutlet = goalHealthScope();

export function reportGoalHealth(windowSeconds: number, observations: GoalHealthObservations) {
  if (!Number.isSafeInteger(windowSeconds) || windowSeconds <= 0) return;
  const counts = {
    missing: observations.missing,
    unknown: observations.unknown,
    healthy: observations.healthy,
    waitingInput: observations.waitingInput,
    rejected: observations.rejected ?? 0,
  };
  const values = Object.values(counts);
  if (values.some((value) => !Number.isSafeInteger(value) || value < 0)) return;
  const total = values.reduce((sum, count) => sum + count, 0);
  if (!Number.isSafeInteger(total)) return;
  const report =
    total === 0
      ? { status: "no-samples" as const, windowSeconds, total }
      : { status: "sampled" as const, windowSeconds, total, ...counts };
  try {
    goalHealthOutlet ??= goalHealthScope();
    goalHealthOutlet?.runInAsyncScope(() =>
      runWithLogContext({}, () => getLogger().info("goal.health", report)),
    );
  } catch {
    // Observability does not hold up recovery, even if a custom logger throws.
  }
  return report;
}

export interface ReconciliationLeadership {
  tryAcquire(): Promise<boolean>;
  release(): Promise<void>;
}

/** One gap the orphan-record report names: the goal, the stage whose cover is missing, its generation. */
export interface MissingCoverCandidate {
  readonly goal: string;
  readonly stage: GoalJobStage;
  readonly generation: string;
  readonly batchId: string;
  readonly runId: string;
}

/**
 * Holds a session advisory lock for the lifetime of the elected reconciler. Followers
 * retry on every reconciliation interval, so a disconnected or stopped leader is
 * replaced without coordinating through application state.
 */
export function createPostgresReconciliationLeadership(
  pool: Pick<Pool, "connect">,
  options: { lockId?: number } = {},
): ReconciliationLeadership {
  const lockId = options.lockId ?? RECONCILIATION_LOCK_ID;
  let leaderClient: PoolClient | undefined;
  let leaderErrorListener: (() => void) | undefined;

  const loseClient = (client: PoolClient) => {
    if (leaderClient !== client) return;
    leaderClient = undefined;
    leaderErrorListener = undefined;
    client.release(true);
  };

  return {
    async tryAcquire() {
      if (leaderClient) return true;

      const candidate = await pool.connect();
      try {
        const result = await candidate.query<{ acquired: boolean }>(
          "SELECT pg_try_advisory_lock($1::integer, $2::integer) AS acquired",
          [RECONCILIATION_LOCK_NAMESPACE, lockId],
        );
        if (!result.rows[0]?.acquired) {
          candidate.release();
          return false;
        }

        leaderClient = candidate;
        leaderErrorListener = () => loseClient(candidate);
        candidate.once("error", leaderErrorListener);
        return true;
      } catch (error) {
        candidate.release(true);
        throw error;
      }
    },

    async release() {
      const client = leaderClient;
      if (!client) return;
      leaderClient = undefined;
      if (leaderErrorListener) client.removeListener("error", leaderErrorListener);
      leaderErrorListener = undefined;

      let destroy = false;
      try {
        const result = await client.query<{ released: boolean }>(
          "SELECT pg_advisory_unlock($1::integer, $2::integer) AS released",
          [RECONCILIATION_LOCK_NAMESPACE, lockId],
        );
        destroy = result.rows[0]?.released !== true;
      } catch {
        // Never return a connection with an uncertain session lock to the pool.
        destroy = true;
      } finally {
        client.release(destroy);
      }
    },
  };
}

export function createJobReconciler(
  deps: {
    prisma: PrismaClient;
    jobs: JobPublisher;
    events?: ThreadEvents;
    notifications?: NotificationProvider;
    leadership?: ReconciliationLeadership;
    reconcileComputerUpdates?: () => Promise<void>;
    reconcileCloudAgents?: () => Promise<void>;
    reconcilePurchases?: () => Promise<void>;
    reconcileMediaVideos?: () => Promise<void>;
    reconcileModelCredits?: () => Promise<void>;
    reconcileRoutineRetryNotices?: () => Promise<void>;
    reconcileEndedRoutines?: () => Promise<void>;
    reconcileStrategicInitiatives?: () => Promise<void>;
    reconcileSecurityEventRetention?: () => Promise<void>;
    reconcileAuditLog?: () => Promise<void>;
    reconcileChatHistoryRetention?: () => Promise<void>;
    reconcileNativeCalendarRetention?: () => Promise<void>;
    reconcileRoutineItemRetention?: () => Promise<void>;
    reconcileHomeCache?: () => Promise<void>;
    reconcileHomeStorage?: () => Promise<void>;
    reconcileIdleComputers?: () => Promise<void>;
    reconcilePhoneCallWakes?: () => Promise<void>;
    reconcileDeadJobs?: () => Promise<void>;
    /** Gives chat messages whose backup job was lost a new one. */
    reconcileChatDelivery?: () => Promise<void>;
    /** The process's database outage streak; defaults to the shared one. */
    outage?: DatabaseOutage;
  },
  options: { intervalMs?: number; batchSize?: number; maxPagesPerPass?: number } = {},
) {
  const intervalMs = options.intervalMs ?? DEFAULT_INTERVAL_MS;
  const batchSize = options.batchSize ?? DEFAULT_BATCH_SIZE;
  const maxPagesPerPass = options.maxPagesPerPass ?? 10;
  if (!Number.isSafeInteger(batchSize) || batchSize < 1) throw new Error("Invalid batch size");
  if (!Number.isSafeInteger(maxPagesPerPass) || maxPagesPerPass < 1) {
    throw new Error("Invalid page budget");
  }
  const outage = deps.outage ?? databaseOutage;
  let outageFailures = 0;
  /** One log per outage for the whole process, instead of one per failing step and tick. */
  const report = (message: string, error: unknown) => {
    if (outage.failed(error, "job reconciliation")) outageFailures += 1;
    else getLogger().error(message, error);
  };
  const repairMissingCover = async (
    candidate: MissingCoverCandidate,
  ): Promise<CoverRepairResult> => {
    const { goal: goalId, stage, generation, batchId, runId } = candidate;
    if (!goalId.trim() || !batchId.trim())
      throw new TypeError("A missing cover names its goal and batch");
    const { key, payload } = goalJobKey({ stage, workId: runId, generation });
    if (stage !== "attempt") return "skipped";
    return withTransactionRetry(() =>
      deps.prisma.$transaction((tx) =>
        runAsSystemInTransaction<CoverRepairResult>(tx, "repair a missing goal cover", async () => {
          const chatId = await lockGoalForWork(tx, goalId).catch((error: unknown) => {
            if (error instanceof IsolationError) return null;
            throw error;
          });
          if (!chatId) return "skipped";
          // Serialize repairs with each other and the normal writer of this attempt.
          const [goal] = await tx.$queryRaw<
            Array<{
              phase: string;
              generation: bigint;
              endsAt: Date | null;
              spaceId: string;
              ownerId: string;
              botId: string;
              threadId: string;
            }>
          >`
            SELECT "phase", "generation", "endsAt", "spaceId", "ownerId", "botId", "threadId"
            FROM "goals" WHERE "id" = ${goalId} FOR UPDATE
          `;
          if (
            !goal ||
            goal.generation !== BigInt(generation) ||
            (goal.phase !== "ready" && goal.phase !== "running") ||
            goal.threadId !== chatId
          ) {
            return "skipped";
          }
          const [batch] = await tx.$queryRaw<Array<{ runId: string }>>`
            SELECT "runId" FROM "goal_batches"
            WHERE "goalId" = ${goalId} AND "batchId" = ${batchId}
              AND "generation" = ${goal.generation} AND "state" = 'open'
            FOR SHARE
          `;
          if (batch?.runId !== runId) return "skipped";
          const [run] = await tx.$queryRaw<
            Array<{
              status: string;
              createdAt: Date;
              wakeAt: Date | null;
              leaseOwner: string | null;
              leaseFence: number;
              leaseExpiresAt: Date | null;
            }>
          >`
            SELECT "status", "createdAt", "wakeAt", "leaseOwner", "leaseFence", "leaseExpiresAt"
            FROM "runs" WHERE "id" = ${runId} AND "trigger" = 'goal'
              AND "spaceId" = ${goal.spaceId} AND "threadId" = ${chatId}
              AND "userId" = ${goal.ownerId} AND "botId" = ${goal.botId}
            FOR SHARE
          `;
          if (!run) return "skipped";
          const [{ now }] = await tx.$queryRaw<[{ now: Date }]>`
            SELECT clock_timestamp() AT TIME ZONE 'UTC' AS "now"
          `;
          if (run.createdAt > now || (goal.endsAt && goal.endsAt <= now)) return "skipped";
          const leaseUntil =
            /[^ ]/.test(run.leaseOwner ?? "") && run.leaseFence > 0 ? run.leaseExpiresAt : null;
          const due =
            run.status === "queued"
              ? (run.wakeAt ?? run.createdAt) <= now
              : (run.status === "leased" || run.status === "running") &&
                (leaseUntil ?? run.createdAt) <= now;
          if (!due) return "skipped";
          const [job] = await tx.$queryRaw<
            Array<{
              payload: unknown;
              locked: boolean;
              lockFresh: boolean | null;
              exhausted: boolean;
            }>
          >`
            SELECT j.payload, j.locked_at IS NOT NULL AS locked,
              j.locked_at > (${now}::timestamp AT TIME ZONE 'UTC') - interval '5 minutes' AS "lockFresh",
              j.attempts >= j.max_attempts AS exhausted
            FROM graphile_worker._private_jobs j
            JOIN graphile_worker._private_tasks t ON t.id = j.task_id
            WHERE j.key = ${key} AND t.identifier = 'goal.recover'
              AND j.job_queue_id IS NULL AND isfinite(j.run_at)
            FOR UPDATE OF j
          `;
          if (
            job &&
            isDeepStrictEqual(unwrapJobPayload(job.payload).payload, payload) &&
            (job.locked ? run.status === "queued" && job.lockFresh : !job.exhausted)
          ) {
            return "skipped";
          }
          await createGoalBackups(deps.jobs, () => now).dueNowIn(tx, stage, runId, generation);
          return "repaired";
        }),
      ),
    );
  };

  const findRecoveryGaps = createRecoveryGapReader(deps.prisma);
  const reconcileMissingCovers = async () => {
    const windowSeconds = Math.min(86_400, Math.max(1, Math.ceil(intervalMs / 1000)));
    const limit = Math.min(batchSize, 100);
    const { refs, health } = await runAsSystem("find missing goal covers", () =>
      findRecoveryGaps(undefined, limit, windowSeconds).catch(() =>
        findRecoveryGaps(undefined, limit),
      ),
    );
    if (health) reportGoalHealth(windowSeconds, health);
    for (const candidate of refs) {
      observeGoalRuntime("cover", 1, "missing");
      await repairMissingCover(candidate).catch((error: unknown) => {
        report("missing cover repair", error);
      });
    }
  };
  let stopping = false;
  let timer: ReturnType<typeof setInterval> | undefined;
  let reconciling: Promise<void> | undefined;
  let lastCompletedAt = Date.now();
  let stuckCursor: Cursor | undefined;
  let runCursor: Cursor | undefined;
  let routineCursor: Cursor | undefined;
  let controlCursor: ControlCursor | undefined;
  let controlScanDeadline: Date | undefined;
  // Housekeeping that waits on storage or another service runs beside the scans, never before
  // them, so a hung call cannot hold back recovery. Each skips a tick while its last pass runs.
  const housekeeping = [
    deps.reconcileCloudAgents,
    deps.reconcilePurchases,
    deps.reconcileMediaVideos,
    deps.reconcileModelCredits,
    deps.reconcileComputerUpdates,
    deps.reconcileRoutineRetryNotices,
    deps.reconcileEndedRoutines,
    deps.reconcileStrategicInitiatives,
    deps.reconcileSecurityEventRetention,
    deps.reconcileAuditLog,
    deps.reconcileChatHistoryRetention,
    deps.reconcileNativeCalendarRetention,
    deps.reconcileRoutineItemRetention,
    deps.reconcileHomeStorage,
    deps.reconcileIdleComputers,
    deps.reconcilePhoneCallWakes,
    deps.reconcileDeadJobs,
    deps.reconcileChatDelivery,
    deps.jobs instanceof GraphileJobPublisher || deps.jobs instanceof RunJobPublisher
      ? reconcileMissingCovers
      : undefined,
  ].filter((reconcile) => reconcile !== undefined);
  const housekeepingRunning = new Map<() => Promise<void>, Promise<void>>();
  const startHousekeeping = (reconcile: () => Promise<void>) => {
    if (housekeepingRunning.has(reconcile)) return;
    const pass = (async () => reconcile())()
      .catch((error) => report("auxiliary reconciliation", error))
      .finally(() => housekeepingRunning.delete(reconcile));
    housekeepingRunning.set(reconcile, pass);
  };

  const reconcileOnce = async () => {
    if (reconciling) return reconciling;
    if (stopping) return;
    const failuresBefore = outageFailures;
    reconciling = (async () => {
      // Only this replica can reach its local downloads and staging directories.
      if (deps.reconcileHomeCache) startHousekeeping(deps.reconcileHomeCache);
      if (deps.leadership && !(await deps.leadership.tryAcquire())) return;

      for (const reconcile of housekeeping) startHousekeeping(reconcile);
      const auxiliary = await Promise.allSettled([
        reconcileCallRequests(deps),
        reconcileComputerRuns(deps.prisma),
      ]);
      for (const result of auxiliary) {
        if (result.status === "rejected") report("auxiliary reconciliation", result.reason);
      }

      const now = new Date();
      try {
        stuckCursor = await reconcileStuckWork({
          prisma: deps.prisma,
          jobs: deps.jobs,
          events: deps.events,
          notifications: deps.notifications,
          now,
          batchSize,
          cursor: stuckCursor,
        });
      } catch (error) {
        report("stuck work reconciliation", error);
      }
      const runCursorFilter = runCursor
        ? {
            OR: [
              { updatedAt: { gt: runCursor.at } },
              { updatedAt: runCursor.at, id: { gt: runCursor.id } },
            ],
          }
        : undefined;
      const runs = await deps.prisma.run.findMany({
        where: {
          trigger: { not: "goal" },
          AND: [
            {
              OR: [
                { status: "queued" },
                {
                  status: { in: ["leased", "running"] },
                  leaseExpiresAt: { lte: now },
                },
              ],
            },
            ...(runCursorFilter ? [runCursorFilter] : []),
          ],
        },
        orderBy: [{ updatedAt: "asc" }, { id: "asc" }],
        take: batchSize,
        select: {
          id: true,
          status: true,
          updatedAt: true,
          botId: true,
          trigger: true,
          bot: { select: { computerId: true, conversationMode: true } },
          thread: { select: { memberUserId: true } },
        },
      });

      const events = deps.events;
      if (events) {
        const outcomes = await deps.prisma.run.findMany({
          where: {
            trigger: "bot_message",
            botOutcomeReturnedAt: null,
            OR: [
              { status: { in: ["completed", "failed"] } },
              { status: "cancelled", error: { in: [...stuckWorkStatusMessages()] } },
            ],
          },
          orderBy: [{ updatedAt: "asc" }, { id: "asc" }],
          take: batchSize,
          select: {
            id: true,
            spaceId: true,
            threadId: true,
            botId: true,
            userId: true,
            sourceMessageId: true,
            status: true,
            error: true,
            bot: { select: { name: true } },
          },
        });
        await Promise.all(
          outcomes.map(async (run) => {
            const stuckCancel = run.status === "cancelled";
            const transcript =
              run.status === "failed" || stuckCancel
                ? { text: "", progressOnly: false }
                : await botRunOutcomeText(deps.prisma, run.id);
            const text = stuckCancel
              ? (run.error ?? "")
              : run.status === "failed"
                ? `Could not complete the delegated request: ${run.error ?? "unknown error"}`
                : transcript.text ||
                  "The delegated bot completed its turn without a written summary.";
            // Loop-guard stops complete without an error; their persisted final text
            // is the only marker available when the executor's outcome delivery fails.
            const loopGuardStop = isLoopGuardStopText(transcript.text);
            // Same stable delivery key as the executor path (auto-outcome:<runId>), so a
            // concurrent or earlier return is replayed instead of double-posted. Progress-only
            // transcripts (all mid-turn user-progress messages) return as status.
            const intent =
              run.status === "failed" ||
              stuckCancel ||
              !transcript.text.trim() ||
              transcript.progressOnly
                ? "status"
                : ("result" as const);
            const returned = await returnBotMessageOutcome(
              { prisma: deps.prisma, jobs: deps.jobs, events },
              run,
              { id: run.botId, name: run.bot.name },
              text,
              intent,
              {
                forceUnread: run.status === "failed" || stuckCancel || loopGuardStop,
                ...(run.status === "failed" ? { failed: true } : {}),
              },
            ).catch((error) => {
              report("bot message outcome reconciliation", error);
              return false;
            });
            if (!returned) {
              await deps.prisma.run.updateMany({
                where: { id: run.id, botOutcomeReturnedAt: null },
                data: { updatedAt: new Date() },
              });
            }
          }),
        );
        // A background helper whose result did not go back yet: a crash after it ended, or a
        // stop. A stopped helper only settles its card; anything else answers in the chat.
        const helpers = await deps.prisma.run.findMany({
          where: {
            trigger: BACKGROUND_HELPER_TRIGGER,
            status: { in: ["completed", "failed", "cancelled"] },
            botOutcomeReturnedAt: null,
          },
          orderBy: [{ updatedAt: "asc" }, { id: "asc" }],
          take: batchSize,
          select: {
            id: true,
            spaceId: true,
            botId: true,
            userId: true,
            sourceMessageId: true,
            status: true,
            error: true,
          },
        });
        for (const run of helpers) {
          const expired =
            run.status === "cancelled" && stuckWorkStatusMessages().includes(run.error ?? "");
          await (async () => {
            const outcome =
              run.status === "completed"
                ? {
                    status: "completed" as const,
                    text: (await botRunOutcomeText(deps.prisma, run.id)).text,
                  }
                : run.status === "failed" || expired
                  ? { status: "failed" as const, text: run.error ?? "unknown error" }
                  : { status: "stopped" as const, text: "" };
            await returnHelperOutcome(
              { prisma: deps.prisma, jobs: deps.jobs, events },
              run,
              outcome,
            );
          })().catch(async (error) => {
            report("background helper outcome reconciliation", error);
            // Like a bot message outcome: retry later without holding the head of the queue.
            await deps.prisma.run.updateMany({
              where: { id: run.id, botOutcomeReturnedAt: null },
              data: { updatedAt: new Date() },
            });
          });
        }
      }

      // A queued run already has a job while it waits out failure backoff.
      // Default replace would zero that job's attempts and run it now. keepExisting
      // leaves the job while attempts remain, and still replaces one that is exhausted.
      // A locked job whose worker died is never unlocked, so it is replaced: any lock
      // for a run whose lease expired, and for a queued run only a lock older than
      // a lease, since a live worker finishing a failed attempt still holds it.
      const blockers = await findRunRecoveryBlockers(deps.prisma, runs, now);
      const abandonedQueuedLockAt = new Date(now.getTime() - ABANDONED_QUEUED_LOCK_MS);
      await publishAll([
        ...runs
          .filter((run) => !blockers.has(run.id))
          .map((run) =>
            deps.jobs.enqueue({
              ...runContinueJob(run.id),
              keepExisting: true,
              replaceLockedBefore: run.status === "queued" ? abandonedQueuedLockAt : now,
            }),
          ),
      ]);

      const lastRun = runs.at(-1);
      runCursor =
        runs.length === batchSize && lastRun
          ? { at: lastRun.updatedAt, id: lastRun.id }
          : undefined;

      // Scheduled work drains several pages per tick, yielding between pages.
      let routinesDone = false;
      let controlsDone = false;
      for (let page = 0; page < maxPagesPerPass; page += 1) {
        if (page > 0) await setImmediate();
        if (stopping) return;
        if (page > 0 && deps.leadership && !(await deps.leadership.tryAcquire())) return;
        controlScanDeadline ??= new Date(now.getTime() + CONTROL_LOOKAHEAD_MS);
        const routineCursorFilter = routineCursor
          ? {
              OR: [
                { nextRunAt: { gt: routineCursor.at } },
                { nextRunAt: routineCursor.at, id: { gt: routineCursor.id } },
              ],
            }
          : undefined;
        const controlCursorFilter = controlCursor
          ? controlCursor.at
            ? {
                OR: [
                  { controlLeaseExpiresAt: { gt: controlCursor.at } },
                  {
                    controlLeaseExpiresAt: controlCursor.at,
                    id: { gt: controlCursor.id },
                  },
                  { controlLeaseExpiresAt: null },
                ],
              }
            : { controlLeaseExpiresAt: null, id: { gt: controlCursor.id } }
          : undefined;
        // Annotated because the cursors carried across pages make inference circular.
        const [routines, controls]: [
          Array<{ id: string; nextRunAt: Date | null }>,
          Array<{
            id: string;
            controlBotId: string | null;
            controlLeaseId: string | null;
            controlLeaseExpiresAt: Date | null;
          }>,
        ] = await Promise.all([
          routinesDone
            ? []
            : deps.prisma.routine.findMany({
                where: {
                  AND: [
                    {
                      active: true,
                      nextRunAt: { lte: new Date(now.getTime() + ROUTINE_LOOKAHEAD_MS) },
                      // A paused Space's routines wait, due, until it resumes.
                      space: { pausedAt: null },
                    },
                    ...(routineCursorFilter ? [routineCursorFilter] : []),
                  ],
                },
                orderBy: [{ nextRunAt: "asc" }, { id: "asc" }],
                take: batchSize,
                select: { id: true, nextRunAt: true },
              }),
          controlsDone
            ? []
            : deps.prisma.computer.findMany({
                where: {
                  AND: [
                    { controlLeaseId: { not: null } },
                    {
                      OR: [
                        { controlLeaseExpiresAt: null },
                        { controlLeaseExpiresAt: { lte: controlScanDeadline } },
                      ],
                    },
                    ...(controlCursorFilter ? [controlCursorFilter] : []),
                  ],
                },
                orderBy: [{ controlLeaseExpiresAt: "asc" }, { id: "asc" }],
                take: batchSize,
                select: {
                  id: true,
                  controlBotId: true,
                  controlLeaseId: true,
                  controlLeaseExpiresAt: true,
                },
              }),
        ]);
        let repairFailure: { reason: unknown } | undefined;
        await publishAll([
          // Leave pool connections available for workers during a full page of repairs.
          mapConcurrent(routines, 4, async ({ id, nextRunAt }) => {
            if (!nextRunAt) return;
            await deps.prisma
              .$transaction((tx) =>
                enqueueCurrentRoutineWake(tx, deps.jobs, id, nextRunAt, {
                  replaceLockedBefore: abandonedQueuedLockAt,
                }),
              )
              .catch((reason: unknown) => {
                // Drain the page before releasing leadership or retrying any of its jobs.
                repairFailure ??= { reason };
              });
          }),
          ...controls.flatMap((computer) =>
            computer.controlLeaseId
              ? [
                  scheduleComputerControlExpiry(
                    deps.jobs,
                    computer.id,
                    computer.controlLeaseId,
                    computer.controlLeaseExpiresAt ?? now,
                  ),
                ]
              : [],
          ),
        ]);

        if (repairFailure) throw repairFailure.reason;
        const lastRoutine = routines.at(-1);
        routineCursor =
          routines.length === batchSize && lastRoutine?.nextRunAt
            ? { at: lastRoutine.nextRunAt, id: lastRoutine.id }
            : undefined;
        const lastControl = controls.at(-1);
        controlCursor =
          controls.length === batchSize && lastControl
            ? { at: lastControl.controlLeaseExpiresAt, id: lastControl.id }
            : undefined;
        if (!controlCursor) controlScanDeadline = undefined;
        routinesDone ||= !routineCursor;
        controlsDone ||= !controlCursor;
        if (routinesDone && controlsDone) break;
      }
    })()
      .then(() => {
        lastCompletedAt = Date.now();
        if (outageFailures === failuresBefore) outage.succeeded();
      })
      .finally(() => {
        reconciling = undefined;
      });
    return reconciling;
  };
  const reconcileSafely = () => {
    // While the database is unavailable each pass waits as long as the outage has lasted.
    if (!outage.ready(intervalMs, MAX_OUTAGE_BACKOFF_MS)) return;
    void reconcileOnce().catch((error) => report("background job reconciliation", error));
  };

  return {
    reconcileOnce,
    lastCompletedAt: () => lastCompletedAt,
    repairMissingCover,
    start() {
      if (timer) return;
      stopping = false;
      reconcileSafely();
      timer = setInterval(reconcileSafely, intervalMs);
      timer.unref?.();
    },
    async stop() {
      stopping = true;
      if (timer) clearInterval(timer);
      timer = undefined;
      await reconciling?.catch(() => undefined);
      // Read only after the pass settles: one waiting on leadership starts housekeeping late.
      // Local filesystem operations can outlive cancellation. Let the worker
      // drain its jobs even when a cache move is stuck. Shared work still owns leadership.
      await Promise.all(
        Array.from(housekeepingRunning, ([task, pass]) =>
          task === deps.reconcileHomeCache ? settleWithTimeout(pass, 5000) : pass,
        ),
      );
      await deps.leadership?.release();
    },
  };
}

/** Settles every publication before failing, so a retried page never overlaps one in flight. */
async function publishAll(publications: Array<Promise<unknown>>) {
  const failed = (await Promise.allSettled(publications)).find(
    (result) => result.status === "rejected",
  );
  if (failed) throw failed.reason;
}

/** A time unset or already past by the database clock: no live lease and no future wait. */

/** Prefer the full bot transcript for a run so interim progress is not mistaken for the sole result. */
async function botRunOutcomeText(
  prisma: {
    message: {
      findMany: (args: {
        where: { runId: string; role: "bot" };
        orderBy: { seq: "asc" };
        select: { id: true; blocks: true; clientNonce: true };
      }) => Promise<Array<{ id: string; blocks: unknown; clientNonce: string | null }>>;
    };
  },
  runId: string,
): Promise<{ text: string; progressOnly: boolean }> {
  const messages = await prisma.message.findMany({
    where: { runId, role: "bot" },
    orderBy: { seq: "asc" },
    select: { id: true, blocks: true, clientNonce: true },
  });
  const progressParts: string[] = [];
  const finalParts: string[] = [];
  for (const message of messages) {
    const text = messageBlocksText(storedMessageBlocks(message)).trim();
    if (!text) continue;
    if (isUserProgressClientNonce(message.clientNonce)) progressParts.push(text);
    else finalParts.push(text);
  }
  // Prefer the latest non-progress reply when present so earlier untagged mid-run
  // publishes (for example pre-takeover narration) do not contaminate the result.
  // Progress-only turns still join progress beats as status.
  if (finalParts.length > 0) {
    return { text: finalParts[finalParts.length - 1]!, progressOnly: false };
  }
  return { text: progressParts.join("\n\n"), progressOnly: progressParts.length > 0 };
}
