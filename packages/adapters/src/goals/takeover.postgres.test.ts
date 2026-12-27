import { deepStrictEqual } from "node:assert";
import { createHash, randomUUID } from "node:crypto";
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
  receiveIn,
  runAsSystem,
  runAsTenant,
} from "@rakazo/db";
import { readPrivateGoalDraft } from "@rakazo/db/goal-private-draft";
import { prepareQuoteSnapshotKeys, storeQuoteSnapshotIn } from "@rakazo/db/goal-quote-snapshot";
import { unwrapJobPayload } from "@rakazo/logging";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { InMemoryRealtimeFanout } from "../notifications/realtime.js";
import { createRunRuntime } from "../runs/assembly/run-runtime.js";
import { renewRunLease } from "../runs/lifecycle/run-lifecycle.js";
import { GraphileJobPublisher } from "../runs/wakeups/wakeup.js";
import { LocalArtifactStore } from "../storage/artifacts.js";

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

    function host(database: typeof api, goalTrial: GoalTrial) {
      const realtime = new InMemoryRealtimeFanout();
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
          jobs,
          events: createThreadEvents(database.prisma, realtime),
          realtime,
          runtime: { run: modelRun },
          pageRevisionRuntime: {},
          artifacts: new LocalArtifactStore(dataDir),
          billingEnabled: true,
          goalTrial,
        } as unknown as RuntimeParams[2],
      );
      disposers.push(async () => {
        runtime.disposeGoalWakes();
        await realtime.close();
      });
      const recover = runtime.jobHandlers["goal.recover"];
      if (!recover) throw new Error("Missing goal.recover handler");
      return { recover, runtime };
    }

    async function identity() {
      const address = `${randomUUID()}@example.test`;
      const owner = await runAsSystem("prepare goal runtime fixture", () =>
        provisionMessagingIdentity(api.prisma, { provider: "email", address }),
      );
      identities.push(owner);
      return owner;
    }

    async function quoteFixture() {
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
      return { spaceId, userId, goalId, sourceId, bindingRef };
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
      const { spaceId, userId, goalId, sourceId, bindingRef } = await quoteFixture();
      const encrypted = createDb(url!, { encryptContent: true });
      disposers.push(async () => {
        await encrypted.prisma.$disconnect();
        await encrypted.pool.end();
      });
      const binding = { goalId, sourceId, epoch: "1" };
      const { opened, quotes } = await runAsSystem(
        "seal an existing multi-quote batch",
        async () => {
          const keys = await prepareQuoteSnapshotKeys(encrypted.prisma, spaceId, "write");
          return encrypted.prisma.$transaction(async (tx) => {
            const quotes = [];
            for (const [index, quoteMicros] of ["12345", "12345", "12346"].entries()) {
              const eventKey = `quote-${index + 1}`;
              const payloadHash = createHash("sha256")
                .update(`${eventKey}:${quoteMicros}`)
                .digest("hex");
              const receipt = await receiveIn(tx, binding, {
                goalId,
                sourceId,
                sourceEpoch: binding.epoch,
                eventKey,
                payloadHash,
                payloadRef: `sha256:${payloadHash}`,
                kind: "change",
                receivedAt: new Date().toISOString(),
                stream: { mode: "append" },
              });
              if (receipt.code !== "accepted" || receipt.state !== "ready")
                throw new Error("Expected a new ready quote");
              const { seq } = receipt;
              const row = {
                goalId,
                sourceId,
                bindingRef,
                spaceId,
                userId,
                seq,
                epoch: 1n,
                eventKey,
                payloadHash,
              };
              await storeQuoteSnapshotIn(keys, tx, row, {
                quoteMicros,
                quoteVersion: String(index + 1),
                currency: "USD",
              });
              quotes.push({ sourceId, epoch: row.epoch, seq, eventKey, payloadHash, quoteMicros });
            }
            // Live ingress separates quotes. This is the existing multi-quote batch from X0222.
            return { opened: await openBatchIn(tx, goalId, "7"), quotes };
          });
        },
      );
      if (!("runId" in opened)) throw new Error("An authorized quote batch must open");

      const options = { ...trial(spaceId), quoteKeys: encrypted.contentKeys };
      const backup = goalJobKey({ stage: "attempt", workId: opened.runId, generation: "7" });
      const intent = {
        runId: opened.runId,
        batchId: opened.batchId,
        generation: "7",
        backupKey: backup.key,
      };
      return { encrypted, goalId, spaceId, userId, opened, options, backup, intent, quotes };
    }

    function parkAfterCommit(database: typeof api, accepts: (stepKey: string) => boolean) {
      const parked = deferred<void>();
      const release = deferred<void>();
      let stopped = false;
      const prisma = new Proxy(database.prisma, {
        get(target, key, receiver) {
          const original = Reflect.get(target, key, receiver);
          if (key !== "$transaction") return original;
          return async (...args: unknown[]) => {
            const result = await Reflect.apply(original, target, args);
            if (
              !stopped &&
              result &&
              typeof result === "object" &&
              "stepKey" in result &&
              typeof result.stepKey === "string" &&
              accepts(result.stepKey)
            ) {
              stopped = true;
              parked.resolve();
              await release.promise;
            }
            return result;
          };
        },
      });
      return { database: { ...database, prisma }, parked, release };
    }

    async function attemptJobs(runId: string) {
      const { rows } = await worker.pool.query<{
        id: string;
        key: string;
        task: string;
        payload: unknown;
        runAt: Date;
        attempts: number;
        lockedAt: Date | null;
        now: Date;
      }>(
        `SELECT j.id::text AS id, j.key, t.identifier AS task, j.payload, j.run_at AS "runAt", j.attempts,
                j.locked_at AS "lockedAt", clock_timestamp() AS now
         FROM graphile_worker._private_jobs j
         JOIN graphile_worker._private_tasks t ON t.id = j.task_id
         WHERE starts_with(j.key, $1)`,
        [`goal.job:["attempt","${runId}",`],
      );
      return rows;
    }

    async function attemptBackup(
      backup: ReturnType<typeof goalJobKey>,
      leaseExpiresAt: Date | null,
    ) {
      const rows = await attemptJobs(backup.payload.workId);
      expect(rows, "expected one persisted attempt backup").toHaveLength(1);
      const job = rows[0]!;
      const { payload } = unwrapJobPayload(job.payload);
      expect(job).toMatchObject({
        key: backup.key,
        task: "goal.recover",
        attempts: 0,
        lockedAt: null,
      });
      deepStrictEqual(payload, backup.payload);
      expect(leaseExpiresAt).not.toBeNull();
      expect(job.runAt.getTime()).toBe(leaseExpiresAt!.getTime() + 30_000);
      return { ...job, payload };
    }

    async function checkQuotes({
      encrypted,
      goalId,
      spaceId,
      userId,
      opened,
      quotes,
    }: Awaited<ReturnType<typeof threeQuotes>>) {
      const evidence = await inspect.goalCheckpoint.findMany({
        where: { goalId },
        orderBy: { version: "asc" },
      });
      const drafts = await inspect.goalPrivateDraft.findMany({
        where: { goalId },
        orderBy: { ref: "asc" },
      });
      expect(evidence).toHaveLength(3);
      expect(drafts).toHaveLength(3);
      const batch = await inspect.goalBatch.findUniqueOrThrow({ where: { runId: opened.runId } });
      expect(batch).toMatchObject({
        goalId,
        batchId: opened.batchId,
        generation: 7n,
        state: "closed",
      });
      const inbox = await inspect.goalInbox.findMany({
        where: { goalId },
        orderBy: { seq: "asc" },
      });
      expect(inbox).toHaveLength(3);
      const refs: string[] = [];
      for (const [index, { quoteMicros, ...event }] of quotes.entries()) {
        expect(inbox[index]).toMatchObject({
          ...event,
          batchId: opened.batchId,
          state: "applied",
          generation: 7n,
        });
        const stepKey = JSON.stringify([event.sourceId, String(event.epoch), String(event.seq)]);
        const content = JSON.stringify([goalId, stepKey, quoteMicros]);
        const checkpoint = evidence[index]!;
        const { artifactRef } = checkpoint.progress as { artifactRef: string };
        expect(checkpoint).toMatchObject({
          batchId: opened.batchId,
          generation: 7n,
          version: BigInt(index + 1),
          stepKey,
          progress: {
            artifactRef,
            digest: createHash("sha256").update(content).digest("hex"),
          },
        });
        expect(
          drafts.filter((draft) => draft.ref === artifactRef && draft.stepKey === stepKey),
        ).toHaveLength(1);
        refs.push(artifactRef);
        const owner = { spaceId, userId };
        expect(
          await runAsTenant(owner, () =>
            readPrivateGoalDraft(encrypted.prisma, encrypted.contentKeys, owner, {
              goalId,
              ref: artifactRef,
            }),
          ),
        ).toBe(content);
      }
      expect(new Set(refs).size).toBe(3);
      const goal = await inspect.goal.findUniqueOrThrow({ where: { id: goalId } });
      expect(goal).toMatchObject({ resultVersion: 1n, checkpointVersion: evidence[2]!.version });
      expect(evidence.filter(({ version }) => version === goal.checkpointVersion)).toEqual([
        evidence[2],
      ]);
      return { evidence, drafts, goal };
    }

    it("ignores a replayed recovery job after the three-quote batch completes", async () => {
      const fixture = await threeQuotes();
      const { encrypted, goalId, opened, options, backup, intent } = fixture;
      const original = parkAfterCommit(encrypted, () => true);
      const owner = host(original.database, options);
      const running = owner.runtime.goal!.startAttempt(intent);
      let job: Awaited<ReturnType<typeof attemptBackup>>;
      try {
        await Promise.race([
          original.parked.promise,
          running.then(() => {
            throw new Error("Owner returned before p1");
          }),
        ]);
        const active = await inspect.run.findUniqueOrThrow({ where: { id: opened.runId } });
        job = await attemptBackup(backup, active.leaseExpiresAt);
      } finally {
        original.release.resolve();
        await running;
      }
      expect(
        await attemptJobs(opened.runId),
        "completion left an attempt backup before replay",
      ).toEqual([]);
      const run = await inspect.run.findUniqueOrThrow({
        where: { id: opened.runId },
        include: { attempts: true },
      });
      expect(run.status).toBe("completed");
      expect(run.attempts).toHaveLength(1);
      const completed = await checkQuotes(fixture);

      const replacement = host(encrypted, options);
      await replacement.recover(job.payload);

      expect(
        await inspect.run.findUniqueOrThrow({
          where: { id: opened.runId },
          include: { attempts: true },
        }),
      ).toEqual(run);
      expect(
        await inspect.goalPrivateDraft.findMany({ where: { goalId }, orderBy: { ref: "asc" } }),
      ).toEqual(completed.drafts);
      expect(
        await inspect.goalCheckpoint.findMany({ where: { goalId }, orderBy: { version: "asc" } }),
      ).toEqual(completed.evidence);
      expect(await inspect.goal.findUniqueOrThrow({ where: { id: goalId } })).toEqual(
        completed.goal,
      );
      expect(await attemptJobs(opened.runId)).toEqual([]);
    }, 90_000);

    it("takes over three sealed quotes after the original lease naturally expires", async () => {
      const fixture = await threeQuotes();
      const { encrypted, goalId, spaceId, userId, opened, options, backup, intent } = fixture;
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
      const observedDatabase = { ...encrypted, prisma: observed };
      const originalHost = parkAfterCommit(observedDatabase, () => true);
      const owner = host(originalHost.database, options);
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
        const scheduled = await attemptBackup(backup, initial.leaseExpiresAt);
        expect(initial.leaseExpiresAt!.getTime()).toBeGreaterThan(scheduled.now.getTime());
        await new Promise((resolve) =>
          setTimeout(resolve, scheduled.runAt.getTime() - scheduled.now.getTime() + 100),
        );
        const due = await attemptBackup(backup, initial.leaseExpiresAt);
        expect(due.id).toBe(scheduled.id);
        expect(due.runAt).toEqual(scheduled.runAt);
        expect(due.payload).toEqual(scheduled.payload);
        const expired = due.now > initial.leaseExpiresAt!;
        expect(expired).toBe(true);
        expect(due.now.getTime()).toBeGreaterThanOrEqual(due.runAt.getTime());
        const replacement = parkAfterCommit(
          observedDatabase,
          (stepKey) => stepKey !== first[0]!.stepKey,
        );
        const a = host(replacement.database, options);
        const b = host(replacement.database, options);
        const recovered = Promise.allSettled([a.recover(due.payload), b.recover(due.payload)]);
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
          expect(before.leaseOwner).toBe(initial.leaseOwner);
          const second = await inspect.goalCheckpoint.findMany({
            where: { goalId },
            orderBy: { version: "asc" },
          });
          expect(second).toHaveLength(2);
          expect(second[0]).toEqual(first[0]);
          expect(reads).toEqual([1n, 2n]);
          const replacementAttempt = await inspect.attempt.findFirstOrThrow({
            where: { runId: opened.runId, fence: before.leaseFence },
          });
          expect(replacementAttempt.startedAt.getTime()).toBeGreaterThanOrEqual(
            due.runAt.getTime(),
          );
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
              { prisma: staleClient, jobs } as unknown as Parameters<typeof renewRunLease>[0],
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
            oldLeaseExpiresAt: initial.leaseExpiresAt,
            backupRunAt: due.runAt,
            dispatchDbTime: due.now,
            newAttemptStartedAt: replacementAttempt.startedAt,
            expired,
            oldWrittenRows,
          });
          expect(oldWrittenRows, "old lease renewal changed run rows").toBe(0);
          expect(renewed).toBe(false);
          expect(after.leaseExpiresAt).toEqual(before.leaseExpiresAt);
          originalHost.release.resolve();
          await old;
          expect(await inspect.run.findUniqueOrThrow({ where: { id: opened.runId } })).toEqual(
            before,
          );
          expect(
            await inspect.goalBatch.findUniqueOrThrow({ where: { runId: opened.runId } }),
          ).toMatchObject({
            batchId: opened.batchId,
            state: "open",
          });
          expect(
            await inspect.goalCheckpoint.findMany({
              where: { goalId },
              orderBy: { version: "asc" },
            }),
          ).toEqual(second);
          expect(reads).toEqual([1n, 2n]);
          expect(await inspect.goalPrivateDraft.count({ where: { goalId } })).toBe(2);
        } finally {
          replacement.release.resolve();
          await recovered;
        }
        expect(await recovered).toEqual([
          { status: "fulfilled", value: undefined },
          { status: "fulfilled", value: undefined },
        ]);
        expect(
          await attemptJobs(opened.runId),
          "takeover completion left an attempt backup",
        ).toEqual([]);
        const final = await inspect.run.findUniqueOrThrow({
          where: { id: opened.runId },
          include: { attempts: true },
        });
        expect(final).toMatchObject({ status: "completed", leaseFence: initial.leaseFence + 1 });
        expect(final.attempts).toHaveLength(2);
        expect(final.attempts).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ fence: initial.leaseFence, status: "interrupted" }),
            expect.objectContaining({
              fence: initial.leaseFence + 1,
              finishedAt: expect.any(Date),
            }),
          ]),
        );
        const { evidence } = await checkQuotes(fixture);
        expect(evidence[0]).toEqual(first[0]);
        expect(reads).toEqual([1n, 2n, 3n]);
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
