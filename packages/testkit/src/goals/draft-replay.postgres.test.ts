import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DestinationEmulator } from "@rakazo/adapters";
import type { createApp } from "@rakazo/api/app";
import type { CreateGoalInput, RpcOutput } from "@rakazo/contracts";
import { asSystem, createDb } from "@rakazo/db";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { discardBotIntroRun } from "../discard-bot-intro.js";
import { sessionCookieHeader } from "../index.js";

const databaseUrl = process.env.DATABASE_URL;
const describePostgres =
  process.env.VERIFY_DATABASE === "1" && databaseUrl ? describe : describe.skip;
const origin = "http://127.0.0.1:5173";
const budget = { cap: "0" };

type AppHandles = Awaited<ReturnType<typeof createApp>>;
type GoalDetails = RpcOutput<"goals/get">;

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

  async function fixture() {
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
        { name: "Quotes", title: "", description: "", instructions: "", notifyOnFinish: false },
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
    await handles.stop();
    const current = { supported: [1] };
    handles = await createApp({
      ...config(),
      goalTrial: {
        spaceId,
        required: 1,
        producers: [current],
        consumers: { api: [current], worker: [current] },
      },
    });
    const admin = createDb(process.env.DATABASE_MIGRATION_URL!);
    try {
      await admin.prisma.$executeRaw`INSERT INTO goal_draft_permits VALUES (
        ${spaceId},${membership.id},${threadId},${botId},${sources.map((s) => s.id)}::text[],'USD',0,clock_timestamp()+interval '1 hour',1,NULL)`;
    } finally {
      await admin.prisma.$disconnect();
      await admin.pool.end();
    }
    const permit = success<{ version: string }>(
      await web.request("goals/draftPermit", { botId, threadId }, spaceId),
      "permit",
    );
    expect(permit.version).toBe("1");
    const input: CreateGoalInput = {
      commandId: "451c1563-b4a7-4f4c-9ad5-a8b06c31144c",
      botId,
      threadId,
      instruction: "每日监测这三份报价",
      sourceSelections: sources.map(({ id }) => id),
      policySelection: { mode: "read" },
      budgetSelection: { capMicros: "0", currency: "USD" },
      schedule: { zone: "UTC", at: "09:00" },
    };

    const create = (client: RpcClient, command = input) =>
      client.request(
        "goals/createPermittedDraft",
        { draft: command, draftPermitVersion: permit.version },
        spaceId,
      );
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

    async function expectPrivateDraft(goalId: string) {
      const state = await committed();
      expectCreation(state, goalId);
      expect(state).toMatchObject({ batches: [], inbox: [], outbox: [], timers: [], backups: [] });
      expect(destination.records).toEqual([]);
      return state;
    }

    return { web, desktop, input, create, get, committed, expectPrivateDraft };
  }

  it("commits one private draft when two signed-in sessions submit the confirmed permit together", async () => {
    const f = await fixture();
    const [webResult, desktopResult] = await Promise.all([f.create(f.web), f.create(f.desktop)]);
    const goal = success<{ id: string }>(webResult, "web create");
    expect(success<{ id: string }>(desktopResult, "desktop create").id).toBe(goal.id);
    const details = await f.get(f.desktop, goal.id);
    expect(details).toMatchObject({ id: goal.id, budget, upcoming: null, latestResult: null });
    await f.expectPrivateDraft(goal.id);
  }, 30_000);

  it("rejects a changed cap after the web commit and preserves the original state", async () => {
    const f = await fixture();
    const goal = success<{ id: string }>(await f.create(f.web), "web create");
    const before = await f.expectPrivateDraft(goal.id);
    const details = await f.get(f.web, goal.id);
    expect(details).toMatchObject({ id: goal.id, budget });

    const conflict = await f.create(f.desktop, {
      ...f.input,
      budgetSelection: { capMicros: "11", currency: "USD" },
    });
    expect(conflict.status, conflict.body).toBe(409);
    expect(JSON.parse(conflict.body)).toMatchObject({ json: { code: "idempotency_conflict" } });
    expect(await f.committed()).toEqual(before);
    expect(await f.get(f.desktop, goal.id)).toEqual(details);
    expect(destination.records).toEqual([]);
  }, 30_000);
});
