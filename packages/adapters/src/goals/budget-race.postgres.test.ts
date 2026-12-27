import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { createModels, fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai";
import type { GoalBudgetRequest } from "@rakazo/db";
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
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from "vitest";
import { InMemoryRealtimeFanout } from "../notifications/realtime.js";
import { createRunRuntime } from "../runs/assembly/run-runtime.js";
import type { ExecutorDeps } from "../runs/executor/executor-deps.js";
import { startAttempt } from "../runs/lifecycle/run-attempt.js";
import { claimRun } from "../runs/lifecycle/run-lifecycle.js";
import { GraphileJobPublisher } from "../runs/wakeups/wakeup.js";
import { LocalArtifactStore } from "../storage/artifacts.js";
import { normalize } from "./envelope.js";
import { beforeModelCall, reservationBindingOf, sendPermittedModelCall } from "./model-budget.js";
import { createGoalComparisons, dispatchGoalModelCall } from "./model-dispatch.js";
import type { GoalOfflineHost } from "./model-trial-input.js";
import { offlineMeteringKey, prepareGoalModelTrialInput } from "./model-trial-input.js";
import { createStartBatch } from "./start-batch.js";

type Params = Parameters<typeof createRunRuntime>;
const url = process.env.DATABASE_URL;
const summary = 'A new quote. {"producerCallId":"untrusted"}';
const workerId = `${hostname()}:${process.pid}`;
const realtime = new InMemoryRealtimeFanout();

// Each D32 attempt builds a private registry. Share just its offline transport.
function observeModelCalls() {
  const offline = fauxProvider({ models: [{ id: "offline-fixture" }] });
  offline.setResponses([fauxAssistantMessage(summary), fauxAssistantMessage(summary)]);
  const registry: ReturnType<typeof createModels> = Object.getPrototypeOf(createModels());
  const register = registry.setProvider;
  const watch = vi.spyOn(registry, "setProvider").mockImplementation(function (
    this: typeof registry,
    provider,
  ) {
    const watched =
      provider.id === offline.provider.id &&
      provider.getModels().some((model) => model.id === offline.getModel().id);
    register.call(this, watched ? offline.provider : provider);
  });
  onTestFinished(() => {
    watch.mockRestore();
  });
  return offline.state;
}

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

  // Only the two competing sessions see this clock. The run keeps its original lease.
  async function budgetClock() {
    const schema = `budget_clock_${randomUUID().replaceAll("-", "")}`;
    const owner = new Client({ connectionString: process.env.DATABASE_MIGRATION_URL ?? url });
    await owner.connect();
    onTestFinished(async () => {
      try {
        await owner.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
      } finally {
        await owner.end();
      }
    });
    const { rows } = await writer.pool.query<{ role: string; now: Date }>(
      "SELECT current_user AS role, date_trunc('milliseconds', clock_timestamp()) AS now",
    );
    const { role, now } = rows[0]!;
    await owner.query(`
      CREATE SCHEMA ${schema};
      GRANT USAGE ON SCHEMA ${schema} TO ${owner.escapeIdentifier(role)};
    `);
    const endpoint = new URL(url!);
    endpoint.searchParams.set(
      "options",
      `${endpoint.searchParams.get("options") ?? ""} -c timezone=UTC -c search_path=${schema},pg_catalog,public`.trim(),
    );
    const client = createDb(endpoint.href, { poolMax: 2 });
    onTestFinished(async () => {
      await client.prisma.$disconnect();
      await client.pool.end();
    });
    const boundary = new Date(now.getTime() + 60_000);
    async function setTime(at: Date) {
      await owner.query(`
        CREATE OR REPLACE FUNCTION ${schema}.clock_timestamp() RETURNS timestamptz LANGUAGE sql VOLATILE
        AS $$ SELECT '${at.toISOString()}'::timestamptz $$;
      `);
      const { rows } = await client.pool.query<{ stamp: Date }>(
        "SELECT clock_timestamp() AS stamp",
      );
      expect(rows[0]?.stamp).toEqual(at);
    }
    await setTime(now);

    // Hold the Space work lock until both D25 transactions are waiting for it.
    async function race<T>(spaceId: string, attempt: () => Promise<T>) {
      await owner.query("SELECT pg_advisory_lock(hashtextextended($1, 0))", [spaceId]);
      const pending = Promise.allSettled([attempt(), attempt()]);
      try {
        await vi.waitFor(
          async () => {
            const waiting = await owner.query(`
              SELECT pid FROM pg_stat_activity WHERE datname = current_database()
                AND pg_backend_pid() = ANY(pg_blocking_pids(pid))
            `);
            expect(waiting.rows).toHaveLength(2);
          },
          { timeout: 10_000 },
        );
      } finally {
        await owner.query("SELECT pg_advisory_unlock(hashtextextended($1, 0))", [spaceId]);
        await pending;
      }
      return (await pending).map((result) => {
        if (result.status === "rejected") throw result.reason;
        return result.value;
      });
    }
    return { prisma: client.prisma, boundary, advance: () => setTime(boundary), race };
  }

  async function fixture(upperMicros = 4n, endsAt = new Date(8e12)) {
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
        upperMicros,
        window: {
          startsAt: new Date(0),
          endsAt,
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
      const run = async () => {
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
      const reservations = () =>
        inspect.goalReservation.findMany({ where: { goalId }, orderBy: { callId: "asc" } });
      const usage = () =>
        inspect.usageRecord.findMany({ where: { runId }, orderBy: { callId: "asc" } });
      const expectDenial = async (callId: string) => {
        expect(
          await inspect.goalJournal.findUnique({
            where: { goalId_commandKey: { goalId, commandKey: `budget-denied:${callId}` } },
          }),
        ).toMatchObject({ actorKind: "system", subjectRef: runId, reason: "insufficient_budget" });
      };
      const goal = () => inspect.goal.findUniqueOrThrow({ where: { id: goalId } });
      return {
        inspect,
        goalId,
        goal,
        spaceId,
        userId,
        runId,
        run,
        scope,
        host,
        nextClaim,
        metering,
        expectDenial,
        usage,
        reservations,
        open,
      };
    };
    return open("first");
  }

  it("dispatches only one D32 model turn when two hosts wake the same batch", async () => {
    const f = await fixture();
    const transport = observeModelCalls();
    await Promise.all([f.run(), f.run()]);
    expect(transport.callCount).toBe(1);
    expect(await f.usage()).toHaveLength(1);
    expect(await f.reservations()).toMatchObject([{ state: "unknown", upperMicros: 4n }]);
    expect(await f.goal()).toMatchObject({ resultVersion: 1n });
  });

  it("puts a changed D32 turn on budget wait without sending it to the model", async () => {
    const first = await fixture(7n);
    const transport = observeModelCalls();
    await Promise.all([first.run(), first.run()]);
    expect(transport.callCount).toBe(1);
    const usage = await first.usage();
    expect(usage).toMatchObject([{ runId: first.runId, costUsd: null }]);
    const denied = await first.open("changed", "24600000");
    await denied.run();
    expect(transport.callCount).toBe(1);
    expect(await denied.usage()).toEqual([]);
    expect(await denied.reservations()).toMatchObject([
      { callId: usage[0]!.callId, state: "unknown", upperMicros: 7n },
    ]);
    expect(await denied.goal()).toMatchObject({ phase: "budget", resultVersion: 1n });
    const { runId, scope, inspect } = denied;
    expect(await inspect.run.findUniqueOrThrow({ where: { id: runId } })).toMatchObject({
      status: "queued",
      leaseOwner: null,
      leaseExpiresAt: null,
      wakeAt: null,
    });
    const attempt = await inspect.attempt.findFirstOrThrow({
      where: { runId, fence: scope.fence },
    });
    const service = createGoalBudgetService(writer.prisma);
    await denied.expectDenial(service.offlineCallId(runId, attempt.id, scope.source.stepKey));
  });

  async function holdAttempt(f: Awaited<ReturnType<typeof fixture>>) {
    const { runId, spaceId, userId } = f;
    const owner = { spaceId, userId };
    const { prisma } = writer;
    const row = await f.inspect.run.findUniqueOrThrow({ where: { id: runId } });
    const attempt = await runAsTenant(owner, async () => {
      const claim = await claimRun({ prisma, jobs } as unknown as ExecutorDeps, row, workerId, {
        batchId: f.scope.batchId,
        generation: "1",
      });
      if (!claim) throw new Error("Missing goal lease");
      return startAttempt(prisma, runId, { workerId, fence: claim.fence });
    });
    if (!attempt) throw new Error("Missing goal attempt");
    const { source, ...claim } = f.scope;
    return { ...claim, ...source, attemptId: attempt.id };
  }

  it("withholds a comparison result when the original grant changes in flight", async () => {
    const f = await fixture();
    const held = await holdAttempt(f);
    const callId = randomUUID();
    const { signal } = new AbortController();
    const respond = vi.fn(async () => {
      await asSystem(writer.prisma).goal.update({
        where: { id: f.goalId },
        data: { grantEpoch: { increment: 1n } },
      });
      return "Outdated quote";
    });
    const host = {
      ...f.host,
      nextClaim: { ...f.nextClaim, comparisons: [{ callId, signal, respond }] },
    };
    const scope = { ...f.scope, attemptId: held.attemptId };
    const { leaseExpiresAt } = await f.inspect.run.findUniqueOrThrow({ where: { id: f.runId } });
    if (!leaseExpiresAt) throw new Error("Missing lease expiration");
    const prepared = await prepareGoalModelTrialInput(
      { prisma: writer.prisma, goalOfflineHost: host, goalModelTrial: { ...f.nextClaim, scope } },
      {
        scope,
        metering: f.metering,
        leaseExpiresAt,
        decision: { kind: "interpret", input: "24500000" },
      },
      signal,
    );
    const comparisons = createGoalComparisons(writer.prisma, host);
    if (!prepared || !comparisons) throw new Error("Missing comparison host");
    const detach = comparisons.bind({ held, prepared, signal, current: () => true });
    if (!detach) throw new Error("Missing active comparison");
    try {
      const foreign = { spaceId: f.spaceId, userId: randomUUID() };
      expect(await runAsTenant(foreign, () => comparisons.compare(callId))).toEqual({
        kind: "wait",
      });
      expect(await f.reservations()).toEqual([]);
      expect(await comparisons.compare(callId)).toEqual({ kind: "wait" });
      expect((await f.goal()).grantEpoch).toBe(2n);
      expect(await comparisons.compare(callId)).toEqual({ kind: "wait" });
      expect(respond).toHaveBeenCalledTimes(1);
      expect(await f.reservations()).toMatchObject([
        { callId, state: "unknown", actualMicros: null },
      ]);
    } finally {
      detach();
    }
  });

  it("requires the active step and releases a pending reservation when its host withdraws the call", async () => {
    const f = await fixture();
    const { goalId, runId, spaceId, userId } = f;
    const owner = { spaceId, userId };
    const { prisma } = writer;
    const held = await holdAttempt(f);
    const callId = randomUUID();
    const budget = {
      ...owner,
      goalId,
      runId,
      ...f.metering,
      provider: "fixture",
      model: "fixture",
      callId,
    };
    const transport = vi.fn(async () => ({ usage: { inputTokens: 1, outputTokens: 1 } }));
    const grant = { budget, held, payers: ["operator"] as const };
    const grants = new Map([[callId, grant]]);
    const controller = new AbortController();
    const options = {
      signal: controller.signal,
      callId,
      inputTokensEstimate: 1,
      maxOutputTokens: 16,
      authorized: (id: string) => (id === callId ? grants.get(callId) : undefined),
    };
    const invoke = (optionsForCall: Parameters<typeof dispatchGoalModelCall>[1]) =>
      runAsTenant(owner, () => dispatchGoalModelCall(prisma, optionsForCall, transport));
    expect(await invoke({ ...options, callId: randomUUID() })).toEqual({ kind: "wait" });
    expect(
      await invoke({
        ...options,
        authorized: () => ({ ...grant, budget: { ...budget, callId: randomUUID() } }),
      }),
    ).toEqual({ kind: "wait" });
    for (const stale of [
      { fence: held.fence + 1 },
      { payloadHash: "changed" },
      { stepKey: "different" },
    ]) {
      await expect(
        invoke({ ...options, authorized: () => ({ ...grant, held: { ...held, ...stale } }) }),
      ).rejects.toMatchObject({ code: "stale" });
    }
    expect(await f.reservations()).toEqual([]);
    expect(await f.usage()).toEqual([]);
    const pending = invoke(options);
    grants.clear();
    expect(await pending).toEqual({ kind: "wait" });
    expect(await f.reservations()).toMatchObject([
      { callId, state: "released", actualMicros: null },
    ]);
    expect(await f.usage()).toMatchObject([{ callId, costUsd: null }]);
    expect(transport).not.toHaveBeenCalled();
    const remaining = await runAsTenant(owner, () =>
      reader.prisma.$transaction((tx) =>
        readBudgetView(
          tx,
          budget,
          { startsAt: budget.window.startsAt.toISOString() },
          budget.payerRef,
        ),
      ),
    );
    expect(remaining).toMatchObject({ held: 0n, spent: 0n, available: 10n, unknownCount: 0 });
  });

  it("allows one of two competing calls and stops paid work after a late overrun", {
    timeout: 60_000,
  }, async () => {
    const clock = await budgetClock();
    const f = await fixture(7n, clock.boundary);
    const { spaceId, userId, goalId, runId } = f;
    const owner = { spaceId, userId };
    const { prisma } = clock;
    const service = createGoalBudgetService(prisma);
    const row = await f.inspect.run.findUniqueOrThrow({ where: { id: runId } });
    await runAsTenant(owner, async () => {
      const claim = await claimRun({ prisma, jobs } as unknown as ExecutorDeps, row, workerId, {
        batchId: f.scope.batchId,
        generation: "1",
      });
      if (!claim) throw new Error("missing budget run lease");
      const attempt = await startAttempt(prisma, runId, { workerId, fence: claim.fence });
      if (!attempt) throw new Error("missing budget run attempt");
    });

    const input = { ...owner, goalId, runId, ...f.metering, provider: "fixture", model: "fixture" };
    const view = (call: GoalBudgetRequest) =>
      runAsTenant(owner, () =>
        reader.prisma.$transaction((tx) =>
          readBudgetView(tx, call, { startsAt: call.window.startsAt.toISOString() }, call.payerRef),
        ),
      );

    async function prepare(call: GoalBudgetRequest) {
      const reservation = await runAsTenant(owner, () => service.reserve(call));
      const balance = await view(call);
      const decision = beforeModelCall(
        {
          callId: call.callId,
          modelRef: call.model,
          limitMicros: balance.cap,
          heldMicros: balance.held,
          changedEvents: 1,
          idleHours: 0,
        },
        "committedReservation" in reservation ? reservation.committedReservation : null,
      );
      const consumed: boolean[] = [];
      const record = vi.fn();
      const send = vi.fn();
      const dispatch = () =>
        sendPermittedModelCall(decision, {
          async consume(permit) {
            const ok = await runAsTenant(owner, () =>
              service.consume(reservationBindingOf(permit)),
            );
            consumed.push(ok);
            return ok;
          },
          record,
          send,
        });
      return { call, reservation, decision, consumed, record, send, dispatch };
    }
    async function invoke(call: GoalBudgetRequest) {
      const attempt = await prepare(call);
      return { ...attempt, outcome: await attempt.dispatch() };
    }

    const calls = await clock.race(spaceId, () => invoke({ ...input, callId: randomUUID() }));
    expect(calls.map(({ reservation }) => reservation.code).sort()).toEqual([
      "budget_wait",
      "held",
    ]);
    const winner = calls.find(({ reservation }) => reservation.code === "held")!;
    const loser = calls.find(({ reservation }) => reservation.code === "budget_wait")!;
    expect(winner.reservation).toMatchObject({
      replayed: false,
      heldMicros: 7n,
      availableMicros: 3n,
    });
    expect(winner.outcome).toEqual({ sent: true });
    expect(winner.consumed).toEqual([true]);
    expect(winner.record).toHaveBeenCalledWith(
      expect.objectContaining({ callId: winner.call.callId }),
    );
    expect(winner.send).toHaveBeenCalledTimes(1);
    expect(loser.reservation).toMatchObject({
      reason: "insufficient_budget",
      attemptKey: loser.call.callId,
    });
    await f.expectDenial(loser.call.callId);
    expect(loser.outcome).toEqual({ sent: false, reason: "uncommitted_reservation" });
    expect(loser.consumed).toEqual([]);
    expect(loser.record).not.toHaveBeenCalled();
    expect(loser.send).not.toHaveBeenCalled();

    expect(await winner.dispatch()).toEqual({ sent: false, reason: "permit_spent" });
    expect(winner.consumed).toEqual([true, false]);
    expect(winner.record).toHaveBeenCalledTimes(1);
    expect(winner.send).toHaveBeenCalledTimes(1);
    const replay = await invoke(winner.call);
    expect(replay.reservation).toMatchObject({ code: "held", replayed: true, state: "unknown" });
    expect(replay.outcome.sent).toBe(false);
    expect(replay.send).not.toHaveBeenCalled();
    const refused = await invoke(loser.call);
    expect(refused.reservation).toEqual(loser.reservation);
    expect(refused.send).not.toHaveBeenCalled();

    const unknown = {
      cap: 10n,
      held: 7n,
      spent: 0n,
      unknownCount: 1,
      available: 3n,
      excludedCalls: 0,
    };
    const { callId, payerRef, priceVersion, fundingSource } = winner.call;
    expect(await view(winner.call)).toMatchObject(unknown);
    expect(await f.usage()).toMatchObject([{ callId, costUsd: null }]);
    expect(await f.reservations()).toMatchObject([
      { callId, payerRef, state: "unknown", upperMicros: 7n, actualMicros: null },
    ]);

    await clock.advance();
    const window = {
      ...input.window,
      startsAt: clock.boundary,
      endsAt: new Date(clock.boundary.getTime() + 60_000),
    };
    const next = await prepare({ ...input, window, callId: randomUUID() });
    expect(next.reservation).toMatchObject({ code: "held", replayed: false, availableMicros: 3n });
    expect(next.decision).toMatchObject({ kind: "permit", callId: next.call.callId });
    expect(next.consumed).toEqual([]);
    expect(next.send).not.toHaveBeenCalled();

    const books = async () => ({
      original: await view(winner.call),
      current: await view(next.call),
      usage: await f.usage(),
      reservations: await f.reservations(),
    });
    const before = await books();
    expect(before.original).toMatchObject(unknown);
    expect(before.current).toMatchObject({
      cap: 10n,
      held: 7n,
      spent: 0n,
      unknownCount: 0,
      available: 3n,
      excludedCalls: 0,
    });
    const held = {
      callId: next.call.callId,
      payerRef,
      startsAt: window.startsAt,
      state: "held",
      upperMicros: 7n,
      actualMicros: null,
    };
    expect(before.reservations).toHaveLength(2);
    expect(before.reservations).toContainEqual(expect.objectContaining(held));
    expect(before.usage).toHaveLength(2);
    for (const usage of before.usage)
      expect(usage).toMatchObject({ costUsd: null, costSource: null });

    const settle = (payer: string) =>
      runAsTenant(owner, () => service.settle({ ...winner.call, payerRef: payer }, 11n));
    await expect(settle("wrong")).rejects.toMatchObject({ code: "attribution_mismatch" });
    expect(await books()).toEqual(before);

    const receipt = await settle(payerRef);
    expect(receipt).toMatchObject({
      code: "settled",
      callId,
      goalId,
      payerRef,
      upperMicros: 7n,
      startsAt: before.original.startsAt,
      actualMicros: 11n,
      spentMicros: 11n,
      heldMicros: 0n,
    });
    const paid = await books();
    expect(paid.original).toMatchObject({
      cap: 10n,
      held: 0n,
      spent: 11n,
      available: 0n,
      unknownCount: 0,
      settledUpper: 7n,
      estimateDifference: 4n,
      excludedCalls: 0,
    });
    expect(paid.current).toEqual(before.current);
    expect(paid.reservations).toHaveLength(2);
    expect(paid.reservations).toContainEqual(expect.objectContaining(held));
    expect(paid.reservations).toContainEqual(
      expect.objectContaining({
        callId,
        payerRef,
        priceVersion,
        startsAt: input.window.startsAt,
        state: "settled",
        upperMicros: 7n,
        actualMicros: 11n,
      }),
    );
    expect(paid.usage).toHaveLength(2);
    expect(paid.usage.find((usage) => usage.callId === callId)).toMatchObject({
      ...owner,
      runId,
      fundingSource,
      pricingVersion: priceVersion,
      currency: "usd",
      costSource: "goal-measured",
      costUsd: 0.000011,
    });
    expect(paid.usage.find((usage) => usage.callId === next.call.callId)).toMatchObject({
      costUsd: null,
      costSource: null,
    });
    // The current window still has room. Both paths must stop on the first receipt.
    const fresh = await invoke({ ...input, window, upperMicros: 1n, callId: randomUUID() });
    const delayed = await next.dispatch();
    expect.soft(fresh.reservation).toMatchObject({
      code: "budget_wait",
      attemptKey: fresh.call.callId,
      reason: "insufficient_budget",
    });
    expect.soft(fresh.outcome.sent).toBe(false);
    expect.soft(fresh.record).not.toHaveBeenCalled();
    expect.soft(fresh.send).not.toHaveBeenCalled();
    expect.soft(next.consumed).toEqual([false]);
    expect.soft(delayed).toEqual({ sent: false, reason: "permit_spent" });
    expect.soft(next.record).not.toHaveBeenCalled();
    expect.soft(next.send).not.toHaveBeenCalled();
    expect(await books()).toEqual(paid);
    await f.expectDenial(fresh.call.callId);

    for (let replay = 0; replay < 2; replay++) {
      expect(await settle(payerRef)).toEqual(receipt);
      expect(await books()).toEqual(paid);
    }
  });
});
