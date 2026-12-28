import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { goalJobKey, parseBackgroundJob } from "@rakazo/adapter-kit";
import type { GoalAnswerCommand } from "@rakazo/adapters";
import {
  createRunRuntime,
  GraphileJobPublisher,
  GraphileJobWorkerHost,
  InMemoryRealtimeFanout,
  LocalArtifactStore,
  runRuntimeEnvFromProcess,
  submitGoalAnswer,
} from "@rakazo/adapters";
import { createPageIngest } from "@rakazo/adapters/goal-replay";
import type { ThreadMessagePage } from "@rakazo/contracts";
import { goalActionKey } from "@rakazo/core/node/goal-action-key";
import { deferred } from "@rakazo/core/test-async";
import {
  asSystem,
  createDb,
  createGoalDb,
  createThreadEvents,
  ensureMemberThread,
  runAsSystem,
  runAsTenant,
} from "@rakazo/db";
import { prepareQuoteSnapshotKeys, storeQuoteSnapshotIn } from "@rakazo/db/goal-quote-snapshot";
import { unwrapJobPayload } from "@rakazo/logging";
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from "vitest";
import { sessionCookieHeader } from "../index.js";

type App = Awaited<ReturnType<typeof import("@rakazo/api/app").createApp>>["app"];
type Params = Parameters<typeof createRunRuntime>;
const origin = "http://127.0.0.1:5173";
const url = process.env.DATABASE_URL;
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

// The parent kills this process while the transaction or its caller is still suspended.
const decisionWorker = `
import { once } from "node:events";
import { hostname } from "node:os";
import {
  createRunRuntime, GraphileJobPublisher, InMemoryRealtimeFanout, LocalArtifactStore,
  runRuntimeEnvFromProcess, submitGoalAnswer
} from "@rakazo/adapters";
import { createDb, createThreadEvents, runAsTenant } from "@rakazo/db";

if (process.env.VERIFY_DATABASE !== "1" || !process.env.DATABASE_URL || !process.send)
  throw new Error("An isolated test database and parent are required");
const input = once(process, "message");
process.send("ready");
const [{ stop, tenant, command, grant, trial }] = await input;
const db = createDb(process.env.DATABASE_URL, { encryptContent: true });
const jobs = new GraphileJobPublisher(db.pool);
async function park(at) {
  if (stop !== at) return;
  process.send(at);
  await new Promise(() => {});
}
if (trial) {
  const { dir, proposal, scope, metering, backupKey } = trial;
  const { spaceId, goalId, batchId, runId } = scope;
  const realtime = new InMemoryRealtimeFanout();
  const host = createRunRuntime(
    runRuntimeEnvFromProcess({ NODE_ENV: "test", DATA_DIR: dir }),
    { stack: { connector: {} }, integrationSettings: {} },
    {
      prisma: db.prisma, jobs, events: createThreadEvents(db.prisma, realtime), realtime,
      artifacts: new LocalArtifactStore(dir), secrets: [], billingEnabled: true,
      runtime: { run: async () => { throw new Error("Unexpected ordinary model turn"); } },
      pageRevisionRuntime: {},
      heldApprovalProposal: proposal,
      goalOfflineHost: {
        currentOfflineMetering: new Map([[JSON.stringify([spaceId, goalId, "offline-fixture"]), metering]]),
        limits: { maxOutputTokens: 128, timeoutMs: 5000 },
        nextClaim: {
          kind: "offline", scope: { ...scope, workerId: hostname() + ":" + process.pid },
          metering, fixtureResponse: "A quote is ready", quoteDraftKeys: db.contentKeys,
        },
        async resolveApproval(input) {
          if (input.runId !== runId || input.name !== "post_to_group") return null;
          return { scope: { allowed: [], requiresApproval: ["post_to_group"], disabled: [] } };
        },
      },
      goalTrial: {
        spaceId, producer: 1, api: 1, worker: 1, allowedTools: ["read"], quoteKeys: db.contentKeys,
        read: async () => { throw new Error("Unexpected source read"); },
      },
    }
  );
  await host.goal.startAttempt({ runId, batchId, generation: "1", backupKey });
  await park("afterT4");
} else {
  await submitGoalAnswer({
    jobs, approvalScope: grant,
    prepareContentKeys: async (spaceId) => { await db.contentKeys.all(spaceId); },
    transaction: async (actor, work) => {
      const result = await runAsTenant(actor, () => db.prisma.$transaction(async tx => {
        const value = await work(tx);
        await park("beforeCommit");
        return value;
      }, { timeout: 30000 }));
      await park("afterCommit");
      return result;
    },
    async startAttempt() { throw new Error("Unexpected direct resume"); },
  }, tenant, command);
}
throw new Error("The worker did not reach the requested stop");
`;

