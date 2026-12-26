import { randomUUID } from "node:crypto";
import type { ReadScope } from "@rakazo/db/goal-read-position";
import { markResultReadIn } from "@rakazo/db/goal-read-position";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PrismaClient } from "../database/client.js";
import { createDb } from "../database/client.js";
import { asSystem, runAsTenant } from "../database/row-security.js";
import { IsolationError } from "../database/scope.js";

import { readGoalHistory } from "./history.js";

const databaseUrl = process.env.DATABASE_URL;
const describePostgres = process.env.VERIFY_DATABASE && databaseUrl ? describe : describe.skip;

describePostgres("goal read command receipts (PostgreSQL)", () => {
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
  const mark = (scope: ReadScope, version: string, commandId: string, db = writer) =>
    runAsTenant({ userId: scope.userId, spaceId: scope.spaceId }, () =>
      db.prisma.$transaction(
        (tx) => markResultReadIn(tx, scope, version, commandId).catch((error: unknown) => error),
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

  it("replays the first receipt, including a command that did not advance", async () => {
    const { scope, member } = await publishedGoal();
    const first = randomUUID();
    const unchanged = randomUUID();
    const second = randomUUID();
    expect(await mark(scope, "1", first)).toEqual({
      resultVersion: 1n,
      advanced: true,
      replayed: false,
      memberId: member.id,
    });
    expect(await mark(scope, "1", unchanged)).toMatchObject({
      resultVersion: 1n,
      advanced: false,
      replayed: false,
    });
    expect(await mark(scope, "2", second)).toMatchObject({
      resultVersion: 2n,
      advanced: true,
      replayed: false,
    });
    expect(await mark(scope, "1", first, reader)).toEqual({
      resultVersion: 1n,
      advanced: true,
      replayed: true,
      memberId: member.id,
    });
    expect(await mark(scope, "1", unchanged, reader)).toEqual({
      resultVersion: 1n,
      advanced: false,
      replayed: true,
      memberId: member.id,
    });
    const before = await stored(scope.goalId);
    expect(await mark(scope, "2", first, reader)).toMatchObject({ code: "idempotency_conflict" });
    expect(await stored(scope.goalId)).toEqual(before);
    expect(before.readVersion).toBe(2n);

    await runAsTenant(scope, () =>
      reader.prisma.$transaction(async (tx) => {
        const page = await readGoalHistory(tx, scope, scope.goalId, null, 1);
        expect(page.rows.map(({ op, order, reference }) => ({ op, order, reference }))).toEqual([
          { op: "read", order: 1, reference: "result:1" },
        ]);
        expect(page.nextCursor).not.toBeNull();
        const last = await readGoalHistory(tx, scope, scope.goalId, page.nextCursor, 1);
        expect(last.rows.map(({ op, order, reference }) => ({ op, order, reference }))).toEqual([
          { op: "read", order: 2, reference: "result:2" },
        ]);
        expect(last.nextCursor).toBeNull();
      }),
    );
  });

  it("serializes a duplicate across connections and refuses unauthorized and future reads", async () => {
    const { scope } = await publishedGoal();
    const outsider = await addTenant();
    const commandId = randomUUID();
    expect(
      await mark({ ...scope, userId: outsider.userId }, "1", commandId, reader),
    ).toBeInstanceOf(IsolationError);
    expect(await mark(scope, "3", commandId, reader)).toMatchObject({ code: "future_result" });
    expect(await stored(scope.goalId)).toEqual({ readVersion: null, receipts: [] });
    const results = await Promise.all([
      mark(scope, "1", commandId),
      mark(scope, "1", commandId, reader),
    ]);
    expect(results).toMatchObject([
      { resultVersion: 1n, advanced: true },
      { resultVersion: 1n, advanced: true },
    ]);
    expect(results).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ replayed: false }),
        expect.objectContaining({ replayed: true }),
      ]),
    );
    const after = await stored(scope.goalId);
    expect(after.readVersion).toBe(1n);
    expect(after.receipts).toHaveLength(2);
  });

  it("rolls back both journal entries and the read position", async () => {
    const { scope } = await publishedGoal();
    const commandId = randomUUID();
    const rollback = new Error("roll back read command");
    await expect(
      runAsTenant(scope, () =>
        writer.prisma.$transaction(async (tx) => {
          expect(await markResultReadIn(tx, scope, "1", commandId)).toMatchObject({
            resultVersion: 1n,
            advanced: true,
          });
          throw rollback;
        }),
      ),
    ).rejects.toBe(rollback);
    expect(await stored(scope.goalId)).toEqual({ readVersion: null, receipts: [] });
    expect(await mark(scope, "1", commandId, reader)).toMatchObject({
      resultVersion: 1n,
      advanced: true,
      replayed: false,
    });
  });
});
