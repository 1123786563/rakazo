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
  let otherSpace = "";
  let adaMembershipElsewhere = "";
  const adaElsewhere: Chat = { botId: "", threadId: "" };
  const users: string[] = [];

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
  // A private bot in the Space and Ada's chat with it, for a case that removes them.
  const newChat = async (): Promise<Chat> => {
    const own = await system.bot.create({
      data: { spaceId: space, userId: ada.userId, name: "Planner to go", color: "blue" },
    });
    const thread = await system.thread.create({
      data: { spaceId: space, userId: ada.userId, memberBotId: own.id, memberUserId: ada.userId },
    });
    return { botId: own.id, threadId: thread.id };
  };
  // A member of the organization with a member instance and a private chat with a new bot, for
  // cases that remove the member or the Space.
  const newMember = async (name: string, spaceId: string): Promise<Member & Chat> => {
    const userId = `goals-${name}-${suffix}`;
    users.push(userId);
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
    const membership = await system.spaceMember.create({
      data: {
        id: randomUUID(),
        organizationId: organization,
        spaceId,
        userId,
        role: "owner",
        createdAt: new Date(),
      },
    });
    const bot = await system.bot.create({
      data: { spaceId, userId, name: "Planner", color: "blue" },
    });
    const thread = await system.thread.create({
      data: { spaceId, userId, memberBotId: bot.id, memberUserId: userId },
    });
    return { userId, membershipId: membership.id, threadId: thread.id, botId: bot.id };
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
    users.push(ada.userId, bea.userId);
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
    const membershipElsewhere = await fixture.spaceMember.create({
      data: {
        id: randomUUID(),
        organizationId: organization,
        spaceId: otherSpace,
        userId: ada.userId,
        role: "owner",
        createdAt: now,
      },
    });
    adaMembershipElsewhere = membershipElsewhere.id;
    const otherBot = await fixture.bot.create({
      data: { spaceId: otherSpace, userId: ada.userId, name: "Other planner", color: "blue" },
    });
    adaElsewhere.botId = otherBot.id;
    adaElsewhere.threadId = (
      await fixture.thread.create({
        data: {
          spaceId: otherSpace,
          userId: ada.userId,
          memberBotId: otherBot.id,
          memberUserId: ada.userId,
        },
      })
    ).id;
  });

  afterAll(async () => {
    if (!prisma) return;
    try {
      await system.organization.deleteMany({ where: { id: organization } });
      await system.user.deleteMany({ where: { id: { in: users } } });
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
      { ...goalFor(ada, `goals-space-${suffix}`), threadId: adaElsewhere.threadId },
      { ...goalFor(ada, `goals-row-space-${suffix}`), spaceId: otherSpace },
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

  it("refuses a goal bound to the owner's ordinary thread, on insert and on rebind", async () => {
    // Her chat with a bot, so the same creator, but not her member chat: no memberUserId.
    const bot = await system.bot.create({
      data: { spaceId: space, userId: ada.userId, name: "Shared planner", color: "blue" },
    });
    const ordinary = await system.thread.create({
      data: { spaceId: space, userId: ada.userId, botId: bot.id },
    });
    const kept = await system.goal.create({
      data: goalFor(ada, `goals-plain-${suffix}`, `k-plain-${suffix}`),
    });
    const before = await goalsInSpace();

    const failure: unknown = await system.goal
      .create({
        data: {
          ...goalFor(ada, `goals-plain-chat-${suffix}`, `k-plain-chat-${suffix}`),
          threadId: ordinary.id,
        },
      })
      .catch((error) => error);
    expect(isForeignKeyViolation(failure)).toBe(true);
    const rebinding: unknown = await system.goal
      .update({ where: { id: kept.id }, data: { threadId: ordinary.id } })
      .catch((error) => error);
    expect(isForeignKeyViolation(rebinding)).toBe(true);

    // No extra goal, and the stored goal still names Ada's member chat.
    expect(await goalsInSpace()).toBe(before);
    expect(
      await readElsewhere((client) => client.goal.findUniqueOrThrow({ where: { id: kept.id } })),
    ).toMatchObject({
      ownerId: ada.userId,
      membershipId: ada.membershipId,
      threadId: ada.threadId,
    });
  });

  it("does not let clearing the chat or one column move the goal to another member or Space", async () => {
    const goal = await system.goal.create({
      data: goalFor(ada, `goals-unbind-${suffix}`, `k-unbind-${suffix}`),
    });
    const moves = [
      { spaceId: otherSpace },
      { ownerId: bea.userId },
      { membershipId: bea.membershipId },
    ];
    // Each move on its own, then each one together with clearing the chat.
    for (const data of [...moves, ...moves.map((move) => ({ threadId: null, ...move }))]) {
      const failure: unknown = await system.goal
        .update({ where: { id: goal.id }, data })
        .catch((error) => error);
      expect(isForeignKeyViolation(failure), JSON.stringify(data)).toBe(true);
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
    const chat = await newChat();
    const goal = await system.goal.create({
      data: goalFor(ada, `goals-chat-gone-${suffix}`, `k-chat-gone-${suffix}`, chat),
    });

    // Account deletion removes a member's private rows with this statement.
    const deleted = await system.$transaction((tx) =>
      tx.thread.deleteMany({
        where: { id: chat.threadId, memberUserId: ada.userId, spaceId: { notIn: [] } },
      }),
    );
    expect(deleted.count).toBe(1);

    const kept = await readElsewhere((client) =>
      client.goal.findUniqueOrThrow({ where: { id: goal.id } }),
    );
    expect(kept).toMatchObject({
      threadId: null,
      botId: chat.botId,
      ownerId: ada.userId,
      membershipId: ada.membershipId,
      phase: "idle",
    });
  });

  it("keeps the goal when the bot is deleted", async () => {
    const chat = await newChat();
    const goal = await system.goal.create({
      data: goalFor(ada, `goals-bot-gone-${suffix}`, `k-bot-gone-${suffix}`, chat),
    });

    // Bot deletion takes the member chats with it.
    await system.bot.delete({ where: { id: chat.botId } });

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

  it("lets a member remove their own chat and bot once a goal exists", async () => {
    const asAda = { spaceId: space, userId: ada.userId };
    const chat = await newChat();
    const botsChat = await newChat();
    const chatGoal = await system.goal.create({
      data: goalFor(ada, `goals-own-chat-${suffix}`, `k-own-chat-${suffix}`, chat),
    });
    const botGoal = await system.goal.create({
      data: goalFor(ada, `goals-own-bot-${suffix}`, `k-own-bot-${suffix}`, botsChat),
    });

    await runAsTenant(asAda, () => prisma.thread.delete({ where: { id: chat.threadId } }));
    await runAsTenant(asAda, () => prisma.bot.delete({ where: { id: botsChat.botId } }));

    expect(
      await readElsewhere((client) =>
        client.goal.findUniqueOrThrow({ where: { id: chatGoal.id } }),
      ),
    ).toMatchObject({ threadId: null, botId: chat.botId, ownerId: ada.userId, phase: "idle" });
    expect(
      await readElsewhere((client) => client.goal.findUniqueOrThrow({ where: { id: botGoal.id } })),
    ).toMatchObject({ threadId: null, botId: null, ownerId: ada.userId, phase: "idle" });
  });

  it("lets the same member use one creation key in each of her Spaces", async () => {
    const creationKey = `k-two-spaces-${suffix}`;
    await system.goal.create({ data: goalFor(ada, `goals-key-here-${suffix}`, creationKey) });
    await system.goal.create({
      data: {
        ...goalFor(ada, `goals-key-there-${suffix}`, creationKey, adaElsewhere),
        spaceId: otherSpace,
        membershipId: adaMembershipElsewhere,
      },
    });

    expect(
      await readElsewhere((client) =>
        client.goal.count({ where: { ownerId: ada.userId, creationKey } }),
      ),
    ).toBe(2);
  });

  it("refuses a goal whose generation, revision, grant epoch or sequence is not positive", async () => {
    for (const counter of ["generation", "revision", "grantEpoch", "nextSeq"]) {
      const goal = goalFor(ada, `goals-zero-${counter}-${suffix}`, `k-zero-${counter}-${suffix}`);
      const failure: unknown = await runAsSystem(reason, () =>
        prisma.$executeRawUnsafe(
          `INSERT INTO "goals" ("id", "spaceId", "ownerId", "membershipId", "botId", "threadId",
             "creationKey", "creationHash", "instructionRef", "policyRef", "updatedAt", "${counter}")
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, CURRENT_TIMESTAMP, 0)`,
          goal.id,
          goal.spaceId,
          goal.ownerId,
          goal.membershipId,
          goal.botId,
          goal.threadId,
          goal.creationKey,
          goal.creationHash,
          goal.instructionRef,
          goal.policyRef,
        ),
      ).catch((error: unknown) => error);
      expect(String((failure as Error)?.message), counter).toMatch(/violates check constraint/);
    }
    expect(
      await runAsSystem(reason, () => prisma.goal.count({ where: { id: { contains: `-zero-` } } })),
    ).toBe(0);
  });

  it("starts a goal written without its version columns at generation 1 and checkpoint 0", async () => {
    const goal = goalFor(ada, `goals-sql-${suffix}`, `k-sql-${suffix}`);

    // A system transaction that skips the ORM, so the database alone supplies what it leaves out.
    await system.$transaction(
      (tx) => tx.$executeRaw`
      INSERT INTO "goals" ("id", "spaceId", "ownerId", "membershipId", "botId", "threadId",
        "creationKey", "creationHash", "instructionRef", "policyRef", "updatedAt")
      VALUES (${goal.id}, ${goal.spaceId}, ${goal.ownerId}, ${goal.membershipId}, ${goal.botId},
        ${goal.threadId}, ${goal.creationKey}, ${goal.creationHash}, ${goal.instructionRef},
        ${goal.policyRef}, CURRENT_TIMESTAMP)
    `,
    );

    expect(
      await readElsewhere((client) => client.goal.findUniqueOrThrow({ where: { id: goal.id } })),
    ).toMatchObject({
      phase: "idle",
      generation: 1n,
      revision: 1n,
      grantEpoch: 1n,
      nextSeq: 1n,
      checkpointVersion: 0n,
      readVersion: null,
    });
  });

  it("deletes a member's goals with the member and leaves other members' goals", async () => {
    const cara = await newMember("cara", space);
    const removed = await system.goal.create({
      data: goalFor(cara, `goals-cara-${suffix}`, `k-cara-${suffix}`, cara),
    });
    const kept = await system.goal.create({
      data: goalFor(ada, `goals-ada-here-${suffix}`, `k-ada-here-${suffix}`),
    });

    await expect(system.user.delete({ where: { id: cara.userId } })).resolves.toMatchObject({
      id: cara.userId,
    });

    const left = await readElsewhere((client) =>
      client.goal.findMany({ where: { id: { in: [removed.id, kept.id] } } }),
    );
    expect(left.map((row) => row.id)).toEqual([kept.id]);
  });

  it("deletes a Space's goals with the Space and leaves other Spaces' goals", async () => {
    const gone = `goals-space-gone-${suffix}`;
    await system.space.create({ data: { id: gone, organizationId: organization, name: "Gone" } });
    const dina = await newMember("dina", gone);
    const removed = await system.goal.create({
      data: { ...goalFor(dina, `goals-dina-${suffix}`, `k-dina-${suffix}`, dina), spaceId: gone },
    });
    const kept = [
      await system.goal.create({
        data: goalFor(ada, `goals-ada-kept-${suffix}`, `k-ada-kept-${suffix}`),
      }),
      await system.goal.create({
        data: {
          ...goalFor(ada, `goals-ada-there-${suffix}`, `k-ada-there-${suffix}`, adaElsewhere),
          spaceId: otherSpace,
          membershipId: adaMembershipElsewhere,
        },
      }),
    ];

    await expect(system.space.delete({ where: { id: gone } })).resolves.toMatchObject({ id: gone });

    const left = await readElsewhere((client) =>
      client.goal.findMany({ where: { id: { in: [removed.id, ...kept.map((goal) => goal.id)] } } }),
    );
    expect(left.map((row) => row.id).sort()).toEqual(kept.map((goal) => goal.id).sort());
  });

  it("lets the owner read her own goal while the request role stays read-only", async () => {
    const chat = await newChat();
    const own = await system.goal.create({
      data: goalFor(ada, `goals-tenant-own-${suffix}`, `k-tenant-own-${suffix}`, chat),
    });
    const ownRows = { id: own.id };
    const asAda = { spaceId: space, userId: ada.userId };
    const asBea = { spaceId: space, userId: bea.userId };

    // No identity reads nothing; Ada reads her row, and Bea in the same Space reads none.
    expect(await prisma.goal.findMany({ where: ownRows })).toEqual([]);
    expect(drainUnscopedDatabaseAccess()).toContainEqual(
      expect.stringMatching(/^Goal\.findMany\n/),
    );
    expect(await runAsTenant(asAda, () => prisma.goal.count({ where: ownRows }))).toBe(1);
    expect(await runAsTenant(asBea, () => prisma.goal.count({ where: ownRows }))).toBe(0);
    expect(await runAsTenant(asBea, () => prisma.goal.findMany({ where: ownRows }))).toEqual([]);

    // The request role cannot write, even the owner, and a rejected write leaves nothing behind.
    const rejectedKey = `k-tenant-denied-${suffix}`;
    await expect(
      runAsTenant(asAda, () =>
        prisma.goal.create({
          data: goalFor(ada, `goals-tenant-${suffix}`, rejectedKey),
        }),
      ),
    ).rejects.toThrow(/row-level security/);
    expect(
      await runAsTenant(asAda, () =>
        prisma.goal.updateMany({ where: ownRows, data: { phase: "ready" } }),
      ),
    ).toEqual({ count: 0 });
    expect(await runAsTenant(asAda, () => prisma.goal.deleteMany({ where: ownRows }))).toEqual({
      count: 0,
    });

    expect(await readElsewhere((client) => client.goal.findMany({ where: ownRows }))).toEqual([
      expect.objectContaining({
        phase: "idle",
        ownerId: ada.userId,
        membershipId: ada.membershipId,
        threadId: chat.threadId,
        revision: 1n,
      }),
    ]);
    expect(
      await readElsewhere((client) => client.goal.count({ where: { creationKey: rejectedKey } })),
    ).toBe(0);
  });
});
