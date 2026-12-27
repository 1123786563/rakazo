// A34 / J09 的隔离草稿。仅使用合成账号和材料。
// 非目标材料沿用临时政策 pruneChatHistory、memory.remove、artifacts.remove。
// 目标自有材料由 A28 purgeGoalIn 统一清理。草稿基线通过 @rakazo/db 根导出清理入口及保留引用类型。
// D27 需要 evaluateMemory(frozenCases, retrieve) 的来源/epoch 评估。
// D31/E31 需要 GoalResult 的打开/核对入口及 Web、Electron、手机前台和缓存证据。
// 目标读写走 A26 受限 DB 入口，其余产品会话读通过 HTTP RPC。
// 故障对照补回真实索引候选，正式验收须变异真实清理决策点。
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ComposioConnector, FakeComposioClient, PostgresRealtimeFanout } from "@rakazo/adapters";
import { createApp } from "@rakazo/api/app";
import { normalizeCreateGoal } from "@rakazo/contracts";
import { deferred } from "@rakazo/core/test-async";
import {
  asSystem,
  createDb,
  createGoalDb,
  pruneChatHistory,
  purgeGoalIn,
  readHistory,
  reserveModelCredits,
  runAsTenant,
  searchHistory,
  sendUserMessage,
} from "@rakazo/db";
import { sessionCookieHeader } from "@rakazo/testkit";
import { afterAll, assert, beforeAll, expect, it } from "vitest";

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
    AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]),
  );
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toContain("text/event-stream");
  const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) throw new Error("订阅在目标打开帧之前结束");
      buffer += chunk.value;
      let separator = buffer.indexOf("\n\n");
      while (separator >= 0) {
        const frame = buffer.slice(0, separator);
        buffer = buffer.slice(separator + 2);
        const data = frame.split("\n").find((line) => line.startsWith("data:"));
        if (data) {
          const event = JSON.parse(data.slice(5)).json;
          if (event?.type === "goals") {
            expect(event).toEqual({ type: "goals" });
            return reader;
          }
        }
        separator = buffer.indexOf("\n\n");
      }
    }
  } catch (error) {
    await reader.cancel();
    throw error;
  }
}

