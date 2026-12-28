import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ComposioConnector, FakeComposioClient, PostgresRealtimeFanout } from "@rakazo/adapters";
import { createApp } from "@rakazo/api/app";
import type { RpcOutput } from "@rakazo/contracts";
import { normalizeCreateGoal } from "@rakazo/contracts";
import { readGoalPages } from "@rakazo/core";
import { deferred } from "@rakazo/core/test-async";
import {
  appendEvent,
  asSystem,
  createDb,
  createGoalDb,
  currentGoalMembership,
  eventsAfter,
  goalChangesTopic,
  pruneChatHistory,
  purgeGoalIn,
  readHistory,
  reserveModelCredits,
  runAsTenant,
  searchHistory,
  sendUserMessage,
} from "@rakazo/db";
import { afterAll, assert, beforeAll, expect, it } from "vitest";
import { sessionCookieHeader } from "../index.js";

const origin = "http://127.0.0.1:5173";
const marker = "synthetic-q3";
const control = "synthetic-b-control";
const oldDate = new Date("2024-01-01T00:00:00Z");
const asOf = new Date("2024-06-01T00:00:00Z");
const databaseUrl = process.env.DATABASE_URL!;
let handles: Awaited<ReturnType<typeof createApp>>;
let db: ReturnType<typeof createDb>;
let diagnostics: ReturnType<typeof createDb>;
let dataDir: string;
const connector = new FakeComposioClient();

beforeAll(async () => {
  expect(process.env.VERIFY_DATABASE).toBe("1");
  dataDir = await mkdtemp(join(tmpdir(), "rakazo-j09-"));
  db = createDb(databaseUrl, { encryptContent: true });
  diagnostics = createDb(databaseUrl, { encryptContent: true });
  handles = await createApp({
    databaseUrl,
    prisma: db.prisma,
    realtime: new PostgresRealtimeFanout({
      connectionString: process.env.REALTIME_DATABASE_URL ?? databaseUrl,
      publisher: db.pool,
    }),
    dataDir,
    sandboxProvider: "fake",
    agentRuntime: "scripted",
    wakeupDriver: "memory",
    signupsEnabled: "true",
    composio: new ComposioConnector({ client: connector }),
    webOrigin: origin,
    authUrl: origin,
  });
});

afterAll(async () => {
  try {
    await handles?.stop();
  } finally {
    for (const connection of [db, diagnostics]) {
      await connection?.prisma.$disconnect();
      await connection?.pool.end();
    }
    if (dataDir) await rm(dataDir, { recursive: true, force: true });
  }
});

type Account = { userId: string; spaceId: string; cookie: string };
type Chat = Account & { botId: string; threadId: string; organizationId: string };

function headers(account: Account) {
  return { origin, cookie: account.cookie, "x-rakazo-space-id": account.spaceId };
}

function request(account: Account, procedure: string, input: unknown, signal?: AbortSignal) {
  return handles.app.request(`/rpc/${procedure}`, {
    method: "POST",
    headers: { ...headers(account), "content-type": "application/json" },
    body: JSON.stringify({ json: input }),
    signal,
  });
}

async function rpc<T>(account: Account, procedure: string, input: unknown): Promise<T> {
  const response = await request(account, procedure, input);
  const body = await response.json();
  expect(response.status, `${procedure}: ${JSON.stringify(body)}`).toBe(200);
  return body.json as T;
}

async function missing(account: Account, procedure: string, input: unknown) {
  const response = await request(account, procedure, input);
  expect(response.status, procedure).toBe(404);
  expect(await response.json()).toMatchObject({ json: { code: "NOT_FOUND" } });
}

async function chat(name: string): Promise<Chat> {
  const email = `j09-${name}-${randomUUID()}@example.test`;
  const response = await handles.app.request("/api/auth/sign-up/email", {
    method: "POST",
    headers: { origin, "content-type": "application/json" },
    body: JSON.stringify({ email, password: "test-password-123", name }),
  });
  expect(response.status).toBe(200);
  const { user } = (await response.json()) as { user: { id: string } };
  const system = asSystem(db.prisma);
  const { spaceId, organizationId } = await system.spaceMember.findFirstOrThrow({
    where: { userId: user.id },
  });
  const account = { userId: user.id, spaceId, cookie: sessionCookieHeader(response) };
  expect(await rpc(account, "me", {})).toMatchObject({ userId: user.id });
  const bot = await system.bot.create({
    data: { spaceId, userId: user.id, name: "J09", color: "blue", conversationMode: "private" },
  });
  const thread = await system.thread.upsert({
    where: { memberBotId_memberUserId: { memberBotId: bot.id, memberUserId: user.id } },
    update: {},
    create: { spaceId, userId: user.id, memberBotId: bot.id, memberUserId: user.id },
  });
  return { ...account, organizationId, botId: bot.id, threadId: thread.id };
}

async function message(owner: Chat, content: string, createdAt: Date) {
  const system = asSystem(db.prisma);
  const { messageId } = await sendUserMessage(system, {
    spaceId: owner.spaceId,
    userId: owner.userId,
    authorUserId: owner.userId,
    threadId: owner.threadId,
    botId: owner.botId,
    blocks: [{ kind: "text", text: content }],
    prompt: content,
    trigger: "user",
    createRun: false,
  });
  await system.event.updateMany({
    where: { threadId: owner.threadId, type: "thread.message.created" },
    data: { createdAt },
  });
  return system.message.update({ where: { id: messageId }, data: { createdAt } });
}

