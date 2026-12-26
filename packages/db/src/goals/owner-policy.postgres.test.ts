import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PrismaClient } from "../database/client.js";
import { createDb } from "../database/client.js";
import { RUNTIME_ROLE } from "../database/database-access.js";
import { isForeignKeyViolation } from "../database/prisma-errors.js";
import {
  asSystem,
  drainUnscopedDatabaseAccess,
  runAsSystem,
  runAsTenant,
} from "../database/row-security.js";

// Needs DATABASE_URL as the runtime login and DATABASE_MIGRATION_URL as the table owner,
// as `pnpm test:integration` provides after `pnpm db:migrate`.
const runtimeUrl = process.env.DATABASE_URL;
const migrationUrl = process.env.DATABASE_MIGRATION_URL;
const describePostgres =
  process.env.VERIFY_DATABASE && runtimeUrl && migrationUrl && runtimeUrl !== migrationUrl
    ? describe
    : describe.skip;

type Member = { userId: string; membershipId: string; threadId: string };
type Chat = { botId: string; threadId: string };
type Reader = { spaceId: string; userId: string };

describePostgres("goal owner read policy (PostgreSQL)", () => {
  const suffix = randomUUID();
  const organization = `goal-policy-org-${suffix}`;
  const space = `goal-policy-space-${suffix}`;
  const otherSpace = `goal-policy-other-${suffix}`;
  const reason = "goal owner policy test";
  let runtime: ReturnType<typeof createDb>;
  let owner: ReturnType<typeof createDb>;
  let prisma: PrismaClient;
  let system: PrismaClient;
  let botId = "";
  let otherBotId = "";
  let ada: Member;
  let bea: Member;
  let adaElsewhere: Member;
  const userIds: string[] = [];

  const goalFor = (member: Member, id: string, creationKey = `k-${id}`, chat?: Chat) => ({
    id,
    spaceId: space,
    ownerId: member.userId,
    membershipId: member.membershipId,
    botId: chat?.botId ?? botId,
    threadId: chat?.threadId ?? member.threadId,
    creationKey,
    creationHash: `hash-${id}`,
    instructionRef: `instruction-${id}`,
    policyRef: `policy-${id}`,
  });

  const addMember = async (name: string): Promise<Member> => {
    const userId = `goal-policy-${name}-${suffix}`;
    userIds.push(userId);
    await system.user.create({
      data: { id: userId, name, email: `${userId}@example.test`, emailVerified: false },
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
    return { userId, membershipId: "", threadId: "" };
  };

  const addMembership = async (member: Member, spaceId: string, chatBotId: string) => {
    const membership = await system.spaceMember.create({
      data: {
        id: randomUUID(),
        organizationId: organization,
        spaceId,
        userId: member.userId,
        role: "owner",
        createdAt: new Date(),
      },
    });
    const thread = await system.thread.create({
      data: {
        spaceId,
        userId: member.userId,
        memberBotId: chatBotId,
        memberUserId: member.userId,
      },
    });
    return { membershipId: membership.id, threadId: thread.id };
  };

  // A private chat of the member with a new bot, for a case that removes it.
  const newChat = async (member: Member): Promise<Chat> => {
    const bot = await system.bot.create({
      data: { spaceId: space, userId: member.userId, name: "Planner to go", color: "blue" },
    });
    const thread = await system.thread.create({
      data: {
        spaceId: space,
        userId: member.userId,
        memberBotId: bot.id,
        memberUserId: member.userId,
      },
    });
    return { botId: bot.id, threadId: thread.id };
  };

  const asMember = (member: Member, spaceId = space): Reader => ({
    spaceId,
    userId: member.userId,
  });

  // SELECT Goal WHERE id = g1 WITH transaction identity, through the runtime login.
  const readWith = async (
    client: ReturnType<typeof createDb>,
    reader: Reader | null,
    goalId: string,
  ) =>
    client.prisma.$transaction(async (tx) => {
      if (reader) {
        await tx.$executeRaw`SELECT set_config('app.space_id', ${reader.spaceId}, true),
          set_config('app.user_id', ${reader.userId}, true)`;
      }
      const [row] = await tx.$queryRaw<Array<{ pid: number; count: number }>>`
        SELECT pg_backend_pid() AS pid, count(*)::int AS count
        FROM "goals" WHERE "id" = ${goalId}`;
      return row!;
    });

  beforeAll(async () => {
    runtime = createDb(runtimeUrl!);
    owner = createDb(migrationUrl!);
    prisma = runtime.prisma;
    system = asSystem(prisma);
    const now = new Date();
    await system.organization.create({
      data: { id: organization, name: "Goal policy", slug: organization, createdAt: now },
    });
    await system.space.create({
      data: { id: space, organizationId: organization, name: "Goals" },
    });
    await system.space.create({
      data: { id: otherSpace, organizationId: organization, name: "Other" },
    });
    const adaUser = await addMember("ada");
    const beaUser = await addMember("bea");
    botId = (
      await system.bot.create({
        data: { spaceId: space, userId: adaUser.userId, name: "Planner", color: "blue" },
      })
    ).id;
    ada = { ...adaUser, ...(await addMembership(adaUser, space, botId)) };
    bea = { ...beaUser, ...(await addMembership(beaUser, space, botId)) };
    otherBotId = (
      await system.bot.create({
        data: { spaceId: otherSpace, userId: adaUser.userId, name: "Other planner", color: "blue" },
      })
    ).id;
    adaElsewhere = { ...ada, ...(await addMembership(ada, otherSpace, otherBotId)) };
  });

  afterAll(async () => {
    if (!prisma) return;
    try {
      await system.goal.deleteMany({ where: { spaceId: { in: [space, otherSpace] } } });
      await system.organization.deleteMany({ where: { id: organization } });
      await system.user.deleteMany({ where: { id: { in: userIds } } });
    } finally {
      await runtime.prisma.$disconnect();
      await runtime.pool.end();
      await owner.prisma.$disconnect();
      await owner.pool.end();
    }
  });

  it("lets the owner read her goal through the request role and hides it from everyone else", async () => {
    const adaGoal = await system.goal.create({
      data: goalFor(ada, `goal-ada-${suffix}`),
    });
    const beaGoal = await system.goal.create({
      data: goalFor(bea, `goal-bea-${suffix}`),
    });
    const visible = (reader: Reader) =>
      runAsTenant(reader, async () =>
        (
          await prisma.goal.findMany({
            where: { id: { in: [adaGoal.id, beaGoal.id] } },
            select: { id: true },
          })
        ).map((row) => row.id),
      );

    expect(await visible(asMember(ada))).toEqual([adaGoal.id]);
    expect(await visible(asMember(bea))).toEqual([beaGoal.id]);
    expect(await visible(asMember(ada, otherSpace))).toEqual([]);
    expect(await visible({ spaceId: space, userId: "" })).toEqual([]);
    expect(await visible({ spaceId: "", userId: ada.userId })).toEqual([]);
    // No context at all reaches none of them.
    expect(await prisma.goal.findMany({ where: { id: adaGoal.id } })).toEqual([]);
    expect(drainUnscopedDatabaseAccess()).toContainEqual(
      expect.stringMatching(/^Goal\.findMany\n/),
    );
  });

  it("lets the original member read one row, and every other reader zero, in sequence", async () => {
    const danaUser = await addMember("dana");
    const ericUser = await addMember("eric");
    const dana: Member = { ...danaUser, ...(await addMembership(danaUser, space, botId)) };
    const eric: Member = { ...ericUser, ...(await addMembership(ericUser, space, botId)) };
    const goal = await system.goal.create({
      data: goalFor(dana, `goal-sequence-${suffix}`),
    });

    // One physical connection is lent to each reader in turn.
    const single = createDb(runtimeUrl!, { poolMax: 1 });
    try {
      const reads = [
        await readWith(single, asMember(dana), goal.id),
        await readWith(single, asMember(eric), goal.id),
      ];
      // Dana leaves the Space and rejoins: a new member instance, while the goal names the old one.
      await system.spaceMember.delete({ where: { id: dana.membershipId } });
      const rejoinedBot = await system.bot.create({
        data: { spaceId: space, userId: dana.userId, name: "Planner again", color: "blue" },
      });
      const rejoined = await addMembership(dana, space, rejoinedBot.id);
      expect(rejoined.membershipId).not.toBe(dana.membershipId);
      reads.push(await readWith(single, asMember(dana), goal.id));
      reads.push(await readWith(single, null, goal.id));

      expect(reads.map((read) => read.count)).toEqual([1, 0, 0, 0]);
      expect(new Set(reads.map((read) => read.pid)).size).toBe(1);
    } finally {
      await single.prisma.$disconnect();
      await single.pool.end();
    }
  });

  it("hides a goal from the owner once its private chat anchor is gone", async () => {
    const chat = await newChat(ada);
    const goal = await system.goal.create({
      data: goalFor(ada, `goal-chat-gone-${suffix}`, `k-chat-gone-${suffix}`, chat),
    });
    const reader = asMember(ada);
    expect(await runAsTenant(reader, () => prisma.goal.count({ where: { id: goal.id } }))).toBe(1);

    await runAsTenant(reader, () => prisma.thread.delete({ where: { id: chat.threadId } }));

    expect(await runAsTenant(reader, () => prisma.goal.count({ where: { id: goal.id } }))).toBe(0);
    // The row stays for a system context to review.
    expect(
      await runAsSystem(reason, () => prisma.goal.findUniqueOrThrow({ where: { id: goal.id } })),
    ).toMatchObject({ threadId: null, botId: chat.botId, ownerId: ada.userId });
  });

  it("hides a goal whose chat anchor names another bot", async () => {
    const siblingBot = await system.bot.create({
      data: { spaceId: space, userId: ada.userId, name: "Another planner", color: "blue" },
    });
    const matched = await system.goal.create({
      data: goalFor(ada, `goal-anchor-ok-${suffix}`),
    });
    const mismatched = await system.goal.create({
      data: { ...goalFor(ada, `goal-anchor-bot-${suffix}`), botId: siblingBot.id },
    });
    const visible = await runAsTenant(asMember(ada), () =>
      prisma.goal.findMany({
        where: { id: { in: [matched.id, mismatched.id] } },
        select: { id: true },
      }),
    );
    expect(visible.map((row) => row.id)).toEqual([matched.id]);
  });

  it("keeps the request role read-only, even for the owner", async () => {
    const goal = await system.goal.create({
      data: goalFor(ada, `goal-readonly-${suffix}`),
    });
    const reader = asMember(ada);
    expect(await runAsTenant(reader, () => prisma.goal.count({ where: { id: goal.id } }))).toBe(1);

    expect(
      await runAsTenant(reader, () =>
        prisma.goal.updateMany({
          where: { id: goal.id },
          data: { generation: 2n, revision: 2n, grantEpoch: 2n, phase: "ready" },
        }),
      ),
    ).toEqual({ count: 0 });
    expect(
      await runAsTenant(reader, () => prisma.goal.deleteMany({ where: { id: goal.id } })),
    ).toEqual({ count: 0 });
    const changed = await runAsTenant(reader, () =>
      prisma.$executeRawUnsafe(
        'UPDATE "goals" SET "generation" = 2, "phase" = $1 WHERE "id" = $2',
        "ready",
        goal.id,
      ),
    );
    expect(changed).toBe(0);
    await expect(
      runAsTenant(reader, () =>
        prisma.goal.create({ data: goalFor(ada, `goal-tenant-write-${suffix}`) }),
      ),
    ).rejects.toThrow(/row-level security/);

    const kept = await runAsSystem(reason, () =>
      prisma.goal.findUniqueOrThrow({ where: { id: goal.id } }),
    );
    expect(kept).toMatchObject({ phase: "idle", generation: 1n, revision: 1n, grantEpoch: 1n });
    expect(
      await runAsSystem(reason, () =>
        prisma.goal.count({ where: { id: `goal-tenant-write-${suffix}` } }),
      ),
    ).toBe(0);
  });

  it("still lets a system context write, with the Space binding check kept", async () => {
    const goal = await system.goal.create({
      data: goalFor(ada, `goal-system-${suffix}`),
    });
    const updated = await system.goal.update({
      where: { id: goal.id },
      data: { phase: "ready", revision: 2n },
    });
    expect(updated).toMatchObject({ phase: "ready", revision: 2n });
    expect(
      await runAsTenant(asMember(ada), () => prisma.goal.count({ where: { id: goal.id } })),
    ).toBe(1);

    const failure: unknown = await system.goal
      .create({
        data: {
          ...goalFor(ada, `goal-cross-space-${suffix}`),
          spaceId: otherSpace,
          botId: otherBotId,
          threadId: adaElsewhere.threadId,
        },
      })
      .catch((error: unknown) => error);
    expect(isForeignKeyViolation(failure)).toBe(true);
  });

  it("rolls back a failed write whole, and a committed one reads back on another connection", async () => {
    const keptId = `goal-kept-${suffix}`;
    const deniedId = `goal-denied-${suffix}`;
    const creationKey = `k-tx-${suffix}`;
    await expect(
      system.$transaction(async (tx) => {
        await tx.goal.create({ data: goalFor(ada, keptId, `${creationKey}-a`) });
        await tx.goal.create({
          data: { ...goalFor(ada, deniedId, `${creationKey}-b`), threadId: bea.threadId },
        });
      }),
    ).rejects.toSatisfy(isForeignKeyViolation);

    const committed = await system.goal.create({
      data: goalFor(ada, keptId, `${creationKey}-c`),
    });
    const other = createDb(runtimeUrl!);
    try {
      // A pool with its own connection that ran none of the writes above.
      const visible = await runAsTenant(asMember(ada), () =>
        other.prisma.goal.findMany({
          where: { id: { in: [keptId, deniedId] } },
          select: { id: true },
        }),
      );
      expect(visible).toEqual([{ id: committed.id }]);
    } finally {
      await other.prisma.$disconnect();
      await other.pool.end();
    }
  });

  it("relies on the restrictive owner policy, not the Space policy, to hide a goal from another member", async () => {
    const chat = await newChat(bea);
    const goal = await system.goal.create({
      data: goalFor(bea, `goal-contrast-${suffix}`, `k-contrast-${suffix}`, chat),
    });
    const client = await owner.pool.connect();
    try {
      // In one transaction only the Space policy stays, and another member of the Space reads.
      await client.query("BEGIN");
      await client.query('DROP POLICY "goals_owner" ON "goals"');
      await client.query(`SET LOCAL ROLE "${RUNTIME_ROLE}"`);
      await client.query(
        "SELECT set_config('app.space_id', $1, true), set_config('app.user_id', $2, true)",
        [space, ada.userId],
      );
      const leaked = await client.query('SELECT "id" FROM "goals" WHERE "id" = $1', [goal.id]);
      expect(leaked.rowCount).toBe(1);
      await client.query("ROLLBACK");

      // After the rollback the same query is back to zero.
      await client.query("BEGIN");
      await client.query(`SET LOCAL ROLE "${RUNTIME_ROLE}"`);
      await client.query(
        "SELECT set_config('app.space_id', $1, true), set_config('app.user_id', $2, true)",
        [space, ada.userId],
      );
      const restored = await client.query('SELECT "id" FROM "goals" WHERE "id" = $1', [goal.id]);
      expect(restored.rowCount).toBe(0);
      await client.query("ROLLBACK");
    } finally {
      client.release();
    }
  });
});
