import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  goalJobKey,
  messagingReplyJobKey,
  RetryJobLaterError,
  routineJobKey,
  runJobKey,
} from "@rakazo/adapter-kit";
import { deferred } from "@rakazo/core/test-async";
import {
  asSystem,
  createDb,
  createThreadEvents,
  provisionMessagingIdentity,
  runAsSystem,
  runAsTenant,
} from "@rakazo/db";
import { prepareQuoteSnapshotKeys, storeQuoteSnapshotIn } from "@rakazo/db/goal-quote-snapshot";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createStartBatch } from "../../goals/start-batch.js";
import { createGoalTimers } from "../../goals/timer.js";
import { InMemoryRealtimeFanout } from "../../notifications/realtime.js";
import { LocalArtifactStore } from "../../storage/artifacts.js";
import { goalIdentityOf } from "../lifecycle/run-attempt.js";
import { RunJobPublisher, RunStarter } from "../wakeups/run-wakeup.js";
import { GraphileJobPublisher } from "../wakeups/wakeup.js";
import { createRunRuntime } from "./run-runtime.js";

const url = process.env.DATABASE_URL;
type RuntimeParams = Parameters<typeof createRunRuntime>;
type GoalTrial = NonNullable<RuntimeParams[2]["goalTrial"]>;