function search(owner: Chat, query: string) {
  return runAsTenant(owner, () => searchHistory(db.prisma, owner, { query }));
}

async function eraseHistory() {
  await pruneChatHistory(asSystem(db.prisma), 30, asOf);
}

async function replay(owner: Chat) {
  return (await eventsAfter(asSystem(diagnostics.prisma), owner.threadId, -1)).filter(
    ({ type }) => type === "thread.message.created" || type === "thread.message.updated",
  );
}

function countIndexed(threadId: string) {
  return asSystem(diagnostics.prisma).message.count({
    where: { threadId, NOT: { searchTokens: { isEmpty: true } } },
  });
}

async function upload(owner: Chat, title: string, content: string) {
  const params = new URLSearchParams({ botId: owner.botId, mimeType: "text/plain" });
  const response = await handles.app.request(`/api/artifacts?${params}`, {
    method: "POST",
    headers: {
      ...headers(owner),
      "content-type": "application/octet-stream",
      "x-rakazo-file-name": title,
    },
    body: content,
  });
  expect(response.status, await response.clone().text()).toBe(200);
  return (await response.json()) as { id: string; version: number };
}

function file(owner: Chat, artifactId: string, etag?: string) {
  return handles.app.request(`/api/artifacts/${artifactId}?botId=${owner.botId}`, {
    headers: { ...headers(owner), ...(etag === undefined ? {} : { "if-none-match": etag }) },
  });
}

function notes(owner: Chat) {
  return rpc<Array<{ id: string; content: string }>>(owner, "memory/list", {
    scope: "member",
    botId: owner.botId,
  });
}

async function note(owner: Chat, content: string) {
  return asSystem(db.prisma).memberMemoryDocument.create({
    data: {
      spaceId: owner.spaceId,
      botId: owner.botId,
      memberUserId: owner.userId,
      path: "notes/j09.md",
      content,
    },
  });
}

async function opening(account: Account, controller: AbortController) {
  const response = await request(
    account,
    "notifications/subscribe",
    { capabilities: { version: 1, goals: true } },
    AbortSignal.any([controller.signal, AbortSignal.timeout(25_000)]),
  );
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toContain("text/event-stream");
  const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  async function nextGoal() {
    for (;;) {
      const separator = buffer.indexOf("\n\n");
      if (separator < 0) {
        const chunk = await reader.read();
        if (chunk.done) throw new Error("订阅在下一次 goals 信号前结束");
        buffer += chunk.value;
        continue;
      }
      const frame = buffer.slice(0, separator);
      buffer = buffer.slice(separator + 2);
      if (frame === "event: done\ndata: {}") return false;
      const data = frame.split("\n").find((line) => line.startsWith("data:"));
      if (!data) continue;
      const event = JSON.parse(data.slice(5)).json;
      if (event?.type !== "goals") continue;
      expect(event).toEqual({ type: "goals" });
      return true;
    }
  }
  async function closeWithoutChange() {
    controller.abort();
    expect(await nextGoal()).toBe(false);
    expect(buffer).toBe("");
    expect(await reader.read()).toEqual({ done: true, value: undefined });
  }
  try {
    expect(await nextGoal()).toBe(true);
    return { reader, nextGoal, closeWithoutChange };
  } catch (error) {
    await reader.cancel();
    throw error;
  }
}

async function setupGoal(owner: Chat, title: string) {
  const providerRef = connector.connect(owner.userId, "gmail");
  const binding = await asSystem(db.prisma).connection.create({
    data: {
      spaceId: owner.spaceId,
      userId: owner.userId,
      connectorId: "composio",
      provider: "GMAIL",
      providerRef,
      displayName: "J09 synthetic source",
      status: "connected",
    },
  });
  const goals = createGoalDb(db.prisma).goals;
  const goal = await goals.create(
    { userId: owner.userId, spaceId: owner.spaceId },
    normalizeCreateGoal(
      {
        commandId: randomUUID(),
        botId: owner.botId,
        threadId: owner.threadId,
        instruction: "Review synthetic records",
        sourceSelections: [binding.id],
        policySelection: { mode: "read" },
        budgetSelection: { capMicros: "1000000", currency: "USD" },
        schedule: { zone: "UTC", at: "09:00" },
      },
      [],
    ),
  );
  expect(goal.sources).toMatchObject([
    { sourceId: binding.id, bindingRef: binding.id, enabled: true },
  ]);
  const { revision } = await goals.revise(
    { userId: owner.userId, spaceId: owner.spaceId },
    {
      goalId: goal.id,
      commandId: randomUUID(),
      expectedRevision: goal.revision,
      patch: { display: { title } },
    },
  );
  return { goal, revision, binding, goals, providerRef };
}

