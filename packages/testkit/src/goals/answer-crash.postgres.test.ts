import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Bot, ThreadMessagePage } from "@rakazo/contracts";
import type { PauseRunForInput } from "@rakazo/db";
import { createDb, finalizeRun, pauseRunForInput } from "@rakazo/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sessionCookieHeader } from "../index.js";
import { asSystem } from "../system-db.js";

type App = Awaited<ReturnType<typeof import("@rakazo/api/app").createApp>>["app"];

const hasDb = process.env.VERIFY_DATABASE === "1" && Boolean(process.env.DATABASE_URL);
const origin = "http://127.0.0.1:5173";
const question = "Which city should I use?";

async function boot(databaseUrl: string) {
  const dataDir = mkdtempSync(path.join(tmpdir(), "rakazo-answer-crash-"));
  try {
    const { createApp } = await import("@rakazo/api/app");
    const handles = await createApp({
      databaseUrl,
      dataDir,
      wakeupDriver: "graphile",
      sandboxProvider: "fake",
      agentRuntime: "scripted",
    });
    const observer = createDb(databaseUrl);
    return {
      app: handles.app,
      write: asSystem(handles.prisma),
      read: asSystem(observer.prisma),
      async stop() {
        try {
          await handles.stop();
        } finally {
          try {
            await observer.pool.end();
          } finally {
            rmSync(dataDir, { recursive: true, force: true });
          }
        }
      },
    };
  } catch (error) {
    rmSync(dataDir, { recursive: true, force: true });
    throw error;
  }
}

async function sessions(app: App) {
  const email = `answer-crash-${randomUUID()}@rakazo.test`;
  const body = JSON.stringify({ email, password: "test-password-123", name: "Answer User" });
  const headers = { "content-type": "application/json", origin };
  const phone = await app.request("/api/auth/sign-up/email", { method: "POST", headers, body });
  const desktop = await app.request("/api/auth/sign-in/email", { method: "POST", headers, body });
  expect(phone.ok).toBe(true);
  expect(desktop.ok).toBe(true);
  const cookies = [sessionCookieHeader(phone), sessionCookieHeader(desktop)];
  expect(cookies[0]).toBeTruthy();
  expect(cookies[1]).toBeTruthy();
  expect(cookies[0]).not.toBe(cookies[1]);
  return cookies;
}

async function rpc<T>(app: App, cookie: string, proc: string, input: unknown): Promise<T> {
  const response = await app.request(`/rpc/${proc}`, {
    method: "POST",
    headers: { "content-type": "application/json", origin, cookie },
    body: JSON.stringify({ json: input }),
  });
  const payload = (await response.json()) as { json: T; error?: unknown };
  expect(response.ok, `${proc}: ${JSON.stringify(payload.error)}`).toBe(true);
  expect(payload.error).toBeUndefined();
  return payload.json;
}

