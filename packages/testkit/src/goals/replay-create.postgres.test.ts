import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { DestinationEmulator } from "@rakazo/adapters";
import type { createApp } from "@rakazo/api/app";
import type { CreateGoalInput, RpcOutput } from "@rakazo/contracts";
import { asSystem, createDb } from "@rakazo/db";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { discardBotIntroRun } from "../discard-bot-intro.js";
import { sessionCookieHeader } from "../index.js";

const runProcess = promisify(execFile);
const databaseUrl = process.env.DATABASE_URL;
const describePostgres =
  process.env.VERIFY_DATABASE === "1" && databaseUrl ? describe : describe.skip;
const origin = "http://127.0.0.1:5173";

type AppHandles = Awaited<ReturnType<typeof createApp>>;
type GoalDetails = Extract<RpcOutput<"goals/get">, { id: string }>;

function rpcClient(app: () => AppHandles["app"], cookie: string) {
  const controller = new AbortController();
  return {
    close: () => controller.abort(),
    async request(procedure: string, input: unknown = {}, spaceId?: string) {
      const response = await app().request(`/rpc/${procedure}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          cookie,
          origin,
          ...(spaceId ? { "x-rakazo-space-id": spaceId } : {}),
        },
        body: JSON.stringify({ json: input }),
        signal: controller.signal,
      });
      return { status: response.status, body: await response.text() };
    },
  };
}

type RpcClient = ReturnType<typeof rpcClient>;

function success<T>(response: { status: number; body: string }, procedure: string): T {
  expect(response.status, `${procedure}: ${response.body}`).toBe(200);
  return (JSON.parse(response.body) as { json: T }).json;
}

describePostgres("two signed-in sessions creating a private draft", () => {
  let handles: AppHandles;
  let observer: ReturnType<typeof createDb>;
  let destination: DestinationEmulator;
  let dataDir: string;
  const clients: RpcClient[] = [];

  function config(): Parameters<typeof createApp>[0] {
    return {
      databaseUrl: databaseUrl!,
      encryptionKey: "offline-a33-goal-encryption-key",
      dataDir,
      sandboxProvider: "fake",
      agentRuntime: "scripted",
      wakeupDriver: "memory",
      signupsEnabled: "true",
      connectors: [destination],
      contentEncryption: true,
      webOrigin: origin,
      authUrl: origin,
    };
  }

  beforeEach(async () => {
    dataDir = mkdtempSync(join(tmpdir(), "replay-create-"));
    destination = new DestinationEmulator();
    const { createApp } = await import("@rakazo/api/app");
    handles = await createApp(config());
    observer = createDb(databaseUrl!);
  });

  afterEach(async () => {
    for (const client of clients.splice(0)) client.close();
    try {
      await handles?.stop();
    } finally {
      try {
        if (observer) await Promise.all([observer.prisma.$disconnect(), observer.pool.end()]);
      } finally {
        if (dataDir) rmSync(dataDir, { recursive: true, force: true });
      }
    }
  });

  async function fixture(
    trialCap: number | null = null,
    allowActivation = false,
    observeQuotes = false,
  ) {
    const credentials = { email: `a33-${randomUUID()}@rakazo.test`, password: "password12" };
    async function authenticate(path: string, body: object) {
      const response = await handles.app.request(`/api/auth/${path}/email`, {
        method: "POST",
        headers: { "content-type": "application/json", origin },
        body: JSON.stringify(body),
      });
      const cookie = sessionCookieHeader(response);
      const text = await response.text();
      expect(response.status, `${path}: ${text}`).toBe(200);
      expect(cookie).toBeTruthy();
      return cookie;
    }
    const webCookie = await authenticate("sign-up", { ...credentials, name: "Quote monitor" });
    const desktopCookie = await authenticate("sign-in", credentials);
    expect(desktopCookie).not.toEqual(webCookie);

    const web = rpcClient(() => handles.app, webCookie);
    const desktop = rpcClient(() => handles.app, desktopCookie);
    clients.push(web, desktop);
    const { userId, spaceId } = success<RpcOutput<"me">>(await web.request("me"), "web me");
    expect(success<RpcOutput<"me">>(await desktop.request("me"), "desktop me")).toMatchObject({
      userId,
      spaceId,
    });
    const { id: botId } = success<{ id: string }>(
      await web.request(
        "bots/create",
        {
          name: "Quotes",
          title: "",
          description: "",
          instructions: "",
          notifyOnFinish: false,
          ...(observeQuotes && { conversationMode: "private" }),
        },
        spaceId,
      ),
      "bots/create",
    );
    await discardBotIntroRun(handles, webCookie, botId);

    const db = asSystem(handles.prisma);
    const membership = await db.spaceMember.findUniqueOrThrow({
      where: { spaceId_userId: { spaceId, userId } },
    });
    const { id: threadId } = await db.thread.upsert({
      where: { memberBotId_memberUserId: { memberBotId: botId, memberUserId: userId } },
      create: { spaceId, userId, memberBotId: botId, memberUserId: userId },
      update: {},
      select: { id: true },
    });
    const sources = await Promise.all(
      ["p1", "p2", "p3"].map((displayName) =>
        db.connection.create({
          data: {
            spaceId,
            userId,
            connectorId: "mail",
            provider: "imap",
            displayName,
            status: "connected",
          },
          select: { id: true },
        }),
      ),
    );
    const { createApp } = await import("@rakazo/api/app");
    const current = { supported: [1] };
    const firstAt = new Date(Date.now() + 3_600_000);
    let activationEnabled = false;
    type QuoteBinding = { goalId: string; sourceId: string; bindingRef: string; epoch: bigint };
    async function loadQuoteBindings(goalId?: string) {
      const bindings = new Map<string, QuoteBinding>();
      if (!goalId) return bindings;
      const rows = await asSystem(observer.prisma).goalSource.findMany({
        where: { goalId, enabled: true, goal: { spaceId, ownerId: userId, botId, threadId } },
      });
      for (const row of rows) {
        if (row.routineId) bindings.set(row.routineId, row);
      }
      expect(bindings.size).toBe(3);
      return bindings;
    }
    const quoteUrls = new Set(sources.map((_, index) => `https://example.test/quote-${index}`));
    let version = "1";
    let quoteFetches = 0;
    let quoteSources: { connectionId: string; routineId: string; url: string }[] | undefined;
    const trialConfig = (
      quoted: Map<string, QuoteBinding>,
      consumers = { api: [current], worker: [current] },
    ): Parameters<typeof createApp>[0] => ({
      ...config(),
      ...(allowActivation && { wakeupDriver: "graphile" as const }),
      ...(observeQuotes && {
        routineHttp: {
          resolveHostname: async () => [{ address: "203.0.113.10", family: 4 }],
          fetch: async (input) => {
            const url = String(input);
            if (!quoteUrls.has(url)) throw new Error("Unexpected offline quote destination");
            quoteFetches += 1;
            return new Response(
              JSON.stringify({
                protocol: "synthetic-quote-v1",
                currency: "USD",
                version,
                amountMinor: version === "1" ? "2450" : "2600",
              }),
            );
          },
        },
      }),
      goalTrial: {
        spaceId,
        required: 1,
        producers: [current],
        consumers,
        quoteSubscriptionFor: ({ routineId, url }) => {
          const binding = quoted.get(routineId);
          if (!binding || !quoteUrls.has(url)) return;
          return {
            ...binding,
            protocol: "synthetic-quote-v1",
            currency: "USD",
            minorDigits: 2,
            quoteVersion: version,
          };
        },
        ...(observeQuotes && {
          authorizeQuoteRoutine: (target) =>
            target.spaceId === spaceId &&
            target.userId === userId &&
            target.botId === botId &&
            quoteUrls.has(target.url),
          readOnlyGoal: {
            async select(attempt) {
              const system = asSystem(observer.prisma);
              if (attempt.spaceId !== spaceId || attempt.userId !== userId) return null;
              const batch = await system.goalBatch.findUnique({ where: { runId: attempt.runId } });
              if (!batch || ![...quoted.values()].some(({ goalId }) => goalId === batch.goalId))
                return null;
              const goal = await system.goal.findUniqueOrThrow({ where: { id: batch.goalId } });
              const event = await system.goalInbox.findFirst({
                where: { goalId: goal.id, batchId: batch.batchId },
                orderBy: { seq: "asc" },
              });
              if (!event) return null;
              const read = ["read"] as const;
              return {
                claim: {
                  goalId: goal.id,
                  runId: attempt.runId,
                  batchId: batch.batchId,
                  generation: batch.generation,
                },
                seq: event.seq,
                memberId: membership.id,
                grantEpoch: goal.grantEpoch,
                checkpointVersion: goal.checkpointVersion,
                context: {
                  account: { spaceId, userId },
                  goal: { ownerId: userId, spaceId, threadId, botId },
                  chat: { id: threadId, spaceId, memberUserId: userId, memberBotId: botId },
                  generation: batch.generation,
                  scope: { goal: read, member: read, connection: read, tool: read },
                  capabilities: { model: false, writeTools: false },
                },
              };
            },
            async settle() {},
          },
        }),
        ...(allowActivation &&
          quoted.size === 0 && {
            activation: {
              authorize: async () =>
                activationEnabled
                  ? {
                      firstAt,
                      grantRef: "offline-j01",
                      budget: {
                        mode: "offline",
                        permitVersion: 1n,
                        payerRef: spaceId,
                        quoteSources,
                      },
                    }
                  : null,
            },
          }),
      },
    });
    async function restart(goalId?: string) {
      await handles.stop();
      handles = await createApp(trialConfig(await loadQuoteBindings(goalId)));
    }
    await restart();
    async function signInAfterRestart() {
      const cookie = await authenticate("sign-in", credentials);
      expect(cookie).not.toEqual(webCookie);
      expect(cookie).not.toEqual(desktopCookie);
      const client = rpcClient(() => handles.app, cookie);
      clients.push(client);
      return client;
    }
    const admin = createDb(process.env.DATABASE_MIGRATION_URL!);
    try {
      await admin.prisma.$executeRaw`INSERT INTO goal_draft_permits VALUES (
        ${spaceId},${membership.id},${threadId},${botId},${sources.map((s) => s.id)}::text[],'USD',0,clock_timestamp()+interval '1 hour',1,NULL,${trialCap}::bigint,${allowActivation ? spaceId : null})`;
    } finally {
      await admin.prisma.$disconnect();
      await admin.pool.end();
    }
    const permit = allowActivation
      ? { version: "1", capMicros: String(trialCap) }
      : success<{ version: string; capMicros: string }>(
          await web.request("goals/draftPermit", { botId, threadId }, spaceId),
          "permit",
        );
    expect(permit).toMatchObject({ version: "1", capMicros: String(trialCap ?? 0) });
    const input: CreateGoalInput = {
      commandId: "451c1563-b4a7-4f4c-9ad5-a8b06c31144c",
      botId,
      threadId,
      instruction: "每日监测这三份报价",
      sourceSelections: sources.map(({ id }) => id),
      policySelection: { mode: "read" },
      budgetSelection: { capMicros: String(trialCap ?? 0), currency: "USD" },
      schedule: { zone: "UTC", at: "09:00" },
    };

    const activate = (client: RpcClient, command = input) =>
      client.request("goals/create", command, spaceId);
    async function expectIncompatibleConsumersRefused() {
      const before = await committed();
      for (const consumers of [
        { api: [], worker: [current] },
        { api: [current], worker: [] },
        { api: [current, { supported: [0] }], worker: [current] },
        { api: [current], worker: [current, { supported: [0] }] },
      ]) {
        await handles.stop();
        handles = await createApp(trialConfig(new Map(), consumers));
        const response = await activate(web);
        expect(response.status, response.body).toBe(403);
        expect(await committed()).toEqual(before);
      }
      await restart();
    }
    async function createQuoteRoutines() {
      quoteSources = [];
      for (const [index, connection] of sources.entries()) {
        const url = `https://example.test/quote-${index}`;
        const result = success<{ id: string }>(
          await web.request(
            "routines/create",
            {
              botId,
              name: `Quote ${index}`,
              prompt: "Observe an offline quote",
              timezone: "UTC",
              notify: false,
              sendToMessagingApp: false,
              active: true,
              watch: { kind: "http", url, everyMinutes: 5 },
            },
            spaceId,
          ),
          "create quote watch",
        );
        quoteSources.push({ connectionId: connection.id, routineId: result.id, url });
      }
      return quoteSources;
    }
    async function expectManualRefusals(routineId: string) {
      const system = asSystem(observer.prisma);
      const page = await system.page.create({
        data: { title: "Quotes", spaceId, userId, botId, memberUserId: userId },
      });
      const count = async () => ({
        runs: await system.run.count({ where: { spaceId, botId } }),
        tasks: await system.task.count({ where: { spaceId, botId } }),
      });
      const before = await count();
      const manual = await web.request(
        "routines/testRun",
        { routineId, clientNonce: randomUUID() },
        spaceId,
      );
      expect.soft(manual.status, manual.body).toBe(404);
      const pageAction = await web.request(
        "routines/runFromPage",
        {
          pageId: page.id,
          version: page.currentVersion,
          routineId,
          revision: "0".repeat(64),
          clientNonce: randomUUID(),
        },
        spaceId,
      );
      expect.soft(pageAction.status, pageAction.body).toBe(404);
      expect(await count()).toEqual(before);
    }
    async function expectOrdinaryManualRuns(client: RpcClient) {
      const routine = success<{ id: string }>(
        await client.request(
          "routines/create",
          {
            botId,
            name: "Ordinary routine",
            prompt: "Say hello",
            crons: ["0 9 * * 1"],
            timezone: "UTC",
            notify: false,
            active: false,
          },
          spaceId,
        ),
        "create an ordinary routine",
      );
      const page = await asSystem(observer.prisma).page.create({
        data: { title: "Ordinary actions", spaceId, userId, botId, memberUserId: userId },
      });
      const input = { pageId: page.id, version: page.currentVersion, routineId: routine.id };
      const { revision } = success<{ revision: string }>(
        await client.request("pages/routineAction", input, spaceId),
        "preview an ordinary routine action",
      );
      const manual = success<{ runId: string }>(
        await client.request(
          "routines/testRun",
          { routineId: routine.id, clientNonce: randomUUID() },
          spaceId,
        ),
        "start an ordinary manual routine",
      );
      const pageRun = success<{ runId: string }>(
        await client.request(
          "routines/runFromPage",
          { ...input, revision, clientNonce: randomUUID() },
          spaceId,
        ),
        "start an ordinary routine from a page",
      );
      expect(pageRun.runId).not.toBe(manual.runId);
    }
    async function observeQuoteChanges(goalId: string) {
      const system = asSystem(observer.prisma);
      const bindings = await loadQuoteBindings(goalId);
      const ids = [...bindings.keys()];
      await restart(goalId);
      async function wakeQuote(routineId: string, initial: boolean) {
        const row = await system.routine.findUniqueOrThrow({ where: { id: routineId } });
        if (initial && row.watchState !== null) return;
        const wake = handles.wakeOfflineRoutine;
        if (!wake || !row.nextRunAt) throw new Error("Missing registered routine wake");
        const scheduledFor = row.nextRunAt.toISOString();
        const clock = vi.spyOn(Date, "now").mockReturnValue(row.nextRunAt.getTime());
        try {
          await wake({ routineId, scheduledFor });
        } finally {
          clock.mockRestore();
        }
      }
      for (const id of ids) await wakeQuote(id, true);

      await vi.waitFor(
        async () => {
          const routines = await system.routine.findMany({ where: { id: { in: ids } } });
          expect(routines.filter((routine) => routine.watchState !== null)).toHaveLength(3);
        },
        { timeout: 45_000, interval: 500 },
      );
      expect(await system.goalInboxQuoteSnapshot.count({ where: { goalId } })).toBe(0);
      await restart(goalId);
      version = "2";
      for (const id of ids) await wakeQuote(id, false);
      await vi.waitFor(
        async () => {
          const snapshots = await system.goalInboxQuoteSnapshot.findMany({ where: { goalId } });
          expect(snapshots).toHaveLength(3);
          const observed = await system.goalInbox.findMany({
            where: { goalId, seq: { in: snapshots.map(({ seq }) => seq) } },
          });
          expect(observed).toHaveLength(3);
          expect(new Set(observed.map(({ sourceId }) => sourceId))).toEqual(
            new Set([...bindings.values()].map(({ sourceId }) => sourceId)),
          );
          for (const snapshot of snapshots)
            expect(snapshot.quoteSnapshotCiphertext).toMatch(/^rkz1:/);
          expect(await system.goalCheckpoint.count({ where: { goalId } })).toBeGreaterThan(0);
        },
        { timeout: 25_000, interval: 500 },
      );
      await handles.stop();
      const { stdout } = await runProcess(
        process.execPath,
        [
          "--import",
          "tsx",
          fileURLToPath(new URL("./replay-create-child.ts", import.meta.url)),
          JSON.stringify({ goalId, spaceId, userId, urls: [...quoteUrls], dataDir, origin }),
        ],
        { timeout: 60_000 },
      );
      const marker = stdout.split("\n").find((line) => line.startsWith("A33_COLD_START "));
      expect(marker).toBeDefined();
      const cold = JSON.parse(marker!.slice("A33_COLD_START ".length));
      expect(cold.pid).not.toBe(process.pid);
      expect(cold.reads.sort()).toEqual([...quoteUrls].sort());
      expect(cold.snapshots).toBe(6);
      const freshSnapshots = await system.goalInboxQuoteSnapshot.findMany({
        where: { goalId },
        orderBy: { seq: "desc" },
        take: 3,
      });
      const freshEvents = await system.goalInbox.findMany({
        where: { goalId, seq: { in: freshSnapshots.map(({ seq }) => seq) } },
      });
      expect(new Set(freshEvents.map(({ sourceId }) => sourceId))).toEqual(
        new Set([...bindings.values()].map(({ sourceId }) => sourceId)),
      );
      for (const snapshot of freshSnapshots)
        expect(snapshot.quoteSnapshotCiphertext).toMatch(/^rkz1:/);
      const owner = createDb(process.env.DATABASE_MIGRATION_URL!);
      try {
        await owner.prisma
          .$executeRaw`UPDATE goal_draft_permits SET revoked_at = clock_timestamp(), version = version + 1
          WHERE space_id = ${spaceId} AND member_id = ${membership.id}
            AND thread_id = ${threadId} AND bot_id = ${botId}`;
      } finally {
        await Promise.all([owner.prisma.$disconnect(), owner.pool.end()]);
      }
      await restart(goalId);
      version = "3";
      const beforeRevokedWake = quoteFetches;
      for (const id of ids)
        await expect(wakeQuote(id, false)).rejects.toThrow("Resource not found");
      expect(quoteFetches).toBe(beforeRevokedWake);
      expect(await system.goalInboxQuoteSnapshot.count({ where: { goalId } })).toBe(6);
    }
    const enableActivation = () => {
      activationEnabled = true;
    };
    const get = async (client: RpcClient, goalId: string) =>
      success<GoalDetails>(await client.request("goals/get", { goalId }, spaceId), "goals/get");

    const committed = () =>
      asSystem(observer.prisma).$transaction(
        async (tx) => {
          const goals = await tx.goal.findMany({
            where: { spaceId, ownerId: userId },
            orderBy: { id: "asc" },
          });
          const goalIds = goals.map(({ id }) => id);
          const where = { goalId: { in: goalIds } };
          const sources = await tx.goalSource.findMany({ where, orderBy: { sourceId: "asc" } });
          const journal = await tx.goalJournal.findMany({ where, orderBy: { commandKey: "asc" } });
          const timers = await tx.goalTimer.findMany({ where, orderBy: { timerId: "asc" } });
          const batches = await tx.goalBatch.findMany({ where, orderBy: { batchId: "asc" } });
          const inbox = await tx.goalInbox.findMany({ where, orderBy: { seq: "asc" } });
          const outbox = await tx.$queryRaw`SELECT * FROM "goal_outbox"
          WHERE "goalId" = ANY(${goalIds}::text[]) ORDER BY "goalId", "deliveryKey", "recipientKey", "channel"`;
          const workIds = [
            ...goalIds,
            ...timers.map(({ goalId, timerId }) => `${goalId}/${timerId}`),
            ...batches.flatMap(({ runId }) => (runId ? [runId] : [])),
          ];
          const backups = await tx.$queryRaw`
          SELECT j.key, j.run_at, j.payload
          FROM graphile_worker._private_jobs j
          JOIN graphile_worker._private_tasks t ON t.id = j.task_id
          WHERE t.identifier = 'goal.recover'
            AND coalesce(j.payload->'payload'->>'workId', j.payload->>'workId')
              = ANY(${workIds}::text[])
          ORDER BY j.key`;
          return { goals, sources, journal, timers, batches, inbox, outbox, backups };
        },
        { isolationLevel: "RepeatableRead" },
      );

    function expectCreation(state: Awaited<ReturnType<typeof committed>>, goalId: string) {
      expect(state.goals).toEqual([
        expect.objectContaining({
          id: goalId,
          membershipId: membership.id,
          botId,
          threadId,
          creationKey: input.commandId,
        }),
      ]);
      expect(state.sources).toHaveLength(3);
      expect(new Set(state.sources.map(({ bindingRef }) => bindingRef))).toEqual(
        new Set(input.sourceSelections),
      );
      for (const source of state.sources) expect(source).toMatchObject({ goalId, enabled: true });
      expect(state.journal.filter(({ commandKey }) => commandKey === input.commandId)).toEqual([
        expect.objectContaining({ goalId, actorKind: "member" }),
      ]);
    }

    return {
      web,
      desktop,
      input,
      get,
      restart,
      signInAfterRestart,
      committed,
      expectCreation,
      activate,
      enableActivation,
      createQuoteRoutines,
      observeQuoteChanges,
      expectManualRefusals,
      expectIncompatibleConsumersRefused,
      expectOrdinaryManualRuns,
      firstAt,
    };
  }

  it("requires server authorization and replays one activated appointment across clients and restart", async () => {
    const f = await fixture(10, true);
    const denied = await f.activate(f.web);
    expect(denied.status, denied.body).toBe(403);
    expect((await f.committed()).goals).toEqual([]);
    f.enableActivation();
    const [first, second] = await Promise.all([f.activate(f.web), f.activate(f.desktop)]);
    const goal = success<GoalDetails>(first, "authorized activation");
    expect(success<GoalDetails>(second, "activation replay").id).toBe(goal.id);
    const before = await f.committed();
    f.expectCreation(before, goal.id);
    expect(before.timers).toHaveLength(1);
    expect(before.backups).toHaveLength(1);
    const changed = { ...f.input, budgetSelection: { capMicros: "11", currency: "USD" } } as const;
    const conflict = await f.activate(f.desktop, changed);
    expect(conflict.status, conflict.body).toBe(409);
    f.web.close();
    f.desktop.close();
    await f.restart();
    const fresh = await f.signInAfterRestart();
    expect(await f.get(fresh, goal.id)).toMatchObject({
      id: goal.id,
      upcoming: { at: f.firstAt.toISOString() },
    });
    expect(success<GoalDetails>(await f.activate(fresh), "restart replay").id).toBe(goal.id);
    expect(await f.committed()).toEqual(before);
    expect(destination.records).toEqual([]);
  }, 120_000);

  it("binds the same three officially created quote routines to one offline activation", async () => {
    const f = await fixture(10, true, true);
    const sources = await f.createQuoteRoutines();
    await f.expectManualRefusals(sources[0]!.routineId);
    const denied = await f.activate(f.web);
    expect(denied.status, denied.body).toBe(403);
    expect((await f.committed()).goals).toEqual([]);
    f.enableActivation();
    await f.expectIncompatibleConsumersRefused();
    const [first, second] = await Promise.all([f.activate(f.web), f.activate(f.desktop)]);
    const goal = success<GoalDetails>(first, "activate three official quote watches");
    expect(success<GoalDetails>(second, "replay three quote watches").id).toBe(goal.id);
    const beforeConflict = await f.committed();
    const changed = { ...f.input, budgetSelection: { capMicros: "11", currency: "USD" } } as const;
    const conflict = await f.activate(f.desktop, changed);
    expect(conflict.status, conflict.body).toBe(409);
    expect(JSON.parse(conflict.body)).toMatchObject({ json: { code: "idempotency_conflict" } });
    const state = await f.committed();
    expect(state).toEqual(beforeConflict);
    expect(state.journal.filter(({ commandKey }) => commandKey === f.input.commandId)).toHaveLength(
      1,
    );
    expect(state.goals[0]?.draftTrialCapMicros).toBe(10n);
    expect(state.goals).toHaveLength(1);
    expect(state.sources).toHaveLength(3);
    expect(state.sources).toEqual(
      expect.arrayContaining(
        sources.map((source) =>
          expect.objectContaining({
            goalId: goal.id,
            routineId: source.routineId,
            bindingRef: source.connectionId,
          }),
        ),
      ),
    );
    expect(state.timers).toEqual([]);
    expect((await f.committed()).outbox).toEqual([]);
    f.web.close();
    f.desktop.close();
    await f.restart();
    const fresh = await f.signInAfterRestart();
    expect(await f.get(fresh, goal.id)).toMatchObject({ id: goal.id });
    expect(success<GoalDetails>(await f.activate(fresh), "restart quote replay").id).toBe(goal.id);
    await f.observeQuoteChanges(goal.id);
    expect((await f.committed()).outbox).toEqual([]);
    expect(destination.records).toEqual([]);
    await f.expectOrdinaryManualRuns(fresh);
  }, 450_000);
});
