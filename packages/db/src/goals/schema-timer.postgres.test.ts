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
  mode: string;
};
type Timer = {
  goalId: string;
  timerId: string;
  version: bigint;
  dueAt: Date;
  zone: string;
  state: string;
};

/** Every column of the table: a timer is the version and the due time of one source, nothing more. */
const COLUMNS = [
  "bindingRef",
  "dueAt",
  "goalId",
  "grantEpoch",
  "snapshotVersion",
  "sourceEpoch",
  "state",
  "timerId",
  "version",
  "zone",
];

/** The clock the due-time queries are run at, and one timer on either side of it. */
const AS_OF = new Date("2027-03-15T10:00:00.000Z");
const EARLY = new Date("2027-03-15T09:00:00.000Z");
const LATE = new Date("2027-03-15T11:00:00.000Z");

describePostgres("goal timers (PostgreSQL)", () => {
  const suffix = randomUUID();
  const organization = `goal-timer-org-${suffix}`;
  const space = `goal-timer-space-${suffix}`;
  const otherSpace = `goal-timer-other-${suffix}`;
  const reason = "goal timer test";
  let runtime: ReturnType<typeof createDb>;
  let owner: ReturnType<typeof createDb>;
  let prisma: PrismaClient;
  let system: PrismaClient;
  let shared = "";
  let faraway = "";
  let watch = "";
  let ada: Member;
  let bea: Member;
  const userIds: string[] = [];
  const goal = (name: string) => `goal-timer-${name}-${suffix}`;
  const firstGoal = goal("first");
  const secondGoal = goal("second");
  const beaGoal = goal("bea");
  const farGoal = goal("far");

  const binding = (goalId: string, sourceId: string, extra: Partial<Binding> = {}): Binding => ({
    goalId,
    sourceId,
    bindingRef: shared,
    routineId: null,
    mode: "delta",
    ...extra,
  });
  const timer = (goalId: string, timerId: string, extra: Partial<Timer> = {}): Timer => ({
    goalId,
    timerId,
    version: 1n,
    dueAt: AS_OF,
    zone: "UTC",
    state: "armed",
    ...extra,
  });
  const key = (goalId: string, sourceId: string) => ({
    goalId_sourceId: { goalId, sourceId },
  });
  const timerKey = (goalId: string, timerId: string) => ({
    goalId_timerId: { goalId, timerId },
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
    const userId = `goal-timer-${name}-${suffix}`;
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
  const stored = (goalId: string) =>
    runAsSystem(reason, () =>
      owner.prisma.goalTimer.findMany({
        where: { goalId },
        orderBy: { timerId: "asc" },
        select: { timerId: true, version: true, dueAt: true, zone: true, state: true },
      }),
    );
  const storedCount = (goalId: string) =>
    runAsSystem(reason, () => owner.prisma.goalTimer.count({ where: { goalId } }));
  const routineOf = async (goalId: string, sourceId: string) =>
    (
      await runAsSystem(reason, () =>
        owner.prisma.goalSource.findUnique({
          where: key(goalId, sourceId),
          select: { routineId: true },
        }),
      )
    )?.routineId ?? null;

  // The due-time selection of a sweep at one clock: armed, due by the clock itself included,
  // earliest first and by goal when due together.
  const due = (goalIds: string[], asOf: Date = AS_OF) =>
    runAsSystem(reason, () =>
      prisma.goalTimer.findMany({
        where: { goalId: { in: goalIds }, state: "armed", dueAt: { lte: asOf } },
        orderBy: [{ dueAt: "asc" }, { goalId: "asc" }],
        select: { goalId: true, timerId: true },
      }),
    );

  // A goal of hers with an armed timer on a source of its own at each of three times.
  const withThreeTimers = async (member: Member, id: string) => {
    await system.goal.create({ data: goalFor(member, id) });
    for (const [timerId, dueAt] of [
      ["early", EARLY],
      ["edge", AS_OF],
      ["late", LATE],
    ] as const) {
      await system.goalSource.create({ data: binding(id, timerId) });
      await system.goalTimer.create({ data: timer(id, timerId, { dueAt }) });
    }
  };
  // A goal of Ada's with one one-off source, and no timer yet.
  const fresh = async (name: string) => {
    const goalId = goal(name);
    await system.goal.create({ data: goalFor(ada, goalId) });
    await system.goalSource.create({ data: binding(goalId, "once") });
    return { goalId, timerId: "once" };
  };
  // A raw statement reports a refusal as its SQLSTATE under the driver error, with its reason.
  const refused = (pattern: RegExp) => (error: unknown) => {
    const raw = error as {
      message?: string;
      meta?: { driverAdapterError?: { cause?: { originalCode?: string } } };
    };
    return (
      raw.meta?.driverAdapterError?.cause?.originalCode === "23503" &&
      pattern.test(raw.message ?? "")
    );
  };
  const periodicRefused = refused(/needs a source without a routine/);
  const timerRefused = refused(/holds a goal timer takes no routine/);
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
      data: { id: organization, name: "Goal timers", slug: organization, createdAt: new Date() },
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
    faraway = (await addConnection(otherSpace, "Elsewhere")).id;
    watch = (await addRoutine("Watch the inbox")).id;
    // One goal with an armed timer at each side of the clock, and a periodic source that holds
    // none; a one-off source of another goal ready for a timer; and goals of another member and
    // of the other Space, each with a timer of its own.
    await withThreeTimers(ada, firstGoal);
    await system.goalSource.create({ data: binding(firstGoal, "feed", { routineId: watch }) });
    await system.goal.create({ data: goalFor(ada, secondGoal) });
    await system.goalSource.create({ data: binding(secondGoal, "once") });
    await system.goal.create({ data: goalFor(bea, beaGoal) });
    await system.goalSource.create({ data: binding(beaGoal, "followup") });
    await system.goalTimer.create({ data: timer(beaGoal, "followup", { dueAt: EARLY }) });
    await system.goal.create({ data: goalFor(awayMember, farGoal, away) });
    await system.goalSource.create({
      data: binding(farGoal, "elsewhere", { bindingRef: faraway }),
    });
    await system.goalTimer.create({ data: timer(farGoal, "elsewhere", { dueAt: EARLY }) });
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

  it("returns the armed timers due by the clock, the one due at it included, and drops a cancelled one", async () => {
    const swept = goal("swept");
    await withThreeTimers(ada, swept);

    // Two are due at the clock and one at either side of it; the equal instant is due.
    expect(await due([firstGoal])).toEqual([
      { goalId: firstGoal, timerId: "early" },
      { goalId: firstGoal, timerId: "edge" },
    ]);
    expect(await due([firstGoal], new Date(AS_OF.getTime() - 1))).toEqual([
      { goalId: firstGoal, timerId: "early" },
    ]);
    expect(await due([firstGoal], LATE)).toEqual([
      { goalId: firstGoal, timerId: "early" },
      { goalId: firstGoal, timerId: "edge" },
      { goalId: firstGoal, timerId: "late" },
    ]);
    expect(await due([swept])).toEqual([
      { goalId: swept, timerId: "early" },
      { goalId: swept, timerId: "edge" },
    ]);

    // A cancelled timer leaves the due set, and keeps its row and its due time.
    await system.goalTimer.update({
      where: timerKey(swept, "early"),
      data: { state: "cancelled" },
    });
    expect(await due([swept])).toEqual([{ goalId: swept, timerId: "edge" }]);
    expect(await stored(swept)).toEqual([
      { timerId: "early", version: 1n, dueAt: EARLY, zone: "UTC", state: "cancelled" },
      { timerId: "edge", version: 1n, dueAt: AS_OF, zone: "UTC", state: "armed" },
      { timerId: "late", version: 1n, dueAt: LATE, zone: "UTC", state: "armed" },
    ]);

    // So does a fired one.
    await system.goalTimer.update({ where: timerKey(swept, "edge"), data: { state: "fired" } });
    expect(await due([swept])).toEqual([]);
    expect((await stored(swept)).map((row) => row.state)).toEqual(["cancelled", "fired", "armed"]);
  });

  it("orders timers due together by their goal, whoever owns them", async () => {
    const alpha = goal("alpha");
    const zeta = goal("zeta");
    await system.goal.create({ data: goalFor(ada, alpha) });
    await system.goal.create({ data: goalFor(bea, zeta) });
    await system.goalSource.createMany({
      data: [binding(alpha, "once"), binding(zeta, "once")],
    });
    // Inserted against the order the sweep returns them in.
    await system.goalTimer.create({ data: timer(zeta, "once", { dueAt: LATE }) });
    await system.goalTimer.create({ data: timer(alpha, "once", { dueAt: LATE }) });
    expect(await due([zeta, alpha], LATE)).toEqual([
      { goalId: alpha, timerId: "once" },
      { goalId: zeta, timerId: "once" },
    ]);
  });

  it("refuses a timer on a source that is not its goal's own, and writes nothing", async () => {
    const rawInsert = () => system.$executeRaw`
      INSERT INTO "goal_timers" ("goalId", "timerId", "version", "dueAt", "zone", "state")
      VALUES (${firstGoal}, 'followup', 1, ${AS_OF}, 'UTC', 'armed')`;
    // Another member's source of this Space, a source in another Space, a source that does not
    // exist, a goal that does not exist, and a source of hers under another goal.
    for (const [goalId, timerId] of [
      [firstGoal, "followup"],
      [firstGoal, "elsewhere"],
      [firstGoal, "nowhere"],
      [goal("nobody"), "early"],
      [beaGoal, "early"],
    ] as const) {
      await expect(
        system.goalTimer.create({ data: timer(goalId, timerId) }),
        `${goalId} / ${timerId}`,
      ).rejects.toSatisfy(isForeignKeyViolation);
    }
    await expect(rawInsert()).rejects.toSatisfy(
      refused(/goal_timers_goalId_timerId_fkey|foreign key constraint/),
    );
    // A timer cannot be moved onto a source of another goal either.
    await system.goalTimer.create({ data: timer(secondGoal, "once") });
    await expect(
      system.goalTimer.update({
        where: timerKey(secondGoal, "once"),
        data: { timerId: "followup" },
      }),
    ).rejects.toSatisfy(isForeignKeyViolation);
    await expect(
      system.goalTimer.update({ where: timerKey(secondGoal, "once"), data: { goalId: beaGoal } }),
    ).rejects.toSatisfy(isForeignKeyViolation);
    expect(await stored(secondGoal)).toEqual([
      { timerId: "once", version: 1n, dueAt: AS_OF, zone: "UTC", state: "armed" },
    ]);

    // The key holds the version of the timer, not another of its own with a new one.
    await expect(
      system.goalTimer.create({ data: timer(secondGoal, "once", { version: 2n }) }),
    ).rejects.toSatisfy(isUniqueViolation);

    // A refused timer takes the rest of its transaction with it.
    const residue = goal("residue");
    await system.goal.create({ data: goalFor(ada, residue) });
    await system.goalSource.create({ data: binding(residue, "once") });
    await expect(
      system.$transaction(async (tx) => {
        await tx.goalTimer.create({ data: timer(residue, "once") });
        await tx.goalTimer.create({ data: timer(firstGoal, "followup") });
      }),
    ).rejects.toSatisfy(isForeignKeyViolation);
    expect(await storedCount(residue)).toBe(0);
  });

  it("keeps a periodic source to its routine alone, from both sides", async () => {
    const clocked = goal("clocked");
    await system.goal.create({ data: goalFor(ada, clocked) });
    const tick = (await addRoutine("Tick")).id;
    const tock = (await addRoutine("Tock")).id;
    await system.goalSource.createMany({
      data: [binding(clocked, "once"), binding(clocked, "tick", { routineId: tick })],
    });
    await system.goalTimer.create({ data: timer(clocked, "once") });

    // A periodic source is no timer, on insert and on a move onto it.
    await expect(system.goalTimer.create({ data: timer(clocked, "tick") })).rejects.toSatisfy(
      isForeignKeyViolation,
    );
    await expect(
      system.goalTimer.update({ where: timerKey(clocked, "once"), data: { timerId: "tick" } }),
    ).rejects.toSatisfy(isForeignKeyViolation);
    await expect(
      runAsSystem(
        reason,
        () => owner.prisma.$executeRaw`
          INSERT INTO "goal_timers" ("goalId", "timerId", "version", "dueAt", "zone", "state")
          VALUES (${clocked}, 'tick', 1, ${AS_OF}, 'UTC', 'armed')`,
      ),
    ).rejects.toSatisfy(periodicRefused);
    expect(await stored(clocked)).toEqual([
      { timerId: "once", version: 1n, dueAt: AS_OF, zone: "UTC", state: "armed" },
    ]);

    // A source that holds a timer takes no routine, in any state of the timer.
    for (const state of ["armed", "fired", "cancelled"]) {
      await system.goalTimer.update({ where: timerKey(clocked, "once"), data: { state } });
      await expect(
        system.goalSource.update({ where: key(clocked, "once"), data: { routineId: tock } }),
        state,
      ).rejects.toSatisfy(isForeignKeyViolation);
      await expect(
        runAsSystem(
          reason,
          () => owner.prisma.$executeRaw`
            UPDATE "goal_sources" SET "routineId" = ${tock}
            WHERE "goalId" = ${clocked} AND "sourceId" = 'once'`,
        ),
        state,
      ).rejects.toSatisfy(timerRefused);
      expect(await routineOf(clocked, "once")).toBeNull();
    }

    // Once the timer is gone the source may become periodic, and a source whose routine goes is
    // one-off again and takes a timer.
    await system.goalTimer.delete({ where: timerKey(clocked, "once") });
    await system.goalSource.update({ where: key(clocked, "once"), data: { routineId: tock } });
    expect(await routineOf(clocked, "once")).toBe(tock);
    await system.routine.delete({ where: { id: tick } });
    await system.goalTimer.create({ data: timer(clocked, "tick") });
    expect(await storedCount(clocked)).toBe(1);
  });

  it("refuses a routine bound in the statement that moves a source away from its timer", async () => {
    const from = goal("from");
    const to = goal("to");
    await system.goal.create({ data: goalFor(ada, from) });
    await system.goal.create({ data: goalFor(ada, to) });
    await system.goalSource.createMany({
      data: [binding(from, "moved"), binding(from, "renamed")],
    });
    await system.goalTimer.createMany({
      data: [timer(from, "moved"), timer(from, "renamed", { dueAt: LATE })],
    });
    const routine = (await addRoutine("Moving")).id;

    // One statement that both leaves the old key and binds a routine still holds a timer there.
    await expect(
      runAsSystem(
        reason,
        () => owner.prisma.$executeRaw`
          UPDATE "goal_sources" SET "goalId" = ${to}, "routineId" = ${routine}
          WHERE "goalId" = ${from} AND "sourceId" = 'moved'`,
      ),
    ).rejects.toSatisfy(timerRefused);
    await expect(
      runAsSystem(
        reason,
        () => owner.prisma.$executeRaw`
          UPDATE "goal_sources" SET "sourceId" = 'again', "routineId" = ${routine}
          WHERE "goalId" = ${from} AND "sourceId" = 'renamed'`,
      ),
    ).rejects.toSatisfy(timerRefused);
    expect(await stored(from)).toHaveLength(2);
    expect(await routineOf(from, "moved")).toBeNull();

    // Without the routine a move is a move: the timer follows its source.
    await system.goalSource.update({ where: key(from, "moved"), data: { goalId: to } });
    expect(await stored(from).then((rows) => rows.map((row) => row.timerId))).toEqual(["renamed"]);
    expect(await stored(to)).toEqual([
      { timerId: "moved", version: 1n, dueAt: AS_OF, zone: "UTC", state: "armed" },
    ]);
  });

  it("lets the request role read the timers of the goals it may read, and write none", async () => {
    const visible = (member: Member, goalId: string) =>
      runAsTenant(as(member), () =>
        prisma.goalTimer.findMany({
          where: { goalId },
          orderBy: { timerId: "asc" },
          select: { timerId: true },
        }),
      );
    expect((await visible(ada, firstGoal)).map((row) => row.timerId)).toEqual([
      "early",
      "edge",
      "late",
    ]);
    expect(await visible(bea, firstGoal)).toEqual([]);
    expect((await visible(bea, beaGoal)).map((row) => row.timerId)).toEqual(["followup"]);
    // The same member in another Space of hers is another tenant to these timers.
    expect(
      await runAsTenant({ spaceId: otherSpace, userId: ada.userId }, () =>
        prisma.goalTimer.findMany({ where: { goalId: farGoal }, select: { timerId: true } }),
      ),
    ).toEqual([{ timerId: "elsewhere" }]);
    expect(
      await runAsTenant({ spaceId: otherSpace, userId: ada.userId }, () =>
        prisma.goalTimer.count({ where: { goalId: firstGoal } }),
      ),
    ).toBe(0);
    // A system context on the same login reads any goal's timers.
    expect(
      await runAsSystem(reason, () => prisma.goalTimer.count({ where: { goalId: firstGoal } })),
    ).toBe(3);

    const where = timerKey(firstGoal, "edge");
    await expect(
      runAsTenant(as(ada), () => prisma.goalTimer.update({ where, data: { state: "cancelled" } })),
    ).rejects.toSatisfy(isRecordNotFound);
    await expect(
      runAsTenant(as(ada), () => prisma.goalTimer.deleteMany({ where: { goalId: firstGoal } })),
    ).resolves.toEqual({ count: 0 });
    await expect(
      runAsTenant(as(ada), () => prisma.goalTimer.create({ data: timer(secondGoal, "once") })),
    ).rejects.toThrow(/violates row-level security/);
    // An upsert that finds the row still has no row it may update.
    await expect(
      runAsTenant(as(ada), () =>
        prisma.goalTimer.upsert({
          where,
          create: timer(secondGoal, "once"),
          update: { state: "cancelled" },
        }),
      ),
    ).rejects.toSatisfy(isRecordNotFound);
    // A plain INSERT has no RETURNING for the read policy to catch, so the policy must hold.
    await expect(
      runAsTenant(
        as(ada),
        () => prisma.$executeRaw`
          INSERT INTO "goal_timers" ("goalId", "timerId", "version", "dueAt", "zone", "state")
          VALUES (${firstGoal}, 'edge', 1, ${AS_OF}, 'UTC', 'cancelled')`,
      ),
    ).rejects.toThrow(/row-level security/);
    expect(
      await runAsTenant(
        as(ada),
        () => prisma.$executeRaw`UPDATE "goal_timers" SET "state" = 'fired'`,
      ),
    ).toBe(0);
    expect(await stored(firstGoal)).toContainEqual({
      timerId: "edge",
      version: 1n,
      dueAt: AS_OF,
      zone: "UTC",
      state: "armed",
    });

    // A wipe of the whole table skips row policies, so the runtime login holds no privilege
    // for it: the migration grants none and provisioning grants only the four row commands.
    const [privileges] = await prisma.$queryRaw<Record<string, boolean>[]>`
      SELECT has_table_privilege(current_user, 'goal_timers', 'SELECT') AS "select",
             has_table_privilege(current_user, 'goal_timers', 'INSERT') AS "insert",
             has_table_privilege(current_user, 'goal_timers', 'UPDATE') AS "update",
             has_table_privilege(current_user, 'goal_timers', 'DELETE') AS "delete",
             has_table_privilege(current_user, 'goal_timers', 'TRUNCATE') AS "truncate",
             has_table_privilege(current_user, 'goal_timers', 'REFERENCES') AS "references",
             has_table_privilege(current_user, 'goal_timers', 'TRIGGER') AS "trigger"`;
    expect(privileges).toEqual({
      select: true,
      insert: true,
      update: true,
      delete: true,
      truncate: false,
      references: false,
      trigger: false,
    });

    // Unscoped access reaches nothing and is logged.
    expect(await prisma.goalTimer.findMany({ where: { goalId: firstGoal } })).toEqual([]);
    expect(drainUnscopedDatabaseAccess()).toContainEqual(
      expect.stringMatching(/^GoalTimer\.findMany\n/),
    );
  });

  it("ignores a bypass that a tenant session turns on itself, without the key", async () => {
    // Another member's timer is in the table for the flag to uncover.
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
          `SELECT count(*)::int AS count FROM "goal_timers"`,
        );
        const own = await client.query<{ count: number }>(
          `SELECT count(*)::int AS count FROM "goal_timers" t
           JOIN "goals" g ON g.id = t."goalId" WHERE g."spaceId" = $1 AND g."ownerId" = $2`,
          [space, ada.userId],
        );
        expect(own.rows[0]!.count, keyGuess).toBeGreaterThan(0);
        expect(visible.rows[0]!.count, keyGuess).toBe(own.rows[0]!.count);
        await expect(
          client.query(
            `INSERT INTO "goal_timers" ("goalId", "timerId", "version", "dueAt", "zone", "state")
             VALUES ($1, 'early', 1, now(), 'UTC', 'armed')`,
            [firstGoal],
          ),
          keyGuess,
        ).rejects.toThrow(/row-level security/);
      }
    } finally {
      client.release(true);
    }
  });

  it("keeps a 64-bit version, a due instant with its milliseconds and the zone as written", async () => {
    const shaped = await fresh("shaped");
    const instant = new Date("2027-03-15T10:00:00.125Z");
    await system.goalTimer.create({
      data: timer(shaped.goalId, "once", {
        version: 2n ** 33n,
        dueAt: instant,
        zone: "America/New_York",
      }),
    });
    expect(await stored(shaped.goalId)).toEqual([
      {
        timerId: "once",
        version: 2n ** 33n,
        dueAt: instant,
        zone: "America/New_York",
        state: "armed",
      },
    ]);
    // The zone is written as it was given and moves nothing of the instant: the clock compares
    // instants.
    expect(await due([shaped.goalId], new Date(instant.getTime() - 1))).toEqual([]);
    expect(await due([shaped.goalId], instant)).toEqual([
      { goalId: shaped.goalId, timerId: "once" },
    ]);

    // Authority columns stay nullable for older writers; the due time is an instant with a zone.
    const columns = await owner.prisma.$queryRaw<
      Array<{
        column_name: string;
        data_type: string;
        is_nullable: string;
        column_default: string | null;
      }>
    >`
      SELECT column_name, data_type, is_nullable, column_default
      FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'goal_timers'
      ORDER BY column_name`;
    expect(columns).toEqual([
      { column_name: "bindingRef", data_type: "text", is_nullable: "YES", column_default: null },
      {
        column_name: "dueAt",
        data_type: "timestamp with time zone",
        is_nullable: "NO",
        column_default: null,
      },
      { column_name: "goalId", data_type: "text", is_nullable: "NO", column_default: null },
      { column_name: "grantEpoch", data_type: "bigint", is_nullable: "YES", column_default: null },
      {
        column_name: "snapshotVersion",
        data_type: "bigint",
        is_nullable: "YES",
        column_default: null,
      },
      { column_name: "sourceEpoch", data_type: "bigint", is_nullable: "YES", column_default: null },
      { column_name: "state", data_type: "text", is_nullable: "NO", column_default: null },
      { column_name: "timerId", data_type: "text", is_nullable: "NO", column_default: null },
      { column_name: "version", data_type: "bigint", is_nullable: "NO", column_default: null },
      { column_name: "zone", data_type: "text", is_nullable: "NO", column_default: null },
    ]);
    const [raw] = await owner.prisma.$queryRaw<Array<Record<string, unknown>>>`
      SELECT * FROM "goal_timers" WHERE "goalId" = ${shaped.goalId}`;
    expect(Object.keys(raw!).sort()).toEqual(COLUMNS);
  });

  it("holds the version above zero and the state to its three, and needs every column", async () => {
    const bounded = await fresh("bounded");
    for (const [name, data] of [
      ["zero", { version: 0n }],
      ["negative", { version: -1n }],
      ["paused", { state: "paused" }],
    ] as const) {
      await expect(
        system.goalTimer.create({ data: timer(bounded.goalId, "once", data) }),
        name,
      ).rejects.toThrow(/check constraint/);
    }
    for (const state of ["armed", "fired", "cancelled"]) {
      await expect(
        system.goalTimer.create({
          data: timer(bounded.goalId, "once", { state, version: 3n }),
        }),
      ).resolves.toMatchObject({ state, version: 3n });
      await system.goalTimer.delete({ where: timerKey(bounded.goalId, "once") });
    }

    const insert = (row: Record<string, unknown>) => {
      const columns = Object.keys(row);
      return system.$executeRawUnsafe(
        `INSERT INTO "goal_timers" (${columns.map((column) => `"${column}"`).join(", ")})
         VALUES (${columns.map((_, index) => `$${index + 1}`).join(", ")})`,
        ...Object.values(row),
      );
    };
    const row = {
      goalId: bounded.goalId,
      timerId: "once",
      version: 1n,
      dueAt: AS_OF,
      zone: "UTC",
      state: "armed",
    };
    for (const column of Object.keys(row)) {
      const incomplete = Object.fromEntries(
        Object.entries(row).filter(([name]) => name !== column),
      );
      await expect(insert(incomplete), column).rejects.toThrow(/null value in column/);
    }
    expect(await storedCount(bounded.goalId)).toBe(0);
    await insert(row);
    expect(await stored(bounded.goalId)).toEqual([
      { timerId: "once", version: 1n, dueAt: AS_OF, zone: "UTC", state: "armed" },
    ]);
  });

  it("indexes the armed timers by due time and goal, and holds two policies", async () => {
    const indexes = await owner.prisma.$queryRaw<Array<{ indexname: string; indexdef: string }>>`
      SELECT indexname, indexdef FROM pg_indexes
      WHERE schemaname = 'public' AND tablename = 'goal_timers' ORDER BY indexname`;
    expect(indexes.map((index) => index.indexname)).toEqual([
      "goal_timers_armed_due_idx",
      "goal_timers_pkey",
    ]);
    expect(indexes[0]!.indexdef).toMatch(
      /USING btree \("dueAt", "goalId"\) WHERE \(state = 'armed'::text\)/,
    );

    // The due-time sweep reads the armed index; the same sweep that would also keep fired and
    // cancelled timers cannot use it.
    const plan = async (query: string) => {
      const client = await owner.pool.connect();
      try {
        await client.query("BEGIN");
        await client.query("SET LOCAL enable_seqscan = off");
        const result = await client.query(`EXPLAIN (FORMAT TEXT) ${query}`, [AS_OF.toISOString()]);
        await client.query("ROLLBACK");
        return result.rows.map((row) => String(row["QUERY PLAN"])).join("\n");
      } finally {
        client.release();
      }
    };
    expect(
      await plan(
        `SELECT "goalId", "timerId" FROM "goal_timers"
         WHERE "state" = 'armed' AND "dueAt" <= $1 ORDER BY "dueAt", "goalId"`,
      ),
    ).toContain("goal_timers_armed_due_idx");
    expect(
      await plan(`SELECT "goalId", "timerId" FROM "goal_timers" WHERE "dueAt" <= $1`),
    ).not.toContain("goal_timers_armed_due_idx");

    const policies = await owner.prisma.$queryRaw<
      Array<{ policyname: string; cmd: string; permissive: string }>
    >`
      SELECT policyname, cmd, permissive FROM pg_policies
      WHERE schemaname = 'public' AND tablename = 'goal_timers' ORDER BY policyname`;
    expect(policies).toEqual([
      { policyname: "goal_timers_read", cmd: "SELECT", permissive: "PERMISSIVE" },
      { policyname: "goal_timers_system", cmd: "ALL", permissive: "PERMISSIVE" },
    ]);
  });

  it("goes with its source and its goal, and stays when its connection goes", async () => {
    const leaving = await fresh("leaving");
    await system.goalTimer.create({ data: timer(leaving.goalId, "once") });
    const own = (await addConnection(space, "Leaving timer")).id;
    await system.goalSource.update({
      where: key(leaving.goalId, "once"),
      data: { bindingRef: own },
    });
    await system.connection.delete({ where: { id: own } });
    expect(await storedCount(leaving.goalId)).toBe(1);

    await system.goalSource.delete({ where: key(leaving.goalId, "once") });
    expect(await storedCount(leaving.goalId)).toBe(0);

    const doomed = goal("doomed");
    await system.goal.create({ data: goalFor(ada, doomed) });
    await system.goalSource.create({ data: binding(doomed, "once") });
    await system.goalTimer.create({ data: timer(doomed, "once") });
    await system.goal.delete({ where: { id: doomed } });
    expect(await storedCount(doomed)).toBe(0);
    expect(
      await runAsSystem(reason, () => owner.prisma.goalSource.count({ where: { goalId: doomed } })),
    ).toBe(0);
  });

  it("makes a timer and a routine binding wait for each other", async () => {
    // A timer in flight holds its source row: the binding waits for it and is then refused.
    const armed = await fresh("race-arm");
    const toRoutine = (await addRoutine("Race arm")).id;
    const inserted = deferred();
    const released = deferred();
    const arming = expect(
      runAsSystem(reason, () =>
        owner.prisma.$transaction(async (tx) => {
          await tx.goalTimer.create({ data: timer(armed.goalId, armed.timerId) });
          inserted.resolve();
          await released.promise;
        }),
      ),
    ).resolves.toBeUndefined();
    await inserted.promise;
    // Its refusal is expected from the start, so none of it goes unhandled while we wait.
    const binding = expect(
      system.goalSource.update({
        where: key(armed.goalId, armed.timerId),
        data: { routineId: toRoutine },
      }),
    ).rejects.toSatisfy(isForeignKeyViolation);
    expect(await stillWaiting(binding)).toBe("waiting");
    released.resolve();
    await arming;
    await binding;
    expect(await routineOf(armed.goalId, armed.timerId)).toBeNull();
    expect(await storedCount(armed.goalId)).toBe(1);

    // A binding in flight holds the source row: the timer waits for it and is then refused.
    const bound = await fresh("race-bind");
    const routine = (await addRoutine("Race bind")).id;
    const updated = deferred();
    const finished = deferred();
    const boundTo = expect(
      runAsSystem(reason, () =>
        owner.prisma.$transaction(async (tx) => {
          await tx.goalSource.update({
            where: key(bound.goalId, bound.timerId),
            data: { routineId: routine },
          });
          updated.resolve();
          await finished.promise;
        }),
      ),
    ).resolves.toBeUndefined();
    await updated.promise;
    const late = expect(
      system.goalTimer.create({ data: timer(bound.goalId, bound.timerId) }),
    ).rejects.toSatisfy(isForeignKeyViolation);
    expect(await stillWaiting(late)).toBe("waiting");
    finished.resolve();
    await boundTo;
    await late;
    expect(await storedCount(bound.goalId)).toBe(0);
    expect(await routineOf(bound.goalId, bound.timerId)).toBe(routine);
  });
});