function barrier() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function fixture({ app, write, read }: Awaited<ReturnType<typeof boot>>) {
  const cookies = await sessions(app);
  const bot = await rpc<Bot>(app, cookies[0]!, "bots/create", {
    name: "Answer Bot",
    title: "Answer Bot",
    description: "",
    instructions: "",
    notifyOnFinish: true,
  });
  const thread = await read.thread.findUniqueOrThrow({ where: { botId: bot.id } });
  const scope = { spaceId: thread.spaceId, botId: bot.id, threadId: thread.id };
  const userScope = { ...scope, userId: thread.userId };
  const leaseOwner = "worker-1";
  const leaseFence = 1;
  const leaseExpiresAt = new Date(Date.now() + 60_000);
  const { taskId, runId, attemptId } = await write.$transaction(async (tx) => {
    const task = await tx.task.create({
      data: { ...userScope, status: "running", prompt: "Find the forecast" },
    });
    const run = await tx.run.create({
      data: {
        ...userScope,
        taskId: task.id,
        status: "running",
        trigger: "manual",
        leaseOwner,
        leaseFence,
        leaseExpiresAt,
        wakeAt: leaseExpiresAt,
      },
    });
    const attempt = await tx.attempt.create({
      data: { runId: run.id, status: "running", fence: leaseFence },
    });
    return { taskId: task.id, runId: run.id, attemptId: attempt.id };
  });
  const claim = { runId, attemptId, leaseFence };
  const input: PauseRunForInput = {
    ...scope,
    ...claim,
    leaseOwner,
    blocks: [{ kind: "ask", text: question, status: "pending" }],
  };

  return {
    claim,
    input,
    taskId,
    cookies,
    async snapshot() {
      return read.$transaction(async (tx) => ({
        run: await tx.run.findUniqueOrThrow({ where: { id: runId } }),
        task: await tx.task.findUniqueOrThrow({ where: { id: taskId } }),
        attempts: await tx.attempt.findMany({ where: { runId }, orderBy: { id: "asc" } }),
        messages: await tx.message.findMany({
          where: { threadId: thread.id, runId },
          orderBy: { seq: "asc" },
        }),
        events: await tx.event.findMany({
          where: { threadId: thread.id },
          orderBy: { seq: "asc" },
        }),
        versions: await tx.$queryRaw`
          SELECT 'run' AS kind, id, xmin::text AS xmin FROM runs WHERE id = ${runId}
          UNION ALL SELECT 'task', id, xmin::text FROM tasks WHERE id = ${taskId}
          UNION ALL SELECT 'attempt', id, xmin::text FROM attempts WHERE "runId" = ${runId}
          UNION ALL SELECT 'message', id, xmin::text FROM messages WHERE "threadId" = ${thread.id}
          UNION ALL SELECT 'event', id, xmin::text FROM events WHERE "threadId" = ${thread.id}
          ORDER BY kind, id
        `,
      }));
    },
    pause(overrides: Partial<PauseRunForInput> = {}) {
      return pauseRunForInput(write, { ...input, ...overrides });
    },
  };
}

