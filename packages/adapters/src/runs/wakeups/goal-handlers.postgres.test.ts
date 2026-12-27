import { randomUUID } from "node:crypto";
import type { JobPublisher, JobQueueOrder } from "@rakazo/adapter-kit";
import { goalJobKey, RetryJobLaterError, runJobKey } from "@rakazo/adapter-kit";
import { goalActionRequestDigest } from "@rakazo/core/node/goal-action-key";
import { deferred } from "@rakazo/core/test-async";
import { asSystem, createDb, provisionMessagingIdentity, runAsSystem } from "@rakazo/db";
import { DatabaseError, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createGoalBackups } from "../../goals/backup.js";
import { createGoalTimers } from "../../goals/timer.js";
import { InMemoryRealtimeFanout } from "../../notifications/realtime.js";
import { routineTimerNonce } from "../../routines/routine-coalescing.js";
import type { GoalAttemptStart, GoalRecoveryOptions } from "../assembly/run-runtime.js";
import { createRunRuntime } from "../assembly/run-runtime.js";
import { startAttempt } from "../lifecycle/run-attempt.js";
import { claimRun } from "../lifecycle/run-lifecycle.js";
import { RunJobPublisher, RunStarter } from "./run-wakeup.js";
import { GraphileJobPublisher, GraphileJobWorkerHost } from "./wakeup.js";

