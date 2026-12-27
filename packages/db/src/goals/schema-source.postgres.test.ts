import { randomUUID } from "node:crypto";
import { deferred } from "@rakazo/core/test-async";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PrismaClient } from "../database/client.js";
import { createDb } from "../database/client.js";
import {
  isForeignKeyViolation,
  isRecordNotFound,
  isUniqueViolation,
} from "../database/prisma-errors.js";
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

type Chat = { spaceId: string; botId: string };
type Member = { userId: string; membershipId: string; threadId: string };
type Binding = {
  goalId: string;
  sourceId: string;
  bindingRef: string;
  routineId: string | null;
  ruleRef: string | null;
  replayUntil: Date | null;
  epoch: bigint;
  mode: string;
  cursorVersion: bigint;
  cursorRef: string | null;
  enabled: boolean;
};

/** Every column of the table: the cursor and the rules are references, never their content. */
const COLUMNS = [
  "bindingRef",
  "cursorRef",
  "cursorVersion",
  "enabled",
  "epoch",
  "goalId",
  "mode",
  "replayThrough",
  "replayUntil",
  "routineId",
  "ruleRef",
  "sourceId",
];

describePostgres("goal sources (PostgreSQL)", () => {
  const suffix = randomUUID();
  const organization = `goal-source-org-${suffix}`;
  const space = `goal-source-space-${suffix}`;
  const otherSpace = `goal-source-other-${suffix}`;
  const reason = "goal source test";
  let runtime: ReturnType<typeof createDb>;
  let owner: ReturnType<typeof createDb>;
  let prisma: PrismaClient;
  let system: PrismaClient;
  let shared = "";
  let spare = "";
  let faraway = "";
  let watch = "";
  let ada: Member;
  let bea: Member;
  const userIds: string[] = [];
  const goal = (name: string) => `goal-source-${name}-${suffix}`;
  const firstGoal = goal("first");
  const secondGoal = goal("second");
  const beaGoal = goal("bea");
  const farGoal = goal("far");

  const binding = (goalId: string, sourceId: string, extra: Partial<Binding> = {}): Binding => ({
    goalId,
    sourceId,
    bindingRef: shared,
    routineId: null,
    ruleRef: null,
    replayUntil: null,
    epoch: 1n,
    mode: "delta",
    cursorVersion: 0n,
    cursorRef: null,
    enabled: true,
    ...extra,
  });
  const key = (goalId: string, sourceId: string) => ({
    goalId_sourceId: { goalId, sourceId },
  });
  const as = (member: Member) => ({ spaceId: space, userId: member.userId });
  const home: Chat = { spaceId: space, botId: "" };
  const goalFor = (member: Member, id: string, chat: Chat = home) => ({
    id,
    spaceId: chat.spaceId,
    ownerId: member.userId,
    membershipId: member.membershipId,
    botId: chat.botId,
    threadId: member.threadId,
    creationKey: `k-${id}`,
    creationHash: `hash-${id}`,
    instructionRef: `instruction-${id}`,
    policyRef: `policy-${id}`,
  });
  const addMember = async (name: string): Promise<{ userId: string }> => {
    const userId = `goal-source-${name}-${suffix}`;
    userIds.push(userId);
    const data = { id: randomUUID(), organizationId: organization, userId, role: "owner" };
    await system.user.create({
      data: { id: userId, name, email: `${userId}@example.test`, emailVerified: false },
    });
    await system.member.create({ data: { ...data, createdAt: new Date() } });
    return { userId };
  };
  const addMembership = async (user: { userId: string }, chat: Chat): Promise<Member> => {
    const membership = await system.spaceMember.create({
      data: {
        id: randomUUID(),
        organizationId: organization,
        spaceId: chat.spaceId,
        userId: user.userId,
        role: "owner",
        createdAt: new Date(),
      },
    });
    const thread = await system.thread.create({
      data: {
        spaceId: chat.spaceId,
        userId: user.userId,
        memberBotId: chat.botId,
        memberUserId: user.userId,
      },
    });
    return { userId: user.userId, membershipId: membership.id, threadId: thread.id };
  };
  const addConnection = (inSpace: string, displayName: string) =>
    system.connection.create({
      data: {
        spaceId: inSpace,
        userId: ada.userId,
        connectorId: "mail",
        provider: "imap",
        displayName,
        status: "connected",
      },
      select: { id: true },
    });
  const addRoutine = (name: string) =>
    system.routine.create({
      data: {
        spaceId: space,
        botId: home.botId,
        userId: ada.userId,
        name,
        prompt: `Prompt of ${name}`,
        crons: [],
      },
      select: { id: true },
    });

  // The stored rows, read from the table owner's connection on a second pool.
  const storedCount = (goalId: string) =>
    runAsSystem(reason, () => owner.prisma.goalSource.count({ where: { goalId } }));
  const cursor = (goalId: string, sourceId: string) =>
    runAsSystem(reason, () =>
      owner.prisma.goalSource.findUnique({
        where: key(goalId, sourceId),
        select: {
          bindingRef: true,
          routineId: true,
          epoch: true,
          cursorVersion: true,
          cursorRef: true,
          enabled: true,
        },
      }),
    );
  const spaceOf = (connectionId: string) =>
    runAsSystem(reason, () =>
      owner.prisma.connection.findUnique({
        where: { id: connectionId },
        select: { spaceId: true },
      }),
    );
  // A connection of the whole organization belongs to no Space. The policies on connections let
  // a member turn one of her Space into it, and from there bring it into any Space of hers.
  const widen = (client: PrismaClient, connectionId: string) => client.$executeRaw`
    UPDATE "connections" SET "spaceId" = NULL, "userId" = NULL, "organizationId" = ${organization}
    WHERE "id" = ${connectionId}`;
  // A raw statement reports a refusal as its SQLSTATE under the driver error.
  const moveRefused = (error: unknown) => {
    const raw = error as {
      message?: string;
      meta?: { driverAdapterError?: { cause?: { originalCode?: string } } };
    };
    return (
      raw.meta?.driverAdapterError?.cause?.originalCode === "23503" &&
      /bound to a goal must be in the Space of that goal/.test(raw.message ?? "")
    );
  };
  // Whether a statement is still waiting to end, be that well or badly.
  const stillWaiting = (settled: Promise<unknown>) =>
    Promise.race([
      settled.then(
        () => "settled",
        () => "settled",
      ),
      new Promise<string>((resolve) => setTimeout(() => resolve("waiting"), 300)),
    ]);

  beforeAll(async () => {
    runtime = createDb(runtimeUrl!);
    owner = createDb(migrationUrl!);
    prisma = runtime.prisma;
    system = asSystem(prisma);
    await system.organization.create({
      data: { id: organization, name: "Goal sources", slug: organization, createdAt: new Date() },
    });
    await system.space.create({
      data: { id: space, organizationId: organization, name: "Goals" },
    });
    const adaUser = await addMember("ada");
    const beaUser = await addMember("bea");
    home.botId = (
      await system.bot.create({
        data: { spaceId: space, userId: adaUser.userId, name: "Planner", color: "blue" },
      })
    ).id;
    ada = await addMembership(adaUser, home);
    bea = await addMembership(beaUser, home);
    // Ada also belongs to a second Space, with a chat and a connection of her own there.
    await system.space.create({
      data: { id: otherSpace, organizationId: organization, name: "Other" },
    });
    const away: Chat = {
      spaceId: otherSpace,
      botId: (
        await system.bot.create({
          data: {
            spaceId: otherSpace,
            userId: adaUser.userId,
            name: "Planner away",
            color: "blue",
          },
        })
      ).id,
    };
    const awayMember = await addMembership(adaUser, away);
    shared = (await addConnection(space, "Inbox")).id;
    spare = (await addConnection(space, "Archive")).id;
    faraway = (await addConnection(otherSpace, "Elsewhere")).id;
    watch = (await addRoutine("Watch the inbox")).id;
    await system.goal.create({ data: goalFor(ada, firstGoal) });
    await system.goal.create({ data: goalFor(ada, secondGoal) });
    await system.goal.create({ data: goalFor(bea, beaGoal) });
    await system.goal.create({ data: goalFor(awayMember, farGoal, away) });
    // Goals of one Space read one connection: the first reads it for a routine and has moved, the
    // others have just been bound, one of them for another member.
    await system.goalSource.createMany({
      data: [
        binding(firstGoal, "feed", { routineId: watch, cursorVersion: 3n, cursorRef: "opaque-3" }),
        binding(secondGoal, "feed", { mode: "append" }),
        binding(beaGoal, "feed", { mode: "snapshot" }),
      ],
    });
  });

  afterAll(async () => {
    if (!prisma) return;
    try {
      await system.goal.deleteMany({ where: { spaceId: space } });
      await system.organization.deleteMany({ where: { id: organization } });
      await system.user.deleteMany({ where: { id: { in: userIds } } });
    } finally {
      await runtime.prisma.$disconnect();
      await runtime.pool.end();
      await owner.prisma.$disconnect();
      await owner.pool.end();
    }
  });

  it("keeps one row per goal and source, with the cursor of each goal apart", async () => {
    expect(await cursor(firstGoal, "feed")).toEqual({
      bindingRef: shared,
      routineId: watch,
      epoch: 1n,
      cursorVersion: 3n,
      cursorRef: "opaque-3",
      enabled: true,
    });
    expect(await cursor(secondGoal, "feed")).toEqual({
      bindingRef: shared,
      routineId: null,
      epoch: 1n,
      cursorVersion: 0n,
      cursorRef: null,
      enabled: true,
    });

    await system.goalSource.update({
      where: key(firstGoal, "feed"),
      data: { cursorVersion: 4n, cursorRef: "opaque-4" },
    });
    expect(await cursor(firstGoal, "feed")).toMatchObject({
      cursorVersion: 4n,
      cursorRef: "opaque-4",
    });
    expect(await cursor(secondGoal, "feed")).toMatchObject({
      cursorVersion: 0n,
      cursorRef: null,
    });
    // The same source of one goal has no second row.
    await expect(system.goalSource.create({ data: binding(firstGoal, "feed") })).rejects.toSatisfy(
      isUniqueViolation,
    );
  });

  it("binds a routine to one source only, and leaves that source as it was on a refusal", async () => {
    const first = await cursor(firstGoal, "feed");
    const secondBefore = await storedCount(secondGoal);
    const again = binding(secondGoal, "mail", { routineId: watch });
    // The other goal, and a second source of the same goal, are both a second owner.
    await expect(system.goalSource.create({ data: again })).rejects.toSatisfy(isUniqueViolation);
    await expect(
      system.goalSource.create({ data: binding(firstGoal, "mail", { routineId: watch }) }),
    ).rejects.toSatisfy(isUniqueViolation);
    // A refused binding takes the rest of its transaction with it.
    await expect(
      system.$transaction(async (tx) => {
        await tx.goalSource.update({
          where: key(firstGoal, "feed"),
          data: { cursorVersion: 99n, cursorRef: "opaque-99" },
        });
        await tx.goalSource.create({ data: again });
      }),
    ).rejects.toSatisfy(isUniqueViolation);
    expect(await cursor(firstGoal, "feed")).toEqual(first);
    expect(await storedCount(secondGoal)).toBe(secondBefore);

    // A routine is named by its id, or left out: several sources may leave it out.
    await system.goalSource.create({ data: binding(secondGoal, "mail", { bindingRef: spare }) });
    for (const routineId of ["", `missing-${suffix}`]) {
      await expect(
        system.goalSource.create({ data: binding(secondGoal, "ghost", { routineId }) }),
        routineId,
      ).rejects.toSatisfy(isForeignKeyViolation);
    }
    expect(await storedCount(secondGoal)).toBe(secondBefore + 1);

    // Once its source is gone, the routine is free for the next goal.
    const brief = (await addRoutine("Write the digest")).id;
    await system.goalSource.create({
      data: binding(firstGoal, "digest", { bindingRef: spare, routineId: brief }),
    });
    await system.goalSource.delete({ where: key(firstGoal, "digest") });
    await system.goalSource.create({
      data: binding(secondGoal, "digest", { bindingRef: spare, routineId: brief }),
    });
    expect(await cursor(secondGoal, "digest")).toMatchObject({ routineId: brief });
  });

  it("keeps one source when two sessions bind one routine at once", async () => {
    const contended = (await addRoutine("Contended")).id;
    const inserted = deferred();
    const committed = deferred();
    const winner = system.$transaction(async (tx) => {
      await tx.goalSource.create({
        data: binding(firstGoal, "race", { bindingRef: spare, routineId: contended }),
      });
      inserted.resolve();
      await committed.promise;
    });
    await inserted.promise;
    // Its refusal is expected from the start, so none of it goes unhandled while we wait.
    const loser = expect(
      system.$transaction((tx) =>
        tx.goalSource.create({
          data: binding(secondGoal, "race", { bindingRef: spare, routineId: contended }),
        }),
      ),
    ).rejects.toSatisfy(isUniqueViolation);
    committed.resolve();

    await expect(winner).resolves.toBeUndefined();
    await loser;
    expect(await cursor(firstGoal, "race")).toMatchObject({ routineId: contended });
    expect(await cursor(secondGoal, "race")).toBeNull();
  });

  it("refuses a connection that is not in the Space of its goal, and writes nothing", async () => {
    const before = await storedCount(firstGoal);
    const first = await cursor(firstGoal, "feed");
    // A connection of the whole organization belongs to no single Space, so it cannot be bound.
    const organizationWide = (
      await system.connection.create({
        data: {
          spaceId: null,
          userId: null,
          organizationId: organization,
          connectorId: "mail",
          provider: "imap",
          displayName: "Company inbox",
          status: "connected",
        },
        select: { id: true },
      })
    ).id;
    for (const bindingRef of [faraway, `missing-${suffix}`, organizationWide]) {
      await expect(
        system.goalSource.create({ data: binding(firstGoal, "elsewhere", { bindingRef }) }),
        bindingRef,
      ).rejects.toSatisfy(isForeignKeyViolation);
    }
    // The refusal is the Space rule itself, in its own words.
    await expect(
      system.$executeRaw`INSERT INTO "goal_sources" ("goalId", "sourceId", "bindingRef", "mode")
        VALUES (${firstGoal}, 'elsewhere', ${faraway}, 'append')`,
    ).rejects.toThrow(/Space of its goal/);
    // Moving a bound source to a connection of another Space would start it over: refused as a whole.
    await expect(
      system.$transaction(async (tx) => {
        await tx.goalSource.update({
          where: key(firstGoal, "feed"),
          data: {
            bindingRef: faraway,
            epoch: { increment: 1n },
            cursorVersion: 0n,
            cursorRef: null,
          },
        });
      }),
    ).rejects.toSatisfy(isForeignKeyViolation);
    // Moving the source to a goal of another Space is the same mismatch from the other side.
    await expect(
      system.goalSource.update({ where: key(firstGoal, "feed"), data: { goalId: farGoal } }),
    ).rejects.toSatisfy(isForeignKeyViolation);
    expect(await cursor(firstGoal, "feed")).toEqual(first);
    expect(await storedCount(firstGoal)).toBe(before);
    expect(await storedCount(farGoal)).toBe(0);
  });

  it("keeps a connection that a source names in the Space of that source's goal", async () => {
    const first = await cursor(firstGoal, "feed");
    const move = (connectionId: string) =>
      runAsSystem(
        reason,
        () => owner.prisma.$executeRaw`
          UPDATE "connections" SET "spaceId" = ${otherSpace} WHERE "id" = ${connectionId}`,
      );

    // The table owner may write any table, so only the trigger stands in the way.
    await expect(move(shared)).rejects.toSatisfy(moveRefused);
    expect(await spaceOf(shared)).toEqual({ spaceId: space });
    expect(await cursor(firstGoal, "feed")).toEqual(first);
    // A connection of the whole organization is in no Space at all, which is just as far.
    await expect(runAsSystem(reason, () => widen(owner.prisma, shared))).rejects.toSatisfy(
      moveRefused,
    );
    // The request login in a system context writes the way the product does.
    await expect(
      runAsSystem(reason, () =>
        prisma.connection.update({
          where: { id: shared },
          data: { spaceId: null, userId: null, organizationId: organization },
        }),
      ),
    ).rejects.toSatisfy(isForeignKeyViolation);
    expect(await spaceOf(shared)).toEqual({ spaceId: space });
    // A connection that no source names may move.
    const loose = (await addConnection(space, "Loose")).id;
    await move(loose);
    expect(await spaceOf(loose)).toEqual({ spaceId: otherSpace });
  });

  it("keeps a bound connection in its Space for a member who cannot read the goal", async () => {
    // Ada owns a connection that only a goal of Bea names. Neither Ada nor a third member can
    // read that goal, so to their own eyes the connection has no binding.
    const hidden = (await addConnection(space, "Hidden")).id;
    const loose = (await addConnection(space, "Unbound")).id;
    const cara = await addMembership(await addMember("cara"), home);
    await system.goal.create({ data: goalFor(bea, goal("bea-hidden")) });
    await system.goalSource.create({
      data: binding(goal("bea-hidden"), "hidden", { bindingRef: hidden }),
    });

    // The policies alone let a member do this much.
    await expect(runAsTenant(as(cara), () => widen(prisma, loose))).resolves.toBe(1);
    expect(await spaceOf(loose)).toEqual({ spaceId: null });
    // Whoever asks, and whatever she may read, the bound connection stays.
    for (const member of [ada, bea, cara]) {
      await expect(
        runAsTenant(as(member), () => widen(prisma, hidden)),
        member.userId,
      ).rejects.toSatisfy(moveRefused);
    }
    expect(await spaceOf(hidden)).toEqual({ spaceId: space });
  });

  it("refuses a connection that takes the id of one a source names into another Space", async () => {
    // A member may delete her connection while a goal reads it, and the source stays. Taking the
    // id back in another Space would move that binding without a move.
    const taken = (await addConnection(space, "Taken")).id;
    await system.goalSource.create({ data: binding(secondGoal, "taken", { bindingRef: taken }) });
    const connection = (id: string, spaceId: string | null) => ({
      id,
      spaceId,
      userId: spaceId === null ? null : ada.userId,
      organizationId: spaceId === null ? organization : null,
      connectorId: "mail",
      provider: "imap",
      displayName: "Taken back",
      status: "connected",
    });
    const away = { spaceId: otherSpace, userId: ada.userId };

    await runAsTenant(as(ada), () => prisma.connection.delete({ where: { id: taken } }));
    expect(await cursor(secondGoal, "taken")).toMatchObject({ bindingRef: taken });
    // For another Space of hers, or for the whole organization.
    for (const spaceId of [otherSpace, null]) {
      await expect(
        runAsTenant(away, () => prisma.connection.create({ data: connection(taken, spaceId) })),
        spaceId ?? "organization",
      ).rejects.toSatisfy(isForeignKeyViolation);
    }
    expect(await spaceOf(taken)).toBeNull();
    // A rename onto the id is the same by another statement.
    const there = (await addConnection(otherSpace, "Elsewhere too")).id;
    await expect(
      runAsTenant(away, () =>
        prisma.connection.update({ where: { id: there }, data: { id: taken } }),
      ),
    ).rejects.toSatisfy(isForeignKeyViolation);
    expect(await spaceOf(there)).toEqual({ spaceId: otherSpace });
    // The table owner is held to it too.
    await expect(
      runAsSystem(reason, () =>
        owner.prisma.connection.create({ data: connection(taken, otherSpace) }),
      ),
    ).rejects.toSatisfy(isForeignKeyViolation);
    // In the Space of the goal it is only the same connection again.
    await system.connection.create({ data: connection(taken, space) });
    expect(await spaceOf(taken)).toEqual({ spaceId: space });
  });

  it("keeps the mode, the epoch and the cursor version within their bounds", async () => {
    for (const [field, value] of [
      ["mode", "realtime"],
      ["epoch", 0n],
      ["cursorVersion", -1n],
    ] as const) {
      await expect(
        system.goalSource.create({ data: binding(firstGoal, `bad-${field}`, { [field]: value }) }),
        field,
      ).rejects.toThrow(/check constraint/);
    }
    for (const mode of ["append", "snapshot", "delta"]) {
      await system.goalSource.create({
        data: binding(secondGoal, mode, { mode, bindingRef: shared }),
      });
    }

    // A source names its goal, itself, its connection and its mode. The rest has a default.
    const bare = goal("bare");
    await system.goal.create({ data: goalFor(ada, bare) });
    const source = { goalId: bare, sourceId: "feed", bindingRef: shared, mode: "append" };
    const insert = (row: Record<string, unknown>) => {
      const columns = Object.keys(row);
      return system.$executeRawUnsafe(
        `INSERT INTO "goal_sources" (${columns.map((column) => `"${column}"`).join(", ")})
         VALUES (${columns.map((_, index) => `$${index + 1}`).join(", ")})`,
        ...Object.values(row),
      );
    };
    for (const column of Object.keys(source)) {
      const incomplete = Object.fromEntries(
        Object.entries(source).filter(([name]) => name !== column),
      );
      // A row that names no goal is stopped by the Space rule before the constraint.
      await expect(insert(incomplete), column).rejects.toThrow(
        /null value in column|Space of its goal/,
      );
    }
    expect(await storedCount(bare)).toBe(0);
    await insert(source);
    expect(await cursor(bare, "feed")).toEqual({
      bindingRef: shared,
      routineId: null,
      epoch: 1n,
      cursorVersion: 0n,
      cursorRef: null,
      enabled: true,
    });
  });

  it("lets the request role read the sources of the goals it may read, and write none", async () => {
    const before = await storedCount(firstGoal);
    const visible = (member: Member, goalId: string) =>
      runAsTenant(as(member), () =>
        prisma.goalSource.findMany({ where: { goalId }, select: { sourceId: true } }),
      );
    const own = (await visible(ada, firstGoal)).map((row) => row.sourceId);
    expect(own).toContain("feed");
    expect(await visible(bea, firstGoal)).toEqual([]);
    expect((await visible(bea, beaGoal)).map((row) => row.sourceId)).toEqual(["feed"]);
    // The same member in another Space of hers is another tenant to these sources.
    expect(
      await runAsTenant({ spaceId: otherSpace, userId: ada.userId }, () =>
        prisma.goalSource.count({ where: { goalId: firstGoal } }),
      ),
    ).toBe(0);
    // A system context on the same login reads any goal's sources.
    expect(
      await runAsSystem(reason, () => prisma.goalSource.count({ where: { goalId: firstGoal } })),
    ).toBe(before);

    const where = key(firstGoal, "feed");
    await expect(
      runAsTenant(as(ada), () => prisma.goalSource.update({ where, data: { cursorVersion: 99n } })),
    ).rejects.toSatisfy(isRecordNotFound);
    await expect(
      runAsTenant(as(ada), () => prisma.goalSource.deleteMany({ where: { goalId: firstGoal } })),
    ).resolves.toEqual({ count: 0 });
    await expect(
      runAsTenant(as(ada), () => prisma.goalSource.create({ data: binding(firstGoal, "hers") })),
    ).rejects.toThrow(/violates row-level security/);
    // A binding that is sound, only in a Space she is not speaking from, is stopped by the policy
    // alone and told so: the Space rule speaks only for a real mismatch, whatever she may read.
    await expect(
      runAsTenant(as(ada), () =>
        prisma.goalSource.create({
          data: binding(farGoal, "elsewhere", { bindingRef: faraway }),
        }),
      ),
    ).rejects.toThrow(/violates row-level security/);
    // An upsert that finds the row still has no row it may update.
    await expect(
      runAsTenant(as(ada), () =>
        prisma.goalSource.upsert({
          where,
          create: binding(firstGoal, "hers"),
          update: { enabled: false },
        }),
      ),
    ).rejects.toSatisfy(isRecordNotFound);
    // A plain INSERT has no RETURNING for the read policy to catch, so the policy must hold.
    await expect(
      runAsTenant(
        as(ada),
        () => prisma.$executeRaw`
          INSERT INTO "goal_sources" ("goalId", "sourceId", "bindingRef", "mode")
          VALUES (${firstGoal}, 'plain', ${shared}, 'append')`,
      ),
    ).rejects.toThrow(/row-level security/);
    expect(
      await runAsTenant(
        as(ada),
        () => prisma.$executeRaw`UPDATE "goal_sources" SET "enabled" = false`,
      ),
    ).toBe(0);
    expect(await cursor(firstGoal, "feed")).toMatchObject({ enabled: true });
    expect(await storedCount(firstGoal)).toBe(before);

    // A wipe of the whole table skips row policies, so the runtime login holds no privilege
    // for it: the migration grants none and provisioning grants only the four row commands.
    const [privilege] = await prisma.$queryRaw<{ allowed: boolean }[]>`
      SELECT has_table_privilege(current_user, 'goal_sources', 'TRUNCATE') AS "allowed"`;
    expect(privilege!.allowed).toBe(false);

    // Unscoped access reaches nothing and is logged.
    expect(await prisma.goalSource.findMany({ where: { goalId: firstGoal } })).toEqual([]);
    expect(drainUnscopedDatabaseAccess()).toContainEqual(
      expect.stringMatching(/^GoalSource\.findMany\n/),
    );
  });

  it("ignores a bypass that a tenant session turns on itself, without the key", async () => {
    // Another member's source is in the table for the flag to uncover.
    expect(await storedCount(beaGoal)).toBeGreaterThan(0);
    const client = await runtime.pool.connect();
    try {
      // What SQL run for a member could do to its own session, with no key and with a guess.
      for (const keyGuess of ["", "guess"]) {
        await client.query(
          "SELECT set_config('app.space_id', $1, false), set_config('app.user_id', $2, false), set_config('app.rls_bypass', 'on', false), set_config('app.rls_bypass_key', $3, false)",
          [space, ada.userId, keyGuess],
        );
        // Straight from the table: a join to goals would hide behind that table's own policies.
        const visible = await client.query<{ count: number }>(
          `SELECT count(*)::int AS count FROM "goal_sources"`,
        );
        const own = await client.query<{ count: number }>(
          `SELECT count(*)::int AS count FROM "goal_sources" s
           JOIN "goals" g ON g.id = s."goalId" WHERE g."ownerId" = $1`,
          [ada.userId],
        );
        expect(own.rows[0]!.count, keyGuess).toBeGreaterThan(0);
        expect(visible.rows[0]!.count, keyGuess).toBe(own.rows[0]!.count);
        await expect(
          client.query(
            `INSERT INTO "goal_sources" ("goalId", "sourceId", "bindingRef", "mode")
             VALUES ($1, 'forged', $2, 'append')`,
            [firstGoal, shared],
          ),
          keyGuess,
        ).rejects.toThrow(/row-level security/);
      }
    } finally {
      client.release(true);
    }
  });

  it("goes with its goal, and stays without its routine when the routine goes", async () => {
    const brief = (await addRoutine("Short-lived")).id;
    const doomed = goal("doomed");
    await system.goal.create({ data: goalFor(ada, doomed) });
    await system.goalSource.create({
      data: binding(doomed, "feed", { routineId: brief, bindingRef: shared }),
    });
    await system.routine.delete({ where: { id: brief } });
    expect(await cursor(doomed, "feed")).toMatchObject({ routineId: null, cursorVersion: 0n });

    await system.goal.delete({ where: { id: doomed } });
    expect(await storedCount(doomed)).toBe(0);
  });

  it("keeps references, times and 64-bit counters, and has no column for their content", async () => {
    const audited = goal("audited");
    const until = new Date("2027-03-14T12:00:00.125Z");
    await system.goal.create({ data: goalFor(ada, audited) });
    await system.goalSource.create({
      data: binding(audited, "feed", {
        ruleRef: "rule-7",
        replayUntil: until,
        cursorRef: "vault:v1/9f",
        // Past 32 bits, which the counters of a long-lived binding reach.
        epoch: 2n ** 33n,
        cursorVersion: 2n ** 34n,
      }),
    });
    const storedRow = await runAsSystem(reason, () =>
      owner.prisma.goalSource.findUnique({ where: key(audited, "feed") }),
    );
    expect(storedRow).toMatchObject({
      ruleRef: "rule-7",
      replayUntil: until,
      cursorRef: "vault:v1/9f",
      epoch: 2n ** 33n,
      cursorVersion: 2n ** 34n,
    });

    const [raw] = await owner.prisma.$queryRaw<Array<Record<string, unknown>>>`
      SELECT * FROM "goal_sources" WHERE "goalId" = ${audited}`;
    expect(Object.keys(raw!).sort()).toEqual(COLUMNS);
  });

  it("keeps the source when its connection goes, so a member can still leave", async () => {
    // Member removal deletes the connections of the member. Nothing may hold that up: the source
    // stays for review, readable and ready to pause. Only a new binding is checked again.
    const leaving = goal("leaving");
    const own = (await addConnection(space, "Leaving")).id;
    await system.goal.create({ data: goalFor(ada, leaving) });
    await system.goalSource.create({
      data: binding(leaving, "feed", { bindingRef: own, cursorVersion: 7n, cursorRef: "opaque-7" }),
    });

    await system.connection.delete({ where: { id: own } });

    expect(await cursor(leaving, "feed")).toMatchObject({ bindingRef: own, cursorVersion: 7n });
    expect(
      await runAsTenant(as(ada), () => prisma.goalSource.count({ where: { goalId: leaving } })),
    ).toBe(1);
    await system.goalSource.update({ where: key(leaving, "feed"), data: { enabled: false } });
    expect(await cursor(leaving, "feed")).toMatchObject({ enabled: false, cursorVersion: 7n });
  });

  it("makes a binding and a Space move of its connection wait for each other", async () => {
    // A binding in flight holds the connection: the move waits for it and is then refused.
    const held = (await addConnection(space, "Held")).id;
    const bound = deferred();
    const released = deferred();
    const binder = expect(
      system.$transaction(async (tx) => {
        await tx.goalSource.create({ data: binding(firstGoal, "held", { bindingRef: held }) });
        bound.resolve();
        await released.promise;
      }),
    ).resolves.toBeUndefined();
    await bound.promise;
    // Its refusal is expected from the start, so none of it goes unhandled while we wait.
    const move = expect(
      runAsSystem(
        reason,
        () => owner.prisma.$executeRaw`
          UPDATE "connections" SET "spaceId" = ${otherSpace} WHERE "id" = ${held}`,
      ),
    ).rejects.toSatisfy(moveRefused);
    // The binding holds the connection, so the move cannot end before the binding does.
    expect(await stillWaiting(move)).toBe("waiting");
    released.resolve();
    await binder;
    await move;
    expect(await spaceOf(held)).toEqual({ spaceId: space });

    // A move in flight holds the connection: the binding waits for it and then reads the new Space.
    const moving = (await addConnection(space, "Moving")).id;
    const updated = deferred();
    const finished = deferred();
    const mover = expect(
      runAsSystem(reason, () =>
        owner.prisma.$transaction(async (tx) => {
          await tx.$executeRaw`UPDATE "connections" SET "spaceId" = ${otherSpace}
            WHERE "id" = ${moving}`;
          updated.resolve();
          await finished.promise;
        }),
      ),
    ).resolves.toBeUndefined();
    await updated.promise;
    const late = expect(
      system.goalSource.create({ data: binding(firstGoal, "late", { bindingRef: moving }) }),
    ).rejects.toSatisfy(isForeignKeyViolation);
    expect(await stillWaiting(late)).toBe("waiting");
    finished.resolve();
    await mover;
    await late;
    expect(await cursor(firstGoal, "late")).toBeNull();
    expect(await spaceOf(moving)).toEqual({ spaceId: otherSpace });
  });
});
