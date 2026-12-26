import { randomUUID } from "node:crypto";
import { createRouterClient } from "@orpc/server";
import { ClientError } from "@rakazo/core";
import { asSystem, createDb } from "@rakazo/db";
import { Hono } from "hono";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { mountRpcRoute } from "../http/rpc-route.js";
import type { RouterDeps } from "../router.js";
import { createRouter } from "../router.js";
import type { GoalAnswerSubmit } from "./answer.js";

const url = process.env.DATABASE_URL;
describe.runIf(process.env.VERIFY_DATABASE === "1" && url)("goal answer router", () => {
  let db: ReturnType<typeof createDb>;
  const organizationId = randomUUID();
  const spaceId = randomUUID();
  const otherSpaceId = randomUUID();
  const userId = randomUUID();
  const actor = { userId, spaceId, email: `${userId}@example.test`, isDeploymentOwner: false };
  const current = { supported: [1] };
  const trial = { spaceId, required: 1, producers: [current], consumers: [current] };
  let ownGoal: Awaited<ReturnType<typeof seedGoal>>;

  function router(goalTrial?: RouterDeps["goalTrial"], goalAnswer?: GoalAnswerSubmit) {
    return createRouter({
      prisma: db.prisma,
      goalTrial,
      goalAnswer,
      env: {
        defaultProvider: "fake",
        defaultModel: "example",
        webOrigin: "http://127.0.0.1:5173",
        sandboxProvider: "fake",
      },
      events: {},
      jobs: {},
      dataDir: "/tmp/rakazo-goal-answer-test",
    } as unknown as RouterDeps);
  }

  async function seedGoal() {
    const setup = asSystem(db.prisma);
    await setup.spaceMember.create({
      data: {
        id: randomUUID(),
        spaceId,
        organizationId,
        userId,
        role: "owner",
        createdAt: new Date(),
      },
    });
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
    const setup = asSystem(db.prisma);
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
    ownGoal = await seedGoal();
  });

  afterAll(async () => {
    if (!db) return;
    try {
      const setup = asSystem(db.prisma);
      await setup.goal.deleteMany({ where: { spaceId } });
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
    const answer = createRouterClient(router(trial, submit), { context: { actor } }).goals.answer!;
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
    const unwired = router(trial);
    expect(unwired.goals).toHaveProperty("answer");
    await expect(
      createRouterClient(unwired, { context: { actor } }).goals.answer!(request()),
    ).rejects.toMatchObject({ kind: "NOT_FOUND", code: "NOT_FOUND" });

    const setup = asSystem(db.prisma);
    const where = { id: ownGoal.goalId };
    const before = await setup.goal.findUniqueOrThrow({ where });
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
      body: JSON.stringify({ json: request() }),
    });
    expect(response.status).toBe(404);
    expect(await setup.goal.findUniqueOrThrow({ where })).toEqual(before);
  });

  it.each([undefined, { ...trial, spaceId: otherSpaceId }])(
    "rejects answers outside the trial Space (%j)",
    async (goalTrial) => {
      const submit = rejectingSubmit();
      const client = createRouterClient(router(goalTrial, submit), { context: { actor } });
      await expect(client.goals.answer!(request())).rejects.toMatchObject({
        kind: "FORBIDDEN",
        message: "Goal changes are disabled for this Space.",
      });
      expect(submit).not.toHaveBeenCalled();
    },
  );

  it.each([
    { ...trial, producers: [{ supported: [2] }] },
    { ...trial, consumers: [{ supported: [2] }] },
    { ...trial, producers: [], consumers: [] },
  ])("still answers an authorized card when new producers are closed (%j)", async (goalTrial) => {
    const submit = rejectingSubmit();
    const client = createRouterClient(router(goalTrial, submit), { context: { actor } });
    await expect(client.goals.answer!(request())).rejects.toMatchObject({
      kind: "CONFLICT",
      code: "already_resolved",
    });
    expect(submit).toHaveBeenCalledOnce();
  });

  it("requires an authenticated actor before calling submit", async () => {
    const submit = rejectingSubmit();
    const client = createRouterClient(router(trial, submit), { context: { actor: null } });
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
    const client = createRouterClient(router(trial, submit), { context: { actor } });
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
});
