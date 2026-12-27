import { randomUUID } from "node:crypto";
import { ClientError } from "@rakazo/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PrismaClient } from "../database/client.js";
import { createDb } from "../database/client.js";
import { asSystem, runAsSystem, runAsTenant } from "../database/row-security.js";
import { IsolationError } from "../database/scope.js";
import type { GoalListFilter, GoalListItem, GoalListPage } from "./list.js";
import { InvalidCursorError, listGoals } from "./list.js";
import type { GoalSession } from "./scope.js";

const databaseUrl = process.env.DATABASE_URL;
const describePostgres = process.env.VERIFY_DATABASE && databaseUrl ? describe : describe.skip;

type Member = { userId: string; membershipId: string; threadId: string };
type Chat = { botId: string; threadId: string };
type CursorPayload = {
  v: number;
  u: string;
  s: string;
  f: string;
  p: number;
  t: string;
  i: string;
};

describePostgres("listGoals (PostgreSQL)", () => {
  const suffix = randomUUID();
  const organization = `goal-list-org-${suffix}`;
  const space = `goal-list-space-${suffix}`;
  const otherSpace = `goal-list-other-${suffix}`;
  const reason = "goal list test";
  const at = (minutes: number): Date =>
    new Date(Date.parse("2026-01-15T09:00:00Z") + minutes * 60_000);
  let db: ReturnType<typeof createDb>;
  let prisma: PrismaClient;
  let system: PrismaClient;
  let botId = "";
  let ada: Member;
  let bea: Member;
  let cy: Member;
  let dee: Member;
  let fay: Member;
  let gil: Member;
  let adaOther: Member;
  let otherBotId = "";
  const userIds: string[] = [];

  const addUser = async (name: string): Promise<Member> => {
    const userId = `goal-list-${name}-${suffix}`;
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

  // A member instance in a Space, with its private chat with the Space's planner.
  const join = async (
    member: { userId: string },
    spaceId = space,
    chatBotId = botId,
  ): Promise<Member> => {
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
      data: { spaceId, userId: member.userId, memberBotId: chatBotId, memberUserId: member.userId },
    });
    return { userId: member.userId, membershipId: membership.id, threadId: thread.id };
  };

  // A private chat of the member with a new bot, leaving the member's own chat alone.
  const newChat = async (member: Member, name = "List planner"): Promise<Chat> => {
    const bot = await system.bot.create({
      data: { spaceId: space, userId: member.userId, name, color: "blue" },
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

  const addGoal = async (
    member: Member,
    fixture: {
      id?: string;
      phase?: string;
      spaceId?: string;
      chat?: Chat;
      membershipId?: string;
      revision?: bigint;
    } = {},
  ): Promise<string> => {
    const id = fixture.id ?? randomUUID();
    const chat = fixture.chat ?? { botId, threadId: member.threadId };
    await system.goal.create({
      data: {
        id,
        spaceId: fixture.spaceId ?? space,
        ownerId: member.userId,
        membershipId: fixture.membershipId ?? member.membershipId,
        botId: chat.botId,
        threadId: chat.threadId,
        creationKey: `creation-key-${id}`,
        creationHash: `creation-hash-${id}`,
        instructionRef: `instruction-${id}`,
        policyRef: `policy-${id}`,
        phase: fixture.phase ?? "idle",
        revision: fixture.revision ?? 1n,
      },
    });
    return id;
  };

  const bump = (id: string, when: Date): Promise<unknown> =>
    system.goal.update({ where: { id }, data: { updatedAt: when } });

  const sessionOf = (member: { userId: string }, spaceId = space): GoalSession => ({
    userId: member.userId,
    spaceId,
  });

  // A list as a request runs it: inside the signed-in member's context and transaction.
  const listAs = (
    client: PrismaClient,
    session: GoalSession,
    filter: GoalListFilter,
    after: string | null,
    limit: number,
  ): Promise<GoalListPage> =>
    runAsTenant(session, () =>
      client.$transaction((tx) => listGoals(tx, session, filter, after, limit), {
        timeout: 20_000,
      }),
    );

  // The same list where row-level security is off, so the query's own visibility must hold.
  const systemListAs = (
    session: GoalSession,
    filter: GoalListFilter,
    after: string | null,
    limit: number,
  ): Promise<GoalListPage> =>
    runAsSystem(reason, () =>
      prisma.$transaction((tx) => listGoals(tx, session, filter, after, limit), {
        timeout: 20_000,
      }),
    );

  const idsOf = (page: GoalListPage): string[] => page.items.map((item) => item.id);
  const itemsOf = (page: GoalListPage): GoalListItem[] => page.items;

  // A cursor a client could assemble itself, instead of one the list issued.
  const forgedCursor = (payload: CursorPayload): string =>
    Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const cursorForAda = (over: Partial<CursorPayload>): string =>
    forgedCursor({
      v: 1,
      u: ada.userId,
      s: space,
      f: "all",
      p: 0,
      t: "2026-01-15T09:00:00.000000Z",
      i: "x",
      ...over,
    });

  // What a call refused with; a call that resolves at all fails the test.
  const refusalOf = async (work: Promise<unknown>, expected: "cursor" | "client" | "isolation") => {
    const outcome = await work.then(
      (value) => ({ refused: false as const, value }),
      (error: unknown) => ({ refused: true as const, error }),
    );
    if (!outcome.refused) {
      throw new Error(
        `expected the list to refuse but it resolved with ${JSON.stringify(outcome.value)}`,
      );
    }
    if (expected === "isolation") {
      expect(outcome.error).toBeInstanceOf(IsolationError);
      return;
    }
    if (expected === "cursor") {
      expect(outcome.error).toBeInstanceOf(InvalidCursorError);
      if (!(outcome.error instanceof InvalidCursorError)) {
        throw new Error("expected an InvalidCursorError");
      }
      expect(outcome.error.kind).toBe("BAD_REQUEST");
      expect(outcome.error.code).toBe("invalid_cursor");
      return;
    }
    expect(outcome.error).toBeInstanceOf(ClientError);
    if (!(outcome.error instanceof ClientError)) throw new Error("expected a ClientError");
    expect(outcome.error.kind).toBe("BAD_REQUEST");
  };

  beforeAll(async () => {
    db = createDb(databaseUrl!);
    prisma = db.prisma;
    system = asSystem(prisma, reason);
    const now = new Date();
    await system.organization.create({
      data: { id: organization, name: "Goal list", slug: organization, createdAt: now },
    });
    await system.space.create({ data: { id: space, organizationId: organization, name: "Goals" } });
    await system.space.create({
      data: { id: otherSpace, organizationId: organization, name: "Other" },
    });
    const adaUser = await addUser("ada");
    botId = (
      await system.bot.create({
        data: { spaceId: space, userId: adaUser.userId, name: "Planner", color: "blue" },
      })
    ).id;
    ada = await join(adaUser);
    bea = await join(await addUser("bea"));
    cy = await join(await addUser("cy"));
    dee = await join(await addUser("dee"));
    fay = await join(await addUser("fay"));
    gil = await join(await addUser("gil"));
    const otherBot = await system.bot.create({
      data: { spaceId: otherSpace, userId: adaUser.userId, name: "Other planner", color: "blue" },
    });
    otherBotId = otherBot.id;
    adaOther = await join(adaUser, otherSpace, otherBot.id);
  });

  afterAll(async () => {
    if (!prisma) return;
    try {
      await system.goal.deleteMany({ where: { spaceId: { in: [space, otherSpace] } } });
      await system.organization.deleteMany({ where: { id: organization } });
      await system.user.deleteMany({ where: { id: { in: userIds } } });
    } finally {
      await prisma.$disconnect();
      await db.pool.end();
    }
  });

  it("orders pending goals ahead of review, running and the rest across two stable pages", async () => {
    // The card's example: four goals updated at the same instant, listed two per page. The
    // pending goal's id sorts after the review goal's, so only the phase order can put it first.
    const g1 = await addGoal(ada, { id: `goal-list-a-${suffix}` });
    const g2 = await addGoal(ada, { id: `goal-list-w-${suffix}`, phase: "waiting_input" });
    const g3 = await addGoal(ada, { id: `goal-list-z-${suffix}` });
    const g4 = await addGoal(ada, { id: `goal-list-c-${suffix}`, phase: "review", revision: 3n });
    for (const id of [g1, g2, g3, g4]) await bump(id, at(0));

    const page1 = await listAs(prisma, sessionOf(ada), "all", null, 2);
    expect(itemsOf(page1)).toEqual([
      { id: g2, revision: 1n, phase: "waiting_input", displayTitle: null, updatedAt: at(0) },
      { id: g4, revision: 3n, phase: "review", displayTitle: null, updatedAt: at(0) },
    ]);
    expect(typeof page1.nextCursor).toBe("string");

    const page2 = await listAs(prisma, sessionOf(ada), "all", page1.nextCursor, 2);
    expect(itemsOf(page2)).toEqual([
      { id: g1, revision: 1n, phase: "idle", displayTitle: null, updatedAt: at(0) },
      { id: g3, revision: 1n, phase: "idle", displayTitle: null, updatedAt: at(0) },
    ]);
    expect(page2.nextCursor).toBeNull();
    expect(new Set([...idsOf(page1), ...idsOf(page2)]).size).toBe(4);

    // The same cursor read again gives the same page.
    expect(await listAs(prisma, sessionOf(ada), "all", page1.nextCursor, 2)).toEqual(page2);
  });

  it("breaks equal-standing ties by most recently updated first", async () => {
    const g3 = `goal-list-z-${suffix}`;
    await bump(g3, at(30));

    const page = await listAs(prisma, sessionOf(ada), "all", null, 50);
    expect(idsOf(page)).toEqual([
      `goal-list-w-${suffix}`,
      `goal-list-c-${suffix}`,
      g3,
      `goal-list-a-${suffix}`,
    ]);
    expect(page.nextCursor).toBeNull();
  });

  it("sorts a running goal after review and before the rest, whatever their update times", async () => {
    const idle = await addGoal(dee, { id: `goal-list-i-${suffix}` });
    const running = await addGoal(dee, { id: `goal-list-r-${suffix}`, phase: "running" });
    const review = await addGoal(dee, { id: `goal-list-v-${suffix}`, phase: "review" });
    await bump(review, at(0));
    await bump(running, at(5));
    await bump(idle, at(10));

    const page = await listAs(prisma, sessionOf(dee), "all", null, 10);
    expect(idsOf(page)).toEqual([review, running, idle]);
  });

  it("keeps taking only still-permitted rows off an old cursor after a revocation", async () => {
    const r1 = await addGoal(cy, { id: `goal-list-r1-${suffix}` });
    const r2 = await addGoal(cy, { id: `goal-list-r2-${suffix}` });
    const r3Chat = await newChat(cy);
    const r3 = await addGoal(cy, { id: `goal-list-r3-${suffix}`, chat: r3Chat });
    const r4 = await addGoal(cy, { id: `goal-list-r4-${suffix}` });
    await bump(r1, at(50));
    await bump(r2, at(40));
    await bump(r3, at(30));
    await bump(r4, at(20));

    const page1 = await listAs(prisma, sessionOf(cy), "all", null, 2);
    expect(idsOf(page1)).toEqual([r1, r2]);

    await system.thread.delete({ where: { id: r3Chat.threadId } });

    const page2 = await listAs(prisma, sessionOf(cy), "all", page1.nextCursor, 2);
    expect(page2).toEqual({
      items: [{ id: r4, revision: 1n, phase: "idle", displayTitle: null, updatedAt: at(20) }],
      nextCursor: null,
    });
    // The query itself leaves the revoked row out, with or without row-level security.
    expect(await systemListAs(sessionOf(cy), "all", page1.nextCursor, 2)).toEqual(page2);

    const fresh = await listAs(prisma, sessionOf(cy), "all", null, 50);
    expect(idsOf(fresh)).toEqual([r1, r2, r4]);
  });

  it("pages the same whatever time zone the session runs in", async () => {
    // updatedAt is stored as UTC without a zone. A cursor's instant that followed the session's
    // time zone would repeat or skip rows when a cursor from one session is read in another.
    const inZone = (zone: string, after: string | null): Promise<GoalListPage> =>
      runAsTenant(sessionOf(cy), () =>
        prisma.$transaction(
          async (tx) => {
            await tx.$executeRawUnsafe(`SET LOCAL TIME ZONE '${zone}'`);
            return listGoals(tx, sessionOf(cy), "all", after, 2);
          },
          { timeout: 20_000 },
        ),
      );
    const utcPage1 = await listAs(prisma, sessionOf(cy), "all", null, 2);
    const utcPage2 = await listAs(prisma, sessionOf(cy), "all", utcPage1.nextCursor, 2);

    expect(await inZone("America/New_York", utcPage1.nextCursor)).toEqual(utcPage2);
    const newYorkPage1 = await inZone("America/New_York", null);
    expect(newYorkPage1.nextCursor).toBe(utcPage1.nextCursor);
    expect(await listAs(prisma, sessionOf(cy), "all", newYorkPage1.nextCursor, 2)).toEqual(
      utcPage2,
    );
  });

  it("hides a goal whose chat anchor no longer names its bot, with or without RLS", async () => {
    const s1Chat = await newChat(dee);
    const s1 = await addGoal(dee, { id: `goal-list-s1-${suffix}`, chat: s1Chat });
    const s2Chat = await newChat(dee, "Second planner");
    const s2 = await addGoal(dee, { id: `goal-list-s2-${suffix}`, chat: s2Chat });

    const before = await listAs(prisma, sessionOf(dee), "all", null, 10);
    expect(idsOf(before)).toEqual(expect.arrayContaining([s1, s2]));

    const otherBot = await system.bot.create({
      data: { spaceId: space, userId: dee.userId, name: "Other planner", color: "blue" },
    });
    await system.thread.update({
      where: { id: s1Chat.threadId },
      data: { memberBotId: otherBot.id },
    });
    // A chat may keep only a helper bot, and a goal row can lose its bot; both sides NULL
    // must not read as a match.
    const helper = await system.bot.create({
      data: { spaceId: space, userId: dee.userId, name: "Helper planner", color: "blue" },
    });
    await system.thread.update({
      where: { id: s2Chat.threadId },
      data: { memberBotId: null, helperBotId: helper.id },
    });
    await system.goal.update({ where: { id: s2 }, data: { botId: null } });

    // dee's other three goals are the review, running and idle ones of the bucket test.
    const remaining = [`goal-list-v-${suffix}`, `goal-list-r-${suffix}`, `goal-list-i-${suffix}`];
    const after = await listAs(prisma, sessionOf(dee), "all", null, 10);
    expect(idsOf(after)).toEqual(remaining);
    expect(await systemListAs(sessionOf(dee), "all", null, 10)).toEqual(after);
  });

  it("pages inside one same-instant tie group by id across the page boundary", async () => {
    // Created against id order, so only the ORDER BY can put them right.
    const cc = await addGoal(gil, { id: `goal-list-x-cc-${suffix}` });
    const bb = await addGoal(gil, { id: `goal-list-x-bb-${suffix}` });
    const aa = await addGoal(gil, { id: `goal-list-x-aa-${suffix}` });
    for (const id of [cc, bb, aa]) await bump(id, at(0));

    const page1 = await listAs(prisma, sessionOf(gil), "all", null, 2);
    expect(idsOf(page1)).toEqual([aa, bb]);
    const page2 = await listAs(prisma, sessionOf(gil), "all", page1.nextCursor, 2);
    expect(idsOf(page2)).toEqual([cc]);
    expect(page2.nextCursor).toBeNull();
  });

  it("orders a large same-instant tie group by id against the heap order", async () => {
    // Inserted highest id first, so the stored order and the id order disagree.
    const ids = Array.from(
      { length: 400 },
      (_, i) => `goal-list-t-${String(999 - i).padStart(4, "0")}-${suffix}`,
    );
    for (let i = 0; i < ids.length; i += 50) {
      await system.goal.createMany({
        data: ids.slice(i, i + 50).map((id) => ({
          id,
          spaceId: space,
          ownerId: gil.userId,
          membershipId: gil.membershipId,
          botId,
          threadId: gil.threadId,
          creationKey: `creation-key-${id}`,
          creationHash: `creation-hash-${id}`,
          instructionRef: `instruction-${id}`,
          policyRef: `policy-${id}`,
          phase: "idle",
          revision: 1n,
        })),
      });
    }
    await system.goal.updateMany({ where: { ownerId: gil.userId }, data: { updatedAt: at(0) } });

    const expected = [
      ...ids,
      `goal-list-x-aa-${suffix}`,
      `goal-list-x-bb-${suffix}`,
      `goal-list-x-cc-${suffix}`,
    ].sort();
    // Five pages of at most 100 cover the 403 rows of one equal bucket and instant.
    const seen: string[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < 5; page++) {
      const result = await listAs(prisma, sessionOf(gil), "all", cursor, 100);
      expect(idsOf(result)).toEqual(expected.slice(page * 100, (page + 1) * 100));
      seen.push(...idsOf(result));
      cursor = result.nextCursor;
    }
    expect(cursor).toBeNull();
    expect(seen).toEqual(expected);
  });

  it("refuses a cursor minted for another member or another Space", async () => {
    const adaCursor = (await listAs(prisma, sessionOf(ada), "all", null, 2)).nextCursor;
    expect(typeof adaCursor).toBe("string");

    await refusalOf(listAs(prisma, sessionOf(bea), "all", adaCursor, 2), "cursor");
    await refusalOf(listAs(prisma, sessionOf(ada, otherSpace), "all", adaCursor, 2), "cursor");
  });

  it("refuses a cursor reused with another filter and unknown filters", async () => {
    const adaCursor = (await listAs(prisma, sessionOf(ada), "all", null, 2)).nextCursor;

    await refusalOf(
      listAs(prisma, sessionOf(ada), "waiting" as GoalListFilter, adaCursor, 2),
      "client",
    );
    await refusalOf(listAs(prisma, sessionOf(ada), "waiting" as GoalListFilter, null, 2), "client");
    // A cursor that says it was issued for another filter is refused under the valid filter too.
    await refusalOf(
      listAs(prisma, sessionOf(ada), "all", cursorForAda({ f: "waiting" }), 2),
      "cursor",
    );
  });

  it("refuses malformed cursors", async () => {
    await refusalOf(listAs(prisma, sessionOf(ada), "all", "not-a-cursor", 2), "cursor");
    await refusalOf(
      listAs(prisma, sessionOf(ada), "all", Buffer.from("[]").toString("base64url"), 2),
      "cursor",
    );
    // Well-formed text that is not a position this list issues.
    await refusalOf(listAs(prisma, sessionOf(ada), "all", cursorForAda({ v: 2 }), 2), "cursor");
    await refusalOf(
      listAs(prisma, sessionOf(ada), "all", cursorForAda({ t: "2026-01-15T09:00:00.000Z" }), 2),
      "cursor",
    );
    await refusalOf(listAs(prisma, sessionOf(ada), "all", cursorForAda({ i: "" }), 2), "cursor");
    await refusalOf(listAs(prisma, sessionOf(ada), "all", cursorForAda({ p: 4 }), 2), "cursor");
  });

  it("caps the page length and serves a one-row page", async () => {
    await refusalOf(listAs(prisma, sessionOf(ada), "all", null, 0), "client");
    await refusalOf(listAs(prisma, sessionOf(ada), "all", null, 101), "client");
    await refusalOf(listAs(prisma, sessionOf(ada), "all", null, 1.5), "client");
    await refusalOf(
      listAs(prisma, sessionOf(ada), "all", null, "2" as unknown as number),
      "client",
    );

    const page = await listAs(prisma, sessionOf(ada), "all", null, 1);
    expect(idsOf(page)).toEqual([`goal-list-w-${suffix}`]);
    expect(typeof page.nextCursor).toBe("string");
  });

  it("gives the owner the same page under tenant and system contexts without other members", async () => {
    const beaGoal = await addGoal(bea, { id: `goal-list-bea-${suffix}` });
    await bump(beaGoal, at(59));

    const expected = [
      `goal-list-w-${suffix}`,
      `goal-list-c-${suffix}`,
      `goal-list-z-${suffix}`,
      `goal-list-a-${suffix}`,
    ];
    const tenantPage = await listAs(prisma, sessionOf(ada), "all", null, 50);
    expect(idsOf(tenantPage)).toEqual(expected);
    const systemPage = await systemListAs(sessionOf(ada), "all", null, 50);
    expect(systemPage).toEqual(tenantPage);
    expect(idsOf(systemPage)).toEqual(expected);
  });

  it("refuses a caller whose own membership is gone, even under a system context", async () => {
    await system.spaceMember.delete({ where: { id: bea.membershipId } });

    await refusalOf(listAs(prisma, sessionOf(bea), "all", null, 10), "isolation");
    await refusalOf(systemListAs(sessionOf(bea), "all", null, 10), "isolation");
  });

  it("leaves out a goal bound to the membership a rejoining member lost", async () => {
    // A new member instance makes the caller valid again; the goal keeps the old membership.
    // The member's old chat still exists, so the new one is with another bot.
    const rejoinBot = await system.bot.create({
      data: { spaceId: space, userId: bea.userId, name: "Rejoining planner", color: "blue" },
    });
    bea = await join({ userId: bea.userId }, space, rejoinBot.id);

    expect(await listAs(prisma, sessionOf(bea), "all", null, 10)).toEqual({
      items: [],
      nextCursor: null,
    });
    expect(await systemListAs(sessionOf(bea), "all", null, 10)).toEqual({
      items: [],
      nextCursor: null,
    });
  });

  it("lists only the session's Space, and an empty member gets an empty page", async () => {
    const otherGoal = await addGoal(ada, {
      id: `goal-list-os-${suffix}`,
      spaceId: otherSpace,
      chat: { botId: otherBotId, threadId: adaOther.threadId },
      membershipId: adaOther.membershipId,
    });

    const otherPage = await listAs(prisma, sessionOf(ada, otherSpace), "all", null, 50);
    expect(idsOf(otherPage)).toEqual([otherGoal]);
    expect(await systemListAs(sessionOf(ada, otherSpace), "all", null, 50)).toEqual(otherPage);

    const fayPage = await listAs(prisma, sessionOf(fay), "all", null, 10);
    expect(fayPage).toEqual({ items: [], nextCursor: null });
  });
});
