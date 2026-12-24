import { randomUUID } from "node:crypto";
import { deferred } from "@rakazo/core/test-async";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PrismaClient } from "../database/client.js";
import { createDb } from "../database/client.js";
import { isForeignKeyViolation, isUniqueViolation } from "../database/prisma-errors.js";
import {
  asSystem,
  drainUnscopedDatabaseAccess,
  runAsSystem,
  runAsTenant,
} from "../database/row-security.js";

const databaseUrl = process.env.DATABASE_URL;
const describePostgres = process.env.VERIFY_DATABASE && databaseUrl ? describe : describe.skip;

type Member = { userId: string; membershipId: string; threadId: string };
type Chat = { botId: string; threadId: string };

// Ada and Bea share one Space and one private bot, and each has her own chat with it.
describePostgres("goal creation key and owner binding (PostgreSQL)", () => {
  const suffix = randomUUID();
  const organization = `goals-org-${suffix}`;
  const space = `goals-space-${suffix}`;
  const reason = "goal schema test";
  let prisma: PrismaClient;
  let system: PrismaClient;
  let close: () => Promise<void>;
  let botId = "";
  let ada: Member;
  let bea: Member;
  let adaThreadElsewhere = "";
  let otherSpace = "";
  const chatToGo: Chat = { botId: "", threadId: "" };
  const botToGo: Chat = { botId: "", threadId: "" };

  const goalFor = (member: Member, id: string, creationKey = "k1", chat?: Chat) => ({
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
  const goalsInSpace = () =>
    runAsSystem(reason, () => prisma.goal.count({ where: { spaceId: space } }));
  // Reads on a second pool, so the read runs on a connection that wrote nothing.
  const readElsewhere = <T>(read: (client: PrismaClient) => Promise<T>): Promise<T> => {
    const reader = createDb(databaseUrl!);
    return runAsSystem(reason, () => read(reader.prisma)).finally(() =>
      Promise.all([reader.prisma.$disconnect(), reader.pool.end()]),
    );
  };

  beforeAll(async () => {
    const db = createDb(databaseUrl!);
    prisma = db.prisma;
    system = asSystem(prisma);
    close = async () => {
      await prisma.$disconnect();
      await db.pool.end();
    };
    const fixture = system;
    const now = new Date();
    await fixture.organization.create({
      data: { id: organization, name: "Goals", slug: organization, createdAt: now },
    });
    await fixture.space.create({
      data: { id: space, organizationId: organization, name: "Goals" },
    });
    const members: Member[] = [];
    for (const name of ["ada", "bea"]) {
      const userId = `goals-${name}-${suffix}`;
      await fixture.user.create({
        data: { id: userId, name, email: `${userId}@example.test`, emailVerified: false },
      });
      await fixture.member.create({
        data: {
          id: randomUUID(),
          organizationId: organization,
          userId,
          role: "owner",
          createdAt: now,
        },
      });
      const membership = await fixture.spaceMember.create({
        data: {
          id: randomUUID(),
          organizationId: organization,
          spaceId: space,
          userId,
          role: "owner",
          createdAt: now,
        },
      });
      members.push({ userId, membershipId: membership.id, threadId: "" });
    }
    [ada, bea] = members as [Member, Member];
    const bot = await fixture.bot.create({
      data: { spaceId: space, userId: ada.userId, name: "Planner", color: "blue" },
    });
    botId = bot.id;
    for (const member of members) {
      const thread = await fixture.thread.create({
        data: {
          spaceId: space,
          userId: member.userId,
          memberBotId: botId,
          memberUserId: member.userId,
        },
      });
      member.threadId = thread.id;
    }
    // Ada also belongs to a second Space, where she has her own chat with another bot.
    otherSpace = `goals-other-space-${suffix}`;
    await fixture.space.create({
      data: { id: otherSpace, organizationId: organization, name: "Other" },
    });
    await fixture.spaceMember.create({
      data: {
        id: randomUUID(),
        organizationId: organization,
        spaceId: otherSpace,
        userId: ada.userId,
        role: "owner",
        createdAt: now,
      },
    });
    const otherBot = await fixture.bot.create({
      data: { spaceId: otherSpace, userId: ada.userId, name: "Other planner", color: "blue" },
    });
    adaThreadElsewhere = (
      await fixture.thread.create({
        data: {
          spaceId: otherSpace,
          userId: ada.userId,
          memberBotId: otherBot.id,
          memberUserId: ada.userId,
        },
      })
    ).id;

    // Bots and chats that later cases delete, apart from the ones the other cases bind.
    for (const chat of [chatToGo, botToGo]) {
      const own = await fixture.bot.create({
        data: { spaceId: space, userId: ada.userId, name: "Planner to go", color: "blue" },
      });
      const thread = await fixture.thread.create({
        data: { spaceId: space, userId: ada.userId, memberBotId: own.id, memberUserId: ada.userId },
      });
      chat.botId = own.id;
      chat.threadId = thread.id;
    }
  });

  afterAll(async () => {
    if (!prisma) return;
    try {
      await system.organization.deleteMany({ where: { id: organization } });
      await system.user.deleteMany({ where: { id: { in: [ada.userId, bea.userId] } } });
    } finally {
      await close();
    }
  });

  it("stores each member's own goal for the same creation key with the starting versions", async () => {
    await system.goal.create({ data: goalFor(ada, `goals-own-ada-${suffix}`) });
    await system.goal.create({ data: goalFor(bea, `goals-own-bea-${suffix}`) });

    const rows = await readElsewhere((client) =>
      client.goal.findMany({ where: { spaceId: space, creationKey: "k1" } }),
    );
    expect(rows.map((row) => row.ownerId).sort()).toEqual([ada.userId, bea.userId].sort());
    for (const row of rows) {
      expect(row).toMatchObject({
        phase: "idle",
        generation: 1n,
        revision: 1n,
        grantEpoch: 1n,
        nextSeq: 1n,
        checkpointVersion: 0n,
        readVersion: null,
      });
    }
  });

  it("keeps one row when a member races itself on one creation key", async () => {
    const creationKey = `k-race-${suffix}`;
    const inserted = deferred();
    const committed = deferred();
    const winner = system.$transaction(async (tx) => {
      await tx.goal.create({ data: goalFor(ada, `goals-race-${suffix}`, creationKey) });
      inserted.resolve();
      await committed.promise;
    });
    await inserted.promise;

    const loser = system.$transaction((tx) =>
      tx.goal.create({ data: goalFor(ada, `goals-race-b-${suffix}`, creationKey) }),
    );
    committed.resolve();

    await expect(winner).resolves.toBeUndefined();
    await expect(loser).rejects.toSatisfy(isUniqueViolation);
    expect(
      await runAsSystem(reason, () =>
        prisma.goal.count({ where: { ownerId: ada.userId, creationKey } }),
      ),
    ).toBe(1);
  });

  it("rolls back a goal that binds another member's chat or membership", async () => {
    const before = await goalsInSpace();
    const crossed = [
      { ...goalFor(ada, `goals-chat-${suffix}`), threadId: bea.threadId },
      { ...goalFor(ada, `goals-member-${suffix}`), membershipId: bea.membershipId },
      { ...goalFor(bea, `goals-owner-${suffix}`), ownerId: ada.userId },
      { ...goalFor(ada, `goals-none-${suffix}`), threadId: null },
      { ...goalFor(ada, `goals-space-${suffix}`), threadId: adaThreadElsewhere },
    ];
    for (const data of crossed) {
      const failure: unknown = await system.goal.create({ data }).catch((error) => error);
      expect(isForeignKeyViolation(failure), data.id).toBe(true);
    }
    await expect(
      system.$transaction(async (tx) => {
        await tx.goal.create({
          data: goalFor(ada, `goals-kept-${suffix}`, `k-kept-${suffix}`),
        });
        await tx.goal.create({
          data: {
            ...goalFor(ada, `goals-crossed-${suffix}`, `k-crossed-${suffix}`),
            threadId: bea.threadId,
          },
        });
      }),
    ).rejects.toSatisfy(isForeignKeyViolation);

    // The rejected writes left nothing behind, including the first row of the rolled back pair.
    expect(await goalsInSpace()).toBe(before);
  });

  it("refuses to rebind a stored goal to another member's chat", async () => {
    const goal = await system.goal.create({
      data: goalFor(ada, `goals-rebind-${suffix}`, `k-rebind-${suffix}`),
    });
    const failure: unknown = await system.goal
      .update({ where: { id: goal.id }, data: { threadId: bea.threadId } })
      .catch((error) => error);
    expect(isForeignKeyViolation(failure)).toBe(true);

    const renamed = await system.goal.update({
      where: { id: goal.id },
      data: { phase: "ready", policyRef: `policy-${suffix}-2` },
    });
    expect(renamed).toMatchObject({ phase: "ready", threadId: ada.threadId, revision: 1n });
  });

  it("does not let clearing the chat move the goal to another member or Space", async () => {
    const goal = await system.goal.create({
      data: goalFor(ada, `goals-unbind-${suffix}`, `k-unbind-${suffix}`),
    });
    const moves = [
      { spaceId: otherSpace },
      { ownerId: bea.userId },
      { membershipId: bea.membershipId },
    ];
    for (const move of moves) {
      const failure: unknown = await system.goal
        .update({ where: { id: goal.id }, data: { threadId: null, ...move } })
        .catch((error) => error);
      expect(isForeignKeyViolation(failure), JSON.stringify(move)).toBe(true);
    }

    const kept = await readElsewhere((client) =>
      client.goal.findUniqueOrThrow({ where: { id: goal.id } }),
    );
    expect(kept).toMatchObject({
      spaceId: space,
      ownerId: ada.userId,
      membershipId: ada.membershipId,
      threadId: ada.threadId,
    });
  });

  it("keeps the goal when the owner's chat is deleted", async () => {
    const goal = await system.goal.create({
      data: goalFor(ada, `goals-chat-gone-${suffix}`, `k-chat-gone-${suffix}`, chatToGo),
    });

    // Account deletion removes a member's private rows with this statement.
    const deleted = await system.$transaction((tx) =>
      tx.thread.deleteMany({
        where: { id: chatToGo.threadId, memberUserId: ada.userId, spaceId: { notIn: [] } },
      }),
    );
    expect(deleted.count).toBe(1);

    const kept = await readElsewhere((client) =>
      client.goal.findUniqueOrThrow({ where: { id: goal.id } }),
    );
    expect(kept).toMatchObject({
      threadId: null,
      botId: chatToGo.botId,
      ownerId: ada.userId,
      membershipId: ada.membershipId,
      phase: "idle",
    });
  });

  it("keeps the goal when the bot is deleted", async () => {
    const goal = await system.goal.create({
      data: goalFor(ada, `goals-bot-gone-${suffix}`, `k-bot-gone-${suffix}`, botToGo),
    });

    // Bot deletion takes the member chats with it.
    await system.bot.delete({ where: { id: botToGo.botId } });

    const kept = await readElsewhere((client) =>
      client.goal.findUniqueOrThrow({ where: { id: goal.id } }),
    );
    expect(kept).toMatchObject({
      botId: null,
      threadId: null,
      ownerId: ada.userId,
      membershipId: ada.membershipId,
      phase: "idle",
    });
  });

  it("keeps goals from the request role until the owner policy exists", async () => {
    const before = await goalsInSpace();
    const asAda = { spaceId: space, userId: ada.userId };

    expect(await prisma.goal.findMany({ where: { spaceId: space } })).toEqual([]);
    expect(drainUnscopedDatabaseAccess()).toContainEqual(
      expect.stringMatching(/^Goal\.findMany\n/),
    );
    expect(await runAsTenant(asAda, () => prisma.goal.count({ where: { spaceId: space } }))).toBe(
      0,
    );
    await expect(
      runAsTenant(asAda, () =>
        prisma.goal.create({ data: goalFor(ada, `goals-tenant-${suffix}`) }),
      ),
    ).rejects.toThrow(/row-level security/);
    expect(await goalsInSpace()).toBe(before);

    expect(await goalsInSpace()).toBeGreaterThan(0);
  });
});
