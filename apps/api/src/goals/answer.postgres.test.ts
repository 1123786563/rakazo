import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRouterClient } from "@orpc/server";
import { goalJobKey, runJobKey } from "@rakazo/adapter-kit";
import {
  createRunRuntime,
  GraphileJobPublisher,
  InMemoryRealtimeFanout,
  LocalArtifactStore,
} from "@rakazo/adapters";
import { stableJsonValue } from "@rakazo/core/node/approval-effect-key";
import { deferred } from "@rakazo/core/test-async";
import type { Prisma, PrismaClient } from "@rakazo/db";
import { asSystem, createDb, createThreadEvents, goalChangesTopic, runAsTenant } from "@rakazo/db";
import { unwrapJobPayload } from "@rakazo/logging";
import { Hono } from "hono";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { mountRpcRoute } from "../http/rpc-route.js";
import type { RouterDeps } from "../router.js";
import { createRouter } from "../router.js";
import { checkGoalReply } from "./goal-chat.test-support.js";

const url = process.env.DATABASE_URL;
type RuntimeParams = Parameters<typeof createRunRuntime>;
type GoalRunTrial = NonNullable<RuntimeParams[2]["goalTrial"]>;
describe.runIf(process.env.VERIFY_DATABASE === "1" && url)("goal answer router", () => {
  let db: ReturnType<typeof createDb>;
  let observer: typeof db;
  let observed: PrismaClient;
  let dataDir: string;
  const disposers: (() => Promise<void>)[] = [];
  const organizationId = randomUUID();
  const spaceId = randomUUID();
  let system: PrismaClient;
  let jobs: GraphileJobPublisher;
  let connectionId: string;
  const membershipId = randomUUID();
  const keys: string[] = [];
  const inputs = ["brief@2"];
  const previewDigest = "frozen-preview";
  const otherSpaceId = randomUUID();
  const userId = randomUUID();
  const tenant = { userId, spaceId };
  const actor = { ...tenant, email: `${userId}@example.test`, isDeploymentOwner: false };
  const current = { supported: [1] };
  const trial = {
    spaceId,
    required: 1,
    producers: [current],
    consumers: { api: [current], worker: [current] },
  };
  let ownGoal: Awaited<ReturnType<typeof seedGoal>>;

  function router(goalTrial?: RouterDeps["goalTrial"], goalAttempts?: RouterDeps["goalAttempts"]) {
    return createRouter({
      prisma: db.prisma,
      goalTrial,
      goalAttempts,
      env: {
        agentRuntime: "scripted",
        defaultProvider: "fake",
        defaultModel: "example",
        webOrigin: "http://127.0.0.1:5173",
        sandboxProvider: "fake",
      },
      events: createThreadEvents(db.prisma),
      jobs,
      dataDir: "/tmp/rakazo-goal-answer-test",
    } as unknown as RouterDeps);
  }

  async function seedGoal() {
    const setup = asSystem(db.prisma);
    const bot = await setup.bot.create({
      data: {
        spaceId,
        userId,
        name: "Helper",
        color: "blue",
        conversationMode: "private",
      },
    });
    const thread = await setup.thread.create({
      data: { spaceId, userId, memberBotId: bot.id, memberUserId: userId },
    });
    const goal = await setup.goal.create({
      data: {
        id: randomUUID(),
        spaceId,
        ownerId: userId,
        membershipId,
        botId: bot.id,
        threadId: thread.id,
        creationKey: randomUUID(),
        creationHash: "answer-fixture",
        instructionRef: "fixture-instruction",
        policyRef: "fixture-policy",
      },
    });
    return { goalId: goal.id, threadId: thread.id };
  }

  beforeAll(async () => {
    db = createDb(url!, { encryptContent: true });
    system = asSystem(db.prisma);
    jobs = new GraphileJobPublisher(db.pool);
    observer = createDb(url!, { encryptContent: true });
    observed = asSystem(observer.prisma);
    dataDir = await mkdtemp(join(tmpdir(), "goal-answer-"));
    const setup = system;
    const createdAt = new Date();
    await setup.organization.create({
      data: { id: organizationId, slug: organizationId, name: "Studio", createdAt },
    });
    await setup.user.create({
      data: { id: userId, name: "Planner", email: actor.email, emailVerified: false },
    });
    await setup.member.create({
      data: { id: randomUUID(), organizationId, userId, role: "owner", createdAt },
    });
    await setup.space.create({ data: { id: spaceId, organizationId, name: "Quotes" } });
    await setup.spaceMember.create({
      data: {
        id: membershipId,
        spaceId,
        organizationId,
        userId,
        role: "owner",
        createdAt: new Date(),
      },
    });
    ({ id: connectionId } = await setup.connection.create({
      data: {
        ...tenant,
        connectorId: "mail",
        provider: "imap",
        displayName: "Inbox",
        status: "connected",
      },
    }));
    ownGoal = await seedGoal();
  });

  afterAll(async () => {
    if (!db) return;
    try {
      const setup = asSystem(db.prisma);
      for (const key of keys) await jobs.cancelIn(setup, key);
      await setup.goal.deleteMany({ where: { spaceId } });
      await setup.connection.deleteMany({ where: { spaceId } });
      await setup.run.deleteMany({ where: { spaceId } });
      await setup.task.deleteMany({ where: { spaceId } });
      await setup.organization.deleteMany({ where: { id: organizationId } });
      await setup.user.deleteMany({ where: { id: userId } });
    } finally {
      await jobs?.close();
      await db.prisma.$disconnect();
      await db.pool.end();
      await observer?.prisma.$disconnect();
      await observer?.pool.end();
      if (dataDir) await rm(dataDir, { recursive: true, force: true });
    }
  });

  const request = () => ({
    goalId: ownGoal.goalId,
    commandId: randomUUID(),
    runId: "run",
    messageId: "message",
    actionId: "action",
    approvalVersion: "1",
    previewDigest: "preview",
    decision: "deny" as const,
  });

  it("rejects invalid answer inputs before calling submit", async () => {
    const startAttempt = vi.fn(async () => {});
    const answer = createRouterClient(router(trial, { startAttempt }), { context: { actor } }).goals
      .answer!;
    const input = request();
    const invalid = [
      ...Object.keys(input).map((field) =>
        Object.fromEntries(Object.entries(input).filter(([key]) => key !== field)),
      ),
      ...Object.entries({
        approved: [true],
        reviewPassed: [true],
        permit: ["permit"],
        ownerId: [randomUUID()],
        spaceId: [randomUUID()],
        threadId: [ownGoal.threadId],
        goalId: ["bad-uuid"],
        commandId: ["bad-uuid"],
        approvalVersion: ["0", "01", "1.5", "-1", "9223372036854775808", "abc", 1],
        previewDigest: ["", "preview\u0000"],
        decision: ["approved", "reject"],
        runId: ["", "run\u0000"],
        messageId: ["", "message\u0000"],
        actionId: ["", "action\u0000"],
      }).flatMap(([field, values]) => values.map((value) => ({ ...input, [field]: value }))),
    ];
    for (const item of invalid) {
      await expect(answer(item as typeof input), JSON.stringify(item)).rejects.toMatchObject({
        code: "BAD_REQUEST",
      });
    }
    expect(startAttempt).not.toHaveBeenCalled();
  });

  it("refuses answers with NOT_FOUND until a submit service is injected", async () => {
    const f = await fixture();
    const before = await f.snapshot();
    const unwired = router(trial);
    expect(unwired.goals).toHaveProperty("answer");
    await expect(
      createRouterClient(unwired, { context: { actor } }).goals.answer!(f.command),
    ).rejects.toMatchObject({ kind: "NOT_FOUND", code: "NOT_FOUND" });
    await expect(
      createRouterClient(unwired, { context: { actor: null } }).goals.answer!(f.command),
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });

    const app = new Hono();
    mountRpcRoute(
      app,
      unwired,
      async () => ({ actor, sessionId: "session", spacePaused: false, userLabs: undefined }),
      {
        webOrigin: "http://127.0.0.1:5173",
        apiUrl: "http://127.0.0.1:3000",
        authUrl: "http://127.0.0.1:3000",
        maxUploadSizeBytes: 1024,
      },
    );
    const response = await app.request("/rpc/goals/answer", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ json: f.command }),
    });
    expect(response.status).toBe(404);
    const listInput = { limit: 10 };
    const wiredList = await f.client(trial).goals.list(listInput);
    expect(wiredList.items).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: f.command.goalId })]),
    );
    await expect(
      createRouterClient(unwired, { context: { actor } }).goals.list(listInput),
    ).resolves.toEqual(wiredList);
    expect(await f.snapshot()).toEqual(before);
    expect(f.enqueue).not.toHaveBeenCalled();
  });

  it("requires an authenticated actor before calling submit", async () => {
    const startAttempt = vi.fn(async () => {});
    const client = createRouterClient(router(trial, { startAttempt }), {
      context: { actor: null },
    });
    await expect(client.goals.answer!(request())).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    expect(startAttempt).not.toHaveBeenCalled();
  });

  afterEach(async () => {
    try {
      await Promise.all(disposers.splice(0).map((dispose) => dispose()));
    } finally {
      vi.restoreAllMocks();
    }
  });

  function host(goalTrial?: GoalRunTrial) {
    const realtime = new InMemoryRealtimeFanout();
    const runtime = createRunRuntime(
      {
        dataDir,
        defaultProvider: "fake",
        defaultModel: "example",
        webOrigin: "http://localhost:5173",
        encryptionKey: "test-key",
      } as RuntimeParams[0],
      { stack: { connector: {} }, integrationSettings: {} } as unknown as RuntimeParams[1],
      {
        prisma: db.prisma,
        jobs,
        events: createThreadEvents(db.prisma, realtime),
        realtime,
        runtime: {
          run() {
            throw new Error("A read-only goal must not invoke a model");
          },
        },
        pageRevisionRuntime: {},
        artifacts: new LocalArtifactStore(dataDir),
        billingEnabled: true,
        goalTrial,
      } as unknown as RuntimeParams[2],
    );
    disposers.push(async () => {
      runtime.disposeGoalWakes();
      await realtime.close();
    });
    return runtime;
  }

  async function fixture({ withTrial = true, producersEnabled = true, pause = false } = {}) {
    const goalId = randomUUID();
    const runId = randomUUID();
    const batchId = "batch";
    const actionId = "send";
    const { id: botId } = await system.bot.create({
      data: { ...tenant, name: "Planner", color: "blue", conversationMode: "private" },
    });
    const { id: threadId } = await system.thread.create({
      data: { ...tenant, memberUserId: userId, memberBotId: botId },
    });
    const binding = { ...tenant, threadId, botId };
    const { id: taskId } = await system.task.create({
      data: { ...binding, prompt: "Check the frozen brief", status: "running" },
    });
    await system.run.create({
      data: {
        ...binding,
        id: runId,
        taskId,
        status: pause ? "running" : "waiting_input",
        ...(pause
          ? { leaseOwner: "worker", leaseFence: 1, leaseExpiresAt: new Date(Date.now() + 60_000) }
          : {}),
        trigger: "goal",
        checkpoint: "original checkpoint",
      },
    });
    const ask = {
      kind: "ask" as const,
      text: pause ? "Review team" : "Send the brief?",
      status: "pending" as const,
      ...(pause
        ? {
            detail: JSON.stringify({ destination: { id: randomUUID(), label: "Review team" } }),
            detailFormat: "text" as const,
          }
        : {}),
      actions: [
        { id: "allow", label: "Approve" },
        { id: "deny", label: "Deny" },
      ],
    };
    const { key, payload } = goalJobKey({ stage: "attempt", workId: runId, generation: "3" });
    const expiresAt = new Date(Date.now() + 60_000);
    const connectionBindings = [{ sourceId: "mail", bindingRef: connectionId }];
    keys.push(key, runJobKey(runId));
    async function bind(tx: Prisma.TransactionClient, messageId: string) {
      await tx.goal.create({
        data: {
          id: goalId,
          spaceId,
          ownerId: userId,
          membershipId,
          threadId,
          botId,
          creationKey: goalId,
          creationHash: "create",
          instructionRef: "brief",
          policyRef: "read",
          phase: "running",
          generation: 3n,
          grantEpoch: 4n,
          checkpointVersion: 1n,
          revision: 7n,
        },
      });
      await tx.goalBatch.create({
        data: { goalId, batchId, runId, generation: 3n, state: "open" },
      });
      await tx.goalSource.create({
        data: {
          goalId,
          sourceId: "mail",
          bindingRef: connectionId,
          epoch: 5n,
          mode: "append",
          enabled: true,
        },
      });
      await tx.goalInbox.create({
        data: {
          goalId,
          batchId,
          seq: 1n,
          sourceId: "mail",
          epoch: 5n,
          generation: 3n,
          eventKey: "brief",
          kind: "signal",
          inputRef: inputs[0],
          payloadHash: "brief",
          state: "attached",
        },
      });
      await tx.goalCheckpoint.create({
        data: {
          goalId,
          batchId,
          version: 1n,
          generation: 3n,
          stepKey: `wait:${actionId}`,
          progress: {
            artifactRef: messageId,
            digest: previewDigest,
            inputs,
            inputRefs: [{ seq: "1", sourceId: "mail", epoch: "5", sourceVersion: null }],
            connectionBindings,
          },
        },
      });
      await tx.goalAction.create({
        data: {
          goalId,
          batchId,
          actionId,
          waitMessageId: messageId,
          intentRef: previewDigest,
          requestHash: createHash("sha256")
            .update(stableJsonValue({ inputs, connectionBindings }))
            .digest("hex"),
          grantEpoch: 4n,
          connectionVersion: 5n,
          expiresAt,
          state: "pending",
        },
      });
      await jobs.enqueueIn(tx, {
        name: "goal.recover",
        payload,
        replaceKey: key,
        availableAt: expiresAt,
      });
    }
    let messageId: string;
    if (pause) {
      const attempt = await system.attempt.create({ data: { runId, fence: 1, status: "running" } });
      await createThreadEvents(system).pauseRunForInput({
        spaceId,
        threadId,
        botId,
        runId,
        attemptId: attempt.id,
        leaseOwner: "worker",
        leaseFence: 1,
        blocks: [ask],
        afterMessageInsert: (tx, card) => bind(tx, card.messageId),
      });
      const action = await system.goalAction.findUniqueOrThrow({
        where: { goalId_actionId: { goalId, actionId } },
      });
      if (!action.waitMessageId) throw new Error("No card after pausing");
      messageId = action.waitMessageId;
    } else {
      const message = await system.message.create({
        data: { threadId, botId, runId, role: "bot", seq: 1, blocks: [ask] },
      });
      messageId = message.id;
      await system.$transaction((tx) => bind(tx, messageId));
    }

    const command = {
      goalId,
      runId,
      messageId,
      actionId,
      commandId: randomUUID(),
      approvalVersion: "4",
      previewDigest,
      decision: "approve" as const,
    };

    const goal = () => system.goal.findUniqueOrThrow({ where: { id: goalId } });
    const journal = () => system.goalJournal.findMany({ where: { goalId } });
    const queuedJobs = async () =>
      (
        await db.pool.query<{ identifier: string; payload: unknown; runAt: Date }>(
          `select t.identifier, j.payload, j.run_at as "runAt"
          from graphile_worker._private_jobs j join graphile_worker._private_tasks t on t.id = j.task_id
          where j.key in ($1, $2) order by j.key`,
          [key, runJobKey(runId)],
        )
      ).rows;
    const snapshot = async () => ({
      goal: await goal(),
      action: await system.goalAction.findUniqueOrThrow({ where: { waitMessageId: messageId } }),
      message: await system.message.findUniqueOrThrow({ where: { id: messageId } }),
      run: await system.run.findUniqueOrThrow({ where: { id: runId } }),
      journal: await journal(),
      jobs: await queuedJobs(),
      events: await system.event.findMany({ where: { threadId }, orderBy: { id: "asc" } }),
    });
    const committed = (commandKey = command.commandId) =>
      system.goalJournal.findUniqueOrThrow({
        where: { goalId_commandKey: { goalId, commandKey } },
      });
    const enqueue = vi.spyOn(jobs, "enqueue");
    const enqueueIn = vi.spyOn(jobs, "enqueueIn");
    const read = vi.fn<GoalRunTrial["read"]>(async () => ({ quoteMicros: "0" }));
    const runtime = host(
      withTrial
        ? {
            spaceId,
            producer: 1,
            api: 1,
            worker: 1,
            allowedTools: ["read"],
            read,
            producersEnabled,
          }
        : undefined,
    );
    const startAttempt = runtime.goal && vi.spyOn(runtime.goal, "startAttempt");

    async function expectAttempt(claimed: boolean) {
      expect(
        await observed.run.findUniqueOrThrow({
          where: { id: runId },
          select: { status: true, leaseFence: true, leaseOwner: true },
        }),
      ).toEqual({
        status: claimed ? "completed" : "queued",
        leaseFence: claimed ? 1 : 0,
        leaseOwner: null,
      });
      expect(
        await observed.attempt.findMany({
          where: { runId },
          select: { status: true, fence: true },
        }),
      ).toEqual(claimed ? [{ status: "completed", fence: 1 }] : []);
      expect(read).toHaveBeenCalledTimes(claimed ? 1 : 0);
      const continuation = expect.objectContaining({ name: "run.continue" });
      expect(enqueue).not.toHaveBeenCalledWith(continuation);
      expect(enqueueIn).not.toHaveBeenCalledWith(expect.anything(), continuation);
      expect(await queuedJobs()).not.toContainEqual(
        expect.objectContaining({ identifier: "run.continue" }),
      );
    }
    return {
      command,
      ask,
      goal,
      journal,
      snapshot,
      committed,
      enqueue,
      enqueueIn,
      expectAttempt,
      startAttempt,
      queuedJobs,
      runtime,
      intent: { runId, batchId, generation: "3", backupKey: key },
      client: (goalTrial: RouterDeps["goalTrial"]) =>
        createRouterClient(router(goalTrial, runtime.goal), {
          context: { actor },
        }),
    };
  }

  it("keeps a goal destination out of new replies and stored reply history", async () => {
    const f = await fixture({ pause: true });
    const { id, botId, threadId } = (await f.snapshot()).message;
    if (!botId) throw new Error("Missing test bot");
    const client = f.client(trial);
    const input = { botId, text: "Checking", replyToMessageId: id };
    await expect(client.threads.send(input)).rejects.toMatchObject({ code: "goal_card_answer" });
    await client.goals.answer({ ...f.command, decision: "deny" });
    const { seq, runId } = await client.threads.send(input);
    if (runId) keys.push(runJobKey(runId));
    await checkGoalReply(client, system, { botId, threadId, seq, id, title: f.ask.text });
  });

  it("exports the visible goal notice even after a member returns", async () => {
    const f = await fixture({ pause: true });
    const { id, botId } = (await f.snapshot()).message;
    if (!botId) throw new Error("Missing test bot");
    const client = f.client(trial);
    const capture = async () => {
      const page = await client.threads.messages({ botId, around: { messageId: id } });
      const block = page.messages.find((item) => item.id === id)?.blocks[0];
      if (block?.kind !== "ask") throw new Error("Missing goal notice");
      const { markdown } = await client.threads.exportMarkdown({ botId });
      return { markdown, text: block.text };
    };
    const pending = await capture();
    await client.goals.answer({ ...f.command, decision: "deny" });
    const decided = await capture();
    const rejoined = randomUUID();
    await system.spaceMember.update({ where: { id: membershipId }, data: { id: rejoined } });
    try {
      expect(await capture()).toEqual(decided);
    } finally {
      await system.spaceMember.update({ where: { id: rejoined }, data: { id: membershipId } });
    }
    for (const { markdown, text } of [pending, decided]) {
      expect(markdown).not.toContain(f.ask.text);
      expect(markdown).toContain(text);
    }
    expect(decided.text).not.toBe(pending.text);
    expect(decided.markdown).not.toContain("> deny");
  });

  it("keeps the original goal approval read-only in chat without hiding an ordinary lookalike", async () => {
    const f = await fixture({ pause: true });
    const { message } = await f.snapshot();
    const { botId, threadId, runId } = message;
    if (!botId || !runId) throw new Error("Missing test message");
    const ordinary = await system.message.create({
      data: { threadId, botId, runId, role: "bot", seq: message.seq + 1, blocks: [f.ask] },
    });
    await createThreadEvents(system).append({
      spaceId,
      threadId,
      botId,
      runId,
      type: "thread.message.created",
      payload: { role: "bot", messageId: ordinary.id, blocks: [f.ask] },
    });
    const before = await f.snapshot();
    const client = f.client(trial);
    const page = await client.threads.messages({ botId, around: { messageId: message.id } });
    const card = page.messages.find((row) => row.id === message.id);
    expect(card?.blocks).toMatchObject([{ kind: "ask", status: "pending", answerInGoal: true }]);
    expect(card?.blocks[0]).not.toHaveProperty("detail");
    expect(card?.blocks[0]).not.toHaveProperty("actions");
    expect(page.messages.find((row) => row.id === ordinary.id)?.blocks).toEqual([f.ask]);
    const snapshot = await client.threads.get({ botId });
    expect(snapshot.messages.find((row) => row.id === message.id)?.blocks).toEqual(card?.blocks);
    const stream = await client.threads.subscribe({ botId, cursor: -1 });
    try {
      const created = await stream.next();
      expect(created.value).toMatchObject({
        type: "thread.message.created",
        payload: { messageId: message.id, blocks: card?.blocks },
      });
      expect((await stream.next()).value).toMatchObject({ type: "run.waiting_input" });
      const normal = (await stream.next()).value;
      expect(normal).toMatchObject({
        type: "thread.message.created",
        payload: { messageId: ordinary.id, blocks: [f.ask] },
      });
      expect(await f.snapshot()).toEqual(before);
      await client.goals.answer({ ...f.command, decision: "deny" });
      const result = await stream.next();
      if (result.done) throw new Error("Stream closed before the goal decision");
      const update = result.value;
      expect(update).toMatchObject({
        type: "thread.message.updated",
        payload: { messageId: message.id },
      });
      expect(update.payload.blocks).toEqual([
        {
          kind: "ask",
          text: expect.any(String),
          status: "answered",
          answerInGoal: true,
          answer: "deny",
        },
      ]);
      // Rejoining restores the chat but the original goal is bound to the old membership.
      const rejoined = randomUUID();
      await system.spaceMember.update({ where: { id: membershipId }, data: { id: rejoined } });
      try {
        expect(
          await runAsTenant(tenant, () =>
            db.prisma.goalAction.findFirst({ where: { waitMessageId: message.id } }),
          ),
        ).toBeNull();
        const replay = await client.threads.subscribe({ botId, cursor: -1 });
        try {
          expect((await replay.next()).value).toEqual(created.value);
          expect((await replay.next()).value).toMatchObject({ type: "run.waiting_input" });
          expect((await replay.next()).value).toEqual(normal);
          expect((await replay.next()).value).toEqual(update);
        } finally {
          await replay.return?.();
        }
        const older = await client.threads.messages({ botId, before: ordinary.seq });
        expect(older.messages.find((row) => row.id === message.id)?.blocks).toEqual(
          update.payload.blocks,
        );
      } finally {
        await system.spaceMember.update({ where: { id: rejoined }, data: { id: membershipId } });
      }
    } finally {
      await stream.return?.();
    }
  });

  it.each([
    {
      label: "no trial configured",
      configuration: undefined,
      kind: "FORBIDDEN",
      message: "Goal changes are disabled for this Space.",
    },
    {
      label: "trial assigned to another Space",
      configuration: { ...trial, spaceId: otherSpaceId },
      kind: "FORBIDDEN",
      message: "Goal changes are disabled for this Space.",
    },
  ])("refuses a member's card when $label", async ({ configuration, kind, message }) => {
    const f = await fixture();
    const before = await f.snapshot();
    await expect(f.client(configuration).goals.answer(f.command)).rejects.toMatchObject({
      kind,
      message,
    });
    expect(await f.snapshot()).toEqual(before);
    expect(f.enqueue).not.toHaveBeenCalled();
  });

  it("projects the stored receipt and claims the original run once through the trial", async () => {
    const f = await fixture();
    const { runId, approvalVersion } = f.command;
    const before = await f.goal();
    const output = await f.client(trial).goals.answer(f.command);
    const receipt = await f.committed();
    expect(output).toEqual({
      runId,
      decision: "approve",
      pendingRevision: receipt.revision.toString(),
    });
    expect(output.pendingRevision).toMatch(/^\d+$/);
    expect(output.pendingRevision).not.toBe(approvalVersion);
    expect(output.pendingRevision).not.toBe(before.revision.toString());
    expect(output.pendingRevision).not.toBe(before.checkpointVersion.toString());
    expect(output.pendingRevision).not.toBe(before.resultVersion.toString());
    expect(f.startAttempt).toHaveBeenCalledExactlyOnceWith(f.intent);
    await f.expectAttempt(true);
  });

  it("recovers the original run after a failed post-commit direct start", async () => {
    const f = await fixture();
    const direct = f.startAttempt!;
    direct.mockRejectedValueOnce(new Error("injected direct launch failure"));
    const result = await f.client(trial).goals.answer(f.command);
    expect(result.pendingRevision).toBe((await f.committed()).revision.toString());
    expect(direct).toHaveBeenCalledExactlyOnceWith(f.intent);
    await f.expectAttempt(false);
    const rows = await f.queuedJobs();
    expect(rows).toHaveLength(1);
    const backup = rows[0]!;
    expect(backup.identifier).toBe("goal.recover");
    const recover = f.runtime.jobHandlers["goal.recover"]!;
    const { payload } = goalJobKey({
      stage: "attempt",
      workId: f.intent.runId,
      generation: f.intent.generation,
    });
    expect(unwrapJobPayload(backup.payload).payload).toStrictEqual(payload);
    await recover(payload);
    await recover(payload);
    await f.expectAttempt(true);
  });

  it("replays the original projection without a new write, signal, or attempt", async () => {
    const f = await fixture();
    const { goalId } = f.command;
    const client = f.client(trial);
    const listener = await db.pool.connect();
    const topic = goalChangesTopic({ spaceId, memberId: membershipId });
    const signals: unknown[] = [];
    let arrive: (() => void) | undefined;
    const barrier = randomUUID();
    const notified = ({ payload }: { payload?: string }) => {
      if (payload === barrier) {
        arrive?.();
      } else if (payload) {
        const envelope = JSON.parse(payload);
        if (envelope.topic === topic) signals.push(envelope.payload);
      }
    };
    async function drainSignals() {
      // The marker follows any notifications committed before the RPC returned.
      const delivered = deferred();
      arrive = delivered.resolve;
      await db.pool.query("select pg_notify('rakazo_events', $1)", [barrier]);
      await delivered.promise;
    }
    listener.on("notification", notified);
    try {
      await listener.query("listen rakazo_events");
      const first = await client.goals.answer(f.command);
      expect(first.pendingRevision).toBe((await f.committed()).revision.toString());
      await f.expectAttempt(true);
      await drainSignals();
      expect(signals.length).toBeGreaterThan(0);
      expect(new Set(signals)).toEqual(new Set([JSON.stringify({ type: "goals" })]));

      // A later goal write separates the current revision from the stored receipt.
      await system.goal.update({ where: { id: goalId }, data: { revision: { increment: 1 } } });
      await drainSignals();
      signals.length = 0;
      const before = await f.snapshot();
      expect(first.pendingRevision).not.toBe(before.goal.revision.toString());
      expect(await client.goals.answer(f.command)).toEqual(first);
      await drainSignals();
      expect(signals).toEqual([]);
      expect(await f.snapshot()).toEqual(before);
      expect(f.startAttempt).toHaveBeenCalledExactlyOnceWith(f.intent);
      await f.expectAttempt(true);
    } finally {
      listener.off("notification", notified);
      await listener.query("unlisten rakazo_events").finally(() => listener.release());
    }
  });

  it("distinguishes a changed command from a second answer", async () => {
    const f = await fixture();
    const client = f.client(trial);
    await client.goals.answer(f.command);
    const before = await f.snapshot();
    await expect(client.goals.answer({ ...f.command, decision: "deny" })).rejects.toMatchObject({
      kind: "CONFLICT",
      code: "idempotency_conflict",
    });
    await expect(
      client.goals.answer({ ...f.command, commandId: randomUUID() }),
    ).rejects.toMatchObject({
      kind: "CONFLICT",
      code: "already_resolved",
    });
    expect(await f.snapshot()).toEqual(before);
    expect(f.startAttempt).toHaveBeenCalledExactlyOnceWith(f.intent);
    await f.expectAttempt(true);
  });

  it("keeps the card pending if staging its recovery backup fails", async () => {
    const f = await fixture();
    const before = await f.snapshot();
    f.enqueueIn.mockRejectedValueOnce(new Error("Injected recovery backup failure"));

    await expect(f.client(trial).goals.answer(f.command)).rejects.toThrow();
    expect(await f.snapshot()).toEqual(before);
    expect(f.startAttempt).not.toHaveBeenCalled();
  });

  it("commits one decision and claims once when two clients answer in opposite ways", async () => {
    const f = await fixture();
    const { runId } = f.command;
    const denied = { ...f.command, commandId: randomUUID(), decision: "deny" as const };
    const outcomes = await Promise.allSettled([
      f.client(trial).goals.answer(f.command),
      f.client(trial).goals.answer(denied),
    ]);
    const successes = outcomes.filter((result) => result.status === "fulfilled");
    const failures = outcomes.filter((result) => result.status === "rejected");
    expect(successes).toHaveLength(1);
    expect(failures).toHaveLength(1);
    expect(failures[0]?.reason).toMatchObject({ kind: "CONFLICT", code: "already_resolved" });
    const journal = await f.journal();
    expect(journal).toHaveLength(1);
    const [receipt] = journal;
    expect(receipt?.commandKey).toBe(
      outcomes[0]?.status === "fulfilled" ? f.command.commandId : denied.commandId,
    );
    expect(successes[0]?.value).toEqual({
      runId,
      decision: receipt?.reason,
      pendingRevision: receipt?.revision.toString(),
    });
    expect(f.startAttempt).toHaveBeenCalledExactlyOnceWith(f.intent);
    await f.expectAttempt(true);
  });

  it("leaves the card pending when the host has no trusted runtime", async () => {
    const f = await fixture({ withTrial: false });
    const before = await f.snapshot();
    await expect(f.client(trial).goals.answer(f.command)).rejects.toMatchObject({
      kind: "NOT_FOUND",
    });
    expect(await f.snapshot()).toEqual(before);
    expect(f.enqueue).not.toHaveBeenCalled();
  });

  it("returns the receipt without claiming when the trial has stopped producing", async () => {
    const f = await fixture({ producersEnabled: false });
    await expect(f.client(trial).goals.answer(f.command)).resolves.toEqual({
      runId: f.command.runId,
      decision: f.command.decision,
      pendingRevision: "8",
    });
    expect(f.startAttempt).toHaveBeenCalledExactlyOnceWith(f.intent);
    await f.expectAttempt(false);
  });

  it.each([
    {
      label: "changed preview digest",
      change: { previewDigest: "another-preview" },
      kind: "CONFLICT",
      code: "stale",
    },
    {
      label: "changed approval version",
      change: { approvalVersion: "5" },
      kind: "CONFLICT",
      code: "stale",
    },
    {
      label: "missing message",
      change: { messageId: randomUUID() },
      kind: "CONFLICT",
      code: "stale",
    },
    {
      label: "missing goal",
      change: { goalId: randomUUID() },
      kind: "NOT_FOUND",
      code: "not_found",
    },
    {
      label: "whitespace in the digest",
      change: { previewDigest: " frozen-preview" },
      kind: "BAD_REQUEST",
      code: "invalid",
    },
  ])("leaves the card pending for $label", async ({ change, kind, code }) => {
    const f = await fixture();
    const before = await f.snapshot();
    await expect(f.client(trial).goals.answer({ ...f.command, ...change })).rejects.toMatchObject({
      kind,
      code,
    });
    expect(before.action.state).toBe("pending");
    expect(before.journal).toEqual([]);
    expect(await f.snapshot()).toEqual(before);
    expect(f.enqueue).not.toHaveBeenCalled();
  });

  it.each([
    {
      label: "producer version mismatch",
      configuration: { ...trial, producers: [{ supported: [2] }] },
    },
    {
      label: "consumer version mismatch",
      configuration: { ...trial, consumers: { api: [{ supported: [2] }], worker: [current] } },
    },
    {
      label: "no negotiated versions",
      configuration: { ...trial, producers: [], consumers: { api: [], worker: [] } },
    },
  ])("refuses answers with $label", async ({ configuration }) => {
    const f = await fixture();
    const before = await f.snapshot();
    await expect(f.client(configuration).goals.answer(f.command)).rejects.toMatchObject({
      kind: "FORBIDDEN",
    });
    expect(await f.snapshot()).toEqual(before);
    expect(f.startAttempt).not.toHaveBeenCalled();
  });

  it("marks a result read independently of its pending answer", async () => {
    const f = await fixture();
    const client = f.client(trial);
    await system.goal.update({ where: { id: f.command.goalId }, data: { resultVersion: 1n } });
    const before = await f.snapshot();
    await expect(
      client.goals.markRead({
        goalId: f.command.goalId,
        commandId: randomUUID(),
        resultVersion: "1",
      }),
    ).resolves.toEqual({
      resultVersion: "1",
    });
    const after = await f.snapshot();
    expect(after.goal.readVersion).toBe(1n);
    expect(after.action.state).toBe("pending");
    expect(after.action).toEqual(before.action);
    expect(after.run).toEqual(before.run);
    expect(after.jobs).toEqual(before.jobs);
    expect(after.message).toEqual(before.message);
    expect(after.journal.map((row) => row.disposition).sort()).toEqual(["read", "read-command"]);
    expect(f.enqueue).not.toHaveBeenCalled();
    await expect(client.goals.answer(f.command)).resolves.toEqual({
      runId: f.command.runId,
      decision: "approve",
      pendingRevision: "8",
    });
    expect(f.startAttempt).toHaveBeenCalledExactlyOnceWith(f.intent);
    await f.expectAttempt(true);
  });
});
