import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createDb } from "../database/client.js";
import { asSystem, runAsTenant } from "../database/row-security.js";

const runtimeUrl = process.env.DATABASE_URL;
const migrationUrl = process.env.DATABASE_MIGRATION_URL;
const describePostgres =
  process.env.VERIFY_DATABASE && runtimeUrl && migrationUrl && runtimeUrl !== migrationUrl
    ? describe
    : describe.skip;

describePostgres("goal result version (PostgreSQL)", () => {
  const suffix = randomUUID();
  const organizationId = `result-org-${suffix}`;
  const spaceId = `result-space-${suffix}`;
  let runtime: ReturnType<typeof createDb>;
  let owner: ReturnType<typeof createDb>;
  let system: ReturnType<typeof createDb>["prisma"];
  let migrationSystem: ReturnType<typeof createDb>["prisma"];
  type Member = { userId: string; membershipId: string; botId: string; threadId: string };
  let ada: Member;
  let bea: Member;

  const key = (name: string) => `result-${name}-${suffix}`;
  const makeMember = async (name: string): Promise<Member> => {
    const userId = key(name);
    const membershipId = key(`${name}-member`);
    await system.user.create({ data: { id: userId, name, email: `${userId}@example.test` } });
    await system.member.create({
      data: { id: randomUUID(), organizationId, userId, role: "owner", createdAt: new Date() },
    });
    await system.spaceMember.create({
      data: {
        id: membershipId,
        spaceId,
        userId,
        organizationId,
        role: "owner",
        createdAt: new Date(),
      },
    });
    const bot = await system.bot.create({ data: { spaceId, userId, name, color: "blue" } });
    const thread = await system.thread.create({
      data: { spaceId, userId, memberUserId: userId, memberBotId: bot.id },
    });
    return { userId, membershipId, botId: bot.id, threadId: thread.id };
  };

  const createGoal = (name: string, member = ada) =>
    system.goal.create({
      data: {
        id: key(name),
        spaceId,
        ownerId: member.userId,
        membershipId: member.membershipId,
        botId: member.botId,
        threadId: member.threadId,
        creationKey: name,
        creationHash: name,
        instructionRef: "instruction",
        policyRef: "policy",
      },
    });

  const readGoal = (id: string) =>
    migrationSystem.goal.findUniqueOrThrow({
      where: { id },
      select: { resultVersion: true, checkpointVersion: true, readVersion: true },
    });

  const setVersion = (id: string, version: bigint) =>
    system.goal.update({ where: { id }, data: { resultVersion: version } });

  beforeAll(async () => {
    runtime = createDb(runtimeUrl!);
    owner = createDb(migrationUrl!);
    system = asSystem(runtime.prisma);
    migrationSystem = asSystem(owner.prisma);
    await system.organization.create({
      data: {
        id: organizationId,
        name: "Result versions",
        slug: organizationId,
        createdAt: new Date(),
      },
    });
    await system.space.create({ data: { id: spaceId, name: "Result versions", organizationId } });
    ada = await makeMember("Ada");
    bea = await makeMember("Bea");
  });

  afterAll(async () => {
    if (!runtime || !owner) return;
    try {
      await system.organization.deleteMany({ where: { id: organizationId } });
      await system.user.deleteMany({ where: { id: { in: [key("Ada"), key("Bea")] } } });
    } finally {
      await Promise.all([runtime.prisma.$disconnect(), owner.prisma.$disconnect()]);
      await Promise.all([runtime.pool.end(), owner.pool.end()]);
    }
  });

  it("defaults old SQL and new Prisma writers to zero and keeps existing read and checkpoint values", async () => {
    const id = key("legacy");
    await migrationSystem.$executeRaw`
      INSERT INTO "goals" ("id", "spaceId", "ownerId", "membershipId", "botId", "threadId",
        "creationKey", "creationHash", "instructionRef", "policyRef", "readVersion", "checkpointVersion", "updatedAt")
      VALUES (${id}, ${spaceId}, ${ada.userId}, ${ada.membershipId}, ${ada.botId}, ${ada.threadId},
        'legacy', 'legacy', 'instruction', 'policy', 12, 17, CURRENT_TIMESTAMP)`;
    await system.goal.update({ where: { id }, data: { revision: 2n, phase: "paused" } });
    const modern = await createGoal("new");

    expect(await readGoal(id)).toEqual({
      resultVersion: 0n,
      checkpointVersion: 17n,
      readVersion: 12n,
    });
    expect(await readGoal(modern.id)).toEqual({
      resultVersion: 0n,
      checkpointVersion: 0n,
      readVersion: null,
    });
  });

  it("increments separately from read position, checkpoints, journal data, and outbox staging", async () => {
    const goal = await createGoal("facts");
    const other = await createGoal("separate", bea);
    await system.goal.update({
      where: { id: goal.id },
      data: { checkpointVersion: 17n, readVersion: 4n },
    });
    await system.goalJournal.create({
      data: {
        goalId: goal.id,
        commandKey: "journal",
        revision: 1n,
        inputHash: "hash",
        actorKind: "system",
        disposition: "idle",
      },
    });
    await migrationSystem.$executeRaw`
      INSERT INTO "goal_outbox" ("goalId", "deliveryKey", "recipientKey", "channel",
        "generation", "grantEpoch", "payloadHash", "notBefore", "state")
      VALUES (${goal.id}, 'delivery', ${ada.userId}, 'inbox', 1, 1, 'hash', CURRENT_TIMESTAMP, 'pending')`;
    expect(await readGoal(goal.id)).toEqual({
      resultVersion: 0n,
      checkpointVersion: 17n,
      readVersion: 4n,
    });

    expect((await setVersion(other.id, 1n)).resultVersion).toBe(1n);
    expect((await setVersion(other.id, 1n)).resultVersion).toBe(1n);
    const { rows } = await owner.pool.query('SELECT FROM "goal_outbox" WHERE "goalId" = $1', [
      other.id,
    ]);
    expect(rows).toHaveLength(0);
    expect((await readGoal(other.id)).resultVersion).toBe(1n);
    expect((await readGoal(goal.id)).resultVersion).toBe(0n);
  });

  it("rejects a seeded, negative, skipped or decreased version and keeps the last committed one", async () => {
    const goal = await createGoal("sequence");
    const checkViolation = { code: "23514" };
    const writeVersion = (version: bigint) =>
      owner.pool.query('UPDATE "goals" SET "resultVersion" = $1 WHERE id = $2', [version, goal.id]);
    await expect(
      owner.pool.query(
        `INSERT INTO "goals" ("id", "spaceId", "ownerId", "membershipId", "botId", "threadId",
        "creationKey", "creationHash", "instructionRef", "policyRef", "resultVersion", "updatedAt")
      VALUES ($1,$2,$3,$4,$5,$6,'seeded','seeded','instruction','policy',1,CURRENT_TIMESTAMP)`,
        [key("seeded"), spaceId, ada.userId, ada.membershipId, ada.botId, ada.threadId],
      ),
    ).rejects.toMatchObject(checkViolation);
    await expect(writeVersion(-1n)).rejects.toMatchObject(checkViolation);
    await expect(writeVersion(3n)).rejects.toMatchObject(checkViolation);
    await setVersion(goal.id, 1n);
    await expect(writeVersion(0n)).rejects.toMatchObject(checkViolation);
    expect((await readGoal(goal.id)).resultVersion).toBe(1n);
  });

  it("keeps owner reads and denies an ordinary request any publication write", async () => {
    const goal = await createGoal("view");
    await setVersion(goal.id, 1n);
    const view = (member: Member) =>
      runAsTenant({ spaceId, userId: member.userId }, () =>
        runtime.prisma.goal.findUnique({ where: { id: goal.id }, select: { resultVersion: true } }),
      );
    expect(await view(ada)).toEqual({ resultVersion: 1n });
    expect(await view(bea)).toBeNull();
    const changed = await runAsTenant(
      { spaceId, userId: ada.userId },
      () =>
        runtime.prisma.$executeRaw`UPDATE "goals" SET "resultVersion" = 2 WHERE id = ${goal.id}`,
    );
    expect(changed).toBe(0);
    expect((await readGoal(goal.id)).resultVersion).toBe(1n);
  });

  it("lets only one of two writers advance the expected version and rolls back later advances", async () => {
    const goal = await createGoal("race");
    const writer = await owner.pool.connect();
    const contender = await owner.pool.connect();
    const advance = `UPDATE "goals" SET "resultVersion" = "resultVersion" + 1
      WHERE id = $1 AND "resultVersion" = $2`;
    const blockedBy = "SELECT $1::int = ANY(pg_blocking_pids($2)) AS blocked";
    let pending: Promise<number | null> | undefined;
    try {
      const writerPid = (await writer.query<{ pid: number }>("SELECT pg_backend_pid() AS pid"))
        .rows[0]!.pid;
      const contenderPid = (
        await contender.query<{ pid: number }>("SELECT pg_backend_pid() AS pid")
      ).rows[0]!.pid;
      await writer.query("BEGIN");
      expect((await writer.query(advance, [goal.id, 0n])).rowCount).toBe(1);
      const replay = contender.query(advance, [goal.id, 0n]).then((result) => result.rowCount);
      pending = replay;
      void replay.catch(() => {});
      await vi.waitFor(async () => {
        const result = await owner.pool.query<{ blocked: boolean }>(blockedBy, [
          writerPid,
          contenderPid,
        ]);
        expect(result.rows[0]!.blocked).toBe(true);
      });
      expect((await readGoal(goal.id)).resultVersion).toBe(0n);
      await writer.query("COMMIT");
      expect(await replay).toBe(0);
      await writer.query("BEGIN");
      expect((await writer.query(advance, [goal.id, 1n])).rowCount).toBe(1);
      await writer.query("ROLLBACK");
      expect((await readGoal(goal.id)).resultVersion).toBe(1n);
    } finally {
      await writer.query("ROLLBACK");
      if (pending) await Promise.allSettled([pending]);
      writer.release();
      contender.release();
    }
  });
});
