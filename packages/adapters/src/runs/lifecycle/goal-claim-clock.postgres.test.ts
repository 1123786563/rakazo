import { randomUUID } from "node:crypto";
import { goalJobKey } from "@rakazo/adapter-kit";
import type { Prisma } from "@rakazo/db";
import { asSystem, createDb, provisionMessagingIdentity, runAsSystem } from "@rakazo/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createGoalBackups } from "../../goals/backup.js";
import type { ExecutorDeps } from "../executor/executor-deps.js";
import { GraphileJobPublisher } from "../wakeups/wakeup.js";
import { GOAL_RUN_LEASE_SECONDS, GOAL_RUN_TAKEOVER_MARGIN_SECONDS } from "./goal-claim.js";
import { claimRun } from "./run-lifecycle.js";

const url = process.env.DATABASE_URL;
const describePostgres = process.env.VERIFY_DATABASE === "1" && url ? describe : describe.skip;
const minute = 60_000;
const leaseMs = GOAL_RUN_LEASE_SECONDS * 1000;
const marginMs = GOAL_RUN_TAKEOVER_MARGIN_SECONDS * 1000;

describePostgres("goal run claim clock (PostgreSQL)", () => {
  const address = `goal-claim-clock-${randomUUID()}@rakazo.test`;
  const reader = createDb(url!, { poolMax: 1 });
  const system = asSystem(reader.prisma);
  const jobs = new GraphileJobPublisher(reader.pool);
  const backupKeys = new Set<string>();
  let identity: { spaceId: string; userId: string; botId: string; threadId: string };
  let membershipId: string;

  beforeAll(async () => {
    const { spaceId, userId, botId } = await runAsSystem("goal claim clock fixture", () =>
      provisionMessagingIdentity(reader.prisma, { provider: "email", address }),
    );
    const thread = await system.thread.create({
      data: { spaceId, userId, memberBotId: botId, memberUserId: userId },
    });
    identity = { spaceId, userId, botId, threadId: thread.id };
    const member = await system.spaceMember.findUniqueOrThrow({
      where: { spaceId_userId: { spaceId, userId } },
    });
    membershipId = member.id;
  });

  afterAll(async () => {
    try {
      for (const key of backupKeys) await jobs.cancel(key);
      if (identity) {
        await system.goal.deleteMany({ where: { spaceId: identity.spaceId } });
        await system.messagingIdentity.deleteMany({ where: { address } });
        await system.organization.deleteMany({ where: { id: identity.spaceId } });
        await system.user.deleteMany({ where: { id: identity.userId } });
      }
    } finally {
      await jobs.close();
      await reader.prisma.$disconnect();
      await reader.pool.end();
    }
  });

  async function dbNow() {
    const { rows } = await reader.pool.query<{ epoch_ms: number }>(
      "SELECT floor(extract(epoch FROM clock_timestamp()) * 1000)::float8 AS epoch_ms",
    );
    return rows[0]!.epoch_ms;
  }

  async function scene({
    endsIn = 60 * minute,
    wakeIn,
    leaseIn,
    status = "queued",
  }: {
    endsIn?: number;
    wakeIn?: number;
    leaseIn?: number;
    status?: string;
  } = {}) {
    const now = await dbNow();
    const goalId = randomUUID();
    await system.goal.create({
      data: {
        id: goalId,
        spaceId: identity.spaceId,
        ownerId: identity.userId,
        membershipId,
        botId: identity.botId,
        threadId: identity.threadId,
        creationKey: goalId,
        creationHash: goalId,
        instructionRef: "instruction",
        policyRef: "policy",
        generation: 2n,
        phase: "ready",
        endsAt: new Date(now + endsIn),
      },
    });
    const task = await system.task.create({
      data: { ...identity, prompt: "goal work", status: "queued" },
    });
    const run = await system.run.create({
      data: {
        ...identity,
        taskId: task.id,
        trigger: "goal",
        status,
        wakeAt: wakeIn === undefined ? null : new Date(now + wakeIn),
        leaseExpiresAt: leaseIn === undefined ? null : new Date(now + leaseIn),
        leaseOwner: leaseIn === undefined ? null : "previous-worker",
        leaseFence: 0,
      },
    });
    const goalClaim = { batchId: run.id, generation: "2" };
    await system.goalBatch.create({
      data: { goalId, batchId: run.id, runId: run.id, generation: 2n, state: "open" },
    });
    const attempt = await system.attempt.create({
      data: { runId: run.id, fence: 0, status: "running" },
    });
    const key = goalJobKey({ stage: "attempt", workId: run.id, generation: "2" }).key;
    backupKeys.add(key);
    await system.$transaction((tx) =>
      createGoalBackups(jobs, () => new Date(now)).coverIn(
        tx,
        "attempt",
        run.id,
        "2",
        GOAL_RUN_LEASE_SECONDS * 2,
        GOAL_RUN_TAKEOVER_MARGIN_SECONDS,
      ),
    );
    return { goalId, run, goalClaim, key, attempt };
  }

  async function snapshot({ run, goalId, key }: Awaited<ReturnType<typeof scene>>) {
    const { rows: backups } = await reader.pool.query<{ run_at: Date }>(
      "SELECT * FROM graphile_worker._private_jobs WHERE key = $1 ORDER BY id",
      [key],
    );
    return {
      run: await system.run.findUniqueOrThrow({ where: { id: run.id } }),
      goal: await system.goal.findUniqueOrThrow({ where: { id: goalId } }),
      batch: await system.goalBatch.findUniqueOrThrow({ where: { runId: run.id } }),
      attempts: await system.attempt.findMany({ where: { runId: run.id }, orderBy: { id: "asc" } }),
      backups,
    };
  }

  describe.each(["UTC", "Asia/Shanghai"])("%s session", (zone) => {
    const sessionUrl = new URL(url!);
    sessionUrl.searchParams.set("options", `-c TimeZone=${zone}`);
    const writer = createDb(sessionUrl.href, { poolMax: 1 });
    const prisma = asSystem(writer.prisma);
    const deps = {
      prisma: {
        run: prisma.run,
        $transaction: (
          callback: (tx: Prisma.TransactionClient) => Promise<unknown>,
          options: { maxWait?: number; timeout?: number },
        ) =>
          prisma.$transaction(async (tx) => {
            const [session] = await tx.$queryRaw<[{ zone: string }]>`
              SELECT current_setting('TimeZone') AS zone
            `;
            expect(session.zone).toBe(zone);
            return callback(tx);
          }, options),
      },
      jobs,
    } as unknown as ExecutorDeps;

    afterAll(async () => {
      await writer.prisma.$disconnect();
      await writer.pool.end();
    });

    it.each([
      { status: "queued" },
      { status: "leased", leaseIn: -minute },
      { status: "running", leaseIn: -minute },
    ])("claims a due $status run and persists the database-clock lease", async (options) => {
      const fixture = await scene(options);
      const before = await dbNow();
      const lease = await claimRun(deps, fixture.run, "new-worker", fixture.goalClaim);
      const after = await dbNow();
      expect(lease?.fence).toBe(1);
      expect(lease?.backupKey).toBe(fixture.key);

      const stored = await snapshot(fixture);
      expect(stored.run).toMatchObject({
        status: "running",
        leaseOwner: "new-worker",
        leaseFence: 1,
      });
      const expiry = stored.run.leaseExpiresAt!.getTime();
      expect(expiry).toBeGreaterThanOrEqual(before + leaseMs);
      expect(expiry).toBeLessThanOrEqual(after + leaseMs);
      expect(stored.attempts).toEqual([
        { ...fixture.attempt, status: "interrupted", finishedAt: new Date(expiry - leaseMs) },
      ]);
      expect(stored.backups).toHaveLength(1);
      expect(stored.backups[0]!.run_at).toEqual(new Date(expiry + marginMs));
    });

    it.each([
      { name: "ended goal", options: { endsIn: -minute } },
      { name: "future wake", options: { wakeIn: minute } },
      { name: "live lease", options: { status: "running", leaseIn: minute } },
      { name: "old generation", claim: { generation: "1" } },
      { name: "wrong batch", claim: { batchId: "another-batch" } },
    ])("refuses $name without changing persisted state", async ({ options, claim }) => {
      const fixture = await scene(options);
      const before = await snapshot(fixture);
      expect(before.backups).toHaveLength(1);
      expect(
        await claimRun(deps, fixture.run, "new-worker", { ...fixture.goalClaim, ...claim }),
      ).toBeUndefined();
      expect(await snapshot(fixture)).toEqual(before);
    });
  });
});