describe.runIf(process.env.VERIFY_DATABASE === "1" && url)(
  "a pending decision at the commit boundary",
  () => {
    let writer: ReturnType<typeof createDb>;
    let observer: typeof writer;
    let app: Awaited<ReturnType<typeof import("@rakazo/api/app").createApp>>;
    let jobs: GraphileJobPublisher;
    let dir: string;
    const realtime = new InMemoryRealtimeFanout();
    beforeAll(async () => {
      dir = await mkdtemp(join(tmpdir(), "answer-crash-"));
      writer = createDb(url!, { encryptContent: true });
      observer = createDb(url!, { encryptContent: true });
      jobs = new GraphileJobPublisher(writer.pool);
      const { createApp } = await import("@rakazo/api/app");
      app = await createApp({
        databaseUrl: url!,
        prisma: writer.prisma,
        dataDir: dir,
        webOrigin: origin,
        authUrl: origin,
        sandboxProvider: "fake",
        agentRuntime: "scripted",
        wakeupDriver: "graphile",
        signupsEnabled: "true",
        contentEncryption: true,
        encryptionKey: "offline-goal-answer-crash-fixture",
      });
    }, 90000);
    afterAll(async () => {
      await app?.stop();
      await jobs?.close();
      await realtime.close();
      for (const db of [writer, observer])
        if (db) {
          await db.prisma.$disconnect();
          await db.pool.end();
        }
      if (dir) await rm(dir, { recursive: true, force: true });
    });

    async function waiting() {
      const cookies = await sessions(app.app);
      const { spaceId, userId } = await rpc<{ spaceId: string; userId: string }>(
        app.app,
        cookies[0]!,
        "me",
        {},
      );
      const tenant = { spaceId, userId };
      const desktop = await rpc<{ spaceId: string; userId: string }>(
        app.app,
        cookies[1]!,
        "me",
        {},
      );
      expect(desktop).toMatchObject(tenant);
      const db = asSystem(writer.prisma);
      const inspect = asSystem(observer.prisma);
      const { id: memberId } = await db.spaceMember.findFirstOrThrow({ where: tenant });
      const { id: botId } = await db.bot.create({
        data: {
          ...tenant,
          name: "Planner",
          color: "blue",
          access: "space",
          conversationMode: "private",
        },
      });
      const { id: peer } = await db.bot.create({
        data: { ...tenant, name: "Receiver", color: "blue", access: "space" },
      });
      const threadId = await ensureMemberThread(db, { ...tenant, botId });
      const { id: groupId } = await db.chatGroup.create({
        data: {
          ...tenant,
          name: "Team",
          members: { create: [botId, peer].map((botId) => ({ botId })) },
        },
      });
      const { id: groupThread } = await db.thread.create({ data: { ...tenant, groupId } });
      const goalId = randomUUID(),
        sourceId = randomUUID();
      const { id: bindingRef } = await db.connection.create({
        data: {
          ...tenant,
          connectorId: "mail",
          provider: "imap",
          displayName: "Inbox",
          status: "connected",
        },
      });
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
      await db.goalSource.create({ data: { goalId, sourceId, bindingRef, mode: "append" } });
      const bytes = Buffer.from("A synthetic report");
      const payloadHash = createHash("sha256").update(bytes).digest("hex");
      const payloadRef = `sha256:${payloadHash}`;
      const keys = await runAsSystem("prepare synthetic source", () =>
        prepareQuoteSnapshotKeys(writer.prisma, spaceId, "write"),
      );
      const page = createPageIngest(writer.prisma, jobs, {
        stage: "attempt",
        timeoutSeconds: 300,
        marginSeconds: 30,
      });
      const opened = await page.ingest(
        {
          sourceId,
          events: [
            {
              eventKey: "first",
              kind: "change",
              stream: { mode: "append" },
              receivedAt: new Date().toISOString(),
              payloadRef,
              payloadHash,
            },
          ],
        },
        {
          goalId,
          epoch: "1",
          async verifyIn(tx) {
            await tx.goalSource.findFirstOrThrow({
              where: { goalId, sourceId, bindingRef, enabled: true, epoch: 1n },
            });
          },
          async storeNewEventsIn(tx, events) {
            for (const { seq, eventKey } of events)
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
                  eventKey,
                  payloadHash,
                },
                { quoteMicros: "24500000", currency: "USD", quoteVersion: String(seq) },
              );
          },
        },
      );
      const takeover = opened.outcomes[0]?.takeover;
      if (takeover?.kind !== "run") throw new Error("expected an original protected run");
      const { runId, backupKey } = takeover;
      const { batchId } = await inspect.goalBatch.findUniqueOrThrow({ where: { runId } });
      const seq = opened.receipt.targets[0]!.events[0]!.seq;
      const artifacts = new LocalArtifactStore(dir);
      const blob = await artifacts.put(
        { bytes, mimeType: "text/plain", name: "brief" },
        { operationId: runId, traceId: runId, ...tenant, signal: new AbortController().signal },
      );
      const artifact = await db.artifact.create({
        data: {
          ...tenant,
          botId,
          runId,
          groupId,
          name: "brief",
          mimeType: "text/plain",
          size: bytes.length,
          hash: payloadHash,
          storageKey: blob.id,
        },
      });
      const metering = {
        payerRef: spaceId,
        fundingSource: "operator",
        priceVersion: "fixture-price",
        upperMicros: 4n,
        window: { startsAt: new Date(0), endsAt: new Date(8e12), capMicros: 10n, currency: "USD" },
      };
      const scope = {
        goalId,
        ...tenant,
        memberId,
        batchId,
        generation: 1n,
        grantEpoch: 1n,
        runId,
        fence: 1,
        source: { seq, stepKey: JSON.stringify([sourceId, "1", String(seq)]), payloadHash },
      };
      const proposal = {
        goalId,
        actionId: goalActionKey(goalId, "post_to_group", { groupId, artifactId: artifact.id }, "1"),
        grantEpoch: 1n,
        connectionVersion: 1n,
        inputs: [payloadRef],
        connectionBindings: [{ sourceId, bindingRef }],
        groupId,
        message: "Report ready",
        attachmentInputRef: payloadRef,
        artifactId: artifact.id,
        artifactVersion: artifact.version,
        contentDigest: artifact.hash,
        expiresAt: "2099-01-01T00:00:00Z",
        currency: "USD",
      };
      const ordinary = vi.fn(async () => {
        throw new Error("unexpected ordinary model turn");
      });
      const services = {
        stack: { connector: {} },
        integrationSettings: {},
      } as unknown as Params[1];
      const deps = {
        prisma: writer.prisma,
        jobs,
        events: createThreadEvents(writer.prisma, realtime),
        realtime,
        artifacts,
        runtime: { run: ordinary },
        pageRevisionRuntime: {},
        secrets: [],
        billingEnabled: true,
      };
      await crash({ trial: { dir, scope, proposal, metering, backupKey } }, "afterT4");
      expect(await inspect.goal.findUniqueOrThrow({ where: { id: goalId } })).toMatchObject({
        phase: "waiting_input",
      });
      const view = await createGoalDb(observer.prisma).goals.get(tenant, { goalId });
      if (!("snapshot" in view) || !view.snapshot.pendingApproval)
        throw new Error("missing pending approval");
      const { messageId, actionId, approvalVersion, previewDigest } = view.snapshot.pendingApproval;
      const command: GoalAnswerCommand = {
        goalId,
        runId,
        messageId,
        actionId,
        commandId: randomUUID(),
        decision: "approve",
        approvalVersion,
        previewDigest,
      };
      const grant = {
        spaceId,
        goalId,
        ownerId: userId,
        membershipId: memberId,
        botId,
        groupId,
        grantEpoch: "1",
      };
      const capability = { supported: [1] };
      const env = runRuntimeEnvFromProcess({
        NODE_ENV: "test",
        DATA_DIR: dir,
        RAKAZO_GOAL_APPROVED_GROUP_TRIAL: JSON.stringify({
          grant,
          required: 1,
          producers: [capability],
          consumers: { api: [capability], worker: [capability] },
        }),
      });
      const restart = () => {
        const host = createRunRuntime(env, services, {
          ...deps,
          prisma: observer.prisma,
          events: createThreadEvents(observer.prisma, realtime),
        } as unknown as Params[2]);
        onTestFinished(() => host.disposeGoalWakes());
        return host;
      };
      return {
        inspect,
        tenant,
        command,
        runId,
        batchId,
        backupKey,
        groupThread,
        goalId,
        botId,
        cookies,
        restart,
        grant,
      };
    }

    it("leaves a pending decision alone when opened in two sessions", async () => {
      const f = await waiting();
      const deadline = await backup(f);
      expect(deadline.due.toISOString()).toBe("2099-01-01T00:00:00.000Z");
      const before = await f.inspect.usageRecord.findMany({ where: { runId: f.runId } });
      expect(before).toHaveLength(1);
      for (const cookie of f.cookies) {
        const page = await rpc<ThreadMessagePage>(app.app, cookie, "threads/messages", {
          botId: f.botId,
          around: { messageId: f.command.messageId },
        });
        expect(page.messages.find((m) => m.id === f.command.messageId)?.blocks).toMatchObject([
          { kind: "ask", status: "pending" },
        ]);
        expect(await backup(f)).toEqual(deadline);
        expect(await f.inspect.usageRecord.findMany({ where: { runId: f.runId } })).toEqual(before);
      }
      expect(await f.inspect.attempt.count({ where: { runId: f.runId } })).toBe(1);
      expect(await f.inspect.message.count({ where: { threadId: f.groupThread } })).toBe(0);
      expect(
        await f.inspect.goalAction.findFirstOrThrow({ where: { goalId: f.goalId } }),
      ).toMatchObject({ state: "pending" });
    }, 90000);
    type Scene = Awaited<ReturnType<typeof waiting>>;
    async function backup(f: Scene) {
      const rows = await f.inspect.$queryRaw<Array<{ name: string; payload: unknown; due: Date }>>`
        SELECT t.identifier AS name,j.payload,j.run_at AS due
          FROM graphile_worker._private_jobs j JOIN graphile_worker._private_tasks t ON t.id=j.task_id
          WHERE j.key=${f.backupKey} AND j.attempts<j.max_attempts`;
      expect(rows).toHaveLength(1);
      const [row] = rows;
      const stored = parseBackgroundJob(row!.name, unwrapJobPayload(row!.payload).payload);
      if (stored.name !== "goal.recover") throw new Error("Unexpected backup");
      expect(stored.payload).toEqual(
        goalJobKey({ stage: "attempt", workId: f.runId, generation: "1" }).payload,
      );
      return { due: row!.due, payload: stored.payload };
    }
    async function crash(
      input: Record<string, unknown>,
      stop: "afterT4" | "beforeCommit" | "afterCommit",
    ) {
      const child = spawn(
        process.execPath,
        ["--import", "tsx", "--input-type=module", "-e", decisionWorker],
        {
          cwd: new URL("../..", import.meta.url),
          stdio: ["ignore", "inherit", "inherit", "ipc"],
          serialization: "advanced",
        },
      );
      const exit = once(child, "exit");
      const stage = () =>
        Promise.race([
          once(child, "message", { signal: AbortSignal.timeout(60000) }),
          exit.then(([code, signal]) => {
            throw new Error(`Decision child exited before ${stop} ${code}/${signal}`);
          }),
        ]);
      try {
        expect((await stage())[0]).toBe("ready");
        const reached = stage();
        child.send({ ...input, stop });
        expect((await reached)[0]).toBe(stop);
      } finally {
        if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
        await exit;
      }
      expect(child.signalCode).toBe("SIGKILL");
    }
    it("rolls back the answer before commit and recovers the same run after a committed interruption", async () => {
      const f = await waiting();
      const { goalId, runId, inspect, tenant, command } = f;
      const actions = () => inspect.goalAction.findMany({ where: { goalId } });
      const posts = () => inspect.message.findMany({ where: { threadId: f.groupThread } });
      const run = () => inspect.run.findUniqueOrThrow({ where: { id: runId } });
      const journal = () =>
        inspect.goalJournal.findMany({ where: { goalId, commandKey: command.commandId } });
      const attempts = () => inspect.attempt.count({ where: { runId } });
      const deadline = await backup(f);
      expect(await run()).toMatchObject({
        status: "waiting_input",
        leaseOwner: null,
        leaseExpiresAt: null,
      });
      const answer = { tenant, grant: f.grant, command };
      await crash(answer, "beforeCommit");
      expect(await actions()).toMatchObject([
        { state: "pending", waitMessageId: command.messageId },
      ]);
      expect(await run()).toMatchObject({ status: "waiting_input", leaseOwner: null });
      expect(await journal()).toEqual([]);
      expect(await backup(f)).toEqual(deadline);
      expect(await attempts()).toBe(1);
      expect(await posts()).toEqual([]);
      await crash(answer, "afterCommit");
      expect(await actions()).toMatchObject([{ state: "approved", attempt: 0n }]);
      expect(await run()).toMatchObject({ status: "queued", leaseOwner: null });
      expect(await attempts()).toBe(1);
      expect(await posts()).toEqual([]);
      const records = await journal();
      expect(records).toHaveLength(1);
      const job = await backup(f);
      expect(job.due.getTime()).toBeLessThan(deadline.due.getTime());
      const runtime = f.restart();
      const recover = runtime.jobHandlers["goal.recover"];
      if (!recover || !runtime.goal) throw new Error("missing goal recovery");
      expect(runtime.goal.approvalScope).toEqual(f.grant);
      const start = vi.fn(runtime.goal.startAttempt);
      const submit = () =>
        submitGoalAnswer(
          {
            jobs,
            approvalScope: runtime.goal!.approvalScope,
            startAttempt: start,
            prepareContentKeys: async (id) => {
              await writer.contentKeys.all(id);
            },
            transaction: (actor, work) =>
              runAsTenant(actor, () => writer.prisma.$transaction(work)),
          },
          tenant,
          command,
        );
      const replay = await submit();
      expect(replay.receipt).toMatchObject({
        runId,
        messageId: command.messageId,
        decision: "approve",
        revision: String(records[0]!.revision),
      });
      expect(start).not.toHaveBeenCalled();
      expect(await backup(f)).toEqual(job);
      const worker = new GraphileJobWorkerHost(observer.pool, {
        concurrency: 1,
        pollInterval: 250,
      });
      const processed = deferred<Date>();
      const timeout = setTimeout(
        () => processed.reject(new Error("The original backup was never claimed")),
        390_000,
      );
      try {
        await worker.start({
          "goal.recover": async (payload) => {
            // Page ingestion and other pending decisions have their own backups on this queue.
            // Dispatch all jobs normally, but only this Run can satisfy the takeover assertion.
            if (payload.workId !== runId) return recover(payload);
            try {
              expect(payload).toEqual(job.payload);
              const [seen] = await inspect.$queryRaw<Array<{ now: Date; due: Date }>>`
                SELECT clock_timestamp() AS now,run_at AS due FROM graphile_worker._private_jobs
                  WHERE key=${f.backupKey} AND locked_at IS NOT NULL AND attempts=1`;
              expect(seen?.due).toEqual(job.due);
              expect(seen!.now.getTime()).toBeGreaterThanOrEqual(job.due.getTime());
              await recover(payload);
              processed.resolve(seen!.now);
            } catch (error) {
              processed.reject(error);
              throw error;
            }
          },
        });
        const startedAt = await processed.promise;
        console.log("E33 persistent takeover", {
          due: job.due.toISOString(),
          startedAt: startedAt.toISOString(),
        });
      } finally {
        clearTimeout(timeout);
        await worker.stop();
      }
      await vi.waitFor(async () => expect(await run()).toMatchObject({ status: "completed" }), {
        timeout: 10000,
      });
      expect(
        await inspect.attempt.findMany({
          where: { runId },
          orderBy: { fence: "asc" },
          select: { status: true, fence: true },
        }),
      ).toEqual([
        { status: "waiting_input", fence: 1 },
        { status: "completed", fence: 2 },
      ]);
      const sent = await posts();
      expect(sent).toHaveLength(1);
      expect(await actions()).toMatchObject([
        { state: "confirmed", attempt: 1n, receiptRef: sent[0]!.id },
      ]);
      await recover(job.payload);
      expect(await submit()).toEqual(replay);
      expect(start).not.toHaveBeenCalled();
      expect(await attempts()).toBe(2);
      expect(await posts()).toHaveLength(1);
      expect(await journal()).toEqual(records);
    }, 550000);
  },
);
