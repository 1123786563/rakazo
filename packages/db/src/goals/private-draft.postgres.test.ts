import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PrismaClient } from "../database/client.js";
import { createDb } from "../database/client.js";
import { asSystem, runAsTenant } from "../database/row-security.js";
import { IsolationError } from "../database/scope.js";
import { CheckpointConflictError, CheckpointLeaseLostError } from "./checkpoint.js";
import {
  persistPrivateGoalDraftIn,
  preparePrivateGoalDraftKeys,
  readPrivateGoalDraft,
} from "./private-draft.js";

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
describePostgres("private draft handoff (PostgreSQL)", () => {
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
    runtime = createDb(runtimeUrl!, { encryptContent: true });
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

  const actor = () => ({ spaceId: space, userId });
  const draft = { stepKey: "quote@1", draftDigest: "source-proof", content: "quote: 150 micros" };

  async function fixture(name: string) {
    const { goalId, batchId, runId } = await liveGoal(name);
    if (!runId) throw new Error("Missing fixture run");
    const attempt = await system.attempt.create({ data: { runId, fence: 4, status: "running" } });
    const claim = {
      goalId,
      batchId,
      runId,
      attemptId: attempt.id,
      holder: "w1",
      fence: 4,
      generation: 1n,
      grantEpoch: 1n,
    };
    const write = async (value = draft, liveClaim = claim) => {
      const keys = await preparePrivateGoalDraftKeys(runtime.contentKeys, space);
      return runAsTenant(actor(), () =>
        prisma.$transaction((tx) => persistPrivateGoalDraftIn(tx, liveClaim, 0n, value, keys)),
      );
    };
    return { claim, write };
  }

  it("binds concurrent first writes and replays the sealed bytes after key and fence changes", async () => {
    const { claim, write } = await fixture("sealed-race");
    const [first, second] = await Promise.all([write(), write()]);
    expect(second).toEqual(first);
    expect(first.version).toBe(1n);
    expect(first.receipt).toEqual({
      stepKey: draft.stepKey,
      artifactRef: expect.stringMatching(/^goal-draft:/),
      digest: draft.draftDigest,
    });
    const sealed = await system.goalPrivateDraft.findUniqueOrThrow({
      where: { ref: first.receipt.artifactRef },
    });
    expect(sealed.contentCiphertext).not.toContain(draft.content);
    expect(await runAsTenant(actor(), () => prisma.goalPrivateDraft.count())).toBe(0);
    expect(await system.goalPrivateDraft.count({ where: { goalId: claim.goalId } })).toBe(1);
    expect(await system.goalCheckpoint.count({ where: { goalId: claim.goalId } })).toBe(1);
    expect(await system.artifact.count({ where: { runId: claim.runId } })).toBe(0);
    expect(await system.goal.findUnique({ where: { id: claim.goalId } })).toMatchObject({
      resultVersion: 0n,
    });
    await expect(write({ ...draft, content: "wrong bytes" })).rejects.toBeInstanceOf(
      CheckpointConflictError,
    );
    await expect(write({ ...draft, draftDigest: "wrong-digest" })).rejects.toBeInstanceOf(
      CheckpointConflictError,
    );
    const next = await runtime.contentKeys.rotate(space);
    expect(next.version).toBeGreaterThan(1);
    await system.run.update({
      where: { id: claim.runId },
      data: { leaseOwner: "w2", leaseFence: 5 },
    });
    const attempt = await system.attempt.create({
      data: { runId: claim.runId, fence: 5, status: "running" },
    });
    await expect(write()).rejects.toBeInstanceOf(CheckpointLeaseLostError);
    await expect(
      write(draft, { ...claim, holder: "w2", fence: 5, attemptId: attempt.id }),
    ).resolves.toEqual(first);
    await system.goalBatch.update({
      where: { goalId_batchId: { goalId: claim.goalId, batchId: claim.batchId } },
      data: { state: "closed" },
    });
    await system.goal.update({
      where: { id: claim.goalId },
      data: { phase: "idle" },
    });
    const reader = createDb(runtimeUrl!);
    try {
      const query = { goalId: claim.goalId, ref: first.receipt.artifactRef };
      const read = (input = query) =>
        runAsTenant(actor(), () =>
          readPrivateGoalDraft(reader.prisma, reader.contentKeys, actor(), input),
        );
      await expect(read()).resolves.toBe(draft.content);
      await expect(read({ ...query, ref: "artifact:ordinary" })).rejects.toBeInstanceOf(
        IsolationError,
      );
      await expect(read({ ...query, ref: `goal-draft:${randomUUID()}` })).rejects.toBeInstanceOf(
        IsolationError,
      );
      const other = { ...actor(), userId: randomUUID() };
      await expect(
        runAsTenant(other, () =>
          readPrivateGoalDraft(reader.prisma, reader.contentKeys, other, query),
        ),
      ).rejects.toBeInstanceOf(IsolationError);
      await expect(
        readPrivateGoalDraft(reader.prisma, reader.contentKeys, actor(), query),
      ).rejects.toBeInstanceOf(IsolationError);
      await system.goal.update({ where: { id: claim.goalId }, data: { grantEpoch: 2n } });
      await expect(read()).rejects.toBeInstanceOf(IsolationError);
    } finally {
      await reader.prisma.$disconnect();
      await reader.pool.end();
    }
  });

  it("refuses malformed content before appending a sealed draft or receipt", async () => {
    const { claim, write } = await fixture("malformed-content");
    for (const content of ["", "é".repeat(4097), "\ud800"]) {
      await expect(write({ ...draft, content })).rejects.toBeInstanceOf(TypeError);
    }
    expect(await system.goalPrivateDraft.count({ where: { goalId: claim.goalId } })).toBe(0);
    expect(await system.goalCheckpoint.count({ where: { goalId: claim.goalId } })).toBe(0);
  });

  it("rolls back ciphertext and receipt and rejects an expired claim without residue", async () => {
    const { claim, write } = await fixture("sealed-rollback");
    const keys = await preparePrivateGoalDraftKeys(runtime.contentKeys, space);
    await expect(
      runAsTenant(actor(), () =>
        prisma.$transaction(async (tx) => {
          await persistPrivateGoalDraftIn(tx, claim, 0n, draft, keys);
          throw new Error("rollback");
        }),
      ),
    ).rejects.toThrow("rollback");
    await system.goal.update({ where: { id: claim.goalId }, data: { endsAt: new Date(0) } });
    await expect(write()).rejects.toBeInstanceOf(IsolationError);
    expect(await system.goalPrivateDraft.count({ where: { goalId: claim.goalId } })).toBe(0);
    expect(await system.goalCheckpoint.count({ where: { goalId: claim.goalId } })).toBe(0);
  });
});
