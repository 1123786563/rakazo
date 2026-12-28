import { randomUUID } from "node:crypto";
import type { RealtimeFanout } from "@rakazo/adapter-kit";
import { ClientError } from "@rakazo/core";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { installSecurityEventStore } from "../account/security-events.js";
import { createRepos } from "../bots/bot-repository.js";
import type { Prisma, PrismaClient } from "../database/client.js";
import { createDb } from "../database/client.js";
import { provisionRuntimeRole } from "../database/database-access.js";
import { asSystem, runAsSystemInTransaction, runAsTenant } from "../database/row-security.js";
import { spaceChangesTopic } from "../spaces/space-changes.js";
import { threadTopic } from "./event-stream.js";
import {
  answerRunInput,
  answerWaitingRunWithTextInTransaction,
  commitAnswerRunInput,
  pauseRunForInput,
  retireWaitingQuestionInTransaction,
} from "./thread-ask.js";

const runtimeUrl = process.env.DATABASE_URL;
const migrationUrl = process.env.DATABASE_MIGRATION_URL;
const describePostgres =
  process.env.VERIFY_DATABASE && runtimeUrl && migrationUrl && runtimeUrl !== migrationUrl
    ? describe
    : describe.skip;

async function expectGoalConflict(result: Promise<unknown>) {
  await expect(result).rejects.toBeInstanceOf(ClientError);
  await expect(result).rejects.toMatchObject({
    kind: "CONFLICT",
    code: "goal_card_answer",
    message: "Answer this card from its goal.",
  });
}

