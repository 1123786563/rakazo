import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { createModels, fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai";
import { routineJobKey } from "@rakazo/adapter-kit";
import type { PrismaClient } from "@rakazo/db";
import {
  asSystem,
  createDb,
  createThreadEvents,
  goalChangesTopic,
  IsolationError,
  provisionMessagingIdentity,
  runAsSystem,
  spaceChangesTopic,
  TransactionConflictError,
} from "@rakazo/db";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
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
const changes = [
  "revoked",
  "version",
  "precision",
  "error",
  "both",
  "currency",
  "malformed",
  "unchanged",
  "before-write",
] as const;
type HostChange = (typeof changes)[number];

describePostgres("idle watch to one bounded goal model call (PostgreSQL)", () => {
  let db: ReturnType<typeof createDb>;
  let system: PrismaClient;
  let writer: ReturnType<typeof createDb>;
  let jobs: GraphileJobPublisher;
  const jobKeys: string[] = [];
  const spaces: string[] = [];
  const users: string[] = [];
  const addresses: string[] = [];

  beforeAll(() => {
    db = createDb(url!);
    writer = createDb(url!, { encryptContent: true });
    system = asSystem(db.prisma);
    jobs = new GraphileJobPublisher(writer.pool);
  });

  afterAll(async () => {
    try {
      for (const key of jobKeys) await jobs.cancel(key);
      await system.usageRecord.deleteMany({ where: { spaceId: { in: spaces } } });
      await system.goal.deleteMany({ where: { spaceId: { in: spaces } } });
      await system.routine.deleteMany({ where: { spaceId: { in: spaces } } });
      await system.messagingIdentity.deleteMany({ where: { address: { in: addresses } } });
      await system.organization.deleteMany({ where: { id: { in: spaces } } });
      await system.user.deleteMany({ where: { id: { in: users } } });
    } finally {
      await jobs.close();
      await db.prisma.$disconnect();
      await db.pool.end();
      await writer.prisma.$disconnect();
      await writer.pool.end();
    }
  });

  async function fixture(authorized = true) {
    const id = randomUUID();
    jobKeys.push(routineJobKey(id));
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
    let epoch = 2n;
    let nextEpoch = epoch;
    await system.goalSource.create({
      data: {
        goalId,
        sourceId: id,
        routineId: id,
        bindingRef: connection.id,
        epoch,
        mode: "append",
        enabled: true,
      },
    });
    const body = (version: string, amountMinor: string) =>
      JSON.stringify({ protocol: "synthetic-quote-v1", currency: "USD", version, amountMinor });
    let allowedVersion = "1";
    let response = new Response(body("1", "2450"));
    let changeDuringFetch: HostChange | undefined;
    let hostChange: HostChange | undefined;
    let authorizations = 0;
    let callsAtFetch = 0;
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
      authorizations++;
      if (
        hostChange === "revoked" ||
        hostChange === "unchanged" ||
        hostChange === "malformed" ||
        (hostChange === "before-write" && authorizations > callsAtFetch + 1)
      )
        return;
      if (hostChange === "error") throw new Error(`host-secret ${target.url}`);
      return {
        protocol: "synthetic-quote-v1",
        currency: hostChange === "currency" ? "EUR" : "USD",
        minorDigits: hostChange === "precision" ? 3 : 2,
        quoteVersion: hostChange === "version" || hostChange === "both" ? "3" : allowedVersion,
        goalId,
        sourceId: id,
        bindingRef: connection.id,
        epoch,
      };
    };
    let rebindDuringFetch = false;
    let fetches = 0;
    let signals = 0;
    const signal = async () => {
      signals++;
    };
    let clock = scheduledAt;
    const executor = createRunExecutor({
      prisma: writer.prisma,
      ...(authorized ? { quoteSubscriptionFor } : {}),
      jobs,
      events: { notify: signal, publishSpaceChange: signal },
      now: () => clock,
      http: {
        fetch: async () => {
          fetches++;
          hostChange = changeDuringFetch;
          callsAtFetch = authorizations;
          if (rebindDuringFetch) {
            rebindDuringFetch = false;
            // The in-flight request already has its authorization. Only a fresh fetch sees this epoch.
            const source = await system.goalSource.update({
              where: { routineId: id },
              data: { epoch: { increment: 1n } },
            });
            nextEpoch = source.epoch;
          }
          return response.clone();
        },
        resolveHostname: async () => [{ address: "203.0.113.10", family: 4 }],
      },
    } as unknown as Parameters<typeof createRunExecutor>[0]);
    const wake = async (instant: Date) => {
      epoch = nextEpoch;
      clock = new Date(instant.getTime() + 1_000);
      return runAsSystem("wake an offline watch", () =>
        executor.wakeRoutine(id, instant.toISOString()),
      );
    };
    // Read through the other pool only after the writer has committed or rolled back.
    const stored = async () => ({
      signals,
      routine: await system.routine.findUniqueOrThrow({ where: { id } }),
      inbox: await system.goalInbox.findMany({ where: { goalId } }),
      snapshots: await system.goalInboxQuoteSnapshot.count({ where: { goalId } }),
      backups: (
        await db.pool.query(
          "SELECT id, revision, run_at, payload FROM graphile_worker._private_jobs WHERE key = $1",
          [routineJobKey(id)],
        )
      ).rows,
      batches: await system.goalBatch.count({ where: { goalId } }),
      reservations: await system.goalReservation.count({ where: { goalId } }),
      actions: await system.goalAction.count({ where: { goalId } }),
      toolCalls: await system.event.count({ where: { spaceId, type: "agent.tool.called" } }),
      events: await system.event.count({ where: { spaceId } }),
      messages: await system.message.count({ where: { thread: { spaceId } } }),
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
      wake,
      get fetches() {
        return fetches;
      },
      get authorizations() {
        return authorizations;
      },
      changeQuote(options?: { rebindDuringFetch?: boolean; hostChange?: HostChange }) {
        rebindDuringFetch = options?.rebindDuringFetch ?? false;
        hostChange = undefined;
        changeDuringFetch = options?.hostChange;
        allowedVersion = "2";
        response = new Response(
          changeDuringFetch === "both"
            ? body("3", "2600")
            : changeDuringFetch === "currency"
              ? body("2", "2600").replace("USD", "EUR")
              : changeDuringFetch === "malformed"
                ? "{}"
                : changeDuringFetch === "unchanged"
                  ? body("1", "2450")
                  : body("2", "2600"),
        );
      },
    };
  }

  function next(instant: Date) {
    return new Date(instant.getTime() + 1_000 + interval);
  }

  it("records an ordinary changed occurrence without a quote when the host grants no authority", async () => {
    const f = await fixture(false);
    await f.wake(scheduledAt);
    f.changeQuote();
    const changedAt = next(scheduledAt);
    expect(await f.wake(changedAt)).toMatchObject({ receipt: { code: "accepted", seq: 1n } });
    expect(await f.wake(changedAt)).toBeUndefined();
    expect(await f.stored()).toMatchObject({
      inbox: [{ seq: 1n }],
      snapshots: 0,
      usage: 0,
      deliveries: 0,
    });
  });

  it("rolls back the occurrence if the authorized source is rebound during the HTTP request", async () => {
    const f = await fixture();
    await f.wake(scheduledAt);
    const changedAt = next(scheduledAt);
    const before = await f.stored();
    expect(before).toMatchObject({
      routine: { nextRunAt: changedAt, watchState: { outcome: "baseline" } },
      inbox: [],
      snapshots: 0,
      backups: [{ run_at: changedAt }],
      signals: 0,
    });
    const listener = await db.pool.connect();
    const topics = new Set([goalChangesTopic(f), spaceChangesTopic(f.spaceId)]);
    const received: string[] = [];
    try {
      listener.on("notification", ({ payload }) => {
        if (payload && topics.has(JSON.parse(payload).topic)) received.push(payload);
      });
      await listener.query("LISTEN rakazo_events");
      f.changeQuote({ rebindDuringFetch: true });
      await expect(f.wake(changedAt)).rejects.toThrow(TransactionConflictError);
      expect(f.fetches).toBe(2);
      expect(
        await system.goalSource.findUniqueOrThrow({ where: { routineId: f.id } }),
      ).toMatchObject({
        goalId: f.goalId,
        bindingRef: f.bindingRef,
        epoch: 3n,
      });
      expect(await f.stored()).toEqual(before);
      // A round trip on the listening connection drains notifications from prior commits.
      await listener.query("SELECT 1");
      expect(received).toEqual([]);
    } finally {
      listener.release(true);
    }

    // A new authorization can still consume the original due time exactly once.
    expect(await f.wake(changedAt)).toMatchObject({ receipt: { code: "accepted", seq: 1n } });
    expect(await f.stored()).toMatchObject({
      inbox: [{ sourceId: f.id, epoch: 3n, seq: 1n }],
      snapshots: 1,
      backups: [{ run_at: next(changedAt) }],
    });
  });

  it.each(changes)(
    "rolls back a host-only authorization change during HTTP (%s) and retries with fresh evidence",
    async (hostChange) => {
      const f = await fixture();
      await f.wake(scheduledAt);
      const changedAt = next(scheduledAt);
      const before = await f.stored();
      const checks = f.authorizations;
      const keys = () => system.spaceKey.count({ where: { spaceId: f.spaceId } });
      const keyCount = await keys();
      const source = await system.goalSource.findUniqueOrThrow({ where: { routineId: f.id } });
      f.changeQuote({ hostChange });
      await expect(f.wake(changedAt)).rejects.toThrow(
        hostChange === "error"
          ? /^Could not verify the HTTPS quote subscription\.$/
          : IsolationError,
      );
      expect(f.fetches).toBe(2);
      expect(f.authorizations - checks).toBe(hostChange === "before-write" ? 3 : 2);
      if (hostChange !== "before-write") expect(await keys()).toBe(keyCount);
      expect(await system.goalSource.findUniqueOrThrow({ where: { routineId: f.id } })).toEqual(
        source,
      );
      expect(await f.stored()).toEqual(before);

      f.changeQuote();
      expect(await f.wake(changedAt)).toMatchObject({ receipt: { code: "accepted", seq: 1n } });
      expect(f.fetches).toBe(3);
      expect(await f.stored()).toMatchObject({
        inbox: [{ sourceId: f.id, epoch: 2n, seq: 1n }],
        snapshots: 1,
        backups: [{ run_at: next(changedAt) }],
      });
    },
  );

  it("keeps 168 hours quiet, then interprets the original changed input once", async () => {
    const f = await fixture();
    const realtime = new InMemoryRealtimeFanout();
    const dir = await mkdtemp(join(tmpdir(), "idle-goal-"));
    const { wake } = f;
    const summary = "A changed offline quote.";
    const limits = { maxOutputTokens: 128, timeoutMs: 5000 };
    const offline = fauxProvider({ models: [{ id: "offline-fixture" }] });
    let messages: unknown;
    offline.setResponses([
      (context) => {
        messages = context.messages;
        return fauxAssistantMessage(summary);
      },
    ]);
    // The restricted runtime creates a private collection per claim. Share just its offline
    // transport across the whole watch, leaving claim checks, budgeting and streaming intact.
    const registry: ReturnType<typeof createModels> = Object.getPrototypeOf(createModels());
    const register = registry.setProvider;
    const registration = vi.spyOn(registry, "setProvider").mockImplementation(function (
      this: typeof registry,
      provider,
    ) {
      const watched =
        provider.id === offline.provider.id &&
        provider.getModels().some((model) => model.id === offline.getModel().id);
      register.call(this, watched ? offline.provider : provider);
    });
    try {
      await wake(scheduledAt);
      let at = scheduledAt;
      for (let hour = 0; hour < 168; hour++) {
        at = next(at);
        expect(await wake(at)).toBeUndefined();
      }
      expect(offline.state.callCount).toBe(0);
      expect(f.fetches).toBe(169);
      expect(await f.stored()).toMatchObject({
        routine: { nextRunAt: next(at), watchState: { outcome: "unchanged" } },
        backups: [{ run_at: next(at) }],
        inbox: [],
        snapshots: 0,
        reservations: 0,
        actions: 0,
        toolCalls: 0,
        devices: 0,
        computerRuns: 0,
        leases: 0,
        running: 0,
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
      expect(f.fetches).toBe(170);
      expect(offline.state.callCount).toBe(0);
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
      jobKeys.push(backupKey);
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
            limits,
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
              fixtureResponse: summary,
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
        expect(offline.state.callCount).toBe(1);
        await runtime.goal.startAttempt(intent);
      } finally {
        runtime.disposeGoalWakes();
      }
      expect(offline.state.callCount).toBe(1);
      expect(messages).toMatchObject([{ role: "user", content: "26000000" }]);
      const usage = await system.usageRecord.findMany({ where: { runId } });
      expect(usage).toMatchObject([
        {
          model: "offline-fixture",
          callId: expect.stringMatching(/^goal-offline:/),
          spaceId: f.spaceId,
          userId: f.userId,
          pricingVersion: metering.priceVersion,
          fundingSource: metering.fundingSource,
        },
      ]);
      expect(await system.goalReservation.findMany({ where: { goalId: f.goalId } })).toMatchObject([
        { callId: usage[0]!.callId, state: "unknown", upperMicros: 4n, payerRef: f.spaceId },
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
      registration.mockRestore();
      await realtime.close();
      await rm(dir, { recursive: true, force: true });
    }
  }, 120_000);
});