async function settlement(owner: Chat, goalId: string, cardId?: string) {
  const system = asSystem(db.prisma);
  const { spaceId, botId, threadId, userId, organizationId } = owner;
  const task = await system.task.create({
    data: { spaceId, botId, threadId, userId, prompt: "J09 fixture", status: "completed" },
  });
  const run = await system.run.create({
    data: {
      spaceId,
      botId,
      threadId,
      userId,
      taskId: task.id,
      status: "completed",
      trigger: cardId ? "goal" : "user",
    },
  });
  await system.goalBatch.create({
    data: { goalId, batchId: "j09", runId: run.id, generation: 1n, state: "closed" },
  });
  const actions = [];
  for (const state of ["pending", "sending", "uncertain"]) {
    const effect =
      state === "pending"
        ? undefined
        : await system.externalEffect.create({
            data: {
              spaceId,
              runId: run.id,
              kind: "synthetic",
              status: state,
              request: {},
              idempotencyKey: `${goalId}:${state}`,
            },
          });
    actions.push(
      await system.goalAction.create({
        data: {
          goalId,
          actionId: state,
          batchId: "j09",
          state,
          effectId: effect?.id,
          attempt: effect ? 1n : 0n,
          receiptRef: state === "uncertain" ? "synthetic-receipt" : null,
          requestHash: `j09-${state}`,
          grantEpoch: 1n,
          connectionVersion: 1n,
          expiresAt: asOf,
          intentRef: state === "pending" ? "preview-j09" : null,
          waitMessageId: state === "pending" ? (cardId ?? `${goalId}-approval`) : null,
        },
      }),
    );
  }
  for (const state of ["pending", "deferred"]) {
    await system.$executeRaw`
      INSERT INTO goal_outbox
      ("goalId", "deliveryKey", "recipientKey", "channel", "generation", "grantEpoch",
       "payloadHash", "notBefore", "state")
      VALUES (${goalId}, ${state}, 'owner', 'app', 1, 1, 'synthetic', ${asOf}, ${state})`;
  }
  await system.modelCreditAccount.upsert({
    where: { organizationId },
    update: { mode: "credits", balanceMicros: 1_000_000n },
    create: { organizationId, mode: "credits", balanceMicros: 1_000_000n },
  });
  const callId = randomUUID();
  await reserveModelCredits(system, organizationId, 0.01, {
    callId,
    spaceId,
    userId,
    runId: run.id,
  });
  return { actions, callId, runId: run.id };
}

