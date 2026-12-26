import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { ClientError } from "@rakazo/core";
import type { ReadScope } from "@rakazo/db/goal-read-position";
import * as entry from "@rakazo/db/goal-read-position";
import { markResultReadIn } from "@rakazo/db/goal-read-position";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PrismaClient } from "../database/client.js";
import { createDb } from "../database/client.js";
import { asSystem, runAsTenant } from "../database/row-security.js";
import { IsolationError } from "../database/scope.js";
import { markResultReadIn as sourceMark } from "./read-position.js";
import { publishGoalChangeIn as sourcePublish } from "./signal.js";

// Check the package export through Node even when Vitest reuses a transformed import.
createRequire(import.meta.url).resolve("@rakazo/db/goal-read-position");

const databaseUrl = process.env.DATABASE_URL;
const describePostgres = process.env.VERIFY_DATABASE && databaseUrl ? describe : describe.skip;

describePostgres("@rakazo/db/goal-read-position (PostgreSQL)", () => {
  const reason = "goal read position entry test";
  const organizationIds: string[] = [];
  const spaceIds: string[] = [];
  const userIds: string[] = [];
  let writer: ReturnType<typeof createDb>;
  let reader: ReturnType<typeof createDb>;
  let system: PrismaClient;
  let observer: PrismaClient;

  beforeAll(() => {
    writer = createDb(databaseUrl!);
    reader = createDb(databaseUrl!);
    system = asSystem(writer.prisma, reason);
    observer = asSystem(reader.prisma, reason);
  });

  afterAll(async () => {
    try {
      await system.goal.deleteMany({ where: { spaceId: { in: spaceIds } } });
      await system.organization.deleteMany({ where: { id: { in: organizationIds } } });
      await system.user.deleteMany({ where: { id: { in: userIds } } });
    } finally {
      for (const db of [reader, writer]) {
        await db.prisma.$disconnect();
        await db.pool.end();
      }
    }
  });

  const addTenant = async () => {
    const organizationId = randomUUID();
    const spaceId = randomUUID();
    const userId = randomUUID();
    organizationIds.push(organizationId);
    spaceIds.push(spaceId);
    userIds.push(userId);
    const createdAt = new Date();
    await system.organization.create({
      data: { id: organizationId, name: "Goals", slug: organizationId, createdAt },
    });
    await system.space.create({ data: { id: spaceId, organizationId, name: "Goals" } });
    await system.user.create({
      data: { id: userId, name: "Ada", email: `${userId}@example.test`, emailVerified: false },
    });
    await system.member.create({
      data: { id: randomUUID(), organizationId, userId, role: "owner", createdAt },
    });
    return system.spaceMember.create({
      data: { id: randomUUID(), organizationId, userId, spaceId, role: "owner", createdAt },
    });
  };

  const publishedGoal = async () => {
    const member = await addTenant();
    const { userId, spaceId } = member;
    const bot = await system.bot.create({
      data: { spaceId, userId, name: "Planner", color: "blue" },
    });
    const thread = await system.thread.create({
      data: { spaceId, userId, memberBotId: bot.id, memberUserId: userId },
    });
    const goalId = randomUUID();
    await system.goal.create({
      data: {
        id: goalId,
        spaceId,
        ownerId: userId,
        membershipId: member.id,
        botId: bot.id,
        threadId: thread.id,
        creationKey: `key-${goalId}`,
        creationHash: `hash-${goalId}`,
        instructionRef: `instruction-${goalId}`,
        policyRef: `policy-${goalId}`,
      },
    });
    for (let version = 1; version <= 2; version++) {
      await system.$executeRaw`UPDATE "goals" SET "resultVersion" = ${version} WHERE "id" = ${goalId}`;
    }
    return { member, scope: { userId, spaceId, goalId } };
  };

  // Catch refusals inside the transaction so a rollback cannot hide a stray write.
  const mark = (scope: ReadScope, version: string) =>
    runAsTenant({ userId: scope.userId, spaceId: scope.spaceId }, () =>
      writer.prisma.$transaction(
        (tx) => markResultReadIn(tx, scope, version).catch((error: unknown) => error),
        { timeout: 20_000 },
      ),
    );

  const stored = async (goalId: string) => {
    const { readVersion } = await observer.goal.findUniqueOrThrow({
      where: { id: goalId },
      select: { readVersion: true },
    });
    const receipts = await observer.goalJournal.findMany({
      where: { goalId },
      select: { commandKey: true, actorKind: true, disposition: true },
    });
    return { readVersion, receipts };
  };

  it("exports only the read position writer and change publisher", () => {
    expect(Object.keys(entry).sort()).toEqual(["markResultReadIn", "publishGoalChangeIn"]);
    expect(entry.publishGoalChangeIn).toBe(sourcePublish);
    expect(markResultReadIn).toBe(sourceMark);
  });

  it("keeps the owner's highest position and a single receipt on replay", async () => {
    const { scope } = await publishedGoal();
    for (const version of ["2", "1", "2"]) {
      expect(await mark(scope, version)).toBe(2n);
      expect(await stored(scope.goalId)).toEqual({
        readVersion: 2n,
        receipts: [
          { commandKey: "read:0000000000000000002", actorKind: "member", disposition: "read" },
        ],
      });
    }
  });

  it("refuses a member of another tenant in either Space", async () => {
    const { scope } = await publishedGoal();
    const outsider = await addTenant();
    expect(await mark(scope, "1")).toBe(1n);
    const before = await stored(scope.goalId);
    for (const spaceId of [outsider.spaceId, scope.spaceId]) {
      const request = { userId: outsider.userId, spaceId, goalId: scope.goalId };
      expect(await mark(request, "2")).toBeInstanceOf(IsolationError);
      expect(await stored(scope.goalId)).toEqual(before);
    }
  });

  it("refuses the owner after leaving and rejoining the Space", async () => {
    const { scope, member } = await publishedGoal();
    expect(await mark(scope, "1")).toBe(1n);
    const before = await stored(scope.goalId);
    await system.spaceMember.delete({ where: { id: member.id } });
    expect(await mark(scope, "2")).toBeInstanceOf(IsolationError);
    expect(await stored(scope.goalId)).toEqual(before);

    await system.spaceMember.create({ data: { ...member, id: randomUUID() } });
    expect(await mark(scope, "2")).toBeInstanceOf(IsolationError);
    expect(await stored(scope.goalId)).toEqual(before);
  });

  it("refuses a future result without changing the position or receipts", async () => {
    const { scope } = await publishedGoal();
    expect(await mark(scope, "1")).toBe(1n);
    const before = await stored(scope.goalId);
    const refusal = await mark(scope, "3");
    expect(refusal).toBeInstanceOf(ClientError);
    expect(refusal).toMatchObject({ code: "future_result" });
    expect(await stored(scope.goalId)).toEqual(before);
  });
});
