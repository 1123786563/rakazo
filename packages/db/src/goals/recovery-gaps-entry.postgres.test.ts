import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { goalJobKey } from "@rakazo/adapter-kit";
import type { RecoveryGapReport } from "@rakazo/db/goal-recovery-gaps";
import * as entry from "@rakazo/db/goal-recovery-gaps";
import { wrapJobPayload } from "@rakazo/logging";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb } from "../database/client.js";
import { asSystem, runAsSystem, runAsTenant } from "../database/row-security.js";
import { createRecoveryGapReader } from "./recovery-gaps.js";

createRequire(import.meta.url).resolve("@rakazo/db/goal-recovery-gaps");

const url = process.env.DATABASE_URL;
const describePostgres = process.env.VERIFY_DATABASE === "1" && url ? describe : describe.skip;
const at = new Date("2026-01-15T10:00:00Z");
const later = new Date(at.getTime() + 60_000);

describePostgres("@rakazo/db/goal-recovery-gaps (PostgreSQL)", () => {
  const reason = "inspect recovery gap entry fixtures";
  const tenant = { spaceId: randomUUID(), userId: randomUUID() };
  const organizationId = randomUUID();
  let writer: ReturnType<typeof createDb>;
  let reader: ReturnType<typeof createDb>;
  let system: ReturnType<typeof createDb>["prisma"];
  let scan: ReturnType<typeof createRecoveryGapReader>;
  let expected: RecoveryGapReport;
  let protectedKey: string | undefined;

  beforeAll(async () => {
    writer = createDb(url!);
    reader = createDb(url!);
    system = asSystem(writer.prisma, reason);
    scan = entry.createRecoveryGapReader(reader.prisma);
    const { spaceId, userId } = tenant;
    await system.$transaction(async (tx) => {
      await tx.organization.create({
        data: { id: organizationId, name: "Recovery", slug: organizationId, createdAt: at },
      });
      await tx.space.create({ data: { id: spaceId, organizationId, name: "Recovery" } });
      await tx.user.create({
        data: { id: userId, name: "Owner", email: `${userId}@example.test`, emailVerified: false },
      });
      await tx.member.create({
        data: { id: randomUUID(), organizationId, userId, role: "owner", createdAt: at },
      });
      const member = await tx.spaceMember.create({
        data: { id: randomUUID(), organizationId, spaceId, userId, role: "owner", createdAt: at },
      });
      const { id: botId } = await tx.bot.create({
        data: { spaceId, userId, name: "Planner", color: "blue" },
      });
      const { id: threadId } = await tx.thread.create({
        data: { spaceId, userId, memberBotId: botId, memberUserId: userId },
      });
      const route = { spaceId, userId, botId, threadId };
      const attempt = async (wakeAt: Date) => {
        const goal = randomUUID();
        await tx.goal.create({
          data: {
            id: goal,
            spaceId,
            botId,
            threadId,
            ownerId: userId,
            membershipId: member.id,
            creationKey: goal,
            creationHash: goal,
            instructionRef: goal,
            policyRef: goal,
            generation: 3n,
            phase: "ready",
          },
        });
        const { id: taskId } = await tx.task.create({
          data: { ...route, prompt: "Test", status: "queued" },
        });
        const { id: runId } = await tx.run.create({
          data: { ...route, taskId, status: "queued", trigger: "goal", createdAt: at, wakeAt },
        });
        await tx.goalBatch.create({
          data: { goalId: goal, batchId: goal, runId, generation: 3n, state: "open" },
        });
        return { goal, batchId: goal, runId };
      };

      expected = {
        count: 1,
        refs: [
          {
            ...(await attempt(at)),
            generation: "3",
            stage: "attempt",
            kind: "missing_backup",
            dueAt: at,
          },
        ],
      };
      await attempt(later);
      const { runId } = await attempt(at);
      const backup = goalJobKey({ stage: "attempt", workId: runId, generation: "3" });
      protectedKey = backup.key;
      await tx.$queryRaw`SELECT id FROM graphile_worker.add_job('goal.recover',
        ${JSON.stringify(wrapJobPayload(backup.payload))}::json,
        run_at => ${later.toISOString()}::timestamptz, job_key => ${backup.key})`;
    });
  });

  afterAll(async () => {
    try {
      if (protectedKey) {
        await system.$queryRaw`SELECT id FROM graphile_worker.remove_job(${protectedKey})`;
      }
      await system.goal.deleteMany({ where: { spaceId: tenant.spaceId } });
      await system.organization.deleteMany({ where: { id: organizationId } });
      await system.user.deleteMany({ where: { id: tenant.userId } });
    } finally {
      for (const db of [reader, writer]) {
        await db.prisma.$disconnect();
        await db.pool.end();
      }
    }
  });

  const snapshot = () =>
    runAsSystem(reason, async () => ({
      runs: await reader.prisma.run.findMany({
        where: { spaceId: tenant.spaceId },
        orderBy: { id: "asc" },
      }),
      batches: await reader.prisma.goalBatch.findMany({
        where: { goal: { spaceId: tenant.spaceId } },
        orderBy: { batchId: "asc" },
      }),
      backups: await reader.prisma.$queryRaw`
        SELECT to_jsonb(j) AS row FROM graphile_worker._private_jobs j ORDER BY id
      `,
    }));

  it("uses the original system reader and observes only the committed due gap", async () => {
    expect(Object.keys(entry)).toEqual(["createRecoveryGapReader"]);
    expect(entry.createRecoveryGapReader).toBe(createRecoveryGapReader);
    const before = await snapshot();
    expect(await runAsSystem(reason, () => scan(at, 2))).toEqual(expected);
    expect(await snapshot()).toEqual(before);
  });

  it("refuses absent and tenant contexts without writing runs, batches or backups", async () => {
    const before = await snapshot();
    await expect(scan(at, 2)).rejects.toThrow("requires system context");
    await expect(runAsTenant(tenant, () => scan(at, 2))).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: "findRecoveryGaps requires system context",
    });
    expect(await snapshot()).toEqual(before);
  });
});