it("AO-A34 J09 断流、撤权清除、换账号后拒绝旧读并保留原结算", async () => {
  const other = await chat("B");
  const remember = await handles.app.request("/api/auth/account-switching/remember", {
    method: "POST",
    headers: { origin, cookie: other.cookie, "content-type": "application/json" },
    body: "{}",
  });
  expect(remember.status).toBe(200);
  const a = await chat("A");
  a.cookie = `${a.cookie}; ${sessionCookieHeader(remember)}`;
  expect(await rpc(a, "me", {})).toMatchObject({ userId: a.userId, spaceId: a.spaceId });
  expect(a.userId).not.toBe(other.userId);
  expect(a.organizationId).not.toBe(other.organizationId);
  const { goal, revision, binding, goals, providerRef } = await setupGoal(a, marker);
  const { goal: controlGoal, revision: controlRevision } = await setupGoal(other, control);
  const { actions, callId, runId } = await settlement(a, goal.id);
  const old = await message(a, marker, oldDate);
  await message(other, control, asOf);
  const aNote = await note(a, marker);
  const bNote = await note(other, control);
  const root = await upload(a, `${marker}.txt`, marker);
  const version = await upload(a, `${marker}.txt`, `${marker} v2`);
  const bFile = await upload(other, "control.txt", control);
  expect(version.version).toBe(2);
  const initialFile = await file(a, version.id);
  expect(initialFile.status).toBe(200);
  const etag = initialFile.headers.get("etag");
  expect(etag).toBeTruthy();
  expect(await initialFile.text()).toBe(`${marker} v2`);

  const system = asSystem(diagnostics.prisma);
  await system.thread.update({
    where: { id: a.threadId },
    data: { historyCompactionSummary: marker, historyCompactedUpToSeq: old.seq },
  });
  expect((await search(a, marker)).messages).toHaveLength(1);
  expect(await countIndexed(a.threadId)).toBe(1);
  expect(await notes(a)).toEqual(
    expect.arrayContaining([expect.objectContaining({ id: aNote.id, content: marker })]),
  );
  const scope = { userId: a.userId, spaceId: a.spaceId };
  expect(await goals.get(scope, { goalId: goal.id })).toMatchObject({
    unchanged: false,
    snapshot: { id: goal.id },
  });

  expect(JSON.stringify(await rpc(a, "threads/get", { botId: a.botId }))).toContain(marker);
  await missing(other, "goals/get", { goalId: goal.id });

  const aAbort = new AbortController();
  const aLogin = new AbortController();
  const bAbort = new AbortController();
  const ready = deferred<Response>();
  const release = deferred();
  try {
    const { reader: aReader } = await opening(a, aAbort);
    // Hold the HTTP body, before decoding. The shared Web/mobile reader must decide
    // whether to return this page even when the transport ignores cancellation.
    const held = readGoalPages(
      async (input) => {
        const response = await request(a, "goals/list", input);
        expect(response.status).toBe(200);
        ready.resolve(response);
        await release.promise;
        const page: RpcOutput<"goals/list"> = (await response.json()).json;
        expect(page.items).toMatchObject([
          { id: goal.id, revision: String(revision), title: marker },
        ]);
        return page;
      },
      () => !aLogin.signal.aborted,
    );
    const pending = await Promise.race([ready.promise, held]);
    assert(pending instanceof Response);
    expect(pending.bodyUsed).toBe(false);
    aAbort.abort();
    // oRPC sends a terminal frame after the subscription iterator finishes.
    let terminal = "";
    for (let chunk = await aReader.read(); !chunk.done; chunk = await aReader.read()) {
      terminal += chunk.value;
    }
    expect(terminal).toBe("event: done\ndata: {}\n\n");

    await expect(connector.connectedAccounts.waitForConnection(providerRef)).resolves.toBeTruthy();
    await rpc(a, "connections/revoke", { connectionId: binding.id });
    await expect(connector.connectedAccounts.waitForConnection(providerRef)).rejects.toThrow(
      "not found",
    );
    const revised = await goals.revise(scope, {
      goalId: goal.id,
      commandId: randomUUID(),
      expectedRevision: revision,
      patch: { sourceSelections: [], display: { title: null } },
    });
    await goals.command(scope, {
      goalId: goal.id,
      commandId: randomUUID(),
      expectedRevision: revised.revision,
      op: "stop",
    });
    expect(await system.connection.findUnique({ where: { id: binding.id } })).toMatchObject({
      status: "revoked",
    });
    expect(await system.goalSource.findMany({ where: { goalId: goal.id } })).toMatchObject([
      { sourceId: binding.id, bindingRef: binding.id, enabled: false },
    ]);
    const inspected = await system.goalAction.findMany({
      where: { goalId: goal.id },
      orderBy: { actionId: "asc" },
      select: {
        actionId: true,
        state: true,
        effectId: true,
        requestHash: true,
        attempt: true,
        receiptRef: true,
      },
    });
    expect(inspected).toEqual(
      actions.map(({ actionId, state, effectId, requestHash, attempt, receiptRef }) => ({
        actionId,
        state: state === "pending" ? "invalidated" : state,
        effectId,
        requestHash,
        attempt,
        receiptRef,
      })),
    );
    expect(
      await system.externalEffect.findMany({ where: { runId }, select: { id: true } }),
    ).toEqual(
      expect.arrayContaining(
        actions.flatMap(({ effectId }) => (effectId ? [{ id: effectId }] : [])),
      ),
    );
    expect(await system.externalEffect.count({ where: { spaceId: a.spaceId } })).toBe(2);
    expect(await system.run.count({ where: { threadId: a.threadId } })).toBe(1);
    expect(
      await system.$queryRaw`
      SELECT state FROM goal_outbox WHERE "goalId" = ${goal.id} ORDER BY "deliveryKey"
    `,
    ).toEqual([{ state: "cancelled" }, { state: "cancelled" }]);

    await eraseHistory();
    await rpc(a, "memory/remove", { documentId: aNote.id });
    await rpc(a, "artifacts/remove", { artifactId: root.id });

    expect(JSON.stringify(await rpc(a, "goals/list", { limit: 50 }))).not.toContain(marker);
    const switched = await handles.app.request("/api/auth/account-switching/switch", {
      method: "POST",
      headers: { origin, cookie: a.cookie, "content-type": "application/json" },
      body: JSON.stringify({ userId: other.userId }),
    });
    expect(switched.status).toBe(200);
    const b = { ...other, cookie: sessionCookieHeader(switched) };
    expect(await rpc(b, "me", {})).toMatchObject({ userId: b.userId, spaceId: b.spaceId });
    aLogin.abort();
    const { reader: bReader, nextGoal } = await opening(b, bAbort);
    const readB = () =>
      readGoalPages(
        (input) => rpc<RpcOutput<"goals/list">>(b, "goals/list", input),
        () => !bAbort.signal.aborted,
      );
    const current = await readB();
    expect(current.items).toMatchObject([{ id: controlGoal.id, title: control }]);
    expect(JSON.stringify(current)).not.toContain(marker);
    await missing(b, "goals/get", { goalId: goal.id });
    await expect(
      goals.get({ userId: b.userId, spaceId: b.spaceId }, { goalId: goal.id }),
    ).rejects.toMatchObject({ kind: "NOT_FOUND", code: "NOT_FOUND" });
    await missing(b, "artifacts/get", { botId: a.botId, artifactId: version.id });
    const bNotes = await notes(b);
    expect(bNotes).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: bNote.id, content: control })]),
    );
    expect(JSON.stringify(bNotes)).not.toContain(marker);
    expect((await search(b, marker)).messages).toHaveLength(0);
    expect((await search(b, control)).messages).toHaveLength(1);
    expect(JSON.stringify(await rpc(b, "threads/get", { botId: b.botId }))).toContain(control);
    expect(await (await file(b, bFile.id)).text()).toBe(control);
    expect(pending.bodyUsed).toBe(false);
    release.resolve();
    await expect(held).rejects.toThrow("Goal list scope changed");
    expect(pending.bodyUsed).toBe(true);
    const paused = await goals.command(
      { userId: b.userId, spaceId: b.spaceId },
      {
        goalId: controlGoal.id,
        commandId: randomUUID(),
        expectedRevision: controlRevision,
        op: "pause",
      },
    );
    expect(await nextGoal()).toBe(true);
    const afterSignal = await readB();
    expect(afterSignal.items).toMatchObject([
      {
        id: controlGoal.id,
        revision: String(paused.receipt.revision),
        phase: "paused",
        title: control,
      },
    ]);
    expect(JSON.stringify(afterSignal)).not.toContain(marker);
    const refreshed = JSON.stringify(await rpc(b, "threads/get", { botId: b.botId }));
    expect(refreshed).toContain(control);
    expect(refreshed).not.toContain(marker);
    expect(JSON.stringify(await notes(b))).not.toContain(marker);
    expect(await aReader.read()).toEqual({ done: true, value: undefined });
    bAbort.abort();
    await bReader.cancel();

    const aNotes = await notes(a);
    const oldHistory = await runAsTenant(a, () => readHistory(db.prisma, a, { messageId: old.id }));
    const summary = await system.thread.findUniqueOrThrow({ where: { id: a.threadId } });
    expect(summary.historyCompactionSummary).toBeNull();
    expect(await system.message.count({ where: { id: old.id } })).toBe(0);
    expect(
      await system.event.count({ where: { threadId: a.threadId, type: "thread.message.created" } }),
    ).toBe(0);
    expect(await system.memberMemoryDocument.count({ where: { id: aNote.id } })).toBe(0);
    expect(
      await system.artifact.count({
        where: { OR: [{ id: root.id }, { rootArtifactId: root.id }] },
      }),
    ).toBe(0);
    for (const artifactId of [root.id, version.id]) {
      await missing(a, "artifacts/get", { botId: a.botId, artifactId });
      for (const account of [a, b]) {
        const response = await file(account, artifactId, etag!);
        expect(response.status).toBe(404);
        expect(await response.text()).not.toContain(marker);
      }
    }
    expect({
      oldProjections: aNotes.filter(({ id }) => id === aNote.id).length,
      oldCandidates: await countIndexed(a.threadId),
      readableBodies: oldHistory.messages.length + (await search(a, marker)).messages.length,
    }).toEqual({ oldProjections: 0, oldCandidates: 0, readableBodies: 0 });
    expect(JSON.stringify(aNotes)).not.toContain(marker);
    await missing(a, "memory/remove", { documentId: aNote.id });
    expect(JSON.stringify(await rpc(a, "threads/get", { botId: a.botId }))).not.toContain(marker);

    const originalHold = await system.modelCreditEntry.findFirst({
      where: { organizationId: a.organizationId, callId },
    });
    expect(originalHold).toMatchObject({ pending: true, spaceId: a.spaceId, userId: a.userId });
    await expect(reserveModelCredits(system, b.organizationId, 0.01, { callId })).rejects.toThrow(
      "Model call belongs to another account",
    );
    expect(
      await system.modelCreditEntry.count({ where: { organizationId: b.organizationId, callId } }),
    ).toBe(0);
  } finally {
    aLogin.abort();
    release.resolve();
    aAbort.abort();
    bAbort.abort();
  }
}, 40_000);