describe.skipIf(!hasDb)("answer crash: persisted run input", () => {
  let app: Awaited<ReturnType<typeof boot>>;

  beforeAll(async () => {
    app = await boot(process.env.DATABASE_URL!);
  });
  afterAll(async () => {
    await app?.stop();
  });

  it("persists the pending card and releases the original run lease", async () => {
    const f = await fixture(app);
    const result = await f.pause();
    expect(result).not.toBe(false);
    const { run, attempts, messages, events } = await f.snapshot();
    expect(run).toMatchObject({
      status: "waiting_input",
      leaseOwner: null,
      leaseExpiresAt: null,
      leaseFence: 1,
      wakeAt: null,
    });
    expect(attempts).toMatchObject([
      { id: f.claim.attemptId, fence: 1, status: "waiting_input", finishedAt: expect.any(Date) },
    ]);
    expect(messages).toMatchObject([{ role: "bot", blocks: f.input.blocks }]);
    expect(events.find((event) => event.type === "thread.message.created")?.payload).toMatchObject({
      messageId: messages[0]!.id,
    });
    expect(
      events.filter((event) => event.runId === f.claim.runId).map((event) => event.type),
    ).toEqual(["thread.message.created", "run.waiting_input"]);
  });

  it("lets two sessions read the same pending card without writing business state", async () => {
    const f = await fixture(app);
    expect(await f.pause()).not.toBe(false);
    const waiting = await f.snapshot();
    expect(waiting.run.status).toBe("waiting_input");
    expect(waiting.attempts).toHaveLength(1);
    expect(waiting.messages).toHaveLength(1);
    const messageId = waiting.messages[0]!.id;

    for (const cookie of f.cookies) {
      const before = await f.snapshot();
      expect(before).toEqual(waiting);
      const page = await rpc<ThreadMessagePage>(app.app, cookie, "threads/messages", {
        botId: f.input.botId,
        around: { messageId },
      });
      expect(page.messages.find((message) => message.id === messageId)).toMatchObject({
        id: messageId,
        role: "bot",
        blocks: f.input.blocks,
      });
      expect(await f.snapshot()).toEqual(before);
    }
  });

  it("commits the inserted card and hook write together with the pause", async () => {
    const f = await fixture(app);
    const before = await f.snapshot();
    const entered = barrier();
    const release = barrier();
    const marker = "hook recorded the inserted card";
    let observed: { messageId: string; claim: typeof f.claim } | undefined;
    const paused = f.pause({
      afterMessageInsert: async (tx, card, claim) => {
        const message = await tx.message.findUniqueOrThrow({ where: { id: card.messageId } });
        expect(message).toMatchObject({
          runId: claim.runId,
          threadId: f.input.threadId,
          blocks: f.input.blocks,
        });
        observed = { messageId: card.messageId, claim };
        await tx.task.update({ where: { id: f.taskId }, data: { prompt: marker } });
        entered.resolve();
        await release.promise;
      },
    });

    try {
      expect(await Promise.race([entered.promise.then(() => "hook"), paused])).toBe("hook");
      expect(before.run.status).toBe("running");
      expect(before.messages).toHaveLength(0);
      expect(await f.snapshot()).toEqual(before);
    } finally {
      release.resolve();
      await paused;
    }

    const after = await f.snapshot();
    expect(after.run.status).toBe("waiting_input");
    expect(after.task.prompt).toBe(marker);
    expect(after.messages).toHaveLength(1);
    expect(observed).toEqual({
      messageId: after.messages[0]!.id,
      claim: {
        runId: after.run.id,
        attemptId: after.attempts[0]!.id,
        leaseFence: after.run.leaseFence,
      },
    });
  });

  it("rolls back the card, run, attempt and hook write when the hook throws", async () => {
    const f = await fixture(app);
    const before = await f.snapshot();
    expect(before.run).toMatchObject({ status: "running", leaseOwner: "worker-1", leaseFence: 1 });
    expect(before.run.leaseExpiresAt).toBeInstanceOf(Date);
    expect(before.attempts).toMatchObject([{ status: "running", finishedAt: null }]);
    expect(before.messages).toHaveLength(0);
    const failure = new Error("abort pause in afterMessageInsert");

    await expect(
      f.pause({
        afterMessageInsert: async (tx) => {
          await tx.task.update({ where: { id: f.taskId }, data: { prompt: "rolled back marker" } });
          throw failure;
        },
      }),
    ).rejects.toBe(failure);
    expect(await f.snapshot()).toEqual(before);
  });

  it("refuses a pause or a completion without the running lease and leaves no residue", async () => {
    const f = await fixture(app);
    const before = await f.snapshot();
    expect(before.run).toMatchObject({ status: "running", leaseOwner: "worker-1", leaseFence: 1 });
    expect(await f.pause({ leaseFence: 2 })).toBe(false);
    expect(await f.snapshot()).toEqual(before);
    expect(await f.pause({ leaseOwner: "worker-2" })).toBe(false);
    expect(await f.snapshot()).toEqual(before);
    for (const stale of [{ leaseFence: 2 }, { leaseOwner: "worker-2" }]) {
      expect(
        await finalizeRun(app.write, {
          ...f.input,
          ...stale,
          taskId: f.taskId,
          outcome: "completed",
          blocks: [{ kind: "text", text: "Stale completion" }],
        }),
      ).toBe(false);
      expect(await f.snapshot()).toEqual(before);
    }
    await expect(f.pause({ attemptId: randomUUID() })).rejects.toThrow(
      "Active run attempt was not available to pause",
    );
    expect(await f.snapshot()).toEqual(before);
    expect(await f.pause()).not.toBe(false);
    expect((await f.snapshot()).run.status).toBe("waiting_input");
  });

  it("rejects pause and finalization by the old lease after the run waits", async () => {
    const f = await fixture(app);
    expect(await f.pause()).not.toBe(false);
    const waiting = await f.snapshot();
    expect(waiting.run.status).toBe("waiting_input");
    expect(await f.pause()).toBe(false);
    expect(await f.snapshot()).toEqual(waiting);
    expect(
      await finalizeRun(app.write, {
        ...f.input,
        taskId: f.taskId,
        outcome: "completed",
        blocks: [{ kind: "text", text: "Stale completion" }],
      }),
    ).toBe(false);
    expect(await f.snapshot()).toEqual(waiting);
  });
});
