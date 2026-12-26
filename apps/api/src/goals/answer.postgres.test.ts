import { createHash, randomUUID } from "node:crypto";
import { createRouterClient } from "@orpc/server";
import { goalJobKey, runContinueJob, runJobKey } from "@rakazo/adapter-kit";
import { GraphileJobPublisher } from "@rakazo/adapters";
import { ClientError } from "@rakazo/core";
import { stableJsonValue } from "@rakazo/core/node/approval-effect-key";
import type { PrismaClient } from "@rakazo/db";
import { asSystem, createDb, goalChangesTopic } from "@rakazo/db";
import { unwrapJobPayload } from "@rakazo/logging";
import { Hono } from "hono";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { mountRpcRoute } from "../http/rpc-route.js";
import type { RouterDeps } from "../router.js";
import { createRouter } from "../router.js";
import type { GoalAnswerSubmit } from "./answer.js";
import { createGoalAnswerService } from "./answer.js";

const url = process.env.DATABASE_URL;
describe.runIf(process.env.VERIFY_DATABASE === "1" && url)("goal answer router", () => {
  let db: ReturnType<typeof createDb>;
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
  const trial = { spaceId, required: 1, producers: [current], consumers: [current] };
  let ownGoal: Awaited<ReturnType<typeof seedGoal>>;

  function router(goalTrial?: RouterDeps["goalTrial"]) {
    return createRouter({
      prisma: db.prisma,
      goalTrial,
      env: {
        defaultProvider: "fake",
        defaultModel: "example",
        webOrigin: "http://127.0.0.1:5173",
        sandboxProvider: "fake",
      },
      events: {},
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
    const client = createRouterClient(router(trial), { context: { actor } });
    const goal = await client.goals.create({
      commandId: randomUUID(),
      botId: bot.id,
      threadId: thread.id,
      instruction: "Track the studio costs",
      sourceSelections: [],
      policySelection: { mode: "read" },
      budgetSelection: { capMicros: "10", currency: "USD" },
      schedule: { zone: "UTC", at: "09:00" },
    });
    return { goalId: goal.id, threadId: thread.id };
  }

  beforeAll(async () => {
    db = createDb(url!, { encryptContent: true });
    system = asSystem(db.prisma);
    jobs = new GraphileJobPublisher(db.pool);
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
      await db.prisma.$disconnect();
      await db.pool.end();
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

  function rejectingSubmit() {
    return vi.fn<GoalAnswerSubmit>(async () => {
      throw new ClientError(
        "CONFLICT",
        "This approval card was already answered.",
        "already_resolved",
      );
    });
  }

  it("rejects invalid answer inputs before calling submit", async () => {
    const submit = rejectingSubmit();
    const answer = createRouterClient(router({ ...trial, answer: submit }), { context: { actor } })
      .goals.answer!;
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
    expect(submit).not.toHaveBeenCalled();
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
    const submit = rejectingSubmit();
    const client = createRouterClient(router({ ...trial, answer: submit }), {
      context: { actor: null },
    });
    await expect(client.goals.answer!(request())).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    expect(submit).not.toHaveBeenCalled();
  });

  it.each([
    {
      kind: "CONFLICT",
      code: "already_resolved",
      message: "This approval card was already answered.",
    },
    { kind: "CONFLICT", code: "idempotency_conflict", message: "This command was already used." },
    { kind: "CONFLICT", code: "stale", message: "This approval card has changed." },
    { kind: "NOT_FOUND", code: "not_found", message: "This approval card was not found." },
    { kind: "CONFLICT", code: "expired", message: "This approval card has expired." },
    { kind: "CONFLICT", code: "invalidated", message: "This approval card is invalid." },
  ] as const)("supplies trusted context and propagates $code", async ({ kind, code, message }) => {
    const submit = vi.fn<GoalAnswerSubmit>(async () => {
      throw new ClientError(kind, message, code);
    });
    const client = createRouterClient(router({ ...trial, answer: submit }), { context: { actor } });
    const input = {
      ...request(),
      decision: code === "already_resolved" ? "approve" : "deny",
    } as const;
    await expect(client.goals.answer!(input)).rejects.toMatchObject({ kind, code, message });
    expect(submit).toHaveBeenCalledExactlyOnceWith({ userId, spaceId }, input);
    expect(Object.keys(submit.mock.calls[0]![1]).sort()).toEqual([
      "actionId",
      "approvalVersion",
      "commandId",
      "decision",
      "goalId",
      "messageId",
      "previewDigest",
      "runId",
    ]);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  async function fixture() {
    const goalId = randomUUID();
    const runId = randomUUID();
    const batchId = "batch";
    const actionId = "send";
    const { id: botId } = await system.bot.create({
      data: { ...tenant, name: "Planner", color: "blue" },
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
        status: "waiting_input",
        trigger: "goal",
        leaseFence: 3,
        checkpoint: "original checkpoint",
      },
    });
    const { id: messageId } = await system.message.create({
      data: {
        threadId,
        botId,
        runId,
        role: "bot",
        seq: 1,
        blocks: [
          {
            kind: "ask",
            text: "Send the brief?",
            status: "pending",
            actions: [
              { id: "allow", label: "Approve" },
              { id: "deny", label: "Deny" },
            ],
          },
        ],
      },
    });
    const { key, payload } = goalJobKey({ stage: "attempt", workId: runId, generation: "3" });
    const expiresAt = new Date(Date.now() + 60_000);
    const connectionBindings = [{ sourceId: "mail", bindingRef: connectionId }];
    keys.push(key, runJobKey(runId));
    await system.$transaction(async (tx) => {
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
          policyRef: "policy",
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
    });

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
    const submit = createGoalAnswerService({ prisma: db.prisma, jobs });
    return {
      command,
      goal,
      journal,
      snapshot,
      committed,
      enqueue,
      client: (goalTrial: RouterDeps["goalTrial"]) =>
        createRouterClient(router(goalTrial && { ...goalTrial, answer: submit }), {
          context: { actor },
        }),
    };
  }

  it.each([
    {
      label: "no trial configured",
      configuration: undefined,
      kind: "NOT_FOUND",
      message: "Goal answers are not available.",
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

  it("projects the stored receipt and wakes the original run once", async () => {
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
    const state = await f.snapshot();
    expect(state.run.status).toBe("queued");
    const wake = state.jobs.find(({ identifier }) => identifier === "run.continue");
    expect(unwrapJobPayload(wake?.payload).payload).toEqual({ runId });
    expect(f.enqueue).toHaveBeenCalledExactlyOnceWith(runContinueJob(runId));
  });

  it("replays the original projection without a new write, signal, or wake", async () => {
    const f = await fixture();
    const { goalId, runId } = f.command;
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
      const delivered = new Promise<void>((resolve) => {
        arrive = resolve;
      });
      await db.pool.query("select pg_notify('rakazo_events', $1)", [barrier]);
      await delivered;
    }
    listener.on("notification", notified);
    try {
      await listener.query("listen rakazo_events");
      const first = await client.goals.answer(f.command);
      expect(first.pendingRevision).toBe((await f.committed()).revision.toString());
      await drainSignals();
      expect(signals).toEqual([JSON.stringify({ type: "goals" })]);

      // A later goal write separates the current revision from the stored receipt.
      await system.goal.update({ where: { id: goalId }, data: { revision: { increment: 1 } } });
      const before = await f.snapshot();
      expect(first.pendingRevision).not.toBe(before.goal.revision.toString());
      expect(await client.goals.answer(f.command)).toEqual(first);
      await drainSignals();
      expect(signals).toHaveLength(1);
      expect(await f.snapshot()).toEqual(before);
      expect(f.enqueue).toHaveBeenCalledExactlyOnceWith(runContinueJob(runId));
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
    expect(f.enqueue).toHaveBeenCalledExactlyOnceWith(runContinueJob(f.command.runId));
  });

  it("commits just one decision when two clients answer in opposite ways", async () => {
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
    expect(f.enqueue).toHaveBeenCalledExactlyOnceWith(runContinueJob(runId));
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
      configuration: { ...trial, consumers: [{ supported: [2] }] },
    },
    { label: "no negotiated versions", configuration: { ...trial, producers: [], consumers: [] } },
  ])("answers an authorized card with $label", async ({ configuration }) => {
    const f = await fixture();
    const command = { ...f.command, decision: "deny" as const };
    const output = await f.client(configuration).goals.answer(command);
    expect(output).toEqual({
      runId: command.runId,
      decision: "deny",
      pendingRevision: (await f.committed()).revision.toString(),
    });
    expect(f.enqueue).toHaveBeenCalledExactlyOnceWith(runContinueJob(command.runId));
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
    expect(after.journal.map((row) => row.disposition)).toEqual(["read"]);
    expect(f.enqueue).not.toHaveBeenCalled();
    await expect(client.goals.answer(f.command)).resolves.toEqual({
      runId: f.command.runId,
      decision: "approve",
      pendingRevision: "8",
    });
    expect(f.enqueue).toHaveBeenCalledExactlyOnceWith(runContinueJob(f.command.runId));
  });
});