it("AO-A34 J09 补回一条真实索引候选会触发零残留断言，清理后恢复", async () => {
  const owner = await chat("fault");
  const zeroCandidates = async () => expect(await countIndexed(owner.threadId)).toBe(0);
  await zeroCandidates();
  await message(owner, marker, oldDate);
  expect((await search(owner, marker)).messages).toHaveLength(1);
  expect(await countIndexed(owner.threadId)).toBe(1);
  await expect(zeroCandidates()).rejects.toThrow("expected 1 to be +0");
  await eraseHistory();
  await zeroCandidates();
  expect((await search(owner, marker)).messages).toHaveLength(0);
}, 30_000);

// The writer still runs with the application role. Only the isolated test database
// owner can install the deferred trigger. Its condition is local to one transaction.
async function refusePurgeCommit(purge: () => Promise<unknown>) {
  const migrationUrl = process.env.DATABASE_MIGRATION_URL;
  assert(migrationUrl);
  const owner = createDb(migrationUrl);
  try {
    await owner.pool.query(`
      CREATE FUNCTION a34_refuse_purge() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        RAISE EXCEPTION 'A34 refused purge at commit';
      END $$;
      CREATE CONSTRAINT TRIGGER a34_refuse_purge AFTER UPDATE ON goals
        DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
        WHEN (NEW.id = current_setting('rakazo.a34_refuse_goal', true)
          AND OLD."threadId" IS NOT NULL AND NEW."threadId" IS NULL
          AND NEW."instructionRef" = 'purged:v1')
        EXECUTE FUNCTION a34_refuse_purge();
    `);
    try {
      await expect(purge()).rejects.toThrow("A34 refused purge at commit");
    } finally {
      await owner.pool.query(`
        DROP TRIGGER a34_refuse_purge ON goals;
        DROP FUNCTION a34_refuse_purge();
      `);
    }
  } finally {
    await owner.prisma.$disconnect();
    await owner.pool.end();
  }
}

