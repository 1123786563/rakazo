import { randomUUID } from "node:crypto";
import { ClientError } from "@rakazo/core";
import { deferred } from "@rakazo/core/test-async";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Prisma, PrismaClient } from "../database/client.js";
import { createDb } from "../database/client.js";
import { asSystem } from "../database/row-security.js";
import type { CheckpointBatch, StepReceipt } from "./checkpoint.js";
import {
  CheckpointConflictError,
  CheckpointLeaseLostError,
  checkpointIn,
  InvalidCheckpointError,
  InvalidReceiptError,
  StaleCheckpointError,
} from "./checkpoint.js";

// Needs DATABASE_URL as the runtime login and DATABASE_MIGRATION_URL as the table owner,
// as `pnpm test:integration` provides after `pnpm db:migrate`.
const runtimeUrl = process.env.DATABASE_URL;
const migrationUrl = process.env.DATABASE_MIGRATION_URL;
const describePostgres =
  process.env.VERIFY_DATABASE && runtimeUrl && migrationUrl && runtimeUrl !== migrationUrl
    ? describe
    : describe.skip;

type StoredCheckpoint = {
  goalId: string;
  version: bigint;
  generation: bigint;
  batchId: string;
  stepKey: string;
  schemaVersion: number;
  progress: unknown;
  createdAt: Date;
};

type RunOverrides = {
  status?: string;
  leaseOwner?: string | null;
  leaseFence?: number;
  leaseExpiresAt?: Date | null;
};