describePostgres("legacy answers to goal cards (PostgreSQL)", () => {
  const organizationId = randomUUID();
  const userId = randomUUID();
  const otherId = randomUUID();
  let runtime: ReturnType<typeof createDb>;
  let owner: ReturnType<typeof createDb>;
  let system: PrismaClient;
  let read: PrismaClient;

  beforeAll(async () => {
    runtime = createDb(runtimeUrl!);
    owner = createDb(migrationUrl!);
    system = asSystem(runtime.prisma);
    read = asSystem(owner.prisma);
    installSecurityEventStore(runtime.prisma);
    await system.organization.create({
      data: { id: organizationId, name: "Goals", slug: organizationId, createdAt: new Date() },
    });
    for (const id of [userId, otherId]) {
      await system.user.create({
        data: { id, name: "Member", email: `${id}@example.test`, emailVerified: false },
      });
      await system.member.create({
        data: {
          id: randomUUID(),
          organizationId,
          userId: id,
          role: id === userId ? "owner" : "member",
          createdAt: new Date(),
        },
      });
    }
  });

  afterAll(async () => {
    installSecurityEventStore(undefined);
    if (!runtime) return;
    try {
      await system.securityEvent.deleteMany({ where: { userId: { in: [userId, otherId] } } });
      await system.goal.deleteMany({ where: { ownerId: userId } });
      await system.organization.deleteMany({ where: { id: organizationId } });
      await system.user.deleteMany({ where: { id: { in: [userId, otherId] } } });
    } finally {
      await runtime.prisma.$disconnect();
      await runtime.pool.end();
      await owner.prisma.$disconnect();
      await owner.pool.end();
    }
  });

  // Each claim has its own space so a membership change cannot affect another card.
  async function claim(kind: "goal" | "question" | "approval") {
    const spaceId = randomUUID();
    const membershipId = randomUUID();
    await system.space.create({ data: { id: spaceId, organizationId, name: "Goals" } });
    const membership = { organizationId, spaceId, userId, role: "owner", createdAt: new Date() };
    await system.spaceMember.create({ data: { ...membership, id: membershipId } });
    const { id: botId } = await system.bot.create({
      data: { spaceId, userId, name: "Planner", color: "blue", conversationMode: "private" },
    });
    const { id: threadId } = await system.thread.create({
      data: { spaceId, userId, memberBotId: botId, memberUserId: userId },
    });
    const { id: taskId } = await system.task.create({
      data: { spaceId, botId, threadId, userId, prompt: "Plan a trip", status: "running" },
    });
    const lease = { leaseOwner: "worker-1", leaseFence: 3 };
    const { id: runId } = await system.run.create({
      data: {
        spaceId,
        botId,
        threadId,
        userId,
        taskId,
        status: "running",
        trigger: "user",
        startedAt: new Date(),
        ...lease,
        leaseExpiresAt: new Date(Date.now() + 60_000),
      },
    });
    const { id: attemptId } = await system.attempt.create({
      data: { runId, fence: lease.leaseFence, status: "running" },
    });
    const goalId = randomUUID();
    const batchId = "batch";
    await system.goal.create({
      data: {
        id: goalId,
        spaceId,
        ownerId: userId,
        membershipId,
        botId,
        threadId,
        creationKey: "trip",
        creationHash: "hash",
        instructionRef: "trip",
        policyRef: "policy",
      },
    });
    await system.goalBatch.create({
      data: { goalId, batchId, runId, generation: 1n, state: "open" },
    });

    const effectId = randomUUID();
    if (kind === "approval") {
      await system.externalEffect.create({
        data: {
          id: effectId,
          spaceId,
          runId,
          kind: "connector_write",
          status: "intended",
          idempotencyKey: effectId,
          request: {},
        },
      });
    }
    const expiresAt = new Date(Date.now() + 3_600_000);
    const tenant = { spaceId, userId };
    const paused = await runAsTenant(tenant, () =>
      pauseRunForInput(runtime.prisma, {
        spaceId,
        threadId,
        botId,
        runId,
        attemptId,
        ...lease,
        blocks: [
          {
            kind: "ask",
            status: "pending",
            text: kind === "question" ? "Where?" : "Book the trip?",
            ...(kind === "approval" && {
              approvalEffectId: effectId,
              actions: [
                { id: "allow", label: "Allow" },
                { id: "deny", label: "Deny" },
              ],
            }),
          },
        ],
        afterMessageInsert:
          kind === "goal"
            ? async (tx, card) => {
                await runAsSystemInTransaction(tx, "bind the action to its wait card", () =>
                  tx.goalAction.create({
                    data: {
                      goalId,
                      batchId,
                      actionId: "book",
                      requestHash: "hash",
                      intentRef: "preview",
                      grantEpoch: 1n,
                      connectionVersion: 1n,
                      expiresAt,
                      waitMessageId: card.messageId,
                      state: "pending",
                    },
                  }),
                );
              }
            : undefined,
      }),
    );
    expect(paused).toEqual({ continuationRunId: null });
    const { id: messageId } = await read.message.findFirstOrThrow({
      where: { threadId, runId, role: "bot" },
    });
    const state = async () => ({
      run: await read.run.findUniqueOrThrow({
        where: { id: runId },
        select: { status: true, task: { select: { prompt: true, status: true } } },
      }),
      card: await read.message.findUniqueOrThrow({
        where: { id: messageId },
        select: { blocks: true },
      }),
      action: await read.goalAction.findUnique({
        where: { goalId_actionId: { goalId, actionId: "book" } },
      }),
      events: await read.event.findMany({
        where: { runId },
        orderBy: { seq: "asc" },
        select: { seq: true, type: true },
      }),
      security: await read.securityEvent.findMany({
        where: { spaceId },
        select: { type: true, userId: true, metadata: true },
      }),
    });
    const before = await state();
    expect(before).toMatchObject({
      run: { status: "waiting_input" },
      card: { blocks: [{ kind: "ask", status: "pending" }] },
      action: kind === "goal" ? { state: "pending", waitMessageId: messageId, expiresAt } : null,
      security: [],
    });
    const publish = vi.fn<RealtimeFanout["publish"]>().mockResolvedValue(undefined);
    const fanout = { publish } as unknown as RealtimeFanout;
    const composer = { spaceId, threadId, runId, answeredByUserId: userId, answer: "yes" };
    const input = { ...composer, messageId };
    const answer = (fields: { answer: string; expired?: boolean }, actor = userId) =>
      runAsTenant({ spaceId, userId: actor }, () =>
        answerRunInput(runtime.prisma, { ...input, ...fields, answeredByUserId: actor }, fanout),
      );
    const transaction = <T>(work: (tx: Prisma.TransactionClient) => Promise<T>) =>
      runAsTenant(tenant, () => runtime.prisma.$transaction(work));
    const retire = () =>
      transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM threads WHERE id = ${threadId} FOR UPDATE`;
        return retireWaitingQuestionInTransaction(tx, {
          spaceId,
          threadId,
          runId,
          botId,
          answer: "Change plans",
          answerMessageId: randomUUID(),
        });
      });
    const unchanged = async () => {
      expect(await state()).toEqual(before);
      expect(publish).not.toHaveBeenCalled();
    };
    return {
      membership,
      membershipId,
      effectId,
      composer,
      input,
      before,
      state,
      publish,
      answer,
      transaction,
      retire,
      unchanged,
    };
  }

  it.each([
    { kind: "question", answer: "Berlin" },
    { kind: "approval", answer: "allow" },
  ] as const)("commits an ordinary $kind once and ignores replay", async ({ kind, answer }) => {
    const c = await claim(kind);
    const { spaceId, threadId, runId } = c.input;
    await expect(c.answer({ answer })).resolves.toBe(true);
    const after = await c.state();
    expect(after.run.status).toBe("queued");
    expect(after.card.blocks).toMatchObject([{ kind: "ask", status: "answered", answer }]);
    expect(after.events).toEqual([
      ...c.before.events,
      { type: "thread.message.updated", seq: expect.any(Number) },
    ]);
    expect(after.security).toEqual(
      kind === "approval"
        ? [
            {
              type: "approval.decided",
              userId,
              metadata: {
                decision: answer,
                effectKind: "connector_write",
                effectId: c.effectId,
                runId,
              },
            },
          ]
        : [],
    );
    expect(c.publish.mock.calls).toEqual([
      [threadTopic(threadId), JSON.stringify({ cursor: after.events.at(-1)!.seq })],
      [spaceChangesTopic(spaceId), "runs"],
    ]);

    c.publish.mockClear();
    await expect(c.answer({ answer })).resolves.toBe(false);
    expect(await c.state()).toEqual(after);
    expect(c.publish).not.toHaveBeenCalled();
  });

  it.each([{ answer: "yes" }, { answer: "deny", expired: true }])(
    "refuses a legacy $answer on a goal card without deciding or waking it",
    async (fields) => {
      const c = await claim("goal");
      await expectGoalConflict(c.answer(fields));
      await c.unchanged();
    },
  );

  it("refuses a typed answer to the waiting goal card", async () => {
    const c = await claim("goal");
    await expectGoalConflict(
      c.transaction((tx) => answerWaitingRunWithTextInTransaction(tx, c.composer)),
    );
    await c.unchanged();
  });

  it("does not retire a goal card when the conversation moves on", async () => {
    const c = await claim("goal");
    await expect(c.retire()).resolves.toBe(false);
    await c.unchanged();
  });

  it("still retires an ordinary question when the conversation moves on", async () => {
    const c = await claim("question");
    await expect(c.retire()).resolves.toBe(true);
    const after = await c.state();
    expect(after.run.status).toBe("cancelled");
    expect(after.card.blocks).toMatchObject([{ status: "answered", answer: "Change plans" }]);
  });

  it("rolls back a direct answer step inside the caller's transaction", async () => {
    const c = await claim("goal");
    await expectGoalConflict(c.transaction((tx) => commitAnswerRunInput(tx, c.input)));
    await c.unchanged();
  });

  async function claimHiddenGoal() {
    const c = await claim("goal");
    const { messageId, runId } = c.input;
    const count = () =>
      c.transaction((tx) => tx.goalAction.count({ where: { waitMessageId: messageId } }));
    expect(await count()).toBe(1);
    // A space allows only one membership per user. Transfer the old row before regranting.
    await system.$transaction(async (tx) => {
      await tx.spaceMember.update({ where: { id: c.membershipId }, data: { userId: otherId } });
      await tx.spaceMember.create({ data: { ...c.membership, id: randomUUID() } });
    });
    expect(await count()).toBe(0);
    await c.transaction(async (tx) => {
      expect(await tx.run.count({ where: { id: runId, status: "waiting_input" } })).toBe(1);
      expect(await tx.message.count({ where: { id: messageId, runId } })).toBe(1);
    });
    return c;
  }

  it("keeps a hidden goal out of bot previews while showing an ordinary approval", async () => {
    const repos = createRepos(runtime.prisma);
    const previews = (spaceId: string) => {
      const actor = { userId, spaceId, email: `${userId}@example.test`, isDeploymentOwner: false };
      return runAsTenant(actor, async () => {
        const current = await repos.listBots(actor);
        const across = await repos.listSpaceBotsForSpaces([spaceId], userId);
        return [current[0]?.preview, across[0]?.preview];
      });
    };
    const ordinary = await claim("approval");
    const title = "Book the trip?";
    expect(await previews(ordinary.input.spaceId)).toEqual([title, title]);
    const hidden = await claimHiddenGoal();
    const labels = await previews(hidden.input.spaceId);
    for (const label of labels) {
      expect(label).toBeTruthy();
      expect.soft(label).not.toContain(title);
    }
    await hidden.unchanged();
  });

  it("refuses a visible card even after a new membership hides the goal", async () => {
    const c = await claimHiddenGoal();
    await expectGoalConflict(c.answer({ answer: "yes" }));
    await c.unchanged();
  });

  it("refuses all legacy answers until the system can check for goal cards again", async () => {
    const visible = await claim("goal");
    const hidden = await claimHiddenGoal();
    const ordinary = await claim("question");
    try {
      await owner.prisma
        .$executeRaw`UPDATE rakazo_private.rls_bypass_keys SET digest = sha256('stale')`;
      for (const card of [visible, hidden, ordinary]) {
        const result = card.answer({ answer: "yes" });
        await expect(result).rejects.toBeInstanceOf(Error);
        await expect(result).rejects.not.toBeInstanceOf(ClientError);
        await expect(result).rejects.toMatchObject({
          message: "A legacy answer cannot check for a goal card.",
        });
        await card.unchanged();
      }
    } finally {
      await provisionRuntimeRole(migrationUrl!, runtimeUrl!);
    }

    await expect(ordinary.answer({ answer: "Berlin" })).resolves.toBe(true);
    for (const goal of [visible, hidden]) {
      await expectGoalConflict(goal.answer({ answer: "yes" }));
      await goal.unchanged();
    }
  });

  it("returns false for another space member without disclosing the goal conflict", async () => {
    const c = await claim("goal");
    await system.spaceMember.create({
      data: { ...c.membership, id: randomUUID(), userId: otherId, role: "member" },
    });
    await expect(c.answer({ answer: "yes" }, otherId)).resolves.toBe(false);
    await c.unchanged();
  });
});