it("AO-A34 J09 整目标清理回滚不留部分写入或信号，提交后重读并核对结算", async () => {
  const a = await chat("purge-A");
  const b = await chat("purge-B");
  expect(b.organizationId).not.toBe(a.organizationId);
  const { goal, revision, goals } = await setupGoal(a, marker);
  const writer = asSystem(db.prisma);
  const readerDb = asSystem(diagnostics.prisma);
  const goalId = goal.id;
  const runMessage = await message(a, marker, oldDate);
  const card = await message(a, marker, oldDate);
  expect(
    await readerDb.$queryRaw`
      SELECT payload->>'messageId' AS id FROM events
      WHERE "threadId" = ${a.threadId} AND type = 'thread.message.created'
        AND jsonb_exists(payload, '$sealed') AND NOT jsonb_exists(payload, 'blocks')
      ORDER BY seq
    `,
  ).toEqual([{ id: runMessage.id }, { id: card.id }]);
  const keptText = `keep ${card.id}`;
  const unrelated = await message(a, keptText, oldDate);
  const other = await message(b, marker, oldDate);
  const blocks = [{ kind: "text", text: marker }];
  const edit = await appendEvent(writer, {
    spaceId: a.spaceId,
    threadId: a.threadId,
    botId: a.botId,
    type: "thread.message.updated",
    payload: { messageId: card.id, role: "user", blocks },
  });
  // The queryable copies can disagree with the sealed payload in either direction.
  // Leave both original, runless creation events intact.
  expect(
    await writer.$executeRaw`
      UPDATE events SET payload = jsonb_set(payload, '{messageId}', to_jsonb(
        CASE WHEN id = ${edit.id} THEN ${unrelated.id}::text ELSE ${card.id}::text END))
      WHERE "threadId" = ${a.threadId} AND jsonb_exists(payload, '$sealed')
        AND (id = ${edit.id} OR payload->>'messageId' = ${unrelated.id})
    `,
  ).toBe(2);
  const { actions, callId, runId } = await settlement(a, goalId, card.id);
  await writer.message.update({ where: { id: runMessage.id }, data: { runId } });
  const initialThread = await writer.thread.update({
    where: { id: a.threadId },
    data: {
      nextEventSeq: { increment: 1 },
      historyCompactionSummary: marker,
      historyCompactedUpToSeq: runMessage.seq,
      historyCompactionRetryAfterSeq: card.seq,
    },
  });
  const event = await writer.event.create({
    data: {
      spaceId: a.spaceId,
      threadId: a.threadId,
      botId: a.botId,
      runId,
      seq: initialThread.nextEventSeq - 1,
      type: "thread.progress",
      payload: { text: marker },
    },
  });
  const artifact = await upload(a, "synthetic-owner-only.txt", marker);
  const delivery = {
    deliveryKey: "confirmed",
    recipientKey: "owner",
    channel: "app",
    actionId: "uncertain",
    receiptRef: "synthetic-delivery-receipt",
  };
  await writer.$executeRaw`
    INSERT INTO goal_outbox
      ("goalId", "deliveryKey", "recipientKey", channel, generation, "grantEpoch",
       "actionId", "payloadHash", "notBefore", state, attempt, "receiptRef")
    VALUES (${goalId}, ${delivery.deliveryKey}, ${delivery.recipientKey}, ${delivery.channel},
            1, 1, ${delivery.actionId}, 'synthetic', clock_timestamp(), 'confirmed', 1,
            ${delivery.receiptRef})
  `;
  const scope = { userId: a.userId, spaceId: a.spaceId };
  const list = () => goals.list(scope, { limit: 10 });
  expect(await goals.get(scope, { goalId })).toMatchObject({
    unchanged: false,
    snapshot: { id: goalId },
  });
  expect((await list()).items.map(({ id }) => id)).toContain(goalId);
  expect((await search(a, marker)).messages).toHaveLength(2);
  expect(await countIndexed(a.threadId)).toBe(3);
  expect(JSON.stringify(await rpc(a, "threads/get", { botId: a.botId }))).toContain(marker);

  await goals.command(scope, {
    goalId,
    commandId: randomUUID(),
    expectedRevision: revision,
    op: "stop",
  });
  const startsAt = new Date("2026-01-01T00:00:00Z");
  const endsAt = new Date("2026-02-01T00:00:00Z");
  await writer.$transaction(async (tx) => {
    await tx.$executeRaw`
      INSERT INTO goal_budget_windows ("goalId", "startsAt", "endsAt", currency, "capMicros", "heldMicros")
      VALUES (${goalId}, ${startsAt}, ${endsAt}, 'USD', 10, 3)
    `;
    await tx.$executeRaw`
      INSERT INTO goal_reservations ("goalId", "startsAt", "callId", "payerRef", "priceVersion", "upperMicros", state)
      VALUES (${goalId}, ${startsAt}, ${callId}, ${a.organizationId}, 'v1', 3, 'held')
    `;
  });

  // This connection never participates in the purge transaction. Check the same
  // row versions both across the refused commit and across the successful replay.
  const snapshot = () => readerDb.$queryRaw`
    SELECT g.xmin::text AS goal, g."nextSeq", t.xmin::text AS thread,
      s.xmin::text AS source, m.xmin::text AS message, c.xmin::text AS card,
      e.xmin::text AS event, r.xmin::text AS run, k.xmin::text AS task,
      h.xmin::text AS reservation, p.xmin::text AS credit,
      ARRAY(SELECT v.xmin::text FROM events v WHERE v."threadId" = t.id ORDER BY v.seq) AS versions,
      (SELECT count(*) FROM goal_journal j WHERE j."goalId" = g.id) AS journal,
      ARRAY(SELECT a.xmin::text FROM goal_actions a WHERE a."goalId" = g.id
            ORDER BY a."actionId") AS actions,
      ARRAY(SELECT d.xmin::text FROM goal_outbox d WHERE d."goalId" = g.id
            ORDER BY d."deliveryKey", d."recipientKey", d.channel) AS deliveries
    FROM goals g JOIN goal_sources s ON s."goalId" = g.id
    JOIN threads t ON t.id = ${a.threadId}
    JOIN messages m ON m.id = ${runMessage.id} JOIN messages c ON c.id = ${card.id}
    JOIN events e ON e.id = ${event.id} JOIN runs r ON r.id = ${runId}
    JOIN tasks k ON k.id = r."taskId"
    JOIN goal_reservations h ON h."goalId" = g.id AND h."callId" = ${callId}
    JOIN model_credit_entries p ON p."callId" = h."callId"
    WHERE g.id = ${goalId}
  `;
  const [{ cutoff }] = await writer.$queryRaw<[{ cutoff: Date }]>`
    SELECT clock_timestamp() AS cutoff
  `;
  const purge = (refuseCommit = false) =>
    writer.$transaction(async (tx) => {
      if (refuseCommit) {
        await tx.$executeRaw`SELECT set_config('rakazo.a34_refuse_goal', ${goalId}, true)`;
      }
      return purgeGoalIn(tx, goalId, { removeBody: true, keepUnsettled: true }, cutoff);
    });

  const membership = await currentGoalMembership(readerDb, scope);
  assert(membership);
  const topic = goalChangesTopic(membership);
  const signals: { topic: string; payload: string }[] = [];
  const listener = await diagnostics.pool.connect();
  listener.on("notification", ({ payload }) => {
    if (!payload) return;
    const signal: { topic: string; payload: string } = JSON.parse(payload);
    if (signal.topic.startsWith("goal-changes:")) signals.push(signal);
  });
  const takeSignals = async () => {
    // A round trip on the LISTEN connection drains earlier commits, without a sleep.
    await listener.query("SELECT 1");
    return signals.splice(0);
  };
  const rollbackAbort = new AbortController();
  const commitAbort = new AbortController();
  try {
    await listener.query("LISTEN rakazo_events");
    const rollbackStream = await opening(a, rollbackAbort);
    const beforeFailure = await snapshot();
    expect(beforeFailure).toHaveLength(1);
    const stopped = await rpc<RpcOutput<"goals/get">>(a, "goals/get", { goalId });
    expect(stopped).toMatchObject({ id: goalId, phase: "stopped", title: marker });
    const original = await replay(a);
    const foreign = await replay(b);
    const created = { type: "thread.message.created", runId: null };
    expect(original).toMatchObject([
      { ...created, payload: { messageId: runMessage.id, blocks } },
      { ...created, payload: { messageId: card.id, blocks } },
      { ...created, payload: { messageId: unrelated.id, blocks: unrelated.blocks } },
      { id: edit.id, type: edit.type, runId: null, payload: { messageId: card.id, blocks } },
    ]);
    expect(foreign).toMatchObject([{ ...created, payload: { messageId: other.id, blocks } }]);

    await refusePurgeCommit(() => purge(true));
    expect(await takeSignals()).toEqual([]);
    expect(await snapshot()).toEqual(beforeFailure);
    expect(await replay(a)).toEqual(original);
    expect(await replay(b)).toEqual(foreign);
    expect(await rpc(a, "goals/get", { goalId })).toEqual(stopped);
    expect((await list()).items).toMatchObject([{ id: goalId, displayTitle: marker }]);
    expect(await readerDb.goalSource.count({ where: { goalId, enabled: true } })).toBe(1);
    expect(await readerDb.thread.findUniqueOrThrow({ where: { id: a.threadId } })).toMatchObject({
      historyCompactionSummary: marker,
      historyCompactionGeneration: initialThread.historyCompactionGeneration,
    });
    expect(await readerDb.event.findUniqueOrThrow({ where: { id: event.id } })).toMatchObject({
      payload: { text: marker },
    });
    expect(await countIndexed(a.threadId)).toBe(3);
    expect((await search(a, marker)).messages).toHaveLength(2);
    expect(JSON.stringify(await rpc(a, "threads/get", { botId: a.botId }))).toContain(marker);

    // Drain through the terminal frame before retrying. A rollback notification
    // must not be mistaken for the next commit's success on the HTTP stream.
    await rollbackStream.closeWithoutChange();
    expect(await takeSignals()).toEqual([]);
    const stream = await opening(a, commitAbort);
    const retained = await purge();
    expect(retained).toEqual({
      goalId,
      actions: actions.slice(1).map(({ actionId, effectId, receiptRef }) => ({
        actionId,
        effectId,
        receiptRef,
      })),
      deliveries: [delivery],
      callIds: [callId],
    });

    expect(await stream.nextGoal()).toBe(true);
    expect(await takeSignals()).toEqual([{ topic, payload: JSON.stringify({ type: "goals" }) }]);
    await missing(a, "goals/get", { goalId });
    await missing(b, "goals/get", { goalId });
    await expect(goals.get(scope, { goalId })).rejects.toMatchObject({
      kind: "NOT_FOUND",
      code: "NOT_FOUND",
    });
    expect((await list()).items.map(({ id }) => id)).not.toContain(goalId);
    expect(JSON.stringify(await rpc(a, "threads/get", { botId: a.botId }))).not.toContain(marker);
    expect((await search(a, marker)).messages).toHaveLength(0);
    expect(await countIndexed(a.threadId)).toBe(1);
    expect((await search(a, "keep")).messages).toMatchObject([
      { messageId: unrelated.id, text: keptText },
    ]);
    expect((await search(b, marker)).messages).toMatchObject([
      { messageId: other.id, text: marker },
    ]);
    await expect(
      goals.get({ userId: b.userId, spaceId: b.spaceId }, { goalId }),
    ).rejects.toMatchObject({ kind: "NOT_FOUND", code: "NOT_FOUND" });
    await missing(b, "artifacts/get", { botId: a.botId, artifactId: artifact.id });
    expect(
      await readerDb.$queryRaw`
        SELECT blocks, "searchTokens" FROM messages WHERE id IN (${runMessage.id}, ${card.id})
      `,
    ).toEqual([
      { blocks: [{ kind: "text", text: "" }], searchTokens: [] },
      { blocks: [{ kind: "text", text: "" }], searchTokens: [] },
    ]);
    expect((await readerDb.event.findUniqueOrThrow({ where: { id: event.id } })).payload).toEqual(
      {},
    );
    const [runCreated, cardCreated, kept, cardUpdated] = original;
    expect(await replay(a)).toEqual([
      { ...runCreated, payload: {} },
      { ...cardCreated, payload: {} },
      kept,
      { ...cardUpdated, payload: {} },
    ]);
    expect(await replay(b)).toEqual(foreign);
    expect(await readerDb.goal.findUniqueOrThrow({ where: { id: goalId } })).toMatchObject({
      instructionRef: "purged:v1",
      displayTitleCiphertext: null,
      threadId: null,
    });
    expect(await readerDb.thread.findUniqueOrThrow({ where: { id: a.threadId } })).toMatchObject({
      historyCompactionSummary: null,
      historyCompactedUpToSeq: null,
      historyCompactionRetryAfterSeq: null,
      historyCompactionGeneration: initialThread.historyCompactionGeneration + 1,
    });
    expect(await readerDb.goalSource.count({ where: { goalId, enabled: true } })).toBe(0);

    const [retainedDelivery] = retained.deliveries;
    const retainedAction = retained.actions.find(({ actionId }) => actionId === delivery.actionId);
    assert(retainedDelivery && retainedAction);
    expect(
      await readerDb.$queryRaw`
      SELECT a."actionId", b."runId", e.id AS "effectId", r."callId", r.state, r."payerRef"
      FROM goal_outbox d
      JOIN goal_actions a ON a."goalId" = d."goalId" AND a."actionId" = d."actionId"
      JOIN goal_batches b ON b."goalId" = a."goalId" AND b."batchId" = a."batchId"
      JOIN external_effects e ON e.id = a."effectId" AND e."runId" = b."runId"
      JOIN goal_reservations r ON r."goalId" = b."goalId"
      WHERE d."goalId" = ${retained.goalId}
        AND d."deliveryKey" = ${retainedDelivery.deliveryKey}
        AND d."recipientKey" = ${retainedDelivery.recipientKey}
        AND d.channel = ${retainedDelivery.channel}
        AND r."callId" = ${retained.callIds[0]}
    `,
    ).toEqual([
      {
        actionId: delivery.actionId,
        runId,
        effectId: retainedAction.effectId,
        callId,
        state: "held",
        payerRef: a.organizationId,
      },
    ]);
    expect(
      await readerDb.modelCreditEntry.findFirstOrThrow({
        where: { organizationId: a.organizationId, callId },
      }),
    ).toMatchObject({ pending: true, spaceId: a.spaceId, userId: a.userId, runId });
    await expect(reserveModelCredits(writer, b.organizationId, 0.01, { callId })).rejects.toThrow(
      "Model call belongs to another account",
    );

    const beforeReplay = await snapshot();
    expect(beforeReplay).toHaveLength(1);
    expect(await purge()).toEqual(retained);
    expect(await snapshot()).toEqual(beforeReplay);
    expect(await takeSignals()).toEqual([]);
    await stream.closeWithoutChange();
  } finally {
    rollbackAbort.abort();
    commitAbort.abort();
    listener.release(true);
  }
}, 40_000);