async function setupGoal(owner: Chat) {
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
  return { goal, binding, goals, providerRef };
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

it("J09 断流、撤权清除、换账号后拒绝旧读并保留原结算", async () => {
  const a = await chat("A");
  const b = await chat("B");
  expect(a.userId).not.toBe(b.userId);
  expect(a.organizationId).not.toBe(b.organizationId);
  const { goal, binding, goals, providerRef } = await setupGoal(a);
  const { actions, callId, runId } = await settlement(a, goal.id);
  const old = await message(a, marker, oldDate);
  await message(b, control, asOf);
  const aNote = await note(a, marker);
  const bNote = await note(b, control);
  const root = await upload(a, `${marker}.txt`, marker);
  const version = await upload(a, `${marker}.txt`, `${marker} v2`);
  const bFile = await upload(b, "control.txt", control);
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

  const aAbort = new AbortController();
  const bAbort = new AbortController();
  const ready = deferred();
  const release = deferred();
  try {
    const aReader = await opening(a, aAbort);
    const held = rpc(a, "threads/get", { botId: a.botId }).then(async (result) => {
      ready.resolve();
      await release.promise;
      return result;
    });
    await Promise.race([ready.promise, held]);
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
      expectedRevision: goal.revision,
      patch: { sourceSelections: [] },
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

    const bReader = await opening(b, bAbort);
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
    release.resolve();
    expect(JSON.stringify(await held)).toContain(marker);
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
    release.resolve();
    aAbort.abort();
    bAbort.abort();
  }
}, 40_000);

it("J09 补回一条真实索引候选会触发零残留断言，清理后恢复", async () => {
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

it("J09 整目标清理提交后经变更信号重读，并回查最小结算凭据", async () => {
  const a = await chat("purge-A");
  const b = await chat("purge-B");
  const { goal, goals } = await setupGoal(a);
  const writer = asSystem(db.prisma);
  const readerDb = asSystem(diagnostics.prisma);
  const goalId = goal.id;
  const runMessage = await message(a, marker, oldDate);
  const card = await message(a, marker, oldDate);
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
  expect(await countIndexed(a.threadId)).toBe(2);
  expect(JSON.stringify(await rpc(a, "threads/get", { botId: a.botId }))).toContain(marker);

  await goals.command(scope, {
    goalId,
    commandId: randomUUID(),
    expectedRevision: goal.revision,
    op: "stop",
  });
  // Subscribe after stop so the next goals frame must come from the purge commit.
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

  const abort = new AbortController();
  const stream = await opening(a, abort);
  try {
    const [{ cutoff }] = await writer.$queryRaw<[{ cutoff: Date }]>`
      SELECT clock_timestamp() AS cutoff
    `;
    const purge = () =>
      writer.$transaction((tx) =>
        purgeGoalIn(tx, goalId, { removeBody: true, keepUnsettled: true }, cutoff),
      );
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

    let buffer = "";
    for (;;) {
      const chunk = await stream.read();
      if (chunk.done) throw new Error("清理提交后未收到 goals 变更信号");
      buffer += chunk.value;
      const frames = buffer.split("\n\n");
      buffer = frames.pop() ?? "";
      const changes = frames
        .flatMap((frame) => frame.split("\n").filter((line) => line.startsWith("data:")))
        .map((line) => JSON.parse(line.slice(5)).json)
        .filter((event) => event?.type === "goals");
      if (changes.length) {
        expect(changes[0]).toEqual({ type: "goals" });
        break;
      }
    }

    await expect(goals.get(scope, { goalId })).rejects.toMatchObject({
      kind: "NOT_FOUND",
      code: "NOT_FOUND",
    });
    expect((await list()).items.map(({ id }) => id)).not.toContain(goalId);
    expect(JSON.stringify(await rpc(a, "threads/get", { botId: a.botId }))).not.toContain(marker);
    expect((await search(a, marker)).messages).toHaveLength(0);
    expect(await countIndexed(a.threadId)).toBe(0);
    await expect(
      goals.get({ userId: b.userId, spaceId: b.spaceId }, { goalId }),
    ).rejects.toMatchObject({ kind: "NOT_FOUND", code: "NOT_FOUND" });
    await missing(b, "artifacts/get", { botId: a.botId, artifactId: artifact.id });
    expect(
      await readerDb.$queryRaw`
        SELECT blocks, "searchTokens" FROM messages WHERE id = ${runMessage.id}
      `,
    ).toEqual([{ blocks: [{ kind: "text", text: "" }], searchTokens: [] }]);
    expect(await readerDb.event.findUniqueOrThrow({ where: { id: event.id } })).toMatchObject({
      payload: {},
    });
    expect(await readerDb.goal.findUniqueOrThrow({ where: { id: goalId } })).toMatchObject({
      instructionRef: "purged:v1",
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

    const snapshot = () => readerDb.$queryRaw`
      SELECT g.xmin::text AS goal, g."nextSeq", t.xmin::text AS thread,
        (SELECT count(*) FROM goal_journal j WHERE j."goalId" = g.id) AS journal,
        ARRAY(SELECT a.xmin::text FROM goal_actions a WHERE a."goalId" = g.id
              ORDER BY a."actionId") AS actions,
        ARRAY(SELECT d.xmin::text FROM goal_outbox d WHERE d."goalId" = g.id
              ORDER BY d."deliveryKey", d."recipientKey", d.channel) AS deliveries
      FROM goals g CROSS JOIN threads t WHERE g.id = ${goalId} AND t.id = ${a.threadId}
    `;
    const beforeReplay = await snapshot();
    expect(beforeReplay).toHaveLength(1);
    expect(await purge()).toEqual(retained);
    expect(await snapshot()).toEqual(beforeReplay);
  } finally {
    abort.abort();
    await stream.cancel();
  }
}, 40_000);