const url = process.env.DATABASE_URL;
describe.runIf(process.env.VERIFY_DATABASE === "1" && url)(
  "goal recovery dispatch in the shared API and worker runtime",
  () => {
    let api: ReturnType<typeof createDb>;
    let worker: ReturnType<typeof createDb>;
    let jobs: GraphileJobPublisher;
    let queue: Pool;
    const spaces: string[] = [];
    const users: string[] = [];
    const addresses: string[] = [];
    beforeAll(() => {
      api = createDb(url!);
      worker = createDb(url!);
      queue = new Pool({ connectionString: url!, max: 3 });
      jobs = new GraphileJobPublisher(queue);
    });
    afterAll(async () => {
      try {
        const db = asSystem(api.prisma);
        await db.goal.deleteMany({ where: { spaceId: { in: spaces } } });
        await db.routine.deleteMany({ where: { spaceId: { in: spaces } } });
        await db.messagingIdentity.deleteMany({ where: { address: { in: addresses } } });
        await db.organization.deleteMany({ where: { id: { in: spaces } } });
        await db.user.deleteMany({ where: { id: { in: users } } });
      } finally {
        await jobs.close();
        await queue.end();
        for (const db of [api, worker]) {
          await db.prisma.$disconnect();
          await db.pool.end();
        }
      }
    });

    it("keeps a future recovery version runnable without spending its last attempt", async () => {
      const host = new GraphileJobWorkerHost(api.pool, { concurrency: 1, pollInterval: 50 });
      const { key, payload } = goalJobKey({
        stage: "delivery",
        workId: randomUUID(),
        generation: "1",
      });
      // The newer producer persists a version the current TypeScript client cannot write.
      const future = { ...payload, version: 2 } as unknown as typeof payload;
      const receive = vi.fn(async () => undefined);
      try {
        await jobs.enqueue({
          name: "goal.recover",
          payload: future,
          replaceKey: key,
          maxAttempts: 1,
        });
        await host.start({ "goal.recover": receive });
        await vi.waitFor(
          async () => {
            const result = await worker.pool.query(
              "SELECT id FROM graphile_worker._private_jobs WHERE key=$1 AND last_error IS NOT NULL AND locked_at IS NULL",
              [key],
            );
            expect(result.rows).toHaveLength(1);
          },
          { timeout: 12000 },
        );
        const { rows } = await worker.pool.query(
          "SELECT attempts, max_attempts, payload->>'version' AS version, run_at > clock_timestamp() AS deferred FROM graphile_worker._private_jobs WHERE key=$1",
          [key],
        );
        expect(receive).not.toHaveBeenCalled();
        expect(rows).toEqual([{ attempts: 0, max_attempts: 1, version: "2", deferred: true }]);
      } finally {
        await host.stop();
        await jobs.cancel(key);
      }
    }, 30000);

    function assembleHost(
      db: typeof api,
      mode:
        | boolean
        | NonNullable<Parameters<typeof createRunRuntime>[0]["approvedGroupGrant"]> = false,
      publisher: JobPublisher & JobQueueOrder = jobs,
      goalRecoveryOptions?: GoalRecoveryOptions,
      readOnlyGoal?: Parameters<typeof createRunRuntime>[2]["readOnlyGoal"],
      modelRun = vi.fn(),
      stoppingSignal?: AbortSignal,
    ) {
      type Params = Parameters<typeof createRunRuntime>;
      return createRunRuntime(
        {
          defaultProvider: "fake",
          defaultModel: "example",
          webOrigin: "http://localhost:5173",
          encryptionKey: "test-key",
          approvedGroupGrant: typeof mode === "object" ? mode : undefined,
        } as Params[0],
        { stack: { connector: {} }, integrationSettings: {} } as unknown as Params[1],
        {
          prisma: db.prisma,
          jobs: publisher,
          events: {},
          http: {
            fetch: async () => new Response("v2"),
            resolveHostname: async () => [{ address: "203.0.113.10", family: 4 }],
          },
          runtime: { run: modelRun },
          stoppingSignal,
          readOnlyGoal,
          pageRevisionRuntime: {},
          billingEnabled: true,
          goalRecoveryEnabled: mode === true,
          goalRecoveryOptions,
        } as unknown as Params[2],
      );
    }
    function assemble(...args: Parameters<typeof assembleHost>) {
      const handlers = assembleHost(...args).jobHandlers;
      const recover = handlers["goal.recover"];
      if (!recover) throw new Error("The runtime must dispatch goal recovery");
      return { ...handlers, "goal.recover": recover };
    }
    async function fixture(kind: "timer" | "routine" | "page" = "timer", offset = -10000) {
      const db = asSystem(api.prisma);
      const address = `${randomUUID()}@example.test`;
      const { spaceId, userId, botId, threadId } = await runAsSystem(
        "prepare a goal dispatch fixture",
        () => provisionMessagingIdentity(api.prisma, { provider: "email", address }),
      );
      spaces.push(spaceId);
      users.push(userId);
      addresses.push(address);
      const { id: membershipId } = await db.spaceMember.findFirstOrThrow({
        where: { spaceId, userId },
      });
      const chat = await db.thread.create({
        data: { spaceId, userId, memberUserId: userId, memberBotId: botId },
      });
      const connection = await db.connection.create({
        data: {
          spaceId,
          userId,
          connectorId: "mail",
          provider: "imap",
          displayName: "Inbox",
          status: "connected",
        },
      });
      const goalId = randomUUID(),
        timerId = randomUUID();
      await db.goal.create({
        data: {
          id: goalId,
          spaceId,
          ownerId: userId,
          membershipId,
          botId,
          threadId: chat.id,
          creationKey: goalId,
          creationHash: "fixture",
          instructionRef: "private",
          policyRef: "read",
          generation: 7n,
        },
      });
      const due = new Date(Date.now() + offset);
      if (kind === "routine") {
        await db.routine.create({
          data: {
            id: timerId,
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
      }
      await db.goalSource.create({
        data: {
          goalId,
          sourceId: timerId,
          bindingRef: connection.id,
          mode: "append",
          routineId: kind === "routine" ? timerId : null,
        },
      });
      const workId = `${goalId}/${timerId}`;
      if (kind === "timer") {
        const timers = createGoalTimers(jobs, () => new Date(due.getTime() - 1000));
        await db.$transaction(async (tx) => {
          for (const version of ["0", "1", "2"])
            await timers.armFollowUpIn(tx, { goalId, timerId, zone: "UTC" }, version, due);
        });
      }
      const { payload, key } = goalJobKey({ stage: "timer", workId, generation: "3" });
      const inspect = asSystem(worker.prisma);
      const rows = () =>
        inspect.goalBatch.findMany({
          where: { goalId },
          select: { runId: true, state: true, generation: true },
        });
      return { spaceId, goalId, timerId, payload, key, rows, due, inspect };
    }
    async function count(key: string) {
      return (
        await queue.query(
          "SELECT count(*)::int AS n FROM graphile_worker._private_jobs WHERE key=$1",
          [key],
        )
      ).rows[0].n;
    }
    it.each(["claim", "tool"])(
      "holds another Space's active %s backup without holding stale attempts",
      async (kind) => {
        const { goalId, spaceId, payload, inspect } = await fixture();
        await assemble(api, true)["goal.recover"](payload);
        const { batchId, runId } = await inspect.goalBatch.findFirstOrThrow({ where: { goalId } });
        if (!runId) throw new Error("An open batch must point to a run");
        const effectId = randomUUID();
        const binding = await inspect.goalSource.findFirstOrThrow({
          where: { goalId },
          select: { sourceId: true, bindingRef: true },
        });
        const request = { tool: "send", inputs: ["brief@1"], connectionBindings: [binding] };
        await inspect.externalEffect.create({
          data: {
            id: effectId,
            spaceId,
            runId,
            kind: "send",
            idempotencyKey: effectId,
            status: "executing",
            request,
            ...(kind === "tool" ? { result: { dispatchedAttempt: "2" } } : {}),
          },
        });
        await inspect.goalAction.create({
          data: {
            goalId,
            batchId,
            effectId,
            actionId: randomUUID(),
            state: "sending",
            attempt: 2n,
            requestHash: goalActionRequestDigest(request),
            grantEpoch: 1n,
            connectionVersion: 1n,
            expiresAt: new Date("2100-01-01T00:00:00Z"),
          },
        });
        const send = vi.fn(async () => ({ effectKey: effectId, receiptRef: "receipt" }));
        const authorizeRecovered = vi.fn(async () => true);
        const host = (db: typeof api, owner: string) =>
          assemble(db, true, jobs, {
            tools: {
              spaceId: owner,
              send,
              authorizeRecovered,
              readCurrentPolicy: async () => null,
            },
          })["goal.recover"];
        const job = goalJobKey({
          stage: "attempt",
          workId: `${kind}/${effectId}`,
          generation: "2",
        }).payload;
        const other = host(worker, randomUUID());
        await other({ ...job, generation: "1" });
        await expect(other(job)).rejects.toMatchObject({ held: true });
        expect(authorizeRecovered).not.toHaveBeenCalled();
        expect(send).not.toHaveBeenCalled();
        await host(api, spaceId)(job);
        await other(job);
        expect(send).toHaveBeenCalledTimes(kind === "claim" ? 1 : 0);
        expect(await inspect.goalAction.findUniqueOrThrow({ where: { effectId } })).toMatchObject({
          state: kind === "claim" ? "confirmed" : "uncertain",
        });
      },
    );

    it("holds another Space's timer for a host configured to run it", async () => {
      const { payload, rows } = await fixture();
      const restricted = assemble(worker, true, jobs, { spaceId: randomUUID() });
      await expect(restricted["goal.recover"](payload)).rejects.toMatchObject({ held: true });
      expect(await rows()).toHaveLength(0);
      await assemble(worker, true)["goal.recover"](payload);
      expect(await rows()).toHaveLength(1);
    });
    function approvalHost(spaceId: string) {
      return assembleHost(worker, {
        spaceId,
        goalId: randomUUID(),
        ownerId: randomUUID(),
        botId: randomUUID(),
        membershipId: randomUUID(),
        groupId: randomUUID(),
        grantEpoch: "1",
      });
    }
    it("holds a page backup without a matching Run for its original producer", async () => {
      const item = await fixture("page");
      const host = approvalHost(item.spaceId);
      const recover = host.jobHandlers["goal.recover"];
      if (!recover || !host.goal) throw new Error("Expected a scoped group approval host");
      const backup = createGoalBackups(jobs);
      const page = goalJobKey({ stage: "attempt", workId: item.goalId, generation: "7" });
      await item.inspect.$transaction((tx) => backup.dueNowIn(tx, "attempt", item.goalId, "7"));
      try {
        await expect(recover(page.payload)).rejects.toMatchObject({ held: true });
        expect(await count(page.key)).toBe(1);
        expect(await item.rows()).toHaveLength(0);
      } finally {
        host.disposeGoalWakes();
        await item.inspect.$transaction((tx) => backup.releaseIn(tx, "attempt", item.goalId, "7"));
      }
    });
    it("keeps another goal's due timer untouched on a group approval host in the same Space", async () => {
      const item = await fixture();
      const host = approvalHost(item.spaceId);
      const recover = host.jobHandlers["goal.recover"];
      if (!recover || !host.goal) throw new Error("Expected a scoped group approval host");
      await expect(recover(item.payload)).rejects.toMatchObject({ held: true });
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      try {
        const before = vi.getTimerCount();
        await host.refreshNearestWake();
        expect(vi.getTimerCount()).toBe(before);
        host.registerGoalWake({
          goalId: item.goalId,
          timerId: item.timerId,
          version: "3",
          scheduledFor: item.due,
        });
        expect(vi.getTimerCount()).toBe(before);
      } finally {
        host.disposeGoalWakes();
        vi.useRealTimers();
      }
      expect(await item.rows()).toHaveLength(0);
      expect(await count(item.key)).toBe(1);
      await assemble(worker, true)["goal.recover"](item.payload);
      expect(await item.rows()).toHaveLength(1);
    });
    it("re-reads committed alarms, hands over to the next instant and races a backup safely", async () => {
      const later = await fixture("timer", -5000);
      const first = await fixture("timer", -20000);
      const disabled = assembleHost(worker);
      await disabled.refreshNearestWake();
      disabled.disposeGoalWakes();
      const realtime = new InMemoryRealtimeFanout();
      const starter = new RunStarter(realtime);
      const publisher = new RunJobPublisher(api.prisma, jobs, starter);
      const host = assembleHost(api, true, publisher);
      const two = deferred<void>();
      const started = new Set<string>();
      try {
        starter.attach({
          ...host.jobHandlers,
          "run.continue": async ({ runId }) => {
            started.add(runId);
            if (started.size === 2) two.resolve();
          },
        });
        await Promise.all([host.refreshNearestWake(), host.refreshNearestWake()]);
        await two.promise;
        for (const item of [first, later]) {
          await assemble(worker, true)["goal.recover"](item.payload);
          const batches = await item.rows();
          expect(batches).toHaveLength(1);
          expect(started.has(batches[0]!.runId!)).toBe(true);
          expect(await count(item.key)).toBe(0);
          expect(await item.inspect.goalInbox.count({ where: { goalId: item.goalId } })).toBe(1);
        }
      } finally {
        host.disposeGoalWakes();
        await starter.stop();
        await realtime.close();
      }
    });
    it("ignores late refreshes after disposal and leaves the backup responsible", async () => {
      const item = await fixture();
      const host = assembleHost(api, true);
      const pending = host.refreshNearestWake();
      host.disposeGoalWakes();
      await pending;
      await host.refreshNearestWake();
      expect(await item.rows()).toHaveLength(0);
      expect(await count(item.key)).toBe(1);
      await assemble(worker, true)["goal.recover"](item.payload);
      expect(await item.rows()).toHaveLength(1);
    });
    it("opens one batch across competing consumers and hands the run its own protection", async () => {
      const { payload, key, rows, inspect, goalId } = await fixture();
      const a = assemble(api, true),
        b = assemble(worker, true);
      await Promise.all([a["goal.recover"](payload), b["goal.recover"](payload)]);
      const batches = await rows();
      expect(batches).toEqual([{ runId: expect.any(String), state: "open", generation: 7n }]);
      const runId = batches[0]?.runId;
      if (!runId) throw new Error("An open batch must point to a run");
      const attempt = goalJobKey({ stage: "attempt", workId: runId, generation: "7" });
      expect(await count(key)).toBe(0);
      expect(await count(attempt.key)).toBe(1);
      expect(
        await count(goalJobKey({ stage: "attempt", workId: goalId, generation: "7" }).key),
      ).toBe(0);
      expect(await count(runJobKey(runId))).toBe(1);
      expect(await inspect.goalInbox.count({ where: { goalId, state: "attached" } })).toBe(1);
      await jobs.cancel(runJobKey(runId));
      await b["goal.recover"]({ ...attempt.payload, generation: "6" });
      expect(await count(runJobKey(runId))).toBe(0);
      await expect(a["goal.recover"](attempt.payload)).rejects.toMatchObject({ held: true });
      expect(await count(runJobKey(runId))).toBe(1);
      expect(await rows()).toEqual(batches);
    });
    it("starts in the consuming host with its batch and backup visible before dispatch", async () => {
      const { payload, rows } = await fixture();
      const realtime = new InMemoryRealtimeFanout();
      const starter = new RunStarter(realtime);
      const publisher = new RunJobPublisher(api.prisma, jobs, starter);
      const handlers = assemble(api, true, publisher);
      const started = deferred<string>();
      try {
        starter.attach({
          ...handlers,
          "run.continue": async ({ runId }) => {
            try {
              expect(await rows()).toEqual([{ runId, state: "open", generation: 7n }]);
              const attempt = goalJobKey({ stage: "attempt", workId: runId, generation: "7" });
              expect(await count(attempt.key)).toBe(1);
              started.resolve(runId);
            } catch (error) {
              started.reject(error);
            }
          },
        });
        await handlers["goal.recover"](payload);
        const runId = await started.promise;
        expect(await count(runJobKey(runId))).toBe(0);
      } finally {
        await starter.stop();
        await realtime.close();
      }
    });
    it("holds unwired jobs and does not fire a stale version, stopped goal, or early timer", async () => {
      const { payload, rows, goalId, inspect } = await fixture();
      const live = assemble(worker, true);
      await expect(assemble(api)["goal.recover"](payload)).rejects.toBeInstanceOf(
        RetryJobLaterError,
      );
      await expect(live["goal.recover"]({ ...payload, stage: "delivery" })).rejects.toBeInstanceOf(
        RetryJobLaterError,
      );
      await live["goal.recover"]({ ...payload, generation: "2" });
      expect(await rows()).toEqual([]);
      await inspect.goal.update({ where: { id: goalId }, data: { phase: "stopped" } });
      await live["goal.recover"](payload);
      expect(await rows()).toEqual([]);
      expect(await inspect.goalInbox.count({ where: { goalId } })).toBe(0);
      const future = await fixture("timer", 300000);
      await live["goal.recover"](future.payload);
      expect(await future.rows()).toEqual([]);
      expect(await count(future.key)).toBe(1);
    });
    it("rolls the fired timer and its inbox back when the new run cannot be protected", async () => {
      const { payload, rows, goalId, timerId, key, inspect } = await fixture();
      class UnavailableAttemptBackup extends GraphileJobPublisher {
        override async enqueueIn(...args: Parameters<GraphileJobPublisher["enqueueIn"]>) {
          const [, job] = args;
          if (
            job.name === "goal.recover" &&
            job.payload.stage === "attempt" &&
            job.payload.workId !== goalId
          ) {
            throw new Error("Attempt backup unavailable");
          }
          return super.enqueueIn(...args);
        }
      }
      const failing = new UnavailableAttemptBackup(queue);
      try {
        await expect(assemble(api, true, failing)["goal.recover"](payload)).rejects.toThrow(
          "Attempt backup unavailable",
        );
      } finally {
        await failing.close();
      }
      expect(await rows()).toEqual([]);
      expect(await inspect.goalInbox.count({ where: { goalId } })).toBe(0);
      expect(
        await inspect.goalTimer.findUniqueOrThrow({
          where: { goalId_timerId: { goalId, timerId } },
        }),
      ).toMatchObject({ state: "armed", version: 3n });
      expect(await count(key)).toBe(1);
      await assemble(worker, true)["goal.recover"](payload);
      expect(await rows()).toHaveLength(1);
    });
    it("rechecks routine ownership before retrying an already recorded occurrence", async () => {
      const { timerId, due, rows, goalId, inspect } = await fixture("routine");
      const payload = { routineId: timerId, scheduledFor: due.toISOString() };
      await assemble(api)["routine.wakeup"](payload);
      expect(await rows()).toHaveLength(0);
      expect(await inspect.goalInbox.count({ where: { goalId, state: "ready" } })).toBe(1);
      const routine = await inspect.routine.update({
        where: { id: timerId },
        data: { memberUserId: randomUUID() },
      });
      const enabled = assemble(worker, true);
      await enabled["routine.wakeup"](payload);
      expect(await rows()).toHaveLength(0);
      await inspect.routine.update({
        where: { id: timerId },
        data: { memberUserId: routine.userId },
      });
      await enabled["routine.wakeup"](payload);
      expect(await rows()).toHaveLength(1);
    });
    it("takes over the durable occurrence of a bound routine without a second batch", async () => {
      const { timerId, due, rows, goalId, inspect } = await fixture("routine");
      const payload = { routineId: timerId, scheduledFor: due.toISOString() };
      await assemble(api, true)["routine.wakeup"](payload);
      await assemble(worker, true)["routine.wakeup"](payload);
      expect(await rows()).toHaveLength(1);
      expect(
        await inspect.goalInbox.count({ where: { goalId, kind: "scheduled", state: "attached" } }),
      ).toBe(1);
    });
    async function backupTime(key: string) {
      const { rows } = await queue.query<{ run_at: Date; due: boolean }>(
        "SELECT run_at, run_at <= clock_timestamp() AS due FROM graphile_worker._private_jobs WHERE key = $1",
        [key],
      );
      expect(rows).toHaveLength(1);
      return rows[0]!;
    }

    it.each(["missing", "other Space", "stopping"])(
      "holds a due legacy attempt when the host cannot claim it (%s)",
      async (mode) => {
        const { payload, rows, inspect, spaceId } = await fixture();
        await assemble(api, true)["goal.recover"](payload);
        const [batch] = await rows();
        if (!batch?.runId) throw new Error("An open batch must point to a run");
        const { runId } = batch;
        const generation = String(batch.generation);
        const backup = goalJobKey({ stage: "attempt", workId: runId, generation });
        await jobs.cancel(runJobKey(runId));
        await inspect.$transaction((tx) =>
          createGoalBackups(jobs, () => new Date(0)).dueNowIn(tx, "attempt", runId, generation),
        );
        const timing = await backupTime(backup.key);
        expect(timing.due).toBe(true);
        const lease = () =>
          inspect.run.findUniqueOrThrow({
            where: { id: runId },
            select: { status: true, leaseOwner: true, leaseFence: true, leaseExpiresAt: true },
          });
        const before = await lease();
        expect(before.status).toBe("queued");
        const modelRun = vi.fn();
        const reader = { spaceId, select: vi.fn(async () => null), settle: vi.fn(async () => {}) };
        const hostReader = mode === "other Space" ? { ...reader, spaceId: randomUUID() } : reader;
        const held = assemble(
          worker,
          true,
          jobs,
          { spaceId },
          mode === "missing" ? undefined : hostReader,
          modelRun,
          mode === "stopping" ? AbortSignal.abort() : undefined,
        );
        await expect(held["goal.recover"](backup.payload)).rejects.toMatchObject({ held: true });
        expect(await backupTime(backup.key)).toEqual(timing);
        expect(await count(runJobKey(runId))).toBe(0);
        expect(await lease()).toEqual(before);
        expect(await inspect.attempt.count({ where: { runId } })).toBe(0);
        expect(reader.select).not.toHaveBeenCalled();
        expect(modelRun).not.toHaveBeenCalled();
      },
    );

    it.each(["started", "refused", "throws"] as const)(
      "dispatches a due queued attempt through takeOver (%s)",
      async (outcome) => {
        const { payload, rows, inspect } = await fixture();
        await assemble(api, true)["goal.recover"](payload);
        const [batch] = await rows();
        if (!batch?.runId) throw new Error("An open batch must point to a run");

        const { runId, generation } = batch;
        await jobs.cancel(runJobKey(runId));
        const attempt = goalJobKey({
          stage: "attempt",
          workId: runId,
          generation: generation.toString(),
        });
        await inspect.$transaction((tx) =>
          createGoalBackups(jobs, () => new Date(0)).dueNowIn(
            tx,
            "attempt",
            runId,
            attempt.payload.generation,
          ),
        );
        expect((await backupTime(attempt.key)).due).toBe(true);
        const run = await inspect.run.findUniqueOrThrow({ where: { id: runId } });
        expect(run.status).toBe("queued");

        const failure = new Error("takeOver failed");
        const takeOver = vi.fn(async (_expected: Readonly<GoalAttemptStart>) => {
          if (outcome === "throws") throw failure;
          return outcome === "started";
        });
        const recover = assemble(worker, true, jobs, { takeOver })["goal.recover"];
        const { batchId } = await inspect.goalBatch.findUniqueOrThrow({ where: { runId } });
        const expected = expect.objectContaining({
          runId,
          batchId,
          generation: generation.toString(),
          backupKey: attempt.key,
        } satisfies GoalAttemptStart);
        if (outcome === "started") {
          await recover(attempt.payload);
          expect(await count(runJobKey(runId))).toBe(0);
          expect(takeOver).toHaveBeenCalledExactlyOnceWith(expected);
        } else if (outcome === "refused") {
          for (const calls of [1, 2]) {
            const dispatch = recover(attempt.payload);
            await expect(dispatch).rejects.toBeInstanceOf(RetryJobLaterError);
            await expect(dispatch).rejects.toMatchObject({ held: true, delayMs: 60_000 });
            expect(takeOver).toHaveBeenCalledTimes(calls);
            expect(takeOver).toHaveBeenLastCalledWith(expected);
            expect(await count(attempt.key)).toBe(1);
            expect(await count(runJobKey(runId))).toBe(0);
          }
        } else {
          await expect(recover(attempt.payload)).rejects.toBe(failure);
          expect(takeOver).toHaveBeenCalledExactlyOnceWith(expected);
          expect(await count(attempt.key)).toBe(1);
        }
        expect(await count(runJobKey(runId))).toBe(0);
      },
    );

    it.each(["closed batch", "changed generation"] as const)(
      "does not take over an attempt with a %s",
      async (obstacle) => {
        const { payload, rows, inspect, goalId } = await fixture();
        await assemble(api, true)["goal.recover"](payload);
        const [batch] = await rows();
        if (!batch?.runId) throw new Error("An open batch must point to a run");
        const { runId, generation } = batch;
        await jobs.cancel(runJobKey(runId));
        if (obstacle === "closed batch") {
          await inspect.goalBatch.update({ where: { runId }, data: { state: "closed" } });
        } else {
          await inspect.goal.update({
            where: { id: goalId },
            data: { generation: generation + 1n },
          });
        }

        const takeOver = vi.fn(async () => true);
        const { payload: backup } = goalJobKey({
          stage: "attempt",
          workId: runId,
          generation: generation.toString(),
        });
        await assemble(worker, true, jobs, { takeOver })["goal.recover"](backup);
        expect(takeOver).not.toHaveBeenCalled();
        expect(await count(runJobKey(runId))).toBe(0);
      },
    );

    it.each(["timer", "routine"] as const)(
      "publishes the first %s batch through run.continue with takeOver configured",
      async (kind) => {
        const { timerId, due, payload, rows } = await fixture(kind);
        const takeOver = vi.fn(async () => true);
        const enqueue = vi.spyOn(jobs, "enqueue");
        try {
          const handlers = assemble(worker, true, jobs, { takeOver });
          if (kind === "timer") await handlers["goal.recover"](payload);
          else
            await handlers["routine.wakeup"]({
              routineId: timerId,
              scheduledFor: due.toISOString(),
            });
          const batches = await rows();
          expect(batches).toHaveLength(1);
          const runId = batches[0]?.runId;
          if (!runId) throw new Error("An open batch must point to a run");
          expect(await count(runJobKey(runId))).toBe(1);
          expect(enqueue.mock.calls.filter(([job]) => job.name === "run.continue")).toHaveLength(1);
          expect(takeOver).not.toHaveBeenCalled();
        } finally {
          enqueue.mockRestore();
        }
      },
    );

    it("commits the scheduled receipt before publishing across connections", async () => {
      const { timerId, due, rows, goalId, inspect } = await fixture("routine");
      const published: string[] = [];
      class Observer extends GraphileJobPublisher {
        override async enqueueIn(...args: Parameters<JobPublisher["enqueueIn"]>) {
          await super.enqueueIn(...args);
          const [, job] = args;
          if (job.name === "goal.recover" && job.payload.stage === "attempt") {
            expect(await rows()).toEqual([]);
            expect(await inspect.goalInbox.findMany({ where: { goalId } })).toEqual([
              expect.objectContaining({ kind: "scheduled", state: "ready", batchId: null }),
            ]);
          }
        }

        override async enqueue(job: Parameters<JobPublisher["enqueue"]>[0]) {
          if (job.name === "run.continue") {
            const { runId } = job.payload;
            expect(await rows()).toEqual([{ runId, state: "open", generation: 7n }]);
            const batch = await inspect.goalBatch.findUniqueOrThrow({ where: { runId } });
            expect(await inspect.goalInbox.findMany({ where: { goalId } })).toEqual([
              expect.objectContaining({
                kind: "scheduled",
                state: "attached",
                batchId: batch.batchId,
              }),
            ]);
            published.push(runId);
          }
          await super.enqueue(job);
        }
      }
      const publisher = new Observer(queue);
      const input = { routineId: timerId, scheduledFor: due.toISOString() };
      try {
        expect(await rows()).toEqual([]);
        expect(await inspect.goalInbox.count({ where: { goalId } })).toBe(0);
        await assemble(api, true, publisher)["routine.wakeup"](input);
        await assemble(worker, true, publisher)["routine.wakeup"](input);
        const batches = await rows();
        expect(batches).toHaveLength(1);
        const runId = batches[0]?.runId;
        if (!runId) throw new Error("Missing batch run");
        expect(published).toEqual([runId]);
        expect(await count(runJobKey(runId))).toBe(1);
      } finally {
        await publisher.close();
      }
    });
    for (const failure of ["rejected", "unknown", "replaced"] as const) {
      it(`preserves the committed batch and handles a ${failure} continuation`, async () => {
        const { timerId, due, rows, goalId, inspect } = await fixture("routine");
        const published: string[] = [];
        const rejection = new DatabaseError("fixture: statement rejected", 0, "error");
        rejection.code = "42501";
        const error =
          failure === "unknown"
            ? Object.assign(new Error("fixture: connection lost"), { code: "ECONNRESET" })
            : rejection;
        let originalDue: Date | undefined;
        let newerDue: Date | undefined;
        class FailingPublisher extends GraphileJobPublisher {
          override async enqueue(job: Parameters<JobPublisher["enqueue"]>[0]) {
            if (job.name !== "run.continue") return super.enqueue(job);
            const { runId } = job.payload;
            published.push(runId);
            if (published.length === 1) {
              const key = goalJobKey({ stage: "attempt", workId: runId, generation: "7" }).key;
              const future = new Date(Date.now() + 600_000);
              const backups = createGoalBackups(this, () => future);
              if (failure !== "unknown") {
                await inspect.$transaction(async (tx) => {
                  await backups.coverIn(tx, "attempt", runId, "8", 0, 0);
                  if (failure === "replaced")
                    await backups.coverIn(tx, "attempt", runId, "7", 0, 0);
                });
                newerDue = future;
              }
              originalDue = (await backupTime(key)).run_at;
              if (failure === "unknown") await super.enqueue(job);
              throw error;
            }
            await super.enqueue(job);
          }
        }
        const publisher = new FailingPublisher(queue);
        const input = { routineId: timerId, scheduledFor: due.toISOString() };
        const first = assemble(api, true, publisher);
        const second = assemble(worker, true, publisher);
        try {
          await expect(first["routine.wakeup"](input)).rejects.toBe(error);
          const batches = await rows();
          expect(batches).toEqual([{ runId: published[0], state: "open", generation: 7n }]);
          const runId = published[0]!;
          const backup = goalJobKey({ stage: "attempt", workId: runId, generation: "7" });
          const runKey = runJobKey(runId);
          const timing = await backupTime(backup.key);
          expect(timing.due).toBe(failure === "rejected");
          if (failure !== "rejected") {
            expect(timing.run_at).toEqual(originalDue);
            if (failure === "unknown") expect(await count(runKey)).toBe(1);
          }
          if (newerDue) {
            const newer = goalJobKey({ stage: "attempt", workId: runId, generation: "8" });
            expect(await backupTime(newer.key)).toEqual({ run_at: newerDue, due: false });
          }
          if (failure !== "rejected") return;

          expect(await count(runKey)).toBe(0);
          const inbox = await inspect.goalInbox.findFirstOrThrow({ where: { goalId } });
          // Simulate a different occurrence already received before its handler retries.
          const retry = { ...input, scheduledFor: new Date(due.getTime() - 60_000).toISOString() };
          await inspect.goalInbox.create({
            data: {
              ...inbox,
              seq: inbox.seq + 1n,
              eventKey: routineTimerNonce(timerId, retry.scheduledFor),
              state: "ready",
              batchId: null,
            },
          });
          await second["routine.wakeup"](input);
          await second["routine.wakeup"](retry);
          expect(await rows()).toEqual(batches);
          expect(await inspect.goalInbox.count({ where: { goalId, state: "ready" } })).toBe(1);
          expect(published).toEqual([runId]);
          expect(await count(runKey)).toBe(0);

          await expect(second["goal.recover"](backup.payload)).rejects.toMatchObject({
            held: true,
          });
          expect(await count(runKey)).toBe(1);
          await expect(first["goal.recover"](backup.payload)).rejects.toMatchObject({ held: true });
          expect(published).toEqual([runId, runId, runId]);
          expect(await count(runKey)).toBe(1);

          const run = await inspect.run.findUniqueOrThrow({ where: { id: runId } });
          const claimDeps = { prisma: inspect, jobs: publisher } as unknown as Parameters<
            typeof claimRun
          >[0];
          const claimAndStart = async (owner: string) => {
            const claim = await claimRun(claimDeps, run, owner);
            if (!claim) return;
            expect(claim.backupKey).toBe(backup.key);
            return startAttempt(inspect, runId, { workerId: owner, fence: claim.fence });
          };
          const original = await inspect.goalBatch.findUniqueOrThrow({ where: { runId } });
          expect(
            await claimRun(claimDeps, run, "stale", {
              batchId: original.batchId,
              generation: "6",
            }),
          ).toBeUndefined();
          const attempts = await Promise.all([claimAndStart("first"), claimAndStart("replay")]);
          expect(attempts.filter(Boolean)).toHaveLength(1);
          await second["goal.recover"](backup.payload);
          expect(published).toHaveLength(3);
          expect(await count(runKey)).toBe(1);
          expect(await inspect.attempt.count({ where: { runId } })).toBe(1);
          expect(await inspect.run.count({ where: { id: runId, leaseFence: 1 } })).toBe(1);
          expect(await inspect.goalInbox.count({ where: { goalId, state: "attached" } })).toBe(1);
          expect(await rows()).toEqual(batches);
        } finally {
          await publisher.close();
        }
      });
    }
  },
);
