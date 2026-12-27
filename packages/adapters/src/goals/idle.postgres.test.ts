import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import type { PrismaClient } from "@rakazo/db";
import {
  asSystem,
  createDb,
  createThreadEvents,
  provisionMessagingIdentity,
  runAsSystem,
} from "@rakazo/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { InMemoryRealtimeFanout } from "../notifications/realtime.js";
import { createRunRuntime } from "../runs/assembly/run-runtime.js";
import { createRunExecutor } from "../runs/executor/executor.js";
import { GraphileJobPublisher } from "../runs/wakeups/wakeup.js";
import { LocalArtifactStore } from "../storage/artifacts.js";
import { offlineMeteringKey } from "./model-trial-input.js";
import { createStartBatch } from "./start-batch.js";

type RuntimeInput = Parameters<typeof createRunRuntime>;
const url = process.env.DATABASE_URL;
const describePostgres = process.env.VERIFY_DATABASE === "1" && url ? describe : describe.skip;
const scheduledAt = new Date("2026-01-15T09:00:00Z");
const everyMinutes = 60;
const interval = everyMinutes * 60_000;

describePostgres("idle watch to one bounded goal model call (PostgreSQL)", () => {
  let db: ReturnType<typeof createDb>;
  let system: PrismaClient;
  let writer: ReturnType<typeof createDb>;
  const spaces: string[] = [];
  const users: string[] = [];
  const addresses: string[] = [];

  beforeAll(() => {
    db = createDb(url!);
    writer = createDb(url!, { encryptContent: true });
    system = asSystem(db.prisma);
  });

  afterAll(async () => {
    try {
      await system.goal.deleteMany({ where: { spaceId: { in: spaces } } });
      await system.routine.deleteMany({ where: { spaceId: { in: spaces } } });
      await system.messagingIdentity.deleteMany({ where: { address: { in: addresses } } });
      await system.organization.deleteMany({ where: { id: { in: spaces } } });
      await system.user.deleteMany({ where: { id: { in: users } } });
    } finally {
      await db.prisma.$disconnect();
      await db.pool.end();
      await writer.prisma.$disconnect();
      await writer.pool.end();
    }
  });

  async function fixture(authorized = true) {
    const id = randomUUID();
    // Each case owns its Space so even a Task left without a Run is visible.
    const address = `goal-routine-${randomUUID()}@rakazo.test`;
    const { spaceId, userId, botId, threadId } = await runAsSystem("goal routine fixture", () =>
      provisionMessagingIdentity(db.prisma, { provider: "email", address }),
    );
    spaces.push(spaceId);
    users.push(userId);
    addresses.push(address);
    const member = await system.spaceMember.findFirstOrThrow({ where: { spaceId, userId } });
    const chat = await system.thread.create({
      data: { spaceId, userId, memberUserId: userId, memberBotId: botId },
    });
    const connection = await system.connection.create({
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
    await system.goal.create({
      data: {
        id: goalId,
        spaceId,
        ownerId: userId,
        membershipId: member.id,
        botId,
        threadId: chat.id,
        creationKey: goalId,
        creationHash: `hash-${goalId}`,
        instructionRef: `instruction-${goalId}`,
        policyRef: "read",
      },
    });
    await system.routine.create({
      data: {
        id,
        spaceId,
        userId,
        botId,
        threadId,
        name: "Report",
        prompt: "Check reports",
        crons: [],
        watch: { kind: "http", url: "https://example.com/status", everyMinutes },
        timezone: "UTC",
        active: true,
        nextRunAt: scheduledAt,
      },
    });
    await system.goalSource.create({
      data: {
        goalId,
        sourceId: id,
        routineId: id,
        bindingRef: connection.id,
        epoch: 2n,
        mode: "append",
        enabled: true,
      },
    });
    const body = (version: string, amountMinor: string) =>
      JSON.stringify({ protocol: "synthetic-quote-v1", currency: "USD", version, amountMinor });
    let allowedVersion = "1";
    let response = new Response(body("1", "2450"));
    const quoteSubscriptionFor: NonNullable<
      import("../routines/routine-watch.js").RoutineWatchDeps["quoteSubscriptionFor"]
    > = (target) => {
      if (
        target.routineId !== id ||
        target.spaceId !== spaceId ||
        target.userId !== userId ||
        target.botId !== botId ||
        target.url !== "https://example.com/status"
      )
        return;
      return {
        protocol: "synthetic-quote-v1",
        currency: "USD",
        minorDigits: 2,
        quoteVersion: allowedVersion,
        goalId,
        sourceId: id,
        bindingRef: connection.id,
        epoch: 2n,
      };
    };
    let signals = 0;
    const signal = async () => {
      signals++;
    };
    function worker(client: ReturnType<typeof createDb>, jobs: GraphileJobPublisher) {
      let clock = scheduledAt;
      const executor = createRunExecutor({
        prisma: client.prisma,
        ...(authorized ? { quoteSubscriptionFor } : {}),
        jobs: {
          enqueue: async () => {},
          enqueueIn: jobs.enqueueIn.bind(jobs),
          cancelIn: jobs.cancelIn.bind(jobs),
          cancel: async () => {},
          close: async () => {},
        },
        events: { notify: signal, publishSpaceChange: signal },
        now: () => clock,
        http: {
          fetch: async () => response.clone(),
          resolveHostname: async () => [{ address: "203.0.113.10", family: 4 }],
        },
      } as unknown as Parameters<typeof createRunExecutor>[0]);
      return async (instant: Date) => {
        clock = new Date(instant.getTime() + 1_000);
        return runAsSystem("wake an offline watch", () =>
          executor.wakeRoutine(id, instant.toISOString()),
        );
      };
    }
    const stored = async () => ({
      signals,
      routine: await system.routine.findUniqueOrThrow({ where: { id } }),
      inbox: await system.goalInbox.findMany({ where: { goalId } }),
      batches: await system.goalBatch.count({ where: { goalId } }),
      usage: await system.usageRecord.count({ where: { spaceId } }),
      deliveries: await system.goalOutbox.count({ where: { goalId } }),
      devices: await system.deviceInvocation.count({ where: { spaceId } }),
      computerRuns: await system.computerRun.count({ where: { spaceId } }),
      leases: await system.computerExecutionLease.count({ where: { computer: { spaceId } } }),
      running: await system.computer.count({ where: { spaceId, runningSince: { not: null } } }),
      runs: await system.run.count({ where: { spaceId } }),
      tasks: await system.task.count({ where: { spaceId } }),
    });
    return {
      id,
      goalId,
      spaceId,
      userId,
      memberId: member.id,
      bindingRef: connection.id,
      stored,
      worker,
      changeQuote() {
        allowedVersion = "2";
        response = new Response(body("2", "2600"));
      },
      async resume(instant: Date) {
        await system.routine.update({ where: { id }, data: { active: true, nextRunAt: instant } });
      },
    };
  }

  function next(instant: Date) {
    return new Date(instant.getTime() + 1_000 + interval);
  }

  it("records an ordinary changed occurrence without a quote when the host grants no authority", async () => {
    const f = await fixture(false);
    const jobs = new GraphileJobPublisher(writer.pool);
    try {
      const wake = f.worker(writer, jobs);
      await wake(scheduledAt);
      f.changeQuote();
      const changedAt = next(scheduledAt);
      expect(await wake(changedAt)).toMatchObject({ receipt: { code: "accepted", seq: 1n } });
      expect(await wake(changedAt)).toBeUndefined();
      expect(await system.goalInboxQuoteSnapshot.count({ where: { goalId: f.goalId } })).toBe(0);
      expect(await f.stored()).toMatchObject({ inbox: [{ seq: 1n }], usage: 0, deliveries: 0 });
    } finally {
      await jobs.close();
    }
  });

  it("keeps 168 hours quiet, then interprets the original changed input once", async () => {
    const f = await fixture();
    const jobs = new GraphileJobPublisher(writer.pool);
    const realtime = new InMemoryRealtimeFanout();
    const dir = await mkdtemp(join(tmpdir(), "idle-goal-"));
    try {
      const wake = f.worker(writer, jobs);
      await wake(scheduledAt);
      let at = scheduledAt;
      for (let hour = 0; hour < 168; hour++) {
        at = next(at);
        expect(await wake(at)).toBeUndefined();
      }
      expect(await f.stored()).toMatchObject({
        inbox: [],
        runs: 0,
        batches: 0,
        tasks: 0,
        usage: 0,
        deliveries: 0,
        signals: 0,
      });
      f.changeQuote();
      const changedAt = next(at);
      expect(await wake(changedAt)).toMatchObject({ receipt: { code: "accepted", seq: 1n } });
      expect(await wake(changedAt)).toBeUndefined();
      const before = await f.stored();
      expect(before.inbox).toHaveLength(1);
      const [input] = before.inbox;
      expect(input).toMatchObject({ sourceId: f.id, epoch: 2n, kind: "scheduled", seq: 1n });
      const { eventKey, payloadHash, seq } = input!;
      expect(await system.goalInboxQuoteSnapshot.count({ where: { goalId: f.goalId, seq } })).toBe(
        1,
      );
      const batch = await runAsSystem("start the original watched input", () =>
        writer.prisma.$transaction((tx) =>
          createStartBatch(jobs).startBatchIn(tx, {
            goalId: f.goalId,
            eventKey,
            generation: "1",
            stage: "attempt",
          }),
        ),
      );
      if (!("runId" in batch)) throw new Error("Expected the watch batch");
      const { runId, backupKey } = batch;
      const { batchId } = await system.goalBatch.findUniqueOrThrow({ where: { runId } });
      const workerId = `${hostname()}:${process.pid}`;
      const metering = {
        payerRef: f.spaceId,
        fundingSource: "operator" as const,
        priceVersion: "fixture-price",
        upperMicros: 4n,
        window: { startsAt: new Date(0), endsAt: new Date(8e12), capMicros: 10n, currency: "USD" },
      };
      const runtime = createRunRuntime(
        {
          dataDir: dir,
          defaultProvider: "fake",
          defaultModel: "example",
          webOrigin: "http://localhost:5173",
          encryptionKey: "test-key",
        } as RuntimeInput[0],
        { stack: { connector: {} }, integrationSettings: {} } as unknown as RuntimeInput[1],
        {
          pageRevisionRuntime: {},
          billingEnabled: true,
          prisma: writer.prisma,
          jobs,
          events: createThreadEvents(writer.prisma, realtime),
          secrets: [],
          realtime,
          artifacts: new LocalArtifactStore(dir),
          runtime: {
            run() {
              throw new Error("ordinary model loop");
            },
          },
          goalOfflineHost: {
            currentOfflineMetering: new Map([[offlineMeteringKey(f.spaceId, f.goalId), metering]]),
            limits: { maxOutputTokens: 128, timeoutMs: 5000 },
            nextClaim: {
              kind: "offline",
              scope: {
                goalId: f.goalId,
                userId: f.userId,
                memberId: f.memberId,
                spaceId: f.spaceId,
                batchId,
                runId,
                workerId,
                fence: 1,
                generation: 1n,
                grantEpoch: 1n,
                source: { seq, payloadHash, stepKey: JSON.stringify([f.id, "2", String(seq)]) },
              },
              metering,
              fixtureResponse: "A changed offline quote.",
              quoteDraftKeys: writer.contentKeys,
            },
          },
          goalTrial: {
            spaceId: f.spaceId,
            producer: 1,
            api: 1,
            worker: 1,
            allowedTools: ["read"],
            quoteKeys: writer.contentKeys,
            read() {
              throw new Error("The sealed quote must not fall back to the ordinary read");
            },
          },
        } as unknown as RuntimeInput[2],
      );
      try {
        if (!runtime.goal) throw new Error("Expected the restricted runtime");
        const intent = { runId, batchId, generation: "1", backupKey };
        await runtime.goal.startAttempt(intent);
        await runtime.goal.startAttempt(intent);
      } finally {
        runtime.disposeGoalWakes();
      }
      const usage = await system.usageRecord.findMany({ where: { runId } });
      expect(usage).toMatchObject([
        { model: "offline-fixture", callId: expect.stringMatching(/^goal-offline:/) },
      ]);
      expect(await system.goalReservation.findMany({ where: { goalId: f.goalId } })).toMatchObject([
        { callId: usage[0]!.callId, state: "unknown", upperMicros: 4n },
      ]);
      expect(await system.goal.findUnique({ where: { id: f.goalId } })).toMatchObject({
        phase: "idle",
        resultVersion: 1n,
        checkpointVersion: 2n,
      });
      expect(await f.stored()).toMatchObject({
        inbox: [{ seq, eventKey, state: "applied" }],
        batches: 1,
        runs: 1,
        usage: 1,
        deliveries: 0,
      });
    } finally {
      await jobs.close();
      await realtime.close();
      await rm(dir, { recursive: true, force: true });
    }
  });
});
