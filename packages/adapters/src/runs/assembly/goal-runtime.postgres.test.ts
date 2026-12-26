import { createHash, randomUUID } from "node:crypto";
import { goalJobKey } from "@rakazo/adapter-kit";
import { asSystem, createDb } from "@rakazo/db";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createRunExecutor } from "../executor/executor.js";
import type { ExecutorDeps } from "../executor/executor-deps.js";
import type { ReadOnlyGoalPort } from "../lifecycle/run-attempt.js";
import { GraphileJobPublisher } from "../wakeups/wakeup.js";

const url = process.env.DATABASE_URL;
const describePostgres = process.env.VERIFY_DATABASE === "1" && url ? describe : describe.skip;

describePostgres("read-only Goal assembly through the runtime executor", () => {
  const suffix = randomUUID();
  const spaceId = `space-${suffix}`;
  const userId = `member-${suffix}`;
  const membershipId = `membership-${suffix}`;
  const db = createDb(url!);
  const system = asSystem(db.prisma);
  const publisher = new GraphileJobPublisher(db.pool);
  const keys: string[] = [];
  let threadId: string;
  let botId: string;

  beforeAll(async () => {
    await system.organization.create({
      data: {
        id: spaceId,
        slug: spaceId,
        name: "Goal runtime probe",
        createdAt: new Date(),
      },
    });
    await system.space.create({ data: { id: spaceId, organizationId: spaceId, name: "Trial" } });
    await system.user.create({
      data: { id: userId, name: "Member", email: `${userId}@example.test` },
    });
    await system.member.create({
      data: {
        id: randomUUID(),
        organizationId: spaceId,
        userId,
        role: "owner",
        createdAt: new Date(),
      },
    });
    await system.spaceMember.create({
      data: {
        id: membershipId,
        organizationId: spaceId,
        spaceId,
        userId,
        role: "owner",
        createdAt: new Date(),
      },
    });
    ({ id: botId } = await system.bot.create({
      data: { spaceId, userId, name: "Bot", color: "blue" },
    }));
    ({ id: threadId } = await system.thread.create({
      data: { spaceId, userId, memberBotId: botId, memberUserId: userId },
    }));
  });

  afterAll(async () => {
    try {
      for (const key of keys) await publisher.cancel(key);
      await system.goal.deleteMany({ where: { spaceId } });
      await system.organization.deleteMany({ where: { id: spaceId } });
      await system.user.deleteMany({ where: { id: userId } });
    } finally {
      await db.prisma.$disconnect();
      await db.pool.end();
    }
  });

  async function scene() {
    const placement = { spaceId, userId, botId, threadId };
    const task = await system.task.create({
      data: { ...placement, prompt: "Read quote", status: "queued" },
    });
    const run = await system.run.create({
      data: { ...placement, taskId: task.id, trigger: "goal", status: "queued" },
    });
    const goalId = randomUUID();
    await system.goal.create({
      data: {
        id: goalId,
        spaceId,
        botId,
        threadId,
        membershipId,
        ownerId: userId,
        phase: "ready",
        creationKey: goalId,
        creationHash: goalId,
        instructionRef: "fixture",
        policyRef: "read",
      },
    });
    await system.goalBatch.create({
      data: { goalId, batchId: run.id, runId: run.id, generation: 1n, state: "open" },
    });
    const key = goalJobKey({ workId: run.id, stage: "attempt", generation: "1" }).key;
    keys.push(key);
    return { run, goalId, key };
  }

  const forbidden = vi.fn(() => {
    throw new Error("Ordinary or remote setup ran");
  });
  function executor(readOnlyGoal?: ReadOnlyGoalPort) {
    const prisma = new Proxy(system, {
      get(target, key, receiver) {
        if (key === "externalEffect") forbidden();
        return Reflect.get(target, key, receiver);
      },
    });
    const deps = {
      prisma,
      readOnlyGoal: readOnlyGoal ?? false,
      secrets: [],
      jobs: publisher,
      events: { finalizeRun: forbidden },
      runtime: { resolveModel: forbidden, stream: forbidden },
      connector: { connect: forbidden },
    };
    return createRunExecutor(deps as unknown as ExecutorDeps);
  }

  it("refuses to claim by default or with a stale admission generation", async () => {
    for (const port of [
      undefined,
      {
        admit: async (run) => ({ batchId: run.id, generation: "2" }),
        prepare: forbidden,
        consume: forbidden,
      } satisfies ReadOnlyGoalPort,
    ]) {
      const { run } = await scene();
      await executor(port).continueRun(run.id, "trial-worker");
      expect(await system.run.findUnique({ where: { id: run.id } })).toMatchObject({
        status: "queued",
        leaseFence: 0,
      });
      expect(await system.attempt.count({ where: { runId: run.id } })).toBe(0);
    }
    expect(forbidden).not.toHaveBeenCalled();
  });

  it.each(["draft", "unchanged", "wait", "failed"] as const)(
    "takes a real durable hold and hands off %s before ordinary setup",
    async (kind) => {
      const { run, goalId, key } = await scene();
      const consumed = vi.fn<ReadOnlyGoalPort["consume"]>(async () => {
        if (kind === "failed") throw new Error("probe handoff interrupted");
      });
      await executor({
        admit: async (candidate) =>
          candidate.id === run.id ? { batchId: run.id, generation: "1" } : undefined,
        prepare: async (hold) => {
          expect(await system.run.findUnique({ where: { id: run.id } })).toMatchObject({
            status: "running",
            leaseFence: hold.fence,
            leaseOwner: hold.workerId,
          });
          expect(await system.attempt.findUnique({ where: { id: hold.attempt.id } })).toMatchObject(
            {
              runId: run.id,
              status: "running",
              fence: hold.fence,
            },
          );
          if (kind === "wait") return null;
          const previous = kind === "unchanged" ? { stepKey: "quote@1", quoteMicros: "150" } : null;
          return {
            claim: { goalId, batchId: run.id, runId: run.id, generation: 1n },
            context: {
              account: { spaceId, userId },
              goal: { ownerId: userId, spaceId, botId, threadId },
              chat: { id: threadId, spaceId, memberUserId: userId, memberBotId: botId },
              generation: 1n,
              capabilities: { model: false, writeTools: false },
              scope: { goal: ["read"], member: ["read"], tool: ["read"], connection: ["read"] },
              source: { stepKey: "quote@2", quoteMicros: "150" },
              previous,
              receipts: previous
                ? [
                    {
                      stepKey: previous.stepKey,
                      artifactRef: "goal-draft:fixture",
                      digest: createHash("sha256")
                        .update(JSON.stringify([goalId, previous.stepKey, previous.quoteMicros]))
                        .digest("hex"),
                    },
                  ]
                : [],
            },
          };
        },
        consume: consumed,
      }).continueRun(run.id, "trial-worker", () => undefined);
      expect(consumed).toHaveBeenCalledWith(
        expect.objectContaining({ dispatchHandedOff: true }),
        expect.objectContaining({
          kind: kind === "failed" ? "draft" : kind,
          usage: { modelCalls: 0, outboundSends: 0 },
        }),
      );
      expect(consumed).toHaveBeenCalledOnce();
      expect(forbidden).not.toHaveBeenCalled();
      if (kind === "failed") {
        expect(await system.run.findUnique({ where: { id: run.id } })).toMatchObject({
          status: "running",
        });
        const { rows } = await db.pool.query(
          "SELECT key FROM graphile_worker._private_jobs WHERE key = $1",
          [key],
        );
        expect(rows).toEqual([{ key }]);
      }
    },
  );
});
