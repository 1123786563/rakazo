import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { goalJobKey, messagingReplyJobKey, runJobKey } from "@rakazo/adapter-kit";
import { deferred } from "@rakazo/core/test-async";
import {
  asSystem,
  createDb,
  createThreadEvents,
  openBatchIn,
  provisionMessagingIdentity,
  runAsSystem,
  runAsTenant,
} from "@rakazo/db";
import { prepareQuoteSnapshotKeys, storeQuoteSnapshotIn } from "@rakazo/db/goal-quote-snapshot";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { InMemoryRealtimeFanout } from "../notifications/realtime.js";
import { createRunRuntime } from "../runs/assembly/run-runtime.js";
import { renewRunLease } from "../runs/lifecycle/run-lifecycle.js";
import { RunJobPublisher, RunStarter } from "../runs/wakeups/run-wakeup.js";
import { GraphileJobPublisher } from "../runs/wakeups/wakeup.js";
import { LocalArtifactStore } from "../storage/artifacts.js";
import { createGoalTimers } from "./timer.js";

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

    async function threeQuotes() {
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
          for (const seq of [1n, 2n, 3n]) {
            const row = {
              ...scope,
              seq,
              eventKey: seq === 1n ? scope.eventKey : `quote-${seq}`,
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
          return openBatchIn(tx, goalId, "7");
        });
      });
      if (!("runId" in opened)) throw new Error("An authorized quote batch must open");

      const options = { ...trial(spaceId), quoteKeys: encrypted.contentKeys };
      const backup = goalJobKey({ stage: "attempt", workId: opened.runId, generation: "7" });
      const intent = {
        runId: opened.runId,
        batchId: opened.batchId,
        generation: "7",
        backupKey: backup.key,
      };
      return { encrypted, goalId, spaceId, userId, opened, options, backup, intent };
    }

    it("ignores a replayed recovery job after the three-quote batch completes", async () => {
      const { encrypted, goalId, opened, options, backup, intent } = await threeQuotes();
      const owner = host(encrypted, options, false);
      await owner.runtime.goal!.startAttempt(intent);
      const run = await inspect.run.findUniqueOrThrow({ where: { id: opened.runId } });
      expect(run.status).toBe("completed");
      const drafts = await inspect.goalPrivateDraft.findMany({
        where: { goalId },
        orderBy: { ref: "asc" },
      });
      expect(drafts).toHaveLength(3);

      const replacement = host(encrypted, options, false);
      await replacement.recover(backup.payload);

      expect(await inspect.run.findUniqueOrThrow({ where: { id: opened.runId } })).toEqual(run);
      expect(
        await inspect.goalPrivateDraft.findMany({ where: { goalId }, orderBy: { ref: "asc" } }),
      ).toEqual(drafts);
      expect(await inspect.goalCheckpoint.count({ where: { goalId } })).toBe(3);
      expect(await inspect.goal.findUniqueOrThrow({ where: { id: goalId } })).toMatchObject({
        resultVersion: 1n,
      });
    }, 90_000);

    it("takes over three sealed quotes after the original lease naturally expires", async () => {
      const { encrypted, goalId, spaceId, userId, opened, options, backup, intent } =
        await threeQuotes();
      const reads: bigint[] = [];
      const observed = encrypted.prisma.$extends({
        query: {
          goalInboxQuoteSnapshot: {
            async findUnique({ args, query }) {
              const row = await query(args);
              const key = args.where.goalId_seq;
              if (row && key?.goalId === goalId) reads.push(BigInt(key.seq));
              return row;
            },
          },
        },
      }) as unknown as typeof encrypted.prisma;
      function parkAfterCommit(accepts: (stepKey: string) => boolean) {
        const parked = deferred<void>();
        const release = deferred<void>();
        let stopped = false;
        const prisma = new Proxy(observed, {
          get(target, key, receiver) {
            const original = Reflect.get(target, key, receiver);
            if (key !== "$transaction") return original;
            return async (...args: unknown[]) => {
              const result = await Reflect.apply(original, target, args);
              if (!stopped && typeof result?.stepKey === "string" && accepts(result.stepKey)) {
                stopped = true;
                parked.resolve();
                await release.promise;
              }
              return result;
            };
          },
        });
        return { database: { ...encrypted, prisma }, parked, release };
      }
      const originalHost = parkAfterCommit(() => true);
      const owner = host(originalHost.database, options, false);
      const interval = globalThis.setInterval;
      const timers: ReturnType<typeof setInterval>[] = [];
      const spy = vi.spyOn(globalThis, "setInterval").mockImplementation((fn, ms, ...args) => {
        const timer = interval(fn, ms, ...args);
        if (ms === 60_000) timers.push(timer);
        return timer;
      });
      const old = owner.runtime.goal!.startAttempt(intent);
      try {
        await Promise.race([
          originalHost.parked.promise,
          old.then(() => {
            throw new Error("Owner returned before p1");
          }),
        ]);
        expect(timers).toHaveLength(1);
        for (const timer of timers) clearInterval(timer);
        spy.mockRestore();
        const initial = await inspect.run.findUniqueOrThrow({ where: { id: opened.runId } });
        expect(initial.leaseExpiresAt).not.toBeNull();
        const first = await inspect.goalCheckpoint.findMany({ where: { goalId } });
        expect(first).toHaveLength(1);
        expect(reads).toEqual([1n]);
        const [{ now }] = await inspect.$queryRaw<[{ now: Date }]>`SELECT clock_timestamp() AS now`;
        expect(initial.leaseExpiresAt!.getTime()).toBeGreaterThan(now.getTime());
        await new Promise((resolve) =>
          setTimeout(resolve, initial.leaseExpiresAt!.getTime() - now.getTime() + 100),
        );
        const [{ expired }] = await inspect.$queryRaw<[{ expired: boolean }]>`
          SELECT "leaseExpiresAt" < (clock_timestamp() AT TIME ZONE 'UTC') AS expired FROM runs WHERE id = ${opened.runId}
        `;
        expect(expired).toBe(true);
        const replacement = parkAfterCommit((stepKey) => stepKey !== first[0]!.stepKey);
        const a = host(replacement.database, options, false);
        const b = host(replacement.database, options, false);
        const recovered = Promise.allSettled([
          a.recover(backup.payload),
          b.recover(backup.payload),
        ]);
        try {
          await Promise.race([
            replacement.parked.promise,
            recovered.then(() => {
              throw new Error("Replacement returned before p2");
            }),
          ]);
          const before = await inspect.run.findUniqueOrThrow({ where: { id: opened.runId } });
          expect(before.leaseFence).toBe(initial.leaseFence + 1);
          expect(before.leaseOwner).toBeTruthy();
          expect(initial.leaseOwner).toBeTruthy();
          let oldWrittenRows = 0;
          const staleClient = encrypted.prisma.$extends({
            query: {
              run: {
                async update({ args, query }) {
                  const row = await query(args);
                  if (row.id === opened.runId) oldWrittenRows++;
                  return row;
                },
              },
            },
          }) as unknown as typeof encrypted.prisma;
          const renewed = await runAsTenant({ spaceId, userId }, () =>
            renewRunLease(
              { prisma: staleClient, jobs } as Parameters<typeof renewRunLease>[0],
              { id: opened.runId, trigger: "goal" },
              initial.leaseOwner!,
              initial.leaseFence,
            ),
          );
          const after = await inspect.run.findUniqueOrThrow({ where: { id: opened.runId } });
          // biome-ignore lint/suspicious/noConsole: Report the two lease generations and the committed write count.
          console.info("C33 takeover", {
            oldFence: initial.leaseFence,
            newFence: before.leaseFence,
            expired,
            oldWrittenRows,
          });
          expect(oldWrittenRows, "old lease renewal changed run rows").toBe(0);
          expect(renewed).toBe(false);
          expect(after.leaseExpiresAt).toEqual(before.leaseExpiresAt);
        } finally {
          replacement.release.resolve();
          await recovered;
        }
        const final = await inspect.run.findUniqueOrThrow({
          where: { id: opened.runId },
          include: { attempts: true },
        });
        expect(final).toMatchObject({ status: "completed", leaseFence: initial.leaseFence + 1 });
        expect(final.attempts).toHaveLength(2);
        const evidence = await inspect.goalCheckpoint.findMany({
          where: { goalId },
          orderBy: { version: "asc" },
        });
        expect(evidence).toHaveLength(3);
        expect(evidence[0]).toEqual(first[0]);
        expect(await inspect.goal.findUniqueOrThrow({ where: { id: goalId } })).toMatchObject({
          resultVersion: 1n,
        });
        originalHost.release.resolve();
        await old;
        expect(
          await inspect.goalCheckpoint.findMany({ where: { goalId }, orderBy: { version: "asc" } }),
        ).toEqual(evidence);
        expect(reads).toEqual([1n, 2n, 3n]);
        const current = evidence.at(-1)!;
        const progress = current.progress as { artifactRef: string };
        expect(
          await inspect.goalPrivateDraft.count({
            where: { goalId, stepKey: current.stepKey, ref: progress.artifactRef },
          }),
        ).toBe(1);
        expect(options.read).not.toHaveBeenCalled();
        expect(modelRun).not.toHaveBeenCalled();
      } finally {
        spy.mockRestore();
        for (const timer of timers) clearInterval(timer);
        originalHost.release.resolve();
        await old;
      }
    }, 390_000);
  },
);