describePostgres("checkpointIn receipts (PostgreSQL)", () => {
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
        trigger: "user",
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

  const batchOf = (goalId: string, batchId: string, holder = "w1"): CheckpointBatch => ({
    goalId,
    batchId,
    holder,
  });
  const receiptOf = (stepKey: string, artifactRef: string, digest: string): StepReceipt => ({
    stepKey,
    artifactRef,
    digest,
  });
  const firstStep = receiptOf("p1@2", "f1", "h1");
  const secondStep = receiptOf("p2@2", "f2", "h2");

  const checkpoint = (
    batch: CheckpointBatch,
    leaseFence: number,
    expectedVersion: bigint,
    receipt: StepReceipt,
  ) => system.$transaction((tx) => checkpointIn(tx, batch, leaseFence, expectedVersion, receipt));

  // Every receipt row of a goal, read from the table owner's connection on a second pool.
  const stored = (goalId: string) =>
    owner.prisma.$queryRawUnsafe<StoredCheckpoint[]>(
      `SELECT "goalId", "version", "generation", "batchId", "stepKey", "schemaVersion",
              "progress", "createdAt"
       FROM "goal_checkpoints" WHERE "goalId" = $1 ORDER BY "version" ASC`,
      goalId,
    );
  const receiptsOf = async (goalId: string) => {
    const rows = await stored(goalId);
    return rows.map(({ createdAt, ...entry }) => {
      expect(createdAt).toBeInstanceOf(Date);
      return entry;
    });
  };
  const committedVersion = async (goalId: string) => {
    const [goal] = await owner.prisma.$queryRawUnsafe<Array<{ checkpointVersion: bigint }>>(
      `SELECT "checkpointVersion" FROM "goals" WHERE "id" = $1`,
      goalId,
    );
    if (!goal) throw new Error(`goal ${goalId} is missing`);
    return goal.checkpointVersion;
  };
  const receiptRow = (
    goalId: string,
    version: bigint,
    fields: {
      batchId: string;
      stepKey: string;
      artifactRef: string;
      digest: string;
      generation?: bigint;
    },
  ) => ({
    goalId,
    version,
    generation: fields.generation ?? 1n,
    batchId: fields.batchId,
    stepKey: fields.stepKey,
    schemaVersion: 1,
    progress: { artifactRef: fields.artifactRef, digest: fields.digest },
  });

  const caught = async (call: Promise<unknown>): Promise<unknown> => {
    try {
      await call;
    } catch (error) {
      return error;
    }
    throw new Error("expected the call to be refused");
  };
  const expectRefusal = async (
    call: Promise<unknown>,
    type: new (...args: never[]) => Error,
    kind: string,
    code: string,
    label = "",
  ) => {
    try {
      const error = await caught(call);
      expect(error).toBeInstanceOf(type);
      expect(error).toHaveProperty("kind", kind);
      expect(error).toHaveProperty("code", code);
      return error;
    } catch (failure) {
      throw new Error(`${label || type.name}: ${(failure as Error).message}`, { cause: failure });
    }
  };
  // A call started while another transaction is still open. Its outcome is caught at once, so a
  // refusal never waits for a handler while the test ends the other transaction.
  const settled = (call: Promise<bigint>) =>
    call.then(
      (value) => ({ status: "fulfilled" as const, value }),
      (reason: unknown) => ({ status: "rejected" as const, reason }),
    );
  const settledRefusal = (outcome: Awaited<ReturnType<typeof settled>>): unknown => {
    if (outcome.status === "rejected") return outcome.reason;
    throw new Error(`expected the call to be refused, got version ${outcome.value}`);
  };
  // Holds what `hold` locked in a transaction until another backend is seen waiting on it, then
  // commits. A write that does not wait for the row lets the wait time out, failing the test.
  const holdUntilWaitedFor = (
    started: { resolve: () => void },
    hold: (tx: Prisma.TransactionClient) => Promise<unknown>,
  ) =>
    system.$transaction(
      async (tx) => {
        await hold(tx);
        const [holder] = await tx.$queryRaw<[{ pid: number }]>`SELECT pg_backend_pid() AS pid`;
        started.resolve();
        await vi.waitFor(
          async () => {
            const [blocked] = await tx.$queryRaw<[{ waiting: boolean }]>`
              SELECT EXISTS (
                SELECT 1 FROM pg_stat_activity WHERE ${holder.pid} = ANY(pg_blocking_pids(pid))
              ) AS waiting`;
            expect(blocked.waiting).toBe(true);
          },
          { timeout: 5_000, interval: 50 },
        );
      },
      { timeout: 15_000 },
    );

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

  describe("appending receipts", () => {
    it("saves the first step as version 1 and reads back a reference, not content", async () => {
      const { goalId } = await liveGoal("first");
      expect(await checkpoint(batchOf(goalId, "b1"), 4, 0n, firstStep)).toBe(1n);

      const rows = await stored(goalId);
      expect(rows).toEqual([
        {
          goalId,
          version: 1n,
          generation: 1n,
          batchId: "b1",
          stepKey: "p1@2",
          schemaVersion: 1,
          progress: { artifactRef: "f1", digest: "h1" },
          createdAt: expect.any(Date),
        },
      ]);
      expect(Object.keys(rows[0]!.progress as Record<string, unknown>).sort()).toEqual([
        "artifactRef",
        "digest",
      ]);
      expect(await committedVersion(goalId)).toBe(1n);
    });

    it("reuses the saved version when the same step is delivered again", async () => {
      const { goalId } = await liveGoal("replay");
      expect(await checkpoint(batchOf(goalId, "b1"), 4, 0n, firstStep)).toBe(1n);
      const saved = [
        receiptRow(goalId, 1n, {
          batchId: "b1",
          stepKey: "p1@2",
          artifactRef: "f1",
          digest: "h1",
        }),
      ];

      // The same call again, the current version and a version the caller guessed wrong all
      // return the saved v1 and write nothing.
      for (const expected of [0n, 1n, 9n]) {
        expect(await checkpoint(batchOf(goalId, "b1"), 4, expected, firstStep)).toBe(1n);
      }
      expect(await receiptsOf(goalId)).toEqual(saved);
      expect(await committedVersion(goalId)).toBe(1n);

      // Once a later step exists, the first step still answers with its own version, not the
      // goal's current one.
      expect(await checkpoint(batchOf(goalId, "b1"), 4, 1n, secondStep)).toBe(2n);
      expect(await checkpoint(batchOf(goalId, "b1"), 4, 2n, firstStep)).toBe(1n);
      expect(await receiptsOf(goalId)).toEqual([
        ...saved,
        receiptRow(goalId, 2n, {
          batchId: "b1",
          stepKey: "p2@2",
          artifactRef: "f2",
          digest: "h2",
        }),
      ]);
      expect(await committedVersion(goalId)).toBe(2n);
    });

    it("builds the next step on the committed version", async () => {
      const { goalId } = await liveGoal("next");
      expect(await checkpoint(batchOf(goalId, "b1"), 4, 0n, firstStep)).toBe(1n);
      expect(await checkpoint(batchOf(goalId, "b1"), 4, 1n, secondStep)).toBe(2n);

      expect(await receiptsOf(goalId)).toEqual([
        receiptRow(goalId, 1n, {
          batchId: "b1",
          stepKey: "p1@2",
          artifactRef: "f1",
          digest: "h1",
        }),
        receiptRow(goalId, 2n, {
          batchId: "b1",
          stepKey: "p2@2",
          artifactRef: "f2",
          digest: "h2",
        }),
      ]);
      expect(await committedVersion(goalId)).toBe(2n);
    });

    it("keeps a finished step under its first batch when a new batch takes over", async () => {
      const { goalId } = await liveGoal("new-batch");
      expect(await checkpoint(batchOf(goalId, "b1"), 4, 0n, firstStep)).toBe(1n);
      await system.goalBatch.update({
        where: { goalId_batchId: { goalId, batchId: "b1" } },
        data: { state: "closed" },
      });
      const secondRun = await addRun("new-batch-second", { leaseOwner: "w2", leaseFence: 9 });
      await addBatch(goalId, "b2", { runId: secondRun });

      // The closed batch is no longer current, even for the step it recorded.
      await expectRefusal(
        checkpoint(batchOf(goalId, "b1"), 4, 1n, firstStep),
        StaleCheckpointError,
        "CONFLICT",
        "stale",
        "the closed first batch",
      );

      // The finished step is not redone under the new batch or its holder: it still reports v1
      // and stays under the batch that first recorded it.
      expect(await checkpoint(batchOf(goalId, "b2", "w2"), 9, 1n, firstStep)).toBe(1n);
      expect(await receiptsOf(goalId)).toEqual([
        receiptRow(goalId, 1n, {
          batchId: "b1",
          stepKey: "p1@2",
          artifactRef: "f1",
          digest: "h1",
        }),
      ]);

      // A new step under the new batch builds on the committed version and records that batch.
      expect(await checkpoint(batchOf(goalId, "b2", "w2"), 9, 1n, secondStep)).toBe(2n);
      expect(await receiptsOf(goalId)).toEqual([
        receiptRow(goalId, 1n, {
          batchId: "b1",
          stepKey: "p1@2",
          artifactRef: "f1",
          digest: "h1",
        }),
        receiptRow(goalId, 2n, {
          batchId: "b2",
          stepKey: "p2@2",
          artifactRef: "f2",
          digest: "h2",
        }),
      ]);
      expect(await committedVersion(goalId)).toBe(2n);
    });
  });

  describe("refusing changed, stale or foreign work", () => {
    it("refuses the same step key with other content and keeps the first receipt", async () => {
      const { goalId } = await liveGoal("conflict");
      expect(await checkpoint(batchOf(goalId, "b1"), 4, 0n, firstStep)).toBe(1n);
      const saved = [
        receiptRow(goalId, 1n, {
          batchId: "b1",
          stepKey: "p1@2",
          artifactRef: "f1",
          digest: "h1",
        }),
      ];

      await expectRefusal(
        checkpoint(batchOf(goalId, "b1"), 4, 1n, receiptOf("p1@2", "f1", "h2")),
        CheckpointConflictError,
        "CONFLICT",
        "idempotency_conflict",
        "a different digest",
      );
      await expectRefusal(
        checkpoint(batchOf(goalId, "b1"), 4, 1n, receiptOf("p1@2", "f2", "h1")),
        CheckpointConflictError,
        "CONFLICT",
        "idempotency_conflict",
        "a different artifact reference",
      );
      // The saved receipt is looked up before the input version is judged: a stale input with
      // other content still conflicts instead of reading as stale.
      await expectRefusal(
        checkpoint(batchOf(goalId, "b1"), 4, 0n, receiptOf("p1@2", "f1", "h3")),
        CheckpointConflictError,
        "CONFLICT",
        "idempotency_conflict",
        "another digest with an old version",
      );

      expect(await receiptsOf(goalId)).toEqual(saved);
      expect(await committedVersion(goalId)).toBe(1n);
    });

    it("refuses a step whose expected version is behind, ahead or skipping", async () => {
      const { goalId } = await liveGoal("versions");
      // On a fresh goal the only accepted input version is 0.
      await expectRefusal(
        checkpoint(batchOf(goalId, "b1"), 4, 1n, firstStep),
        StaleCheckpointError,
        "CONFLICT",
        "stale",
        "expected 1 on a fresh goal",
      );
      expect(await receiptsOf(goalId)).toEqual([]);
      expect(await committedVersion(goalId)).toBe(0n);

      expect(await checkpoint(batchOf(goalId, "b1"), 4, 0n, firstStep)).toBe(1n);
      const saved = [
        receiptRow(goalId, 1n, {
          batchId: "b1",
          stepKey: "p1@2",
          artifactRef: "f1",
          digest: "h1",
        }),
      ];
      for (const expected of [0n, 2n, 3n]) {
        await expectRefusal(
          checkpoint(batchOf(goalId, "b1"), 4, expected, secondStep),
          StaleCheckpointError,
          "CONFLICT",
          "stale",
          `expected ${expected} on a goal at version 1`,
        );
        expect(await receiptsOf(goalId)).toEqual(saved);
        expect(await committedVersion(goalId)).toBe(1n);
      }
    });

    it("refuses a batch that is not current to the goal", async () => {
      const goalId = await addGoal("not-current");
      await addBatch(goalId, "closed", {
        runId: await addRun("not-current-closed"),
        state: "closed",
      });
      await addBatch(goalId, "aborted", {
        runId: await addRun("not-current-aborted"),
        state: "aborted",
      });
      const otherGoalId = await addGoal("other-goal");
      await addBatch(otherGoalId, "shared", { runId: await addRun("other-goal") });

      for (const [label, batchId] of [
        ["closed batch", "closed"],
        ["aborted batch", "aborted"],
        ["missing batch", "missing"],
        ["a batch of another goal", "shared"],
      ] as const) {
        await expectRefusal(
          checkpoint(batchOf(goalId, batchId), 4, 0n, firstStep),
          StaleCheckpointError,
          "CONFLICT",
          "stale",
          label,
        );
        expect(await receiptsOf(goalId)).toEqual([]);
        expect(await committedVersion(goalId)).toBe(0n);
      }
      expect(await receiptsOf(otherGoalId)).toEqual([]);
      expect(await committedVersion(otherGoalId)).toBe(0n);
    });

    it("refuses an old goal generation before and after a first checkpoint", async () => {
      // A goal that moved to generation 2 leaves its batch at generation 1: nothing is accepted.
      const fresh = await liveGoal("old-generation", {
        goalGeneration: 2n,
        batchGeneration: 1n,
      });
      await expectRefusal(
        checkpoint(batchOf(fresh.goalId, "b1"), 4, 0n, firstStep),
        StaleCheckpointError,
        "CONFLICT",
        "stale",
        "old generation before the first checkpoint",
      );
      expect(await receiptsOf(fresh.goalId)).toEqual([]);
      expect(await committedVersion(fresh.goalId)).toBe(0n);

      // A first checkpoint recorded at generation 1 is kept, and the old batch cannot add
      // another once the goal moves to generation 2.
      const moved = await liveGoal("moved-generation");
      expect(await checkpoint(batchOf(moved.goalId, "b1"), 4, 0n, firstStep)).toBe(1n);
      await system.goal.update({ where: { id: moved.goalId }, data: { generation: 2n } });
      await expectRefusal(
        checkpoint(batchOf(moved.goalId, "b1"), 4, 1n, secondStep),
        StaleCheckpointError,
        "CONFLICT",
        "stale",
        "old generation after the first checkpoint",
      );
      // The batch was revoked with its generation, even for the step it recorded.
      await expectRefusal(
        checkpoint(batchOf(moved.goalId, "b1"), 4, 1n, firstStep),
        StaleCheckpointError,
        "CONFLICT",
        "stale",
        "old generation on a finished step",
      );
      expect(await receiptsOf(moved.goalId)).toEqual([
        receiptRow(moved.goalId, 1n, {
          batchId: "b1",
          stepKey: "p1@2",
          artifactRef: "f1",
          digest: "h1",
        }),
      ]);
      expect(await committedVersion(moved.goalId)).toBe(1n);

      // When the batch and the goal share generation 2, the receipt records that generation.
      const current = await liveGoal("current-generation", {
        goalGeneration: 2n,
        batchGeneration: 2n,
      });
      expect(await checkpoint(batchOf(current.goalId, "b1"), 4, 0n, firstStep)).toBe(1n);
      expect(await receiptsOf(current.goalId)).toEqual([
        receiptRow(current.goalId, 1n, {
          batchId: "b1",
          stepKey: "p1@2",
          artifactRef: "f1",
          digest: "h1",
          generation: 2n,
        }),
      ]);
      expect(await committedVersion(current.goalId)).toBe(1n);
    });
  });

  describe("requiring the live lease", () => {
    it("refuses a write made with the old fence after the run's lease fence moves", async () => {
      const { goalId, runId } = await liveGoal("fence");
      expect(await checkpoint(batchOf(goalId, "b1"), 4, 0n, firstStep)).toBe(1n);
      const saved = [
        receiptRow(goalId, 1n, {
          batchId: "b1",
          stepKey: "p1@2",
          artifactRef: "f1",
          digest: "h1",
        }),
      ];

      // Fault control: the run moves to fence 5, and the worker still holding fence 4 writes.
      await system.run.update({ where: { id: runId! }, data: { leaseFence: 5 } });
      await expectRefusal(
        checkpoint(batchOf(goalId, "b1"), 4, 1n, secondStep),
        CheckpointLeaseLostError,
        "CONFLICT",
        "lease_lost",
        "old fence after the lease moved",
      );
      // Even the already finished step is refused with the old credential.
      await expectRefusal(
        checkpoint(batchOf(goalId, "b1"), 4, 1n, firstStep),
        CheckpointLeaseLostError,
        "CONFLICT",
        "lease_lost",
        "old fence on a finished step",
      );
      expect(await receiptsOf(goalId)).toEqual(saved);
      expect(await committedVersion(goalId)).toBe(1n);

      // The holder of the new fence may append the next step.
      expect(await checkpoint(batchOf(goalId, "b1"), 5, 1n, secondStep)).toBe(2n);
      expect(await receiptsOf(goalId)).toEqual([
        ...saved,
        receiptRow(goalId, 2n, {
          batchId: "b1",
          stepKey: "p2@2",
          artifactRef: "f2",
          digest: "h2",
        }),
      ]);
    });

    it("refuses a write from another holder or with a fence the run never issued", async () => {
      const { goalId } = await liveGoal("holder");
      await expectRefusal(
        checkpoint(batchOf(goalId, "b1", "w2"), 4, 0n, firstStep),
        CheckpointLeaseLostError,
        "CONFLICT",
        "lease_lost",
        "another holder with the live fence",
      );
      await expectRefusal(
        checkpoint(batchOf(goalId, "b1"), 5, 0n, firstStep),
        CheckpointLeaseLostError,
        "CONFLICT",
        "lease_lost",
        "a fence above the run's fence",
      );
      expect(await receiptsOf(goalId)).toEqual([]);
      expect(await committedVersion(goalId)).toBe(0n);
    });

    it("refuses a write once the lease has expired or has no expiry", async () => {
      const { goalId, runId } = await liveGoal("expired", {
        run: { leaseExpiresAt: new Date(Date.now() - 60_000) },
      });
      await expectRefusal(
        checkpoint(batchOf(goalId, "b1"), 4, 0n, firstStep),
        CheckpointLeaseLostError,
        "CONFLICT",
        "lease_lost",
        "expired lease",
      );
      expect(await receiptsOf(goalId)).toEqual([]);
      expect(await committedVersion(goalId)).toBe(0n);

      await system.run.update({ where: { id: runId! }, data: { leaseExpiresAt: null } });
      await expectRefusal(
        checkpoint(batchOf(goalId, "b1"), 4, 0n, firstStep),
        CheckpointLeaseLostError,
        "CONFLICT",
        "lease_lost",
        "absent lease expiry",
      );
      expect(await receiptsOf(goalId)).toEqual([]);
      expect(await committedVersion(goalId)).toBe(0n);
    });

    it("reads the lease expiry in UTC whatever the session's time zone is", async () => {
      // The lease expiry is stored as UTC wall time without a zone. A session eight hours ahead
      // must still see the same live lease as live and the same expired lease as expired.
      const live = await liveGoal("zone-live");
      const expired = await liveGoal("zone-expired", {
        run: { leaseExpiresAt: new Date(Date.now() - 60_000) },
      });
      const inShanghai = <T>(call: (tx: Prisma.TransactionClient) => Promise<T>) =>
        system.$transaction(async (tx) => {
          await tx.$executeRawUnsafe("SET LOCAL TIME ZONE 'Asia/Shanghai'");
          return call(tx);
        });
      expect(
        await inShanghai((tx) => checkpointIn(tx, batchOf(live.goalId, "b1"), 4, 0n, firstStep)),
      ).toBe(1n);
      await expectRefusal(
        inShanghai((tx) => checkpointIn(tx, batchOf(expired.goalId, "b1"), 4, 0n, firstStep)),
        CheckpointLeaseLostError,
        "CONFLICT",
        "lease_lost",
        "expired lease in another session zone",
      );
      expect(await receiptsOf(expired.goalId)).toEqual([]);
      expect(await committedVersion(expired.goalId)).toBe(0n);
    });

    it("refuses a batch without a running run behind its lease", async () => {
      const withoutRun = await liveGoal("no-run", { run: null });
      const queued = await liveGoal("queued", { run: { status: "queued" } });
      const cancelled = await liveGoal("cancelled", { run: { status: "cancelled" } });

      for (const [label, goalId] of [
        ["batch without a run", withoutRun.goalId],
        ["queued run", queued.goalId],
        ["cancelled run", cancelled.goalId],
      ] as const) {
        await expectRefusal(
          checkpoint(batchOf(goalId, "b1"), 4, 0n, firstStep),
          CheckpointLeaseLostError,
          "CONFLICT",
          "lease_lost",
          label,
        );
        expect(await receiptsOf(goalId)).toEqual([]);
        expect(await committedVersion(goalId)).toBe(0n);
      }
    });
  });

  describe("validating the receipt and arguments", () => {
    it("refuses a description or other malformed receipt as a credential", async () => {
      const { goalId } = await liveGoal("receipts");
      const malformed: Array<[string, unknown]> = [
        [
          "a description instead of a receipt",
          { stepKey: "p1@2", note: "the model finished the step" },
        ],
        [
          "prose in the digest",
          { stepKey: "p1@2", artifactRef: "f1", digest: "the model finished the step" },
        ],
        ["a missing digest", { stepKey: "p1@2", artifactRef: "f1" }],
        ["an extra key", { stepKey: "p1@2", artifactRef: "f1", digest: "h1", description: "done" }],
        ["a blank step key", { stepKey: "", artifactRef: "f1", digest: "h1" }],
        [
          "inline content as the reference",
          { stepKey: "p1@2", artifactRef: "x".repeat(10_000), digest: "h1" },
        ],
        ["a string instead of an object", "p1@2:f1:h1"],
        ["null instead of an object", null],
        ["an array instead of an object", ["p1@2", "f1", "h1"]],
        ["a non-string digest", { stepKey: "p1@2", artifactRef: "f1", digest: 7 }],
      ];

      for (const [label, receipt] of malformed) {
        await expectRefusal(
          checkpoint(batchOf(goalId, "b1"), 4, 0n, receipt as StepReceipt),
          InvalidReceiptError,
          "BAD_REQUEST",
          "invalid_receipt",
          label,
        );
      }
      expect(await receiptsOf(goalId)).toEqual([]);
      expect(await committedVersion(goalId)).toBe(0n);
    });

    it("refuses malformed arguments before reading any row", async () => {
      const { goalId } = await liveGoal("arguments");
      const malformed: Array<[string, () => Promise<bigint>]> = [
        ["a negative expected version", () => checkpoint(batchOf(goalId, "b1"), 4, -1n, firstStep)],
        [
          "zero as a JS number expected version",
          () => checkpoint(batchOf(goalId, "b1"), 4, 0 as unknown as bigint, firstStep),
        ],
        [
          "one as a JS number expected version",
          () => checkpoint(batchOf(goalId, "b1"), 4, 1 as unknown as bigint, firstStep),
        ],
        ["a fence of 0", () => checkpoint(batchOf(goalId, "b1"), 0, 0n, firstStep)],
        ["a negative fence", () => checkpoint(batchOf(goalId, "b1"), -1, 0n, firstStep)],
        ["a fractional fence", () => checkpoint(batchOf(goalId, "b1"), 1.5, 0n, firstStep)],
        ["a NaN fence", () => checkpoint(batchOf(goalId, "b1"), Number.NaN, 0n, firstStep)],
        [
          "an unsafe fence",
          () => checkpoint(batchOf(goalId, "b1"), Number.MAX_SAFE_INTEGER + 1, 0n, firstStep),
        ],
        [
          "a blank goal id",
          () => checkpoint({ goalId: "", batchId: "b1", holder: "w1" }, 4, 0n, firstStep),
        ],
        [
          "a blank batch id",
          () => checkpoint({ goalId, batchId: "", holder: "w1" }, 4, 0n, firstStep),
        ],
        [
          "a blank holder",
          () => checkpoint({ goalId, batchId: "b1", holder: "" }, 4, 0n, firstStep),
        ],
        [
          "whitespace in the batch id",
          () => checkpoint({ goalId, batchId: "b 1", holder: "w1" }, 4, 0n, firstStep),
        ],
        [
          "whitespace in the holder",
          () => checkpoint({ goalId, batchId: "b1", holder: "w 1" }, 4, 0n, firstStep),
        ],
        [
          "a goal id longer than 256",
          () =>
            checkpoint({ goalId: "g".repeat(257), batchId: "b1", holder: "w1" }, 4, 0n, firstStep),
        ],
        [
          "a batch id longer than 256",
          () => checkpoint({ goalId, batchId: "b".repeat(257), holder: "w1" }, 4, 0n, firstStep),
        ],
        [
          "a holder longer than 256",
          () => checkpoint({ goalId, batchId: "b1", holder: "h".repeat(257) }, 4, 0n, firstStep),
        ],
        [
          "a blank batch id on an unknown goal",
          () =>
            checkpoint(
              { goalId: `unknown-${suffix}`, batchId: "", holder: "w1" },
              4,
              0n,
              firstStep,
            ),
        ],
      ];

      for (const [label, call] of malformed) {
        await expectRefusal(
          call(),
          InvalidCheckpointError,
          "BAD_REQUEST",
          "invalid_checkpoint",
          label,
        );
      }
      expect(await receiptsOf(goalId)).toEqual([]);
      expect(await committedVersion(goalId)).toBe(0n);
    });

    it("accepts tokens at their length limits and refuses one character more", async () => {
      const longHolder = "h".repeat(256);
      const goalId = "g".repeat(256);
      const batchId = "b".repeat(256);
      await system.goal.create({
        data: {
          id: goalId,
          spaceId: space,
          ownerId: userId,
          membershipId,
          botId,
          threadId,
          creationKey: "k-long-token",
          creationHash: "hash-long-token",
          instructionRef: "instruction-long-token",
          policyRef: "policy-long-token",
        },
      });
      const runId = await addRun("long-token", { leaseOwner: longHolder });
      await addBatch(goalId, batchId, { runId });

      expect(
        await checkpoint(
          batchOf(goalId, batchId, longHolder),
          4,
          0n,
          receiptOf("s".repeat(256), "r".repeat(512), "d".repeat(128)),
        ),
      ).toBe(1n);
      const saved = [
        receiptRow(goalId, 1n, {
          batchId,
          stepKey: "s".repeat(256),
          artifactRef: "r".repeat(512),
          digest: "d".repeat(128),
        }),
      ];
      expect(await receiptsOf(goalId)).toEqual(saved);

      const overlong: Array<[string, StepReceipt]> = [
        ["a step key of 257", receiptOf("s".repeat(257), "r".repeat(512), "d".repeat(128))],
        [
          "an artifact reference of 513",
          receiptOf("s".repeat(256), "r".repeat(513), "d".repeat(128)),
        ],
        ["a digest of 129", receiptOf("s".repeat(256), "r".repeat(512), "d".repeat(129))],
        ["a space in the step key", receiptOf("s s", "r", "d")],
        ["a newline in the digest", receiptOf("s", "r", "d\n")],
        ["a tab in the artifact reference", receiptOf("s", "r\tr", "d")],
        ["a blank artifact reference", receiptOf("s", "", "d")],
        ["a blank digest", receiptOf("s", "r", "")],
      ];
      for (const [label, over] of overlong) {
        await expectRefusal(
          checkpoint(batchOf(goalId, batchId, longHolder), 4, 1n, over),
          InvalidReceiptError,
          "BAD_REQUEST",
          "invalid_receipt",
          label,
        );
      }
      expect(await receiptsOf(goalId)).toEqual(saved);
      expect(await committedVersion(goalId)).toBe(1n);
    });
  });

  describe("transaction outcomes", () => {
    it("leaves no receipt or version behind when the transaction rolls back", async () => {
      const { goalId } = await liveGoal("rollback");
      const error = await caught(
        system.$transaction(async (tx) => {
          expect(await checkpointIn(tx, batchOf(goalId, "b1"), 4, 0n, firstStep)).toBe(1n);
          throw new Error("roll back the checkpoint");
        }),
      );
      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).toBe("roll back the checkpoint");
      expect(await receiptsOf(goalId)).toEqual([]);
      expect(await committedVersion(goalId)).toBe(0n);

      expect(await checkpoint(batchOf(goalId, "b1"), 4, 0n, firstStep)).toBe(1n);
      expect(await receiptsOf(goalId)).toEqual([
        receiptRow(goalId, 1n, {
          batchId: "b1",
          stepKey: "p1@2",
          artifactRef: "f1",
          digest: "h1",
        }),
      ]);
      expect(await committedVersion(goalId)).toBe(1n);
    });

    it("hides the receipt from another connection until the transaction commits", async () => {
      const { goalId } = await liveGoal("visibility");
      const checkpointed = deferred();
      const commit = deferred();
      const pending = system.$transaction(
        async (tx) => {
          expect(await checkpointIn(tx, batchOf(goalId, "b1"), 4, 0n, firstStep)).toBe(1n);
          checkpointed.resolve();
          await commit.promise;
        },
        { maxWait: 15_000, timeout: 15_000 },
      );

      await checkpointed.promise;
      // While the writer's transaction is open, the table owner's second pool sees neither the
      // receipt nor the advanced version.
      expect(await receiptsOf(goalId)).toEqual([]);
      expect(await committedVersion(goalId)).toBe(0n);

      commit.resolve();
      await expect(pending).resolves.toBeUndefined();
      expect(await receiptsOf(goalId)).toEqual([
        receiptRow(goalId, 1n, {
          batchId: "b1",
          stepKey: "p1@2",
          artifactRef: "f1",
          digest: "h1",
        }),
      ]);
      expect(await committedVersion(goalId)).toBe(1n);
    });

    it("lets exactly one transaction append each version and refuses the rival as stale", async () => {
      const { goalId } = await liveGoal("race");
      const appended = deferred();
      const commitFirst = deferred();
      const first = system.$transaction(
        async (tx) => {
          const version = await checkpointIn(tx, batchOf(goalId, "b1"), 4, 0n, firstStep);
          appended.resolve();
          await commitFirst.promise;
          return version;
        },
        { maxWait: 15_000, timeout: 15_000 },
      );
      await appended.promise;

      const rivalStarted = deferred();
      const rival = system.$transaction(
        async (tx) => {
          rivalStarted.resolve();
          return checkpointIn(tx, batchOf(goalId, "b1"), 4, 0n, secondStep);
        },
        { maxWait: 15_000, timeout: 15_000 },
      );
      await rivalStarted.promise;
      commitFirst.resolve();

      const [winner, loser] = await Promise.allSettled([first, rival]);
      expect(winner).toEqual({ status: "fulfilled", value: 1n });
      expect(loser.status).toBe("rejected");
      if (loser.status !== "rejected") throw new Error("expected the rival to be refused");
      expect(loser.reason).toBeInstanceOf(StaleCheckpointError);
      expect(loser.reason).toHaveProperty("kind", "CONFLICT");
      expect(loser.reason).toHaveProperty("code", "stale");

      expect(await receiptsOf(goalId)).toEqual([
        receiptRow(goalId, 1n, {
          batchId: "b1",
          stepKey: "p1@2",
          artifactRef: "f1",
          digest: "h1",
        }),
      ]);
      expect(await committedVersion(goalId)).toBe(1n);
    });

    it("refuses a checkpoint that waited for the goal to move to a new generation", async () => {
      // Another writer raises the generation and holds the goal row. The checkpoint waits for it,
      // then reads the new generation and refuses: the batch it names was revoked.
      const { goalId } = await liveGoal("generation-in-flight");
      const raised = deferred();
      const raise = holdUntilWaitedFor(raised, (tx) =>
        tx.goal.update({ where: { id: goalId }, data: { generation: { increment: 1n } } }),
      );
      await raised.promise;
      const lateWrite = settled(checkpoint(batchOf(goalId, "b1"), 4, 0n, firstStep));
      await raise;

      const reason = settledRefusal(await lateWrite);
      expect(reason).toBeInstanceOf(StaleCheckpointError);
      expect(reason).toHaveProperty("kind", "CONFLICT");
      expect(reason).toHaveProperty("code", "stale");
      expect(await receiptsOf(goalId)).toEqual([]);
      expect(await committedVersion(goalId)).toBe(0n);
    });

    it("refuses a checkpoint that waited for its batch to close", async () => {
      const { goalId } = await liveGoal("closing-in-flight");
      const closed = deferred();
      const close = holdUntilWaitedFor(closed, (tx) =>
        tx.goalBatch.update({
          where: { goalId_batchId: { goalId, batchId: "b1" } },
          data: { state: "closed" },
        }),
      );
      await closed.promise;
      const lateWrite = settled(checkpoint(batchOf(goalId, "b1"), 4, 0n, firstStep));
      await close;

      const reason = settledRefusal(await lateWrite);
      expect(reason).toBeInstanceOf(StaleCheckpointError);
      expect(reason).toHaveProperty("kind", "CONFLICT");
      expect(reason).toHaveProperty("code", "stale");
      expect(await receiptsOf(goalId)).toEqual([]);
      expect(await committedVersion(goalId)).toBe(0n);
    });

    it("refuses the old credential once a lease takeover in flight commits", async () => {
      const { goalId, runId } = await liveGoal("takeover-in-flight");
      const taken = deferred();
      const takeover = holdUntilWaitedFor(taken, (tx) =>
        tx.run.update({ where: { id: runId! }, data: { leaseOwner: "w2", leaseFence: 5 } }),
      );
      await taken.promise;
      const lateWrite = settled(checkpoint(batchOf(goalId, "b1"), 4, 0n, firstStep));
      await takeover;

      const reason = settledRefusal(await lateWrite);
      expect(reason).toBeInstanceOf(CheckpointLeaseLostError);
      expect(reason).toHaveProperty("kind", "CONFLICT");
      expect(reason).toHaveProperty("code", "lease_lost");
      expect(await receiptsOf(goalId)).toEqual([]);
      expect(await committedVersion(goalId)).toBe(0n);

      // The credential of the new holder still writes.
      expect(await checkpoint(batchOf(goalId, "b1", "w2"), 5, 0n, firstStep)).toBe(1n);
    });

    it("refuses an unknown goal as not found", async () => {
      const error = await caught(
        checkpoint({ goalId: `missing-${suffix}`, batchId: "b1", holder: "w1" }, 4, 0n, firstStep),
      );
      expect(error).toBeInstanceOf(ClientError);
      expect(error).toHaveProperty("kind", "NOT_FOUND");
      expect(error).toHaveProperty("code", "not_found");
    });
  });
});
