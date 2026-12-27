import type { GoalJobHandlers, JobPublisher } from "@rakazo/adapter-kit";
import { goalJobKey, RetryJobLaterError } from "@rakazo/adapter-kit";
import type { PrismaClient } from "@rakazo/db";
import {
  isDatabaseUnavailable,
  lockGoalForWork,
  Prisma,
  runAsSystem,
  THREAD_LOCK_TRANSACTION_OPTIONS,
  withTransactionRetry,
} from "@rakazo/db";
import { bestEffort } from "@rakazo/logging";
import { DatabaseError } from "pg";
import { readGroupDecision, settleUnsentGroupIn } from "../../goals/approved-attempt.js";
import type { ApprovedGroupGrant } from "../../goals/approved-group-grant.js";
import { createGoalBackups } from "../../goals/backup.js";
import { claimedToolBackup } from "../../goals/dispatch-permission.js";
import { createGoalRecovery } from "../../goals/recover.js";
import { createStartBatch } from "../../goals/start-batch.js";
import type { FollowUpWake } from "../../goals/timer.js";
import { createGoalTimers, FollowUpWakes } from "../../goals/timer.js";
import { recoverDispatchedTool, recoverUnsentTool } from "../../goals/tool-execution.js";
import type { GoalToolService } from "../../goals/tool-service.js";
import { routineTimerNonce } from "../../routines/routine-coalescing.js";
import type { GoalRunTrial } from "../lifecycle/run-attempt.js";
import { wakeRun } from "../wakeups/wake-run.js";

function continuationRejected(error: unknown): boolean {
  if (isDatabaseUnavailable(error, { fromDatabaseConnection: true })) return false;
  // The Graphile job has no scheduling callback or keepExisting follow-up write.
  // Only server rejections of the statement or validation before a write prove no dispatch.
  if (error instanceof DatabaseError) {
    return /^(22|23|42)[0-9A-Z]{3}$|^(40001|40P01)$/.test(error.code ?? "");
  }
  if (error instanceof Prisma.PrismaClientValidationError) return true;
  return (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    ["P2000", "P2002", "P2003", "P2004", "P2034"].includes(error.code)
  );
}

type GoalWake = {
  runId: string;
  generation: string;
  backupKey: string;
  backup?: { id: bigint; version: string };
  batchId?: string;
};

/** The identity of the run, its open batch, and its attempt backup. */
export interface GoalAttemptStart {
  readonly runId: string;
  readonly batchId: string;
  readonly generation: string;
  readonly backupKey: string;
}

export interface GoalRecoveryOptions {
  trial?: GoalRunTrial;
  tools?: GoalToolService;
  spaceId?: string;
  approvedGrant?: ApprovedGroupGrant;
  /** A refusal keeps the backup job for another attempt. */
  takeOver?: (expected: Readonly<GoalAttemptStart>) => Promise<boolean>;
}