it("AO-A34 J09 历史先裁剪原消息，清理目标时只擦除关联的较新编辑正文", async () => {
  const a = await chat("pruned-A");
  const b = await chat("pruned-B");
  expect(b.organizationId).not.toBe(a.organizationId);
  const { goal, revision, goals } = await setupGoal(a, marker);
  const writer = asSystem(db.prisma);
  const readerDb = asSystem(diagnostics.prisma);
  const card = await message(a, marker, oldDate);
  const unrelated = await message(a, `keep ${card.id}`, oldDate);
  const other = await message(b, marker, asOf);
  for (const { id, blocks } of [card, unrelated]) {
    const edit = await appendEvent(writer, {
      spaceId: a.spaceId,
      threadId: a.threadId,
      botId: a.botId,
      type: "thread.message.updated",
      payload: { messageId: id, role: "user", blocks },
    });
    await writer.event.update({ where: { id: edit.id }, data: { createdAt: asOf } });
  }
  await settlement(a, goal.id, card.id);
  await goals.command(
    { userId: a.userId, spaceId: a.spaceId },
    { goalId: goal.id, commandId: randomUUID(), expectedRevision: revision, op: "stop" },
  );

  await eraseHistory();
  expect(await readerDb.message.count({ where: { threadId: a.threadId } })).toBe(0);
  expect(
    await readerDb.$queryRaw`
      SELECT payload->>'messageId' AS id FROM events
      WHERE "threadId" = ${a.threadId} AND type = 'thread.message.updated'
        AND jsonb_exists(payload, '$sealed') AND NOT jsonb_exists(payload, 'blocks')
      ORDER BY seq
    `,
  ).toEqual([{ id: card.id }, { id: unrelated.id }]);
  const original = await replay(a);
  const foreign = await replay(b);
  const updated = { type: "thread.message.updated", runId: null };
  const blocks = [{ kind: "text", text: marker }];
  expect(original).toMatchObject([
    { ...updated, payload: { messageId: card.id, blocks } },
    { ...updated, payload: { messageId: unrelated.id, blocks: unrelated.blocks } },
  ]);
  expect(foreign).toMatchObject([{ payload: { messageId: other.id, blocks } }]);

  const [{ cutoff }] = await writer.$queryRaw<[{ cutoff: Date }]>`
    SELECT clock_timestamp() AS cutoff
  `;
  const purge = () =>
    writer.$transaction((tx) =>
      purgeGoalIn(tx, goal.id, { removeBody: true, keepUnsettled: true }, cutoff),
    );
  const retained = await purge();
  const expected = [{ ...original[0], payload: {} }, original[1]];
  expect(await replay(a)).toEqual(expected);
  expect(await replay(b)).toEqual(foreign);
  expect(await purge()).toEqual(retained);
  expect(await replay(a)).toEqual(expected);
  expect(await replay(b)).toEqual(foreign);
}, 30_000);
