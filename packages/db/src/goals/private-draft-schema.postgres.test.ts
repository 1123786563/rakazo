import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PrismaClient } from "../database/client.js";
import { createDb } from "../database/client.js";
import { asSystem, runAsTenant } from "../database/row-security.js";

// Needs DATABASE_URL as the runtime login and DATABASE_MIGRATION_URL as the table owner,
// as `pnpm test:integration` provides after `pnpm db:migrate`.
const runtimeUrl = process.env.DATABASE_URL;
const migrationUrl = process.env.DATABASE_MIGRATION_URL;
const describePostgres =
  process.env.VERIFY_DATABASE && runtimeUrl && migrationUrl && runtimeUrl !== migrationUrl
    ? describe
    : describe.skip;

type RunOverrides = {
  status?: string;
  leaseOwner?: string | null;
  leaseFence?: number;
  leaseExpiresAt?: Date | null;
};
describePostgres("private draft schema (PostgreSQL)", () => {
  const suffix = randomUUID();
  const organization = `checkpoint-in-org-${suffix}`;
  const space = `checkpoint-in-space-${suffix}`;
  let runtime: ReturnType<typeof createDb>;
  let owner: ReturnType<typeof createDb>;
  let prisma: PrismaClient;
  let system: PrismaClient;
  let userId = "";
  let membershipId = "";
  let botId = "";
  let threadId = "";
  let taskId = "";

  const goalIdOf = (name: string) => `checkpoint-in-goal-${name}-${suffix}`;
  const runIdOf = (name: string) => `checkpoint-in-run-${name}-${suffix}`;
  const liveLease = () => new Date(Date.now() + 60_000);

  const addGoal = async (name: string, fields: { generation?: bigint } = {}) => {
    const id = goalIdOf(name);
    await system.goal.create({
      data: {
        id,
        spaceId: space,
        ownerId: userId,
        membershipId,
        botId,
        threadId,
        creationKey: `k-${id}`,
        creationHash: `hash-${id}`,
        instructionRef: `instruction-${id}`,
        phase: "running",
        policyRef: `policy-${id}`,
        ...fields,
      },
    });
    return id;
  };

  const addRun = async (name: string, overrides: RunOverrides = {}) => {
    const id = runIdOf(name);
    await system.run.create({
      data: {
        id,
        spaceId: space,
        botId,
        threadId,
        taskId,
        userId,
        status: "running",
        trigger: "goal",
        leaseOwner: "w1",
        leaseFence: 4,
        leaseExpiresAt: liveLease(),
        ...overrides,
      },
    });
    return id;
  };

  const addBatch = async (
    goalId: string,
    batchId: string,
    fields: { runId?: string | null; generation?: bigint; state?: string } = {},
  ) => {
    await system.goalBatch.create({
      data: {
        goalId,
        batchId,
        runId: fields.runId ?? null,
        generation: fields.generation ?? 1n,
        state: fields.state ?? "open",
      },
    });
  };

  // A goal with an open batch behind a running run holding its lease, unless told otherwise.
  const liveGoal = async (
    name: string,
    options: {
      batchId?: string;
      goalGeneration?: bigint;
      batchGeneration?: bigint;
      batchState?: string;
      run?: RunOverrides | null;
    } = {},
  ) => {
    const goalId = await addGoal(name, { generation: options.goalGeneration ?? 1n });
    const runId = options.run === null ? null : await addRun(name, options.run);
    const batchId = options.batchId ?? "b1";
    await addBatch(goalId, batchId, {
      runId,
      generation: options.batchGeneration ?? 1n,
      state: options.batchState ?? "open",
    });
    return { goalId, runId, batchId };
  };

  beforeAll(async () => {
    runtime = createDb(runtimeUrl!);
    owner = createDb(migrationUrl!);
    prisma = runtime.prisma;
    system = asSystem(prisma);
    userId = `checkpoint-in-user-${suffix}`;
    await system.organization.create({
      data: {
        id: organization,
        name: "Checkpoint receipts",
        slug: organization,
        createdAt: new Date(),
      },
    });
    await system.space.create({
      data: { id: space, organizationId: organization, name: "Checkpoints" },
    });
    await system.user.create({
      data: { id: userId, name: "Ada", email: `${userId}@example.test`, emailVerified: false },
    });
    await system.member.create({
      data: {
        id: randomUUID(),
        organizationId: organization,
        userId,
        role: "owner",
        createdAt: new Date(),
      },
    });
    const membership = await system.spaceMember.create({
      data: {
        id: randomUUID(),
        organizationId: organization,
        spaceId: space,
        userId,
        role: "owner",
        createdAt: new Date(),
      },
    });
    membershipId = membership.id;
    botId = (
      await system.bot.create({
        data: { spaceId: space, userId, name: "Planner", color: "blue" },
        select: { id: true },
      })
    ).id;
    threadId = (
      await system.thread.create({
        data: { spaceId: space, userId, memberBotId: botId, memberUserId: userId },
      })
    ).id;
    taskId = (
      await system.task.create({
        data: {
          spaceId: space,
          botId,
          threadId,
          userId,
          prompt: "Task in the goal thread",
          status: "queued",
        },
        select: { id: true },
      })
    ).id;
  });

  afterAll(async () => {
    if (!prisma) return;
    try {
      await system.goal.deleteMany({ where: { spaceId: space } });
      await system.organization.deleteMany({ where: { id: organization } });
      await system.user.deleteMany({ where: { id: userId } });
    } finally {
      await runtime.prisma.$disconnect();
      await runtime.pool.end();
      await owner.prisma.$disconnect();
      await owner.pool.end();
    }
  });

  it("keeps one immutable draft per step, outside ordinary member and Artifact reads", async () => {
    const { goalId, runId } = await liveGoal("sealed-schema");
    const row = {
      ref: `goal-draft:${randomUUID()}`,
      goalId,
      stepKey: "quote@1",
      grantEpoch: 1n,
      contentCiphertext: "fixture-ciphertext",
    };
    await system.goalPrivateDraft.create({ data: row });
    expect(
      await asSystem(owner.prisma).goalPrivateDraft.findUnique({ where: { ref: row.ref } }),
    ).toEqual(row);
    await expect(
      system.goalPrivateDraft.create({ data: { ...row, ref: `goal-draft:${randomUUID()}` } }),
    ).rejects.toMatchObject({ code: "P2002" });
    expect(
      await system.goalPrivateDraft.updateMany({
        where: { ref: row.ref },
        data: { contentCiphertext: "replacement" },
      }),
    ).toEqual({ count: 0 });
    expect(
      await runAsTenant({ spaceId: space, userId }, () => prisma.goalPrivateDraft.findMany()),
    ).toEqual([]);
    expect(
      await runAsTenant({ spaceId: space, userId: randomUUID() }, () =>
        prisma.goalPrivateDraft.findMany(),
      ),
    ).toEqual([]);
    await expect(
      runAsTenant({ spaceId: space, userId }, () =>
        prisma.goalPrivateDraft.create({
          data: { ...row, ref: `goal-draft:${randomUUID()}`, stepKey: "forbidden" },
        }),
      ),
    ).rejects.toThrow();
    expect(await system.artifact.count({ where: { runId } })).toBe(0);
    const ordinary = await system.artifact.create({
      data: {
        spaceId: space,
        userId,
        botId,
        memberUserId: userId,
        name: "ordinary.txt",
        mimeType: "text/plain",
        hash: "fixture-hash",
        size: 6,
        storageKey: "fixture-ordinary-storage",
      },
      select: { id: true, name: true, mimeType: true },
    });
    const visible = await runAsTenant({ spaceId: space, userId }, () =>
      prisma.artifact.findMany({
        where: { id: { in: [ordinary.id, row.ref] } },
        select: { id: true, name: true, mimeType: true },
      }),
    );
    expect(visible).toEqual([ordinary]);
    await system.goal.delete({ where: { id: goalId } });
    expect(await system.goalPrivateDraft.count({ where: { goalId } })).toBe(0);
  });

  it("enforces the parent and rolls back its draft with the caller", async () => {
    const { goalId } = await liveGoal("sealed-schema-rollback");
    const row = {
      ref: `goal-draft:${randomUUID()}`,
      goalId,
      stepKey: "quote@1",
      grantEpoch: 1n,
      contentCiphertext: "fixture-ciphertext",
    };
    await expect(
      system.goalPrivateDraft.create({ data: { ...row, goalId: "missing" } }),
    ).rejects.toMatchObject({ code: "P2003" });
    await expect(
      system.$transaction(async (tx) => {
        await tx.goalPrivateDraft.create({ data: row });
        throw new Error("rollback");
      }),
    ).rejects.toThrow("rollback");
    expect(await system.goalPrivateDraft.count({ where: { goalId } })).toBe(0);
    const foreignKey = await owner.pool.query(`
      SELECT confupdtype::text AS update_action, confdeltype::text AS delete_action
      FROM pg_constraint
      WHERE conrelid = 'public.goal_private_drafts'::regclass
        AND confrelid = 'public.goals'::regclass AND contype = 'f'
    `);
    expect(foreignKey.rows).toEqual([{ update_action: "c", delete_action: "c" }]);
    const { rows } = await owner.pool.query(`
      SELECT policyname, cmd FROM pg_policies WHERE tablename = 'goal_private_drafts'
      ORDER BY policyname
    `);
    expect(rows).toEqual([
      { policyname: "goal_private_drafts_no_delete", cmd: "DELETE" },
      { policyname: "goal_private_drafts_no_update", cmd: "UPDATE" },
      { policyname: "goal_private_drafts_system", cmd: "ALL" },
    ]);
  });
});
