import { randomUUID } from "node:crypto";
import { asSystem, createDb } from "@rakazo/db";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { createGoalBackups } from "../../goals/backup.js";
import type { ExecutorDeps } from "../executor/executor-deps.js";
import { GraphileJobPublisher } from "../wakeups/wakeup.js";
import { renewRunLease } from "./run-lifecycle.js";

const url = process.env.DATABASE_URL;
const describePostgres = process.env.VERIFY_DATABASE === "1" && url ? describe : describe.skip;

describePostgres("goal renewal clock (PostgreSQL)", () => {
  const writer = createDb(url!);
  const reader = createDb(url!);
  const system = asSystem(writer.prisma);
  const read = asSystem(reader.prisma);
  const jobs = new GraphileJobPublisher(writer.pool);
  const organizationId = randomUUID();
  const spaceId = randomUUID();
  const userId = randomUUID();
  const membershipId = randomUUID();
  let botId: string;
  let threadId: string;
  const backupKeys = new Set<string>();

  beforeAll(async () => {
    const createdAt = new Date();
    await system.organization.create({
      data: { id: organizationId, slug: organizationId, name: "Renewal clock", createdAt },
    });
    await system.space.create({ data: { id: spaceId, organizationId, name: "Renewal clock" } });
    await system.user.create({
      data: { id: userId, name: "Owner", email: `${userId}@example.test`, emailVerified: false },
    });
    const member = { organizationId, userId, role: "owner", createdAt };
    await system.member.create({ data: { id: randomUUID(), ...member } });
    await system.spaceMember.create({ data: { id: membershipId, spaceId, ...member } });
    ({ id: botId } = await system.bot.create({
      data: { spaceId, userId, name: "Planner", color: "blue" },
    }));
    ({ id: threadId } = await system.thread.create({
      data: { spaceId, userId, memberBotId: botId, memberUserId: userId },
    }));
  });

  afterEach(async () => {
    for (const key of backupKeys) await jobs.cancel(key);
    backupKeys.clear();
  });

  afterAll(async () => {
    try {
      await system.goal.deleteMany({ where: { spaceId } });
      await system.organization.deleteMany({ where: { id: organizationId } });
      await system.user.deleteMany({ where: { id: userId } });
    } finally {
      await jobs.close();
      await Promise.all(
        [writer, reader].map(async (db) => {
          await db.prisma.$disconnect();
          await db.pool.end();
        }),
      );
    }
  });

  async function fixture() {
    const goalId = randomUUID();
    const batchId = randomUUID();
    const generation = 2n;
    await system.goal.create({
      data: {
        id: goalId,
        spaceId,
        ownerId: userId,
        membershipId,
        botId,
        threadId,
        creationKey: goalId,
        creationHash: "fixture",
        instructionRef: "instruction",
        policyRef: "policy",
        generation,
        phase: "running",
      },
    });
    const owner = { userId, spaceId, botId, threadId };
    const task = await system.task.create({
      data: { ...owner, prompt: "fixture", status: "queued" },
    });
    const now = new Date(await epochMs());
    const run = await system.run.create({
      data: {
        ...owner,
        taskId: task.id,
        trigger: "goal",
        status: "running",
        leaseFence: 4,
        leaseOwner: "old",
        leaseExpiresAt: new Date(now.getTime() + 300_000),
      },
    });
    await system.goalBatch.create({
      data: { goalId, batchId, runId: run.id, generation, state: "open" },
    });
    const key = await system.$transaction((tx) =>
      createGoalBackups(jobs, () => now).coverIn(tx, "attempt", run.id, "2", 300, 30),
    );
    backupKeys.add(key);
    return { runId: run.id, key };
  }

  async function epochMs() {
    const result = await reader.pool.query<{ ms: number }>(
      "SELECT (EXTRACT(EPOCH FROM clock_timestamp()) * 1000)::float8 AS ms",
    );
    return result.rows[0]!.ms;
  }

  async function stored(runId: string, key: string) {
    const run = await read.run.findUniqueOrThrow({
      where: { id: runId },
      select: { leaseOwner: true, leaseFence: true, leaseExpiresAt: true },
    });
    const job = await reader.pool.query<{ key: string; run_at_ms: number }>(
      "SELECT key, (EXTRACT(EPOCH FROM run_at) * 1000)::float8 AS run_at_ms FROM graphile_worker._private_jobs WHERE key = $1",
      [key],
    );
    return { run, backups: job.rows };
  }

  it.each(["UTC", "Asia/Shanghai"])("renews and rejects a stale fence in %s", async (zone) => {
    const { runId, key } = await fixture();
    const renewUrl = new URL(url!);
    renewUrl.searchParams.set("options", `-c timezone=${zone}`);
    // A single physical connection lets us confirm the session used for both renewals.
    const writer = createDb(renewUrl.toString(), { poolMax: 1 });
    const prisma = asSystem(writer.prisma);
    const deps = { prisma, jobs } as unknown as ExecutorDeps;
    const session = () => prisma.$queryRaw<[{ zone: string; pid: number }]>`
      SELECT current_setting('TimeZone') AS zone, pg_backend_pid() AS pid
    `;
    try {
      const [beforeSession] = await session();
      expect(beforeSession.zone).toBe(zone);
      const before = await epochMs();
      expect(await renewRunLease(deps, runId, "old", 4)).toBe(true);
      const after = await epochMs();
      const renewed = await stored(runId, key);
      expect(renewed.run).toMatchObject({ leaseOwner: "old", leaseFence: 4 });
      expect(renewed.backups).toHaveLength(1);
      const backup = renewed.backups[0]!;
      expect(backup.key).toBe(key);
      const leaseMs = renewed.run.leaseExpiresAt!.getTime();
      expect.soft(leaseMs).toBeGreaterThanOrEqual(Math.floor(before) + 300_000);
      expect.soft(leaseMs).toBeLessThanOrEqual(Math.ceil(after) + 300_000);
      expect.soft(backup.run_at_ms).toBeGreaterThanOrEqual(Math.floor(before) + 330_000);
      expect.soft(backup.run_at_ms).toBeLessThanOrEqual(Math.ceil(after) + 330_000);
      expect(backup.run_at_ms - leaseMs).toBe(30_000);

      expect(await renewRunLease(deps, runId, "old", 3)).toBe(false);
      expect(await stored(runId, key)).toEqual(renewed);
      expect(await session()).toEqual([beforeSession]);
    } finally {
      await writer.prisma.$disconnect();
      await writer.pool.end();
    }
  });
});