// Both hosts opt into the same readers. Missing stages remain held for a capable process.
export function goalRecoveryHandlers(
  prisma: PrismaClient,
  jobs: JobPublisher,
  options?: GoalRecoveryOptions,
  startDelivery?: (workId: string, generation: string) => Promise<void>,
) {
  const trial = options?.trial;
  // A scoped approval host only finishes an existing Run. It never owns local timers.
  const grant = options?.approvedGrant;
  const producing = !grant && trial?.producersEnabled !== false;
  const stopped = () => new RetryJobLaterError(60_000, { held: true });
  async function requireTrialGoal(db: Prisma.TransactionClient, goalId: string) {
    if (!trial) return;
    const goal = await db.goal.findUnique({
      where: { id: goalId },
      select: { spaceId: true, policyRef: true },
    });
    if (goal && (goal.spaceId !== trial.spaceId || goal.policyRef !== "read")) {
      throw new RetryJobLaterError(60_000, { held: true });
    }
  }

  const timers = createGoalTimers(jobs);
  const batch = createStartBatch(jobs);
  const attempt = createGoalRecovery({ prisma, jobs });

  function requireRecoverySpace(spaceId: string) {
    if (options?.spaceId !== undefined && spaceId !== options.spaceId) {
      throw new RetryJobLaterError(60_000, { held: true });
    }
  }

  async function readWake(
    tx: Prisma.TransactionClient,
    runId: string,
    generation: string,
    backupKey: string,
  ): Promise<GoalWake> {
    // Graphile can reuse a job ID on replacement. The tuple version also changes
    // when a worker takes or rewrites the row.
    const [backup] = await tx.$queryRaw<{ id: bigint; version: string }[]>`
      SELECT id, xmin::text AS version FROM graphile_worker._private_jobs
      WHERE key = ${backupKey} AND locked_at IS NULL
    `;
    return { runId, generation, backupKey, backup };
  }

  async function advanceBackup({ runId, generation, backupKey, backup }: GoalWake) {
    if (!backup || backupKey !== goalJobKey({ stage: "attempt", workId: runId, generation }).key)
      return;
    await prisma.$transaction(async (tx) => {
      // Keep the lock through dueNowIn: that port upserts, so a read without a lock
      // could recreate a removed job or replace a newer cover under the same key.
      const [row] = await tx.$queryRaw<{ now: Date }[]>`
        SELECT (clock_timestamp() AT TIME ZONE 'UTC') AS now FROM graphile_worker._private_jobs
        WHERE key = ${backupKey} AND id = ${backup.id} AND xmin::text = ${backup.version}
          AND locked_at IS NULL
        FOR UPDATE
      `;
      if (row)
        await createGoalBackups(jobs, () => row.now).dueNowIn(tx, "attempt", runId, generation);
    });
  }

  // A lost wake must fail this recovery job so its caller can retry.
  async function start(wake: GoalWake) {
    await runAsSystem("wake a committed goal run", async () => {
      const outcome: { failure?: { error: unknown } } = {};
      await wakeRun(
        {
          async enqueue(job) {
            try {
              await jobs.enqueue(job);
            } catch (error) {
              outcome.failure = { error };
              throw error;
            }
          },
        },
        wake.runId,
      );
      // The caller owns a backup job and must retain it when the wake did not complete.
      if (outcome.failure) {
        const { error } = outcome.failure;
        if (continuationRejected(error)) {
          await bestEffort("advance the committed goal attempt backup", advanceBackup(wake));
        }
        throw error;
      }
    });
  }

  async function receive(work: (tx: Prisma.TransactionClient) => Promise<GoalWake | undefined>) {
    const wake = await withTransactionRetry(() =>
      runAsSystem("recover a scheduled goal event", () =>
        prisma.$transaction(work, THREAD_LOCK_TRANSACTION_OPTIONS),
      ),
    );
    if (!wake) return;
    if (options?.takeOver && wake.batchId) {
      const { batchId } = wake;
      if (!(await options.takeOver({ ...wake, batchId }))) await advanceBackup(wake);
      return;
    }
    await start(wake);
  }

  async function fireTimer(workId: string, generation: string, scheduledFor?: Date) {
    const [goalId, timerId] = workId.split("/");
    if (!goalId || !timerId) throw new RetryJobLaterError(60_000, { held: true });
    await receive(async (tx) => {
      await requireTrialGoal(tx, goalId);
      if (!producing) throw stopped();
      const ref = { goalId, timerId };
      const row = await tx.goalTimer.findUnique({
        where: { goalId_timerId: ref },
        select: {
          dueAt: true,
          version: true,
          state: true,
          source: { select: { goal: { select: { spaceId: true } } } },
        },
      });
      if (row?.state !== "armed" || String(row.version) !== generation) return;
      requireRecoverySpace(row.source.goal.spaceId);
      if (scheduledFor && row.dueAt.getTime() !== scheduledFor.getTime()) return;
      // fireIn takes the work and timer locks, rechecks the version and reads database time.
      if ((await timers.fireIn(tx, ref, generation, row.dueAt)) !== "accepted") return;
      await requireTrialGoal(tx, goalId);
      const goal = await tx.goal.findUniqueOrThrow({
        where: { id: goalId },
        select: { generation: true, nextSeq: true },
      });
      const { eventKey } = await tx.goalInbox.findUniqueOrThrow({
        where: { goalId_seq: { goalId, seq: goal.nextSeq - 1n } },
        select: { eventKey: true },
      });
      const active = String(goal.generation);
      const opened = await batch.startBatchIn(tx, {
        goalId,
        generation: active,
        stage: "attempt",
        eventKey,
      });
      if (!("runId" in opened)) return;
      // The run now owns continuation; replace the page cover in this same commit.
      await jobs.cancelIn(
        tx,
        goalJobKey({ stage: "attempt", workId: goalId, generation: active }).key,
      );
      return readWake(tx, opened.runId, active, opened.backupKey);
    });
  }

  // A committed change refreshes the head. The wake takes the same guarded path as a backup.
  // Advance past even a stale, overdue head so that it cannot spin and hide the next alarm.
  let revision = 0;
  let disposed = false;
  let offset = 0;
  const wakes = new FollowUpWakes({
    now: () => new Date(Date.now() + offset),
    setTimer: (fire, delay) => setTimeout(fire, delay).unref(),
    async due(ref, version, scheduledFor) {
      const ticket = revision;
      try {
        await fireTimer(`${ref.goalId}/${ref.timerId}`, version, scheduledFor);
      } finally {
        if (ticket === revision) await refresh({ ...ref, version, scheduledFor });
      }
    },
  });

  async function refresh(after?: FollowUpWake) {
    if (disposed || !producing) return;
    const ticket = ++revision;
    const [row] = await runAsSystem(
      "read the nearest follow-up after commit",
      () =>
        prisma.$queryRaw<Array<FollowUpWake & { dbNow: Date }>>`
        SELECT t."goalId", t."timerId", t."version"::text AS version, (t."dueAt" AT TIME ZONE 'UTC') AS "scheduledFor",
          (clock_timestamp() AT TIME ZONE 'UTC') AS "dbNow"
        FROM "goal_timers" t
        JOIN "goals" g ON g."id" = t."goalId"
        JOIN "goal_sources" s ON s."goalId" = t."goalId" AND s."sourceId" = t."timerId"
        WHERE t."state" = 'armed' AND s."enabled" AND s."routineId" IS NULL
          AND t."snapshotVersion" = t.version AND t."grantEpoch" = g."grantEpoch"
          AND t."sourceEpoch" = s.epoch AND t."bindingRef" = s."bindingRef"
          AND (${trial?.spaceId ?? null}::text IS NULL OR
            (g."spaceId" = ${trial?.spaceId ?? null} AND g."policyRef" = 'read'))
          AND (${options?.spaceId ?? null}::text IS NULL OR g."spaceId" = ${options?.spaceId ?? null})
          AND g."phase" NOT IN ('paused','stopped')
          AND (g."endsAt" IS NULL OR g."endsAt" > (GREATEST(clock_timestamp(), t."dueAt") AT TIME ZONE 'UTC'))
          AND (${after?.goalId ?? null}::text IS NULL OR
            (t."dueAt", t."goalId", t."timerId") >
            (${after?.scheduledFor.toISOString() ?? null}::timestamptz, ${after?.goalId ?? null}::text, ${after?.timerId ?? null}::text))
        ORDER BY t."dueAt", t."goalId", t."timerId" LIMIT 1`,
    );
    if (disposed || ticket !== revision) return;
    wakes.dispose();
    if (!row) return;
    offset = row.dbNow.getTime() - Date.now();
    wakes.register(row);
  }
  const goalJobHandlers: GoalJobHandlers = {
    ...(startDelivery &&
      !trial && { delivery: ({ workId, generation }) => startDelivery(workId, generation) }),
    timer: ({ workId, generation }) => fireTimer(workId, generation),
    async attempt(job) {
      const { stage, workId, generation } = job;
      if (grant) {
        const goalId = await runAsSystem("scope the approved goal recovery", async () => {
          if (workId.startsWith("claim/") || workId.startsWith("tool/")) {
            const effectId = workId.slice(workId.indexOf("/") + 1);
            return (
              await prisma.goalAction.findUnique({ where: { effectId }, select: { goalId: true } })
            )?.goalId;
          }
          return (
            await prisma.goalBatch.findUnique({
              where: { runId: workId },
              select: { goalId: true },
            })
          )?.goalId;
        });
        // Page checkpoints share the attempt stage but use a goal ID, not a Run ID.
        // An unrecognized key must remain available to its producer.
        if (goalId !== grant.goalId) throw stopped();
      }
      if (workId.startsWith("tool/")) {
        const tools = options?.tools;
        const spaceId = tools && (options?.spaceId ?? tools.spaceId);
        const reconcile = (proof?: Parameters<typeof recoverDispatchedTool>[4]) =>
          runAsSystem("reconcile overdue goal tool dispatch", () =>
            prisma.$transaction((tx) => recoverDispatchedTool(tx, job, spaceId, tools, proof)),
          );
        const pending = await reconcile();
        if (!pending) return;
        if (pending === "review" || !tools?.lookup) throw stopped();
        let receipt: Awaited<ReturnType<typeof tools.lookup>>;
        try {
          receipt = await tools.lookup(pending.action);
        } catch {
          throw stopped();
        }
        if (!receipt || (await reconcile({ ...pending, receipt }))) throw stopped();
        return;
      }
      if (workId.startsWith("claim/")) {
        const tools = options?.tools;
        const effectId = workId.slice(workId.indexOf("/") + 1);
        const action = await runAsSystem("check the active tool attempt's Space", () =>
          prisma.goalAction.findUnique({
            where: {
              effectId,
              attempt: BigInt(generation),
              state: "sending",
              effect: { status: "executing" },
            },
            select: {
              batch: { select: { state: true, runId: true, goal: { select: { spaceId: true } } } },
            },
          }),
        );
        if (!action) return;
        requireRecoverySpace(action.batch.goal.spaceId);
        if (tools?.spaceId !== action.batch.goal.spaceId) {
          throw new RetryJobLaterError(60_000, { held: true });
        }
        // Only the worker holding this Run may mark and send its approved post.
        // Keep the cover while that worker reads the file or awaits takeover.
        if (grant) {
          const { state, runId } = action.batch;
          if (state !== "aborted" || !runId) throw stopped();
          // A stopped goal will never give the old Run another lease. Retire its
          // unmarked claim without reopening the batch or attempting a send.
          await runAsSystem("retire an unsent claim for a cancelled goal Run", () =>
            prisma.$transaction(async (tx) => {
              const decision = await readGroupDecision(tx, runId, grant, "aborted");
              if (
                !decision ||
                decision.effectId !== effectId ||
                decision.attempt !== BigInt(generation) ||
                decision.state !== "sending" ||
                !decision.unsentReason ||
                !(await settleUnsentGroupIn(tx, decision, grant, { runId, cancelled: true }))
              )
                throw stopped();
              await jobs.cancelIn(tx, claimedToolBackup(effectId, decision.attempt).key);
            }),
          );
          return;
        }
        await recoverUnsentTool(
          job,
          {
            jobs,
            transaction: (work) => prisma.$transaction(work),
            send: (request, signal) => tools.send(request, signal),
          },
          async (tx, permit, request) => {
            const goal = await tx.goal.findFirst({
              where: { id: permit.goalId, spaceId: tools.spaceId },
              select: { id: true },
            });
            return !!goal && tools.authorizeRecovered(tx, permit, request);
          },
        );
        return;
      }
      if (trial)
        await runAsSystem("check the goal recovery trial scope", async () => {
          const batch = await prisma.goalBatch.findUnique({
            where: { runId: workId },
            select: { goalId: true },
          });
          await requireTrialGoal(prisma, batch?.goalId ?? workId);
        });
      if (options?.spaceId !== undefined) {
        const batch = await runAsSystem("check goal recovery space", () =>
          prisma.goalBatch.findUnique({
            where: { runId: workId },
            select: { goal: { select: { spaceId: true } } },
          }),
        );
        if (batch) requireRecoverySpace(batch.goal.spaceId);
      }
      const recover = async () => {
        const [time] = await runAsSystem(
          "read the goal attempt clock",
          () =>
            prisma.$queryRaw<
              Array<{ now: Date }>
            >`SELECT (clock_timestamp() AT TIME ZONE 'UTC') AS now`,
        );
        return attempt.recover(stage, workId, generation, time!.now);
      };
      if ((await recover()) !== "claim") return;
      const expected = await runAsSystem("read the goal attempt identity", () =>
        prisma.$transaction(async (tx) => {
          const openBatch = await tx.goalBatch.findUnique({
            where: {
              runId: workId,
              state: "open",
              generation: BigInt(generation),
              goal: { generation: BigInt(generation) },
            },
            select: { batchId: true },
          });
          if (!openBatch) return;
          const { key } = goalJobKey({ stage, workId, generation });
          return { ...(await readWake(tx, workId, generation, key)), batchId: openBatch.batchId };
        }),
      );
      if (!expected) return;
      if (options?.takeOver) {
        if (await options.takeOver(expected)) return;
        // A concurrent wake can win the claim. Recheck under the same locks so its
        // active lease gets a fresh backup, while still-claimable work stays held.
        if ((await recover()) === "claim") throw stopped();
        return;
      }
      // A relay can enqueue a wake without a capable host taking the lease.
      await start(expected);
      throw stopped();
    },
  };
  // The routine may already have advanced by the time the consumer retries a lost response.
  // Use its original scheduled instant and current binding, never the next occurrence.
  async function recoverGoalRoutine(routineId: string, scheduledFor: string) {
    const when = new Date(scheduledFor);
    if (!Number.isFinite(when.getTime())) return;
    const eventKey = routineTimerNonce(routineId, when.toISOString());
    await receive(async (tx) => {
      const source = await tx.goalSource.findUnique({
        where: { routineId },
        select: { goalId: true, enabled: true, goal: { select: { spaceId: true } } },
      });
      if (!source?.enabled) return;
      requireRecoverySpace(source.goal.spaceId);
      const { goalId } = source;
      await requireTrialGoal(tx, goalId);
      if (!producing) throw stopped();
      if (!(await lockGoalForWork(tx, goalId))) return;
      const [goal] = await tx.$queryRaw<Array<{ generation: bigint }>>`
        SELECT "generation" FROM "goals" WHERE "id"=${goalId} FOR UPDATE`;
      if (!goal) return;
      if (
        await tx.goalBatch.findFirst({
          where: { goalId, state: "open" },
          select: { batchId: true },
        })
      )
        return;
      const occurrence = await tx.$queryRaw<Array<{ seq: bigint }>>`
        SELECT i."seq" FROM "goal_sources" s
        JOIN "goals" g ON g."id"=s."goalId"
        JOIN "routines" r ON r."id"=s."routineId" AND r."spaceId"=g."spaceId"
          AND r."userId"=g."ownerId" AND r."botId"=g."botId"
          AND (r."memberUserId" IS NULL OR r."memberUserId"=g."ownerId")
        JOIN "goal_inbox" i
          ON i."goalId"=s."goalId" AND i."sourceId"=s."sourceId" AND i."epoch"=s."epoch"
        WHERE s."goalId"=${goalId} AND s."routineId"=${routineId} AND s."enabled"
          AND i."generation"=${goal.generation} AND i."kind"='scheduled'
          AND i."eventKey"=${eventKey} AND i."state"='ready' FOR SHARE OF s`;
      if (!occurrence.length) return;
      const opened = await batch.startBatchIn(tx, {
        goalId,
        generation: String(goal.generation),
        stage: "attempt",
        eventKey,
      });
      if ("runId" in opened) {
        const wake = await readWake(tx, opened.runId, String(goal.generation), opened.backupKey);
        // Only the quote consumer needs this host's held-attempt authorization.
        // An ordinary first wake still belongs to run.continue.
        if (!options?.takeOver || !trial?.quoteKeys) return wake;
        const [sealed] = await tx.$queryRaw<{ batchId: string }[]>`
          SELECT b."batchId" FROM goal_batches b
          JOIN goal_inbox i ON i."goalId"=b."goalId" AND i."batchId"=b."batchId"
          JOIN goal_inbox_quote_snapshots q ON q."goalId"=i."goalId" AND q.seq=i.seq
          WHERE b."runId"=${opened.runId} AND b."goalId"=${goalId}
            AND i."eventKey"=${eventKey} AND i.state='attached'
        `;
        return sealed ? { ...wake, batchId: sealed.batchId } : wake;
      }
    });
  }
  return {
    handlers: { goalJobHandlers, recoverGoalRoutine },
    registerGoalWake(wake: FollowUpWake) {
      if (!disposed && producing) wakes.register(wake);
    },
    refreshNearestWake: () => refresh(),
    disposeGoalWakes() {
      disposed = true;
      revision++;
      wakes.dispose();
    },
  };
}