describe.runIf(process.env.VERIFY_DATABASE === "1" && url)(
  "goal trial runtime (PostgreSQL)",
  () => {
    let api: ReturnType<typeof createDb>;
    let worker: typeof api;
    let db: ReturnType<typeof createDb>["prisma"];
    let inspect: typeof db;
    let jobs: GraphileJobPublisher;
    let dataDir: string;
    const identities: Awaited<ReturnType<typeof provisionMessagingIdentity>>[] = [];
    const jobKeys = new Set<string>();
    const disposers: (() => Promise<void>)[] = [];
    const modelRun = vi.fn(() => {
      throw new Error("A read-only goal must not invoke a model");
    });

    beforeAll(async () => {
      dataDir = await mkdtemp(join(tmpdir(), "goal-runtime-"));
      api = createDb(url!);
      worker = createDb(url!);
      db = asSystem(api.prisma);
      inspect = asSystem(worker.prisma);
      jobs = new GraphileJobPublisher(api.pool);
    });

    afterEach(async () => {
      await Promise.all(disposers.splice(0).map((dispose) => dispose()));
      const spaceIds = identities.map(({ spaceId }) => spaceId);
      const runs = await inspect.run.findMany({ where: { spaceId: { in: spaceIds } } });
      for (const run of runs) {
        jobKeys.add(runJobKey(run.id));
        jobKeys.add(messagingReplyJobKey(run.id));
        jobKeys.add(goalJobKey({ stage: "attempt", workId: run.id, generation: "7" }).key);
      }
      for (const key of jobKeys) await jobs.cancel(key);
      jobKeys.clear();
      for (const { spaceId, userId, address } of identities.splice(0)) {
        await db.goal.deleteMany({ where: { spaceId } });
        await db.routine.deleteMany({ where: { spaceId } });
        await db.messagingIdentity.deleteMany({ where: { address } });
        await db.organization.deleteMany({ where: { id: spaceId } });
        await db.user.deleteMany({ where: { id: userId } });
      }
      modelRun.mockClear();
    });

    afterAll(async () => {
      await jobs?.close();
      for (const host of [api, worker]) {
        await host?.prisma.$disconnect();
        await host?.pool.end();
      }
      if (dataDir) await rm(dataDir, { recursive: true, force: true });
    });

    function host(
      database: typeof api,
      goalTrial?: GoalTrial,
      startRuns = true,
      watch?: { fetch: () => Promise<Response>; now: () => Date },
    ) {
      const realtime = new InMemoryRealtimeFanout();
      const starter = new RunStarter(realtime);
      const runtime = createRunRuntime(
        {
          dataDir,
          defaultProvider: "fake",
          defaultModel: "example",
          webOrigin: "http://localhost:5173",
          encryptionKey: "test-key",
        } as RuntimeParams[0],
        { stack: { connector: {} }, integrationSettings: {} } as unknown as RuntimeParams[1],
        {
          prisma: database.prisma,
          jobs: startRuns ? new RunJobPublisher(database.prisma, jobs, starter) : jobs,
          events: createThreadEvents(database.prisma, realtime),
          realtime,
          runtime: { run: modelRun },
          pageRevisionRuntime: {},
          artifacts: new LocalArtifactStore(dataDir),
          billingEnabled: true,
          ...(watch && {
            now: watch.now,
            http: {
              fetch: watch.fetch,
              resolveHostname: async () => [{ address: "203.0.113.10", family: 4 }],
            },
          }),
          goalTrial,
        } as unknown as RuntimeParams[2],
      );
      disposers.push(async () => {
        runtime.disposeGoalWakes();
        await starter.stop();
        await realtime.close();
      });
      starter.attach(runtime.jobHandlers);
      const recover = runtime.jobHandlers["goal.recover"];
      if (!recover) throw new Error("Missing goal.recover handler");
      return { recover, jobHandlers: runtime.jobHandlers, starter, runtime };
    }

    async function identity() {
      const address = `${randomUUID()}@example.test`;
      const owner = await runAsSystem("prepare goal runtime fixture", () =>
        provisionMessagingIdentity(api.prisma, { provider: "email", address }),
      );
      identities.push(owner);
      return owner;
    }

    async function timerFixture() {
      const { spaceId, userId, botId } = await identity();
      const { id: membershipId } = await db.spaceMember.findUniqueOrThrow({
        where: { spaceId_userId: { spaceId, userId } },
      });
      const { id: threadId } = await db.thread.create({
        data: { spaceId, userId, memberBotId: botId, memberUserId: userId },
      });
      const { id: bindingRef } = await db.connection.create({
        data: {
          spaceId,
          userId,
          connectorId: "mail",
          provider: "imap",
          displayName: "Inbox",
          status: "connected",
        },
      });
      const goalId = randomUUID();
      const sourceId = randomUUID();
      await db.goal.create({
        data: {
          id: goalId,
          spaceId,
          ownerId: userId,
          membershipId,
          botId,
          threadId,
          creationKey: goalId,
          creationHash: "fixture",
          instructionRef: "private",
          policyRef: "read",
          generation: 7n,
        },
      });
      await db.goalSource.create({ data: { goalId, sourceId, bindingRef, mode: "append" } });
      const due = new Date(Date.now() - 10_000);
      const timers = createGoalTimers(jobs, () => new Date(due.getTime() - 1_000));
      const { payload, key } = goalJobKey({
        stage: "timer",
        workId: `${goalId}/${sourceId}`,
        generation: "1",
      });
      jobKeys.add(key);
      await db.$transaction((tx) =>
        timers.armFollowUpIn(tx, { goalId, timerId: sourceId, zone: "UTC" }, "0", due),
      );
      return { spaceId, userId, threadId, goalId, sourceId, bindingRef, payload };
    }

    function trial(
      spaceId: string,
      read = vi.fn<GoalTrial["read"]>(async () => ({ quoteMicros: "12345" })),
    ) {
      return {
        spaceId,
        producer: 1,
        api: 1,
        worker: 1,
        allowedTools: ["read"],
        read,
      } satisfies GoalTrial;
    }

    async function routineGoalFixture() {
      const { spaceId, userId, botId, threadId: botThreadId } = await identity();
      const { id: membershipId } = await db.spaceMember.findUniqueOrThrow({
        where: { spaceId_userId: { spaceId, userId } },
      });
      const { id: chatId } = await db.thread.create({
        data: { spaceId, userId, memberBotId: botId, memberUserId: userId },
      });
      const { id: bindingRef } = await db.connection.create({
        data: {
          spaceId,
          userId,
          connectorId: "mail",
          provider: "imap",
          displayName: "Inbox",
          status: "connected",
        },
      });
      const goalId = randomUUID();
      const routineId = randomUUID();
      await db.goal.create({
        data: {
          id: goalId,
          spaceId,
          ownerId: userId,
          membershipId,
          botId,
          threadId: chatId,
          creationKey: goalId,
          creationHash: "fixture",
          instructionRef: "private",
          policyRef: "read",
          generation: 7n,
        },
      });
      const due = new Date(Date.now() - 10_000);
      await db.routine.create({
        data: {
          id: routineId,
          spaceId,
          userId,
          botId,
          threadId: botThreadId,
          name: "Report",
          prompt: "Check reports",
          crons: ["0 9 * * *"],
          timezone: "UTC",
          active: true,
          nextRunAt: due,
        },
      });
      await db.goalSource.create({
        data: { goalId, sourceId: routineId, bindingRef, mode: "append", routineId },
      });
      return {
        spaceId,
        goalId,
        routineId,
        threadId: chatId,
        payload: { routineId, scheduledFor: due.toISOString() },
      };
    }

    async function jobCount(key: string) {
      const result = await api.pool.query(
        "SELECT count(*)::int AS n FROM graphile_worker._private_jobs WHERE key = $1",
        [key],
      );
      return result.rows[0].n as number;
    }

    async function expectPrivate(goalId: string, threadId: string) {
      const [{ count }] = await inspect.$queryRaw<[{ count: number }]>`
      SELECT count(*)::int FROM goal_outbox WHERE "goalId" = ${goalId} AND channel = 'external'
    `;
      expect(count).toBe(0);
      expect(await inspect.messagingOutbound.count({ where: { threadId } })).toBe(0);
    }

    it("finishes one private read through competing API and worker timer dispatch", async () => {
      const { spaceId, userId, threadId, goalId, sourceId, bindingRef, payload } =
        await timerFixture();
      const options = trial(spaceId);
      const apiHost = host(api, options);
      const workerHost = host(worker, options);
      await Promise.all([apiHost.recover(payload), workerHost.recover(payload)]);
      await expect
        .poll(
          () =>
            inspect.run.findMany({
              where: { spaceId },
              select: { status: true },
            }),
          { timeout: 8_000 },
        )
        .toEqual([{ status: "completed" }]);
      await workerHost.recover(payload);

      const run = await inspect.run.findFirstOrThrow({
        where: { spaceId },
        include: { task: true, attempts: true },
      });
      expect(run).toMatchObject({
        trigger: "goal",
        status: "completed",
        task: { status: "completed" },
        attempts: [{ status: "completed" }],
      });
      expect(await inspect.run.count({ where: { spaceId } })).toBe(1);
      expect(await inspect.task.count({ where: { spaceId } })).toBe(1);
      expect(await inspect.goal.findUniqueOrThrow({ where: { id: goalId } })).toMatchObject({
        resultVersion: 1n,
      });
      const batches = await inspect.goalBatch.findMany({ where: { goalId } });
      expect(batches).toMatchObject([{ state: "closed", runId: run.id }]);
      expect(await inspect.goalInbox.findMany({ where: { goalId } })).toMatchObject([
        { state: "applied", sourceId, batchId: batches[0]!.batchId },
      ]);
      const checkpoints = await inspect.goalCheckpoint.findMany({ where: { goalId } });
      expect(checkpoints).toMatchObject([
        {
          batchId: batches[0]!.batchId,
          stepKey: expect.stringMatching(/\S/),
          progress: {
            artifactRef: expect.stringMatching(/\S/),
            digest: expect.stringMatching(/\S/),
          },
        },
      ]);
      expect(
        await runAsTenant({ spaceId: randomUUID(), userId }, () =>
          worker.prisma.goalCheckpoint.findMany({ where: { goalId } }),
        ),
      ).toEqual([]);
      expect(options.read).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          goalId,
          sourceId,
          bindingRef,
          stepKey: checkpoints[0]!.stepKey,
        }),
      );
      expect(String(options.read.mock.calls[0]?.[0].epoch)).toBe("1");
      expect(modelRun).not.toHaveBeenCalled();
      expect(await inspect.externalEffect.count({ where: { runId: run.id } })).toBe(0);
      await expectPrivate(goalId, threadId);
    }, 15_000);

    it.each(["default off", "older worker", "different space", "write tool"] as const)(
      "holds the timer without creating work with %s",
      async (mode) => {
        const { spaceId, goalId, sourceId, payload } = await timerFixture();
        const options = trial(spaceId);
        if (mode === "older worker") options.worker = 0;
        if (mode === "different space") options.spaceId = randomUUID();
        const config =
          mode === "write tool" ? { ...options, allowedTools: ["read", "write"] } : options;
        await expect(
          host(worker, mode === "default off" ? undefined : config).recover(payload),
        ).rejects.toBeInstanceOf(RetryJobLaterError);
        expect(await inspect.run.count({ where: { spaceId } })).toBe(0);
        expect(await inspect.task.count({ where: { spaceId } })).toBe(0);
        expect(await inspect.goalBatch.count({ where: { goalId } })).toBe(0);
        expect(await inspect.goalInbox.count({ where: { goalId } })).toBe(0);
        expect(
          await inspect.goalTimer.findUniqueOrThrow({
            where: { goalId_timerId: { goalId, timerId: sourceId } },
          }),
        ).toMatchObject({ state: "armed", version: 1n });
        expect(options.read).not.toHaveBeenCalled();
        expect(modelRun).not.toHaveBeenCalled();
      },
    );

    it("does not publish a result if the source connection is revoked during the read", async () => {
      const { spaceId, threadId, goalId, bindingRef, payload } = await timerFixture();
      const response = deferred<{ quoteMicros: string }>();
      const read = vi.fn<GoalTrial["read"]>(() => response.promise);
      const { recover, starter } = host(worker, trial(spaceId, read));
      try {
        await recover(payload);
        await expect.poll(() => read.mock.calls.length, { timeout: 5_000 }).toBe(1);
        await db.connection.update({ where: { id: bindingRef }, data: { status: "disconnected" } });
      } finally {
        response.resolve({ quoteMicros: "12345" });
        await starter.stop();
      }
      expect(await inspect.goal.findUniqueOrThrow({ where: { id: goalId } })).toMatchObject({
        resultVersion: 0n,
      });
      expect(await inspect.goalCheckpoint.count({ where: { goalId } })).toBe(0);
      expect(await inspect.goalInbox.count({ where: { goalId, state: "applied" } })).toBe(0);
      expect(modelRun).not.toHaveBeenCalled();
      await expectPrivate(goalId, threadId);
    }, 15_000);

    it("queues an ordinary routine occurrence with the goal trial disabled", async () => {
      const { spaceId, userId, botId, threadId } = await identity();
      const due = new Date(Date.now() - 1_000);
      const id = randomUUID();
      jobKeys.add(routineJobKey(id));
      await db.routine.create({
        data: {
          id,
          spaceId,
          userId,
          botId,
          threadId,
          name: "Report",
          prompt: "Check reports",
          crons: ["0 9 * * *"],
          timezone: "UTC",
          active: true,
          nextRunAt: due,
        },
      });
      const { jobHandlers } = host(api, undefined, false);
      const payload = { routineId: id, scheduledFor: due.toISOString() };
      await jobHandlers["routine.wakeup"](payload);
      await jobHandlers["routine.wakeup"](payload);
      const runs = await inspect.run.findMany({
        where: { routineId: id },
        include: { task: true },
      });
      expect(runs).toMatchObject([
        { trigger: "routine", status: "queued", task: { status: "queued" } },
      ]);
      const routine = await inspect.routine.findUniqueOrThrow({ where: { id } });
      expect(routine.nextRunAt?.getTime()).toBeGreaterThan(due.getTime());
    });

    it("holds late timer and routine callbacks without creating work once production stops", async () => {
      const { spaceId, goalId, sourceId, payload } = await timerFixture();
      const stopped = { ...trial(spaceId), producersEnabled: false };
      const timerHost = host(worker, stopped);
      await expect(timerHost.recover(payload)).rejects.toBeInstanceOf(RetryJobLaterError);
      expect(await inspect.run.count({ where: { spaceId } })).toBe(0);
      expect(await inspect.task.count({ where: { spaceId } })).toBe(0);
      expect(await inspect.goalBatch.count({ where: { goalId } })).toBe(0);
      expect(await inspect.goalInbox.count({ where: { goalId } })).toBe(0);
      expect(
        await inspect.goalTimer.findUniqueOrThrow({
          where: { goalId_timerId: { goalId, timerId: sourceId } },
        }),
      ).toMatchObject({ state: "armed", version: 1n });

      const routine = await routineGoalFixture();
      jobKeys.add(routineJobKey(routine.routineId));
      const routineHost = host(worker, stopped);
      await expect(
        routineHost.jobHandlers["routine.wakeup"](routine.payload),
      ).rejects.toBeInstanceOf(RetryJobLaterError);
      expect(await inspect.goalBatch.count({ where: { goalId: routine.goalId } })).toBe(0);
      expect(await inspect.run.count({ where: { spaceId: routine.spaceId } })).toBe(0);
      expect(await inspect.goalInbox.findMany({ where: { goalId: routine.goalId } })).toMatchObject(
        [{ state: "ready", kind: "scheduled" }],
      );
      expect(stopped.read).not.toHaveBeenCalled();
      expect(modelRun).not.toHaveBeenCalled();
    }, 15_000);

    it("resumes a changed watch after the producer stops without reading or applying it twice", async () => {
      const { spaceId, goalId, routineId, threadId } = await routineGoalFixture();
      jobKeys.add(routineJobKey(routineId));
      const hour = 3_600_000;
      let clock = new Date(Date.now() - 4 * hour);
      let body = "original";
      const watch = { fetch: vi.fn(async () => new Response(body)), now: () => clock };
      const payload = () => ({ routineId, scheduledFor: clock.toISOString() });
      await db.routine.update({
        where: { id: routineId },
        data: {
          crons: [],
          watch: { kind: "http", url: "https://example.com/status", everyMinutes: 60 },
          nextRunAt: clock,
        },
      });
      const options = trial(spaceId);
      const initial = host(api, options, true, watch);
      await initial.jobHandlers["routine.wakeup"](payload());
      clock = new Date(clock.getTime() + hour);
      await initial.jobHandlers["routine.wakeup"](payload());
      await initial.starter.stop();
      initial.runtime.disposeGoalWakes();
      expect(await inspect.goalInbox.count({ where: { goalId } })).toBe(0);
      expect(options.read).not.toHaveBeenCalled();

      body = "changed";
      clock = new Date(clock.getTime() + hour);
      const occurrence = payload();
      const paused = host(worker, { ...options, producersEnabled: false }, true, watch);
      await expect(paused.jobHandlers["routine.wakeup"](occurrence)).rejects.toBeInstanceOf(
        RetryJobLaterError,
      );
      const inbox = () => inspect.goalInbox.findMany({ where: { goalId } });
      expect(await inbox()).toMatchObject([{ state: "ready", seq: 1n, kind: "scheduled" }]);
      expect(await inspect.run.count({ where: { spaceId } })).toBe(0);
      expect(await inspect.goalCheckpoint.count({ where: { goalId } })).toBe(0);
      expect(options.read).not.toHaveBeenCalled();

      const resumed = host(api, options, true, watch);
      const wake = resumed.jobHandlers["routine.wakeup"];
      await wake(occurrence);
      await expect.poll(inbox, { timeout: 8_000 }).toMatchObject([{ state: "applied", seq: 1n }]);
      await wake(occurrence);
      expect(await inbox()).toMatchObject([{ state: "applied", seq: 1n, kind: "scheduled" }]);
      expect(watch.fetch).toHaveBeenCalledTimes(3);
      expect(options.read).toHaveBeenCalledTimes(1);
      expect(await inspect.goalBatch.findMany({ where: { goalId } })).toMatchObject([
        { state: "closed" },
      ]);
      expect(await inspect.goalCheckpoint.findMany({ where: { goalId } })).toMatchObject([
        { stepKey: "read:1", progress: { artifactRef: expect.stringMatching(/^goal-draft:/) } },
      ]);
      expect(await inspect.goal.findUniqueOrThrow({ where: { id: goalId } })).toMatchObject({
        resultVersion: 1n,
      });
      expect(modelRun).not.toHaveBeenCalled();
      await expectPrivate(goalId, threadId);
    }, 15_000);

    it("leaves a never-started goal run unclaimed while production is stopped, then claims it on resume", async () => {
      const { spaceId, userId, goalId, payload } = await timerFixture();
      const produced = host(api, trial(spaceId), false);
      await produced.recover(payload);
      const run = await inspect.run.findFirstOrThrow({
        where: { spaceId },
        include: { batch: true },
      });
      const backup = goalJobKey({ stage: "attempt", workId: run.id, generation: "7" });
      expect(run).toMatchObject({
        trigger: "goal",
        status: "queued",
        leaseFence: 0,
        batch: { state: "open", generation: 7n },
      });
      const stoppedOptions = { ...trial(spaceId), producersEnabled: false };
      const stopped = host(worker, stoppedOptions);
      expect(stopped.runtime.goal).toBeDefined();
      await runAsTenant({ spaceId, userId }, () =>
        stopped.runtime.executor.continueRun(run.id, "probe-worker"),
      );
      await stopped.runtime.goal!.startAttempt({
        runId: run.id,
        batchId: run.batch!.batchId,
        generation: "7",
        backupKey: backup.key,
      });
      await expect(stopped.recover(backup.payload)).rejects.toBeInstanceOf(RetryJobLaterError);
      expect(
        await inspect.run.findUniqueOrThrow({ where: { id: run.id }, include: { attempts: true } }),
      ).toMatchObject({ status: "queued", leaseFence: 0, attempts: [] });
      expect(await inspect.goal.findUniqueOrThrow({ where: { id: goalId } })).toMatchObject({
        phase: "ready",
        resultVersion: 0n,
      });
      expect(stoppedOptions.read).not.toHaveBeenCalled();
      expect(await jobCount(backup.key)).toBe(1);

      const resumedOptions = trial(spaceId);
      const resumed = host(worker, resumedOptions);
      await resumed.recover(backup.payload);
      await expect
        .poll(
          () => inspect.run.findUniqueOrThrow({ where: { id: run.id }, select: { status: true } }),
          { timeout: 8_000 },
        )
        .toEqual({ status: "completed" });
      expect(resumedOptions.read).toHaveBeenCalledTimes(1);
      expect(await inspect.run.count({ where: { spaceId } })).toBe(1);
      expect(await inspect.goal.findUniqueOrThrow({ where: { id: goalId } })).toMatchObject({
        resultVersion: 1n,
      });
    }, 20_000);

    it.each([
      "generation changed",
      "production stopped",
      "connection disconnected",
      "source disabled",
      "space paused",
    ] as const)(
      "refuses a late first start and takeover with %s",
      async (mode) => {
        const { spaceId, goalId, sourceId, bindingRef, payload } = await timerFixture();
        const produced = host(api, trial(spaceId), false);
        await produced.recover(payload);
        const run = await inspect.run.findFirstOrThrow({
          where: { spaceId },
          include: { batch: true },
        });
        expect(run).toMatchObject({
          trigger: "goal",
          status: "queued",
          leaseFence: 0,
          batch: { state: "open", generation: 7n },
        });
        const backup = goalJobKey({ stage: "attempt", workId: run.id, generation: "7" });
        expect(await jobCount(backup.key)).toBe(1);
        if (mode === "generation changed")
          await db.goal.update({ where: { id: goalId }, data: { generation: { increment: 1n } } });
        if (mode === "connection disconnected")
          await db.connection.update({
            where: { id: bindingRef },
            data: { status: "disconnected" },
          });
        if (mode === "source disabled")
          await db.goalSource.updateMany({ where: { goalId, sourceId }, data: { enabled: false } });
        if (mode === "space paused")
          await db.space.update({ where: { id: spaceId }, data: { pausedAt: new Date() } });

        const options =
          mode === "production stopped"
            ? { ...trial(spaceId), producersEnabled: false }
            : trial(spaceId);
        const live = host(api, options, false);
        await live.jobHandlers["run.continue"]({ runId: run.id });
        await live.runtime.goal!.startAttempt({
          runId: run.id,
          batchId: run.batch!.batchId,
          generation: "7",
          backupKey: backup.key,
        });
        if (mode === "generation changed" || mode === "space paused") {
          await live.recover(backup.payload);
          expect(await jobCount(backup.key)).toBe(0);
        } else {
          await expect(live.recover(backup.payload)).rejects.toBeInstanceOf(RetryJobLaterError);
          expect(await jobCount(backup.key)).toBe(1);
        }
        const untouched = await inspect.run.findUniqueOrThrow({
          where: { id: run.id },
          include: { attempts: true },
        });
        expect(untouched).toMatchObject({
          status: "queued",
          leaseOwner: null,
          leaseExpiresAt: null,
          leaseFence: 0,
          startedAt: null,
          attempts: [],
        });
        expect(await inspect.goal.findUniqueOrThrow({ where: { id: goalId } })).toMatchObject({
          resultVersion: 0n,
        });
        expect(
          await inspect.goalBatch.findUniqueOrThrow({ where: { runId: run.id } }),
        ).toMatchObject({
          state: "open",
        });
        expect(options.read).not.toHaveBeenCalled();
        expect(modelRun).not.toHaveBeenCalled();
      },
      20_000,
    );

    it("hands a claimed goal run back and claims it again only once its binding is readable", async () => {
      const { spaceId, userId, goalId, bindingRef, payload } = await timerFixture();
      const response = deferred<{ quoteMicros: string }>();
      const read = vi.fn<GoalTrial["read"]>(() => response.promise);
      const first = host(worker, trial(spaceId, read));
      let runId = "";
      try {
        await first.recover(payload);
        await expect.poll(() => read.mock.calls.length, { timeout: 5_000 }).toBe(1);
        const run = await inspect.run.findFirstOrThrow({ where: { spaceId } });
        runId = run.id;
        expect(run).toMatchObject({ status: "running", leaseFence: 1 });
        await db.connection.update({ where: { id: bindingRef }, data: { status: "disconnected" } });
      } finally {
        response.resolve({ quoteMicros: "12345" });
      }
      await expect
        .poll(
          async () => {
            const row = await inspect.run.findUniqueOrThrow({ where: { id: runId } });
            return { status: row.status, owner: row.leaseOwner, fence: row.leaseFence };
          },
          { timeout: 5_000 },
        )
        .toEqual({ status: "queued", owner: null, fence: 1 });
      await first.starter.stop();
      expect(
        await inspect.attempt.findMany({ where: { runId }, orderBy: { fence: "asc" } }),
      ).toMatchObject([{ status: "interrupted", fence: 1 }]);
      await runAsTenant({ spaceId, userId }, () =>
        first.runtime.executor.continueRun(runId, "probe-worker"),
      );
      const stoppedOptions = { ...trial(spaceId), producersEnabled: false };
      const stopped = host(worker, stoppedOptions);
      await runAsTenant({ spaceId, userId }, () =>
        stopped.runtime.executor.continueRun(runId, "probe-worker"),
      );
      expect(await inspect.run.findUniqueOrThrow({ where: { id: runId } })).toMatchObject({
        status: "queued",
        leaseFence: 1,
        leaseOwner: null,
      });
      expect(await inspect.attempt.count({ where: { runId } })).toBe(1);
      expect(stoppedOptions.read).not.toHaveBeenCalled();

      await db.connection.update({ where: { id: bindingRef }, data: { status: "connected" } });
      await stopped.recover(
        goalJobKey({ stage: "attempt", workId: runId, generation: "7" }).payload,
      );
      await expect
        .poll(
          () => inspect.run.findUniqueOrThrow({ where: { id: runId }, select: { status: true } }),
          { timeout: 8_000 },
        )
        .toEqual({ status: "completed" });
      expect(stoppedOptions.read).toHaveBeenCalledTimes(1);
      expect(
        await inspect.attempt.findMany({ where: { runId }, orderBy: { fence: "asc" } }),
      ).toMatchObject([
        { status: "interrupted", fence: 1 },
        { status: "completed", fence: 2 },
      ]);
      expect(await inspect.goal.findUniqueOrThrow({ where: { id: goalId } })).toMatchObject({
        resultVersion: 1n,
      });
    }, 20_000);

    it("starts a goal attempt only from a start identity bound to its run, batch and generation", async () => {
      const { spaceId, goalId, payload } = await timerFixture();
      const produced = host(api, trial(spaceId), false);
      await produced.recover(payload);
      const run = await inspect.run.findFirstOrThrow({ where: { spaceId } });
      const keyOf = (workId: string, generation: string) =>
        goalJobKey({ stage: "attempt", workId, generation }).key;
      const options = trial(spaceId);
      const live = host(worker, options);
      const start = live.runtime.goal!.startAttempt;
      const complete = {
        runId: run.id,
        batchId: run.id,
        generation: "7",
        backupKey: keyOf(run.id, "7"),
      };
      const before = await inspect.run.findUniqueOrThrow({
        where: { id: run.id },
        include: { attempts: true, task: true },
      });
      const unchanged = async () => {
        expect(
          await inspect.run.findUniqueOrThrow({
            where: { id: run.id },
            include: { attempts: true, task: true },
          }),
        ).toEqual(before);
        expect(options.read).not.toHaveBeenCalled();
      };
      for (const field of ["runId", "batchId", "generation", "backupKey"] as const) {
        const { [field]: _missing, ...partial } = complete;
        await expect(start(partial as never)).rejects.toBeInstanceOf(TypeError);
        await expect(start({ ...complete, [field]: "" })).rejects.toBeInstanceOf(TypeError);
      }
      await expect(start({ ...complete, backupKey: keyOf(run.id, "8") })).rejects.toBeInstanceOf(
        TypeError,
      );
      expect(() => goalIdentityOf({ runId: randomUUID(), generation: "7" }, run.id)).toThrow(
        TypeError,
      );
      const otherRun = randomUUID();
      for (const identity of [
        { ...complete, batchId: randomUUID() },
        { ...complete, generation: "8", backupKey: keyOf(run.id, "8") },
        { ...complete, runId: otherRun, backupKey: keyOf(otherRun, "7") },
      ]) {
        await expect(start(identity)).resolves.toBeUndefined();
        await unchanged();
      }
      expect(host(api, undefined, false).runtime.goal).toBeUndefined();
      expect(host(api, { ...options, worker: 0 }, false).runtime.goal).toBeUndefined();

      await start(complete);
      await expect
        .poll(
          () => inspect.run.findUniqueOrThrow({ where: { id: run.id }, select: { status: true } }),
          { timeout: 8_000 },
        )
        .toEqual({ status: "completed" });
      expect(options.read).toHaveBeenCalledTimes(1);
      expect(await inspect.attempt.findMany({ where: { runId: run.id } })).toMatchObject([
        { status: "completed" },
      ]);
      expect(await inspect.goal.findUniqueOrThrow({ where: { id: goalId } })).toMatchObject({
        resultVersion: 1n,
      });
    }, 20_000);

    it.each(["direct start", "attempt backup"] as const)(
      "claims a never-started goal run once when its first start races a %s",
      async (takeoverKind) => {
        const { spaceId, goalId, payload } = await timerFixture();
        const produced = host(api, trial(spaceId), false);
        await produced.recover(payload);
        const run = await inspect.run.findFirstOrThrow({
          where: { spaceId },
          include: { batch: true },
        });
        const backup = goalJobKey({ stage: "attempt", workId: run.id, generation: "7" });
        const options = trial(spaceId);
        const firstStart = host(api, options, false);
        const takeover = host(worker, options, false);
        const start = {
          runId: run.id,
          batchId: run.batch!.batchId,
          generation: "7",
          backupKey: backup.key,
        };
        const wake = firstStart.jobHandlers["run.continue"]({ runId: run.id });
        const claim =
          takeoverKind === "direct start"
            ? takeover.runtime.goal!.startAttempt(start)
            : takeover.recover(backup.payload);
        await Promise.all([wake, claim]);
        await expect
          .poll(
            () =>
              inspect.run.findUniqueOrThrow({ where: { id: run.id }, select: { status: true } }),
            { timeout: 8_000 },
          )
          .toEqual({ status: "completed" });
        expect(await inspect.run.findUniqueOrThrow({ where: { id: run.id } })).toMatchObject({
          status: "completed",
          leaseOwner: null,
          leaseFence: 1,
        });
        expect(await inspect.attempt.findMany({ where: { runId: run.id } })).toMatchObject([
          { status: "completed", fence: 1 },
        ]);
        expect(options.read).toHaveBeenCalledTimes(1);
        expect(await inspect.goal.findUniqueOrThrow({ where: { id: goalId } })).toMatchObject({
          resultVersion: 1n,
        });
        expect(await inspect.task.count({ where: { spaceId } })).toBe(1);
        expect(await inspect.goalBatch.findMany({ where: { goalId } })).toMatchObject([
          { state: "closed", runId: run.id },
        ]);
        expect(await inspect.goalInbox.findMany({ where: { goalId } })).toMatchObject([
          { state: "applied", batchId: run.batch!.batchId },
        ]);
      },
      20_000,
    );

    it.each(["retry", "expired", "exhausted"] as const)(
      "keeps the batch and recovery consistent on a setup failure (%s)",
      async (mode) => {
        const { spaceId, goalId, payload } = await timerFixture();
        await host(api, trial(spaceId), false).recover(payload);
        const run = await inspect.run.findFirstOrThrow({ where: { spaceId } });
        const runId = run.id;
        if (mode === "exhausted") {
          await db.run.update({ where: { id: runId }, data: { leaseFence: 7 } });
          await db.attempt.createMany({
            data: Array.from({ length: 7 }, (_, i) => ({
              runId,
              status: "setup_failed",
              error: "Fixture",
              fence: i + 1,
              finishedAt: new Date(),
            })),
          });
        }
        const options = trial(spaceId);
        options.read.mockImplementationOnce(async () => {
          if (mode === "expired")
            await db.run.update({ where: { id: runId }, data: { leaseExpiresAt: new Date(0) } });
          throw new Error("Fixture read failed");
        });
        const backupKey = goalJobKey({ stage: "attempt", workId: runId, generation: "7" }).key;
        jobKeys.add(backupKey);
        const start = host(worker, options, false).runtime.goal!.startAttempt({
          runId,
          batchId: runId,
          generation: "7",
          backupKey,
        });
        if (mode === "retry") await expect(start).rejects.toThrow("Run setup failed; retrying");
        else await start;
        expect(options.read).toHaveBeenCalledOnce();
        const saved = await inspect.run.findUniqueOrThrow({
          where: { id: runId },
          include: { batch: true },
        });
        if (mode === "retry") {
          expect(saved.status).toBe("queued");
          const [backup] = await inspect.$queryRaw<
            { at: Date }[]
          >`SELECT run_at AT TIME ZONE 'UTC' AS at FROM graphile_worker._private_jobs WHERE key=${backupKey}`;
          expect(backup?.at).toEqual(saved.wakeAt);
        } else if (mode === "expired") {
          expect(saved).toMatchObject({
            status: "running",
            batch: { state: "open" },
            leaseExpiresAt: new Date(0),
          });
        } else {
          expect(saved).toMatchObject({ status: "failed", batch: { state: "aborted" } });
          expect(await inspect.goal.findUniqueOrThrow({ where: { id: goalId } })).toMatchObject({
            phase: "review",
          });
        }
      },
    );

    it("hands off individual private quotes and confirms an unchanged price without publishing twice", async () => {
      const { spaceId, userId, goalId, sourceId, bindingRef } = await timerFixture();
      const encrypted = createDb(url!, { encryptContent: true });
      disposers.push(async () => {
        await encrypted.prisma.$disconnect();
        await encrypted.pool.end();
      });
      const scope = {
        goalId,
        sourceId,
        bindingRef,
        spaceId,
        userId,
        seq: 1n,
        epoch: 1n,
        eventKey: "quote",
        payloadHash: "fixture-quote",
      };
      const opened = await runAsSystem("seed an authorized quote and open its batch", async () => {
        const keys = await prepareQuoteSnapshotKeys(encrypted.prisma, spaceId, "write");
        return encrypted.prisma.$transaction(async (tx) => {
          const { eventKey } = scope;
          for (const seq of [1n, 2n, 3n]) {
            const row = {
              ...scope,
              seq,
              eventKey: seq === 1n ? eventKey : `quote-${seq}`,
              payloadHash: `fixture-quote-${seq}`,
            };
            await tx.goalInbox.create({
              data: {
                goalId,
                sourceId,
                seq,
                epoch: scope.epoch,
                eventKey: row.eventKey,
                payloadHash: row.payloadHash,
                generation: 7n,
                kind: "change",
                state: "ready",
              },
            });
            await storeQuoteSnapshotIn(keys, tx, row, {
              quoteMicros: seq === 3n ? "12346" : "12345",
              quoteVersion: String(seq),
              currency: "USD",
            });
          }
          return createStartBatch(jobs).startBatchIn(tx, {
            goalId,
            eventKey,
            generation: "7",
            stage: "attempt",
          });
        });
      });
      if (!("runId" in opened)) throw new Error("An authorized quote batch must open");
      const options = trial(spaceId);
      const live = host(encrypted, { ...options, quoteKeys: encrypted.contentKeys }, false);
      const batch = await inspect.goalBatch.findUniqueOrThrow({ where: { runId: opened.runId } });
      await live.runtime.goal!.startAttempt({
        runId: opened.runId,
        batchId: batch.batchId,
        generation: "7",
        backupKey: opened.backupKey,
      });
      expect(options.read).not.toHaveBeenCalled();
      expect(modelRun).not.toHaveBeenCalled();
      expect(await inspect.goalPrivateDraft.count({ where: { goalId } })).toBe(1);
      expect(
        await inspect.goalBatch.findUniqueOrThrow({ where: { runId: opened.runId } }),
      ).toMatchObject({
        state: "closed",
      });
      expect(
        await inspect.goalInbox.findUniqueOrThrow({ where: { goalId_seq: { goalId, seq: 1n } } }),
      ).toMatchObject({
        state: "applied",
      });
      expect(await jobCount(opened.backupKey)).toBe(0);
      for (const version of [1n, 2n]) {
        const next = await inspect.goalBatch.findFirstOrThrow({ where: { goalId, state: "open" } });
        const runId = next.runId!;
        const backupKey = goalJobKey({ stage: "attempt", workId: runId, generation: "7" }).key;
        await live.runtime.goal!.startAttempt({
          runId,
          batchId: next.batchId,
          generation: "7",
          backupKey,
        });
        expect(await inspect.goal.findUniqueOrThrow({ where: { id: goalId } })).toMatchObject({
          resultVersion: version,
          checkpointVersion: version,
        });
        expect(await inspect.goalPrivateDraft.count({ where: { goalId } })).toBe(Number(version));
      }
      expect(await inspect.goalInbox.count({ where: { goalId, state: "applied" } })).toBe(3);
      expect(options.read).not.toHaveBeenCalled();
      expect(modelRun).not.toHaveBeenCalled();
    });

    it.each(["both bindings connected", "one binding disconnected"])(
      "does not claim a batch whose events come from two bindings with %s",
      async (mode) => {
        const { spaceId, userId, goalId, sourceId } = await timerFixture();
        const secondSource = randomUUID();
        const { id: secondBinding } = await db.connection.create({
          data: {
            spaceId,
            userId,
            connectorId: "mail",
            provider: "imap",
            displayName: "Second inbox",
            status: "connected",
          },
        });
        await db.goalSource.create({
          data: { goalId, sourceId: secondSource, bindingRef: secondBinding, mode: "append" },
        });
        await db.goalInbox.createMany({
          data: [
            {
              goalId,
              seq: 1n,
              sourceId,
              epoch: 1n,
              generation: 7n,
              eventKey: "k1",
              kind: "change",
              payloadHash: "h1",
              state: "ready",
            },
            {
              goalId,
              seq: 2n,
              sourceId: secondSource,
              epoch: 1n,
              generation: 7n,
              eventKey: "k2",
              kind: "change",
              payloadHash: "h2",
              state: "ready",
            },
          ],
        });
        const opened = await runAsSystem("open a mixed goal batch", () =>
          db.$transaction((tx) =>
            createStartBatch(jobs).startBatchIn(tx, {
              goalId,
              eventKey: "k1",
              generation: "7",
              stage: "attempt",
            }),
          ),
        );
        if (!("runId" in opened)) throw new Error("A mixed goal batch must open");
        if (mode === "one binding disconnected") {
          await db.connection.update({
            where: { id: secondBinding },
            data: { status: "disconnected" },
          });
        }
        const backup = goalJobKey({ stage: "attempt", workId: opened.runId, generation: "7" });
        expect(backup.key).toBe(opened.backupKey);
        const options = trial(spaceId);
        const underTest = host(worker, options);
        expect(await inspect.goalBatch.count({ where: { goalId } })).toBe(1);
        await runAsTenant({ spaceId, userId }, () =>
          underTest.runtime.executor.continueRun(opened.runId, "probe-worker"),
        );
        await underTest.runtime.goal!.startAttempt({
          runId: opened.runId,
          batchId: opened.runId,
          generation: "7",
          backupKey: backup.key,
        });
        await expect(underTest.recover(backup.payload)).rejects.toBeInstanceOf(RetryJobLaterError);
        expect(
          await inspect.run.findUniqueOrThrow({
            where: { id: opened.runId },
            include: { attempts: true },
          }),
        ).toMatchObject({ status: "queued", leaseFence: 0, attempts: [] });
        expect(
          await inspect.goalInbox.findMany({ where: { goalId }, orderBy: { seq: "asc" } }),
        ).toMatchObject([{ state: "attached" }, { state: "attached" }]);
        expect(options.read).not.toHaveBeenCalled();
        expect(await jobCount(backup.key)).toBe(1);
      },
      20_000,
    );
  },
);
