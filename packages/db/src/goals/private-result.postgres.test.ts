import { createHash, randomUUID } from "node:crypto";
import { deferred } from "@rakazo/core/test-async";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PrismaClient } from "../database/client.js";
import { createDb } from "../database/client.js";
import { asSystem, runAsTenant } from "../database/row-security.js";
import { IsolationError } from "../database/scope.js";
import { CheckpointConflictError, CheckpointLeaseLostError } from "./checkpoint.js";
import { persistPrivateGoalResultIn } from "./private-result.js";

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
describePostgres("private result persistence (PostgreSQL)", () => {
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

  async function fixture(name: string) {
    const { goalId, runId, batchId } = await liveGoal(name);
    if (!runId) throw new Error("Missing fixture run");
    const attempt = await system.attempt.create({ data: { runId, fence: 4, status: "running" } });
    const body = "local synthetic private draft";
    const hash = createHash("sha256").update(body).digest("hex");
    const artifact = await system.artifact.create({
      data: {
        spaceId: space,
        userId,
        memberUserId: userId,
        botId,
        runId,
        name: "quote.txt",
        mimeType: "text/plain",
        size: Buffer.byteLength(body),
        hash,
        storageKey: "fixture-verified-draft",
      },
    });
    return {
      claim: {
        goalId,
        batchId,
        runId,
        attemptId: attempt.id,
        holder: "w1",
        fence: 4,
        generation: 1n,
        grantEpoch: 1n,
      },
      draft: {
        stepKey: "quote@1",
        artifactId: artifact.id,
        contentHash: hash,
        digest: "source-proof",
      },
    };
  }

  const rows = (goalId: string) => owner.prisma.$queryRaw<{ version: bigint; progress: unknown }[]>`
    SELECT version, progress FROM goal_checkpoints WHERE "goalId" = ${goalId}
  `;

  const publication = (goalId: string) => owner.prisma.$queryRaw<{ version: string | null }[]>`
    SELECT to_jsonb(goals)->>'resultVersion' AS version FROM goals WHERE id = ${goalId}
  `;

  it("writes one private result reference and leaves terminal state to its consumers", async () => {
    const { claim, draft } = await fixture("write");
    const publishedBefore = await publication(claim.goalId);
    const result = await system.$transaction((tx) =>
      persistPrivateGoalResultIn(tx, claim, 0n, draft),
    );
    expect(result).toEqual({
      receipt: {
        stepKey: draft.stepKey,
        artifactRef: `artifact:${draft.artifactId}`,
        digest: draft.digest,
      },
      version: 1n,
    });
    expect(await rows(claim.goalId)).toEqual([
      {
        version: 1n,
        progress: { artifactRef: result.receipt.artifactRef, digest: result.receipt.digest },
      },
    ]);
    expect(
      await asSystem(owner.prisma).goal.findUniqueOrThrow({ where: { id: claim.goalId } }),
    ).toMatchObject({ phase: "running", checkpointVersion: 1n });
    expect(await publication(claim.goalId)).toEqual(publishedBefore);
    expect(
      await asSystem(owner.prisma).goalBatch.findUniqueOrThrow({ where: { runId: claim.runId } }),
    ).toMatchObject({ state: "open" });
    expect(
      await asSystem(owner.prisma).attempt.findUniqueOrThrow({ where: { id: claim.attemptId } }),
    ).toMatchObject({ status: "running" });
  });

  it("does not let a stale fence or attempt replay an existing receipt", async () => {
    const { claim, draft } = await fixture("fence");
    await system.$transaction((tx) => persistPrivateGoalResultIn(tx, claim, 0n, draft));
    await system.run.update({ where: { id: claim.runId }, data: { leaseFence: 5 } });
    await expect(
      system.$transaction((tx) => persistPrivateGoalResultIn(tx, claim, 0n, draft)),
    ).rejects.toBeInstanceOf(CheckpointLeaseLostError);
    await expect(
      system.$transaction((tx) =>
        persistPrivateGoalResultIn(tx, { ...claim, fence: 5 }, 0n, draft),
      ),
    ).rejects.toBeInstanceOf(CheckpointLeaseLostError);
    expect(await rows(claim.goalId)).toHaveLength(1);
  });

  it("refuses a revoked grant and an artifact outside the private member scope", async () => {
    const { claim, draft } = await fixture("revoke");
    await system.goal.update({ where: { id: claim.goalId }, data: { grantEpoch: 2n } });
    await expect(
      system.$transaction((tx) => persistPrivateGoalResultIn(tx, claim, 0n, draft)),
    ).rejects.toBeInstanceOf(IsolationError);
    await system.artifact.update({ where: { id: draft.artifactId }, data: { memberUserId: null } });
    await expect(
      system.$transaction((tx) =>
        persistPrivateGoalResultIn(tx, { ...claim, grantEpoch: 2n }, 0n, draft),
      ),
    ).rejects.toBeInstanceOf(IsolationError);
    expect(await rows(claim.goalId)).toEqual([]);
  });

  it("does not let an unrelated tenant use the trusted bypass", async () => {
    const { claim, draft } = await fixture("actor");
    const saveAs = (member: string) =>
      runAsTenant({ spaceId: space, userId: member }, () =>
        prisma.$transaction((tx) => persistPrivateGoalResultIn(tx, claim, 0n, draft)),
      );
    await expect(saveAs("different-user")).rejects.toBeInstanceOf(IsolationError);
    expect(await rows(claim.goalId)).toEqual([]);
    expect(await saveAs(userId)).toMatchObject({ version: 1n });
  });

  it("concurrent deliveries reuse one receipt and a changed digest is rejected", async () => {
    const { claim, draft } = await fixture("race");
    const write = () =>
      system.$transaction((tx) => persistPrivateGoalResultIn(tx, claim, 0n, draft));
    const results = await Promise.all([write(), write()]);
    expect(results[1]).toEqual(results[0]);
    expect(await rows(claim.goalId)).toHaveLength(1);
    await expect(
      system.$transaction((tx) =>
        persistPrivateGoalResultIn(tx, claim, 1n, { ...draft, digest: "different" }),
      ),
    ).rejects.toBeInstanceOf(CheckpointConflictError);
    expect(await rows(claim.goalId)).toHaveLength(1);
  });

  it("reuses the exact stored artifact from an earlier batch of the same goal", async () => {
    const { claim, draft } = await fixture("earlier-batch");
    const save = (current: typeof claim, evidence: typeof draft, expectedVersion: bigint) =>
      system.$transaction((tx) =>
        persistPrivateGoalResultIn(tx, current, expectedVersion, evidence),
      );
    const saved = await save(claim, draft, 0n);
    await system.goalBatch.update({
      where: { goalId_batchId: { goalId: claim.goalId, batchId: claim.batchId } },
      data: { state: "closed" },
    });
    const later = await fixture("later-batch");
    const runId = await addRun("later-same-goal");
    await addBatch(claim.goalId, "b2", { runId });
    const attempt = await system.attempt.create({
      data: { runId, fence: 4, status: "running" },
    });
    const current = { ...claim, batchId: "b2", runId, attemptId: attempt.id };
    expect(await save(current, draft, 1n)).toEqual(saved);
    await expect(
      save(current, { ...draft, artifactId: later.draft.artifactId }, 1n),
    ).rejects.toBeInstanceOf(IsolationError);
    expect(await rows(claim.goalId)).toHaveLength(1);
  });

  it("rejects a goal that expires while waiting for the artifact lock", async () => {
    const { claim, draft } = await fixture("expires-in-wait");
    const held = deferred<number>();
    const untilRelease = deferred();
    const blocker = owner.prisma.$transaction(
      async (tx) => {
        const [lock] = await tx.$queryRaw<{ pid: number }[]>`
        SELECT pg_backend_pid() AS pid FROM artifacts WHERE id = ${draft.artifactId} FOR UPDATE
      `;
        if (!lock) throw new Error("Missing artifact");
        held.resolve(lock.pid);
        await untilRelease.promise;
      },
      { timeout: 15_000 },
    );
    const pid = await held.promise;
    await owner.prisma.$executeRaw`
      UPDATE goals SET "endsAt" = (clock_timestamp() AT TIME ZONE 'UTC') + interval '3 seconds'
      WHERE id = ${claim.goalId}
    `;
    const saving = system
      .$transaction((tx) => persistPrivateGoalResultIn(tx, claim, 0n, draft), { timeout: 15_000 })
      .then(
        (result) => result,
        (error: unknown) => error,
      );
    try {
      await expect
        .poll(async () => {
          const [waiting] = await owner.prisma.$queryRaw<{ blocked: boolean }[]>`
          SELECT EXISTS(
            SELECT 1 FROM pg_stat_activity WHERE ${pid}::int = ANY(pg_blocking_pids(pid))
          ) AS blocked
        `;
          return waiting?.blocked;
        })
        .toBe(true);
      await expect
        .poll(
          async () => {
            const [clock] = await owner.prisma.$queryRaw<{ expired: boolean }[]>`
          SELECT "endsAt" <= (clock_timestamp() AT TIME ZONE 'UTC') AS expired
          FROM goals WHERE id = ${claim.goalId}
        `;
            return clock?.expired;
          },
          { timeout: 6_000 },
        )
        .toBe(true);
    } finally {
      untilRelease.resolve();
      await blocker;
    }
    expect(await saving).toBeInstanceOf(IsolationError);
    expect(await rows(claim.goalId)).toEqual([]);
  });

  it("rolls back the reference and version if the caller fails before commit", async () => {
    const { claim, draft } = await fixture("rollback");
    const publishedBefore = await publication(claim.goalId);
    const failure = new Error("rollback");
    await expect(
      system.$transaction(async (tx) => {
        await persistPrivateGoalResultIn(tx, claim, 0n, draft);
        expect(await rows(claim.goalId)).toEqual([]);
        throw failure;
      }),
    ).rejects.toBe(failure);
    expect(await rows(claim.goalId)).toEqual([]);
    expect(
      await asSystem(owner.prisma).goal.findUniqueOrThrow({ where: { id: claim.goalId } }),
    ).toMatchObject({ checkpointVersion: 0n });
    expect(await publication(claim.goalId)).toEqual(publishedBefore);
  });
});
