import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { createModels, fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai";
import {
  asSystem,
  createDb,
  createGoalBudgetService,
  createThreadEvents,
  lockGoalForWork,
  provisionMessagingIdentity,
  readBudgetView,
  receiveIn,
  runAsSystem,
  runAsTenant,
} from "@rakazo/db";
import { prepareQuoteSnapshotKeys, storeQuoteSnapshotIn } from "@rakazo/db/goal-quote-snapshot";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { InMemoryRealtimeFanout } from "../notifications/realtime.js";
import { createRunRuntime } from "../runs/assembly/run-runtime.js";
import type { ExecutorDeps } from "../runs/executor/executor-deps.js";
import { startAttempt } from "../runs/lifecycle/run-attempt.js";
import { claimRun } from "../runs/lifecycle/run-lifecycle.js";
import { GraphileJobPublisher } from "../runs/wakeups/wakeup.js";
import { LocalArtifactStore } from "../storage/artifacts.js";
import { normalize } from "./envelope.js";
import { beforeModelCall, reservationBindingOf, sendPermittedModelCall } from "./model-budget.js";
import type { GoalOfflineHost } from "./model-trial-input.js";
import { offlineMeteringKey } from "./model-trial-input.js";
import { createStartBatch } from "./start-batch.js";

type Params = Parameters<typeof createRunRuntime>;
const url = process.env.DATABASE_URL;
const summary = 'A new quote. {"producerCallId":"untrusted"}';
const workerId = `${hostname()}:${process.pid}`;
const realtime = new InMemoryRealtimeFanout();

describe.runIf(process.env.VERIFY_DATABASE === "1" && url)("goal budget race (PostgreSQL)", () => {
  let writer: ReturnType<typeof createDb>;
  let reader: typeof writer;
  let jobs: GraphileJobPublisher;
  let dir: string;
  const spaces: string[] = [];
  const users: string[] = [];
  const addresses: string[] = [];
  const backups: string[] = [];

  beforeAll(async () => {
    writer = createDb(url!, { encryptContent: true });
    reader = createDb(url!);
    jobs = new GraphileJobPublisher(writer.pool);
    dir = await mkdtemp(join(tmpdir(), "offline-goal-"));
  });

  afterAll(async () => {
    try {
      for (const key of backups) await jobs.cancel(key);
      const db = asSystem(writer.prisma);
      await db.usageRecord.deleteMany({ where: { spaceId: { in: spaces } } });
      await db.goal.deleteMany({ where: { spaceId: { in: spaces } } });
      await db.messagingIdentity.deleteMany({ where: { address: { in: addresses } } });
      await db.organization.deleteMany({ where: { id: { in: spaces } } });
      await db.user.deleteMany({ where: { id: { in: users } } });
    } finally {
      await jobs.close();
      await realtime.close();

      for (const db of [writer, reader]) {
        await db.prisma.$disconnect();
        await db.pool.end();
      }
      await rm(dir, { recursive: true, force: true });
    }
  });

  async function fixture() {
    const address = `${randomUUID()}@example.test`;
    const { spaceId, userId, botId } = await runAsSystem("seed a private goal trial", () =>
      provisionMessagingIdentity(writer.prisma, { provider: "email", address }),
    );
    spaces.push(spaceId);
    users.push(userId);
    addresses.push(address);
    const db = asSystem(writer.prisma);
    const inspect = asSystem(reader.prisma);
    const { id: memberId } = await db.spaceMember.findFirstOrThrow({
      where: { spaceId, userId },
    });
    const { id: threadId } = await db.thread.create({
      data: { spaceId, userId, memberUserId: userId, memberBotId: botId },
    });
    const goalId = randomUUID();
    await db.goal.create({
      data: {
        id: goalId,
        creationKey: goalId,
        creationHash: "synthetic",
        ownerId: userId,
        membershipId: memberId,
        spaceId,
        botId,
        threadId,
        instructionRef: "private",
        policyRef: "read",
      },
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
    const sourceId = randomUUID();
    await db.goalSource.create({ data: { goalId, sourceId, bindingRef, mode: "append" } });
    const keys = await runAsSystem("prepare a quote", () =>
      prepareQuoteSnapshotKeys(writer.prisma, spaceId, "write"),
    );
    const bytes = Buffer.from("A synthetic report");
    const binding = { goalId, sourceId, epoch: "1" };
    const open = async (id: string, quoteMicros = "24500000") => {
      const envelope = normalize(
        { ...binding, verified: true, mode: "append" },
        { id, body: bytes.toString() },
      );
      const opened = await runAsSystem("accept the quote and start a real batch", () =>
        writer.prisma.$transaction(async (tx) => {
          await lockGoalForWork(tx, goalId);
          const accepted = await receiveIn(tx, binding, envelope);
          if (accepted.code !== "accepted") throw new Error("missing input");
          const { seq } = accepted;
          await storeQuoteSnapshotIn(
            keys,
            tx,
            {
              goalId,
              sourceId,
              spaceId,
              userId,
              seq,
              epoch: 1n,
              bindingRef,
              eventKey: envelope.eventKey,
              payloadHash: envelope.payloadHash,
            },
            { quoteMicros, currency: "USD", quoteVersion: String(seq) },
          );
          const batch = await createStartBatch(jobs).startBatchIn(tx, {
            goalId,
            eventKey: envelope.eventKey,
            generation: "1",
            stage: "attempt",
          });
          if (!("runId" in batch)) throw new Error("no batch");
          return { ...batch, seq };
        }),
      );
      backups.push(opened.backupKey);
      const { runId, seq } = opened;
      const { batchId } = await inspect.goalBatch.findUniqueOrThrow({ where: { runId } });
      const scope = {
        goalId,
        spaceId,
        userId,
        memberId,
        batchId,
        generation: 1n,
        grantEpoch: 1n,
        runId,
        workerId,
        fence: 1,
        source: {
          seq,
          stepKey: JSON.stringify([sourceId, "1", String(seq)]),
          payloadHash: envelope.payloadHash,
        },
      };
      const metering = {
        payerRef: spaceId,
        fundingSource: "operator" as const,
        priceVersion: "fixture-price",
        upperMicros: 7n,
        window: {
          startsAt: new Date(0),
          endsAt: new Date(8e12),
          capMicros: 10n,
          currency: "USD",
        },
      };
      const key = offlineMeteringKey(spaceId, goalId);
      const currentOfflineMetering = new Map([[key, structuredClone(metering)]]);
      const nextClaim = {
        kind: "offline" as const,
        scope,
        metering,
        fixtureResponse: summary,
        quoteDraftKeys: writer.contentKeys,
      };
      const host: GoalOfflineHost = {
        currentOfflineMetering,
        limits: { maxOutputTokens: 128, timeoutMs: 5000 },
        nextClaim,
      };
      const artifacts = new LocalArtifactStore(dir);
      const read = vi.fn(async () => {
        throw new Error("a sealed quote cannot use the fallback read");
      });
      const ordinary = vi.fn(async () => {
        throw new Error("goal input must not enter the ordinary model loop");
      });
      const run = async (extra: Partial<Params[2]> = {}) => {
        const runtime = createRunRuntime(
          {
            dataDir: dir,
            defaultProvider: "fake",
            defaultModel: "example",
            webOrigin: "http://localhost:5173",
            encryptionKey: "test-key",
          } as Params[0],
          { stack: { connector: {} }, integrationSettings: {} } as unknown as Params[1],
          {
            pageRevisionRuntime: {},
            billingEnabled: true,
            prisma: writer.prisma,
            jobs,
            events: createThreadEvents(writer.prisma, realtime),
            secrets: [],
            realtime,
            artifacts,
            runtime: { run: ordinary },
            goalOfflineHost: host,
            goalTrial: {
              spaceId,
              producer: 1,
              api: 1,
              worker: 1,
              allowedTools: ["read"],
              read,
              quoteKeys: writer.contentKeys,
            },
            ...extra,
          } as unknown as Params[2],
        );
        try {
          if (!runtime.goal) throw new Error("missing goal executor");
          await runtime.goal.startAttempt({
            runId,
            batchId,
            generation: "1",
            backupKey: opened.backupKey,
          });
        } finally {
          runtime.disposeGoalWakes();
        }
        expect(ordinary).not.toHaveBeenCalled();
        expect(read).not.toHaveBeenCalled();
      };
      const reservations = () => inspect.goalReservation.findMany({ where: { goalId } });
      const usage = () => inspect.usageRecord.findMany({ where: { runId } });
      const goal = () => inspect.goal.findUniqueOrThrow({ where: { id: goalId } });
      return {
        db,
        inspect,
        goalId,
        goal,
        spaceId,
        userId,
        runId,
        run,
        scope,
        key,
        currentOfflineMetering,
        nextClaim,
        host,
        usage,
        reservations,
        open,
      };
    };
    return open("first");
  }

  it("counts the real D32 stream and refuses a changed quote in the same exhausted window", async () => {
    const f = await fixture();
    const offline = fauxProvider({ models: [{ id: "offline-fixture" }] });
    offline.setResponses([fauxAssistantMessage(summary), fauxAssistantMessage(summary)]);
    const registry: ReturnType<typeof createModels> = Object.getPrototypeOf(createModels());
    const register = registry.setProvider;
    const registration = vi.spyOn(registry, "setProvider").mockImplementation(function (
      this: typeof registry,
      provider,
    ) {
      const watched =
        provider.id === offline.provider.id &&
        provider.getModels().some(({ id }) => id === "offline-fixture");
      register.call(this, watched ? offline.provider : provider);
    });
    try {
      await Promise.all([f.run(), f.run()]);
      expect(offline.state.callCount).toBe(1);
      expect(await f.reservations()).toMatchObject([{ state: "unknown", upperMicros: 7n }]);
      const changed = await f.open("changed", "24600000");
      await changed.run();
      expect(offline.state.callCount).toBe(1);
      expect(await changed.usage()).toEqual([]);
      expect(await f.goal()).toMatchObject({ phase: "budget", resultVersion: 1n });
      expect(
        await f.inspect.goalJournal.findMany({
          where: { goalId: f.goalId, subjectRef: changed.runId, reason: "insufficient_budget" },
        }),
      ).toMatchObject([{ commandKey: expect.stringMatching(/^budget-denied:goal-offline:/) }]);
    } finally {
      registration.mockRestore();
    }
  });

  it("allows one of two independent calls and books a late receipt to the original window", {
    timeout: 90_000,
  }, async () => {
    const f = await fixture();
    const service = createGoalBudgetService(writer.prisma);
    const owner = { spaceId: f.spaceId, userId: f.userId };
    const row = await f.inspect.run.findUniqueOrThrow({ where: { id: f.runId } });
    await runAsTenant(owner, async () => {
      const claim = await claimRun(
        { prisma: writer.prisma, jobs } as unknown as ExecutorDeps,
        row,
        workerId,
        { batchId: f.scope.batchId, generation: "1" },
      );
      if (!claim) throw new Error("missing budget run lease");
      await startAttempt(writer.prisma, f.runId, { workerId, fence: claim.fence });
    });
    const databaseTime = async () => {
      const { rows } = await reader.pool.query<{ now: number }>(
        "SELECT floor(extract(epoch FROM clock_timestamp()) * 1000)::double precision AS now",
      );
      return rows[0]!.now;
    };
    const endsAt = new Date((await databaseTime()) + 25_000);
    const window = { ...f.nextClaim.metering.window, endsAt };
    const input = {
      ...owner,
      goalId: f.goalId,
      runId: f.runId,
      payerRef: f.spaceId,
      fundingSource: "operator" as const,
      priceVersion: "fixture-price",
      upperMicros: 7n,
      currency: "USD",
      provider: "fixture",
      model: "fixture",
      window,
    };
    const calls = [randomUUID(), randomUUID()].map((callId) => ({ ...input, callId }));
    const services = [service, createGoalBudgetService(reader.prisma)];
    let pending: Promise<Awaited<ReturnType<typeof service.reserve>>[]> | undefined;
    try {
      await runAsSystem("hold the goal until both requests are waiting", () =>
        writer.prisma.$transaction(
          async (tx) => {
            if (!(await lockGoalForWork(tx, f.goalId))) throw new Error("missing goal lock");
            const locked = await tx.$queryRaw<Array<{ id: string }>>`
              SELECT id FROM goals WHERE id = ${f.goalId} FOR UPDATE
            `;
            expect(locked).toEqual([{ id: f.goalId }]);
            const [{ pid }] = await tx.$queryRaw<[{ pid: number }]>`SELECT pg_backend_pid() AS pid`;
            pending = runAsTenant(owner, () =>
              Promise.all(calls.map((call, index) => services[index]!.reserve(call))),
            );
            void pending.catch(() => undefined);
            // A request can also be waiting on a lock already held by its rival.
            await expect
              .poll(
                async () => {
                  const { rows } = await reader.pool.query<{ count: number }>(
                    `
              WITH RECURSIVE waiting(pid) AS (
                SELECT $1::int
                UNION
                SELECT a.pid FROM pg_stat_activity a JOIN waiting w
                  ON w.pid = ANY(pg_blocking_pids(a.pid))
              )
              SELECT count(*)::int - 1 AS count FROM waiting
            `,
                    [pid],
                  );
                  return rows[0]?.count;
                },
                { timeout: 10_000, interval: 50 },
              )
              .toBe(2);
          },
          { timeout: 15_000 },
        ),
      );
    } catch (error) {
      await pending?.catch(() => undefined);
      throw error;
    }
    if (!pending) throw new Error("missing concurrent reservation requests");
    const reservations = await pending;
    expect(reservations.map(({ code }) => code).sort()).toEqual(["budget_wait", "held"]);
    const index = reservations.findIndex(({ code }) => code === "held");
    const deniedIndex = 1 - index;
    expect(reservations[deniedIndex]).toMatchObject({
      reason: "insufficient_budget",
      attemptKey: calls[deniedIndex]!.callId,
    });
    const reservation = reservations[index]!;
    const winner = calls[index]!;
    if (reservation.code !== "held" || reservation.replayed) throw new Error("missing first hold");
    const send = vi.fn<(callId: string) => void>();
    function dispatch(
      call: typeof winner,
      hold: Extract<Awaited<ReturnType<typeof service.reserve>>, { replayed: false }> | undefined,
    ) {
      const decision = beforeModelCall(
        {
          callId: call.callId,
          modelRef: call.model,
          limitMicros: 10n,
          heldMicros: hold?.heldMicros ?? 0n,
          changedEvents: 1,
          idleHours: 0,
        },
        hold?.committedReservation,
      );
      return sendPermittedModelCall(decision, {
        consume: (permit) => service.consume(reservationBindingOf(permit)),
        record: () => undefined,
        send: () => send(call.callId),
      });
    }
    const view = (startsAt = reservation.startsAt) =>
      runAsTenant(owner, () =>
        reader.prisma.$transaction((tx) =>
          readBudgetView(tx, { ...owner, goalId: f.goalId }, { startsAt }, f.spaceId),
        ),
      );
    await runAsTenant(owner, async () => {
      const results = await Promise.all(
        calls.map((call, position) => dispatch(call, position === index ? reservation : undefined)),
      );
      expect(results[index]).toEqual({ sent: true });
      expect(results[deniedIndex]).toMatchObject({ sent: false });
      expect(await dispatch(winner, reservation)).toEqual({
        sent: false,
        reason: "permit_spent",
      });
      expect(await service.reserve(winner)).toMatchObject({ code: "held", replayed: true });
    });
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith(winner.callId);
    expect(await view()).toMatchObject({ held: 7n, spent: 0n, unknownCount: 1, available: 3n });
    expect(await f.usage()).toMatchObject([{ callId: winner.callId, costUsd: null }]);
    await expect
      .poll(databaseTime, { timeout: 35_000, interval: 100 })
      .toBeGreaterThanOrEqual(+endsAt);
    await runAsTenant(owner, async () => {
      const nextCall = {
        ...input,
        callId: randomUUID(),
        window: { ...window, startsAt: endsAt, endsAt: new Date(+endsAt + 60_000) },
      };
      const next = await service.reserve(nextCall);
      if (next.code !== "held" || next.replayed) throw new Error("missing next-window hold");
      expect(await view(next.startsAt)).toMatchObject({ held: 7n, spent: 0n, available: 3n });
      await expect(service.settle({ ...winner, payerRef: "wrong" }, 11n)).rejects.toMatchObject({
        code: "attribution_mismatch",
      });
      expect(await view()).toMatchObject({ held: 7n, spent: 0n, unknownCount: 1 });
      expect((await f.usage()).find(({ callId }) => callId === winner.callId)).toMatchObject({
        costUsd: null,
      });
      for (let receipt = 0; receipt < 3; receipt++) {
        expect(await service.settle(winner, 11n)).toMatchObject({
          actualMicros: 11n,
          spentMicros: 11n,
          heldMicros: 0n,
        });
      }
      expect(await view()).toMatchObject({
        held: 0n,
        spent: 11n,
        available: 0n,
        unknownCount: 0,
        estimateDifference: 4n,
      });
      expect((await f.usage()).find(({ callId }) => callId === winner.callId)).toMatchObject({
        costUsd: 0.000011,
      });
      const retry = { ...nextCall, callId: randomUUID(), upperMicros: 1n };
      const [fresh, consumed] = await Promise.allSettled([
        service.reserve(retry),
        dispatch(nextCall, next),
      ]);
      // Both normal entry points must stop cost after the old window overruns.
      expect(send.mock.calls).toEqual([[winner.callId]]);
      expect(fresh).toMatchObject({
        status: "fulfilled",
        value: { code: expect.stringMatching(/^(budget_wait|blocked)$/) },
      });
      expect(consumed).toMatchObject({ status: "fulfilled", value: { sent: false } });
      expect(await view(next.startsAt)).toMatchObject({ spent: 0n, unknownCount: 0 });
      expect((await f.usage()).some(({ callId }) => callId === retry.callId)).toBe(false);
    });
  });
});
