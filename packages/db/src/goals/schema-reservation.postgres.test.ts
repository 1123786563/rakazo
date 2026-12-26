import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Prisma, PrismaClient } from "../database/client.js";
import { createDb } from "../database/client.js";
import {
  isForeignKeyViolation,
  isRecordNotFound,
  isUniqueViolation,
} from "../database/prisma-errors.js";
import {
  asSystem,
  drainUnscopedDatabaseAccess,
  ROW_SECURITY_MODELS,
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

type Chat = { spaceId: string; botId: string; threadId: string; userId: string };
type Member = { userId: string; membershipId: string; threadId: string };
type BudgetWindow = {
  goalId: string;
  startsAt: string;
  endsAt: string;
  currency: string;
  capMicros: bigint;
  heldMicros: bigint;
  spentMicros: bigint;
};
type Reservation = {
  goalId: string;
  startsAt: string;
  callId: string;
  payerRef: string;
  priceVersion: string;
  upperMicros: bigint;
  state: string;
  actualMicros: bigint | null;
};
type Sql = Pick<PrismaClient, "$executeRawUnsafe">;

/** UTC instants with microseconds, cast in SQL: a JS Date would keep the milliseconds only. */
const JAN_1 = "2027-01-01T00:00:00.000000Z";
const JAN_15 = "2027-01-15T00:00:00.000000Z";
const FEB_1 = "2027-02-01T00:00:00.000000Z";
const FEB_15 = "2027-02-15T00:00:00.000000Z";
const MAR_1 = "2027-03-01T00:00:00.000000Z";

// The words of the three refusals the migration's trigger raises itself (P0001).
const KEEPS = /A reservation keeps the call, window, payer, price and bound it was made with/;
const FORWARD =
  /A reservation moves from held to unknown, settled or released, and from unknown to settled or released/;
const FINAL = /A settled or released reservation is final/;

describePostgres("goal reservations (PostgreSQL)", () => {
  const suffix = randomUUID();
  const organization = `goal-reservation-org-${suffix}`;
  const space = `goal-reservation-space-${suffix}`;
  const otherSpace = `goal-reservation-other-${suffix}`;
  const reason = "goal reservation test";
  let runtime: ReturnType<typeof createDb>;
  let owner: ReturnType<typeof createDb>;
  let prisma: PrismaClient;
  let system: PrismaClient;
  let ada: Member;
  let bea: Member;
  let awayMember: Member;
  let home: Chat;
  let beaChat: Chat;
  let away: Chat;
  const userIds: string[] = [];
  const goal = (name: string) => `goal-reservation-${name}-${suffix}`;
  const call = (name: string) => `goal-reservation-call-${name}-${suffix}`;

  const as = (member: Member) => ({ spaceId: space, userId: member.userId });
  const goalFor = (member: Member, id: string, chat: Chat) => ({
    id,
    spaceId: chat.spaceId,
    ownerId: member.userId,
    membershipId: member.membershipId,
    botId: chat.botId,
    threadId: chat.threadId,
    creationKey: `k-${id}`,
    creationHash: `hash-${id}`,
    instructionRef: `instruction-${id}`,
    policyRef: `policy-${id}`,
  });
  const addMember = async (name: string): Promise<{ userId: string }> => {
    const userId = `goal-reservation-${name}-${suffix}`;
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
    return { userId };
  };
  const addMembership = async (
    user: { userId: string },
    chat: { spaceId: string; botId: string },
  ): Promise<Member> => {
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
  const addBot = async (spaceId: string, userId: string, name: string) =>
    (
      await system.bot.create({
        data: { spaceId, userId, name, color: "blue" },
        select: { id: true },
      })
    ).id;
  // A private chat of the member's own, so removing it leaves every other goal anchored.
  const newChat = async (member: Member): Promise<Chat> => {
    const botId = await addBot(space, member.userId, "Planner to remove");
    const thread = await system.thread.create({
      data: {
        spaceId: space,
        userId: member.userId,
        memberBotId: botId,
        memberUserId: member.userId,
      },
    });
    return { spaceId: space, botId, threadId: thread.id, userId: member.userId };
  };
  const addGoal = async (name: string, chat: Chat = home, member: Member = ada) => {
    const id = goal(name);
    await system.goal.create({ data: goalFor(member, id, chat) });
    return id;
  };

  const budgetWindow = (
    goalId: string,
    startsAt: string,
    endsAt: string,
    extra: Partial<
      Pick<BudgetWindow, "currency" | "capMicros" | "heldMicros" | "spentMicros">
    > = {},
  ): BudgetWindow => ({
    goalId,
    startsAt,
    endsAt,
    currency: "USD",
    capMicros: 100n,
    heldMicros: 0n,
    spentMicros: 0n,
    ...extra,
  });
  // A window written through the runtime login in a system context.
  const addWindow = (row: BudgetWindow) =>
    system.$executeRawUnsafe(
      `INSERT INTO "goal_budget_windows"
         ("goalId", "startsAt", "endsAt", "currency", "capMicros", "heldMicros", "spentMicros")
       VALUES ($1, $2::timestamptz, $3::timestamptz, $4, $5::bigint, $6::bigint, $7::bigint)`,
      row.goalId,
      row.startsAt,
      row.endsAt,
      row.currency,
      row.capMicros.toString(),
      row.heldMicros.toString(),
      row.spentMicros.toString(),
    );
  // The same window as the model reads it: instants are Dates, and these all fall on a whole second.
  const datedWindow = (row: BudgetWindow) => ({
    ...row,
    startsAt: new Date(row.startsAt),
    endsAt: new Date(row.endsAt),
  });

  const reservation = (
    goalId: string,
    startsAt: string,
    callId: string,
    extra: Partial<
      Pick<Reservation, "payerRef" | "priceVersion" | "upperMicros" | "state" | "actualMicros">
    > = {},
  ): Reservation => ({
    goalId,
    startsAt,
    callId,
    payerRef: "payer-ada",
    priceVersion: "price/2027-01",
    upperMicros: 40n,
    state: "held",
    actualMicros: null,
    ...extra,
  });
  const CAST: Record<string, string> = {
    goalId: "text",
    startsAt: "timestamptz",
    callId: "text",
    payerRef: "text",
    priceVersion: "text",
    upperMicros: "bigint",
    state: "text",
    actualMicros: "bigint",
  };
  const INSERT = `INSERT INTO "goal_reservations"
    ("goalId", "startsAt", "callId", "payerRef", "priceVersion", "upperMicros", "state", "actualMicros")
    VALUES ($1, $2::timestamptz, $3, $4, $5, $6::bigint, $7, $8::bigint)`;
  const sqlValue = (value: string | bigint | null | undefined) =>
    typeof value === "bigint" ? value.toString() : (value ?? null);
  const pgValues = (row: Reservation) => [
    row.goalId,
    row.startsAt,
    row.callId,
    row.payerRef,
    row.priceVersion,
    sqlValue(row.upperMicros),
    row.state,
    sqlValue(row.actualMicros),
  ];
  // A reservation written through the runtime login in a system context.
  const insert = (row: Reservation) => system.$executeRawUnsafe(INSERT, ...pgValues(row));
  // Inserts only the columns named, so a caller can leave one out.
  const insertColumns = (client: Sql, row: Record<string, string>) => {
    const columns = Object.keys(row);
    return client.$executeRawUnsafe(
      `INSERT INTO "goal_reservations" (${columns.map((column) => `"${column}"`).join(", ")})
       VALUES (${columns.map((column, index) => `$${index + 1}::${CAST[column]}`).join(", ")})`,
      ...columns.map((column) => row[column]!),
    );
  };
  // A direct UPDATE of one reservation, named by its call, in a system context.
  const update = (callId: string, data: Partial<Reservation>) => {
    const columns = Object.keys(data);
    return system.$executeRawUnsafe(
      `UPDATE "goal_reservations"
       SET ${columns.map((column, index) => `"${column}" = $${index + 1}::${CAST[column]}`).join(", ")}
       WHERE "callId" = $${columns.length + 1}`,
      ...columns.map((column) => sqlValue(data[column as keyof Reservation])),
      callId,
    );
  };

  const SELECT = `SELECT "goalId", "callId", "payerRef", "priceVersion", "upperMicros", "state", "actualMicros",
    to_char("startsAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "startsAt"
    FROM "goal_reservations"`;
  // The stored rows, read from the table owner's connection on a second pool. The start comes
  // back as text in UTC with its six fractional digits, never through a Date.
  const stored = (goalId: string) =>
    runAsSystem(reason, () =>
      owner.prisma.$queryRawUnsafe<Reservation[]>(
        `${SELECT} WHERE "goalId" = $1 ORDER BY "callId"`,
        goalId,
      ),
    );
  const storedCall = (callId: string) =>
    runAsSystem(reason, () =>
      owner.prisma.$queryRawUnsafe<Reservation[]>(`${SELECT} WHERE "callId" = $1`, callId),
    ).then((rows) => rows[0]);
  const storedCount = (goalId: string) =>
    runAsSystem(reason, () =>
      owner.prisma.$queryRawUnsafe<Array<{ count: number }>>(
        `SELECT count(*)::int AS count FROM "goal_reservations" WHERE "goalId" = $1`,
        goalId,
      ),
    ).then((rows) => rows[0]!.count);
  const storedWindows = (goalId: string) =>
    runAsSystem(reason, () =>
      owner.prisma.$queryRawUnsafe<BudgetWindow[]>(
        `SELECT "goalId", "currency", "capMicros", "heldMicros", "spentMicros",
             to_char("startsAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "startsAt",
             to_char("endsAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "endsAt"
           FROM "goal_budget_windows" WHERE "goalId" = $1 ORDER BY "startsAt"`,
        goalId,
      ),
    );
  // What the request role may read of one goal's reservations.
  const visibleTo = (reader: { spaceId: string; userId: string }, goalId: string) =>
    runAsTenant(reader, () =>
      prisma.$queryRawUnsafe<Array<{ callId: string }>>(
        `${SELECT} WHERE "goalId" = $1 ORDER BY "callId"`,
        goalId,
      ),
    ).then((rows) => rows.map((row) => row.callId));

  // A raw statement reports its refusal as a SQLSTATE under the driver error, with its reason.
  const databaseCause = (error: unknown) => {
    const raw = error as {
      meta?: {
        driverAdapterError?: { cause?: { originalCode?: string; originalMessage?: string } };
      };
    };
    return raw.meta?.driverAdapterError?.cause;
  };
  const databaseWords = (error: unknown) =>
    `${(error as { message?: string }).message ?? ""} ${databaseCause(error)?.originalMessage ?? ""}`;
  const refused = (code: string, pattern: RegExp) => (error: unknown) =>
    databaseCause(error)?.originalCode === code && pattern.test(databaseWords(error));
  const checkRefused = (constraint: string) =>
    refused("23514", new RegExp(`violates check constraint "${constraint}"`));
  const duplicateRefused = refused("23505", /violates unique constraint "goal_reservations_pkey"/);
  const windowRefused = refused(
    "23503",
    /violates foreign key constraint "goal_reservations_goalId_startsAt_fkey"/,
  );
  const missingRefused = (column: string) =>
    refused("23502", new RegExp(`null value in column "${column}"`));
  const triggerRefused = (words: RegExp) => refused("P0001", words);

  beforeAll(async () => {
    runtime = createDb(runtimeUrl!);
    owner = createDb(migrationUrl!);
    prisma = runtime.prisma;
    system = asSystem(prisma);
    await system.organization.create({
      data: {
        id: organization,
        name: "Goal reservations",
        slug: organization,
        createdAt: new Date(),
      },
    });
    await system.space.create({ data: { id: space, organizationId: organization, name: "Goals" } });
    await system.space.create({
      data: { id: otherSpace, organizationId: organization, name: "Other" },
    });
    const adaUser = await addMember("ada");
    const beaUser = await addMember("bea");
    const homeBotId = await addBot(space, adaUser.userId, "Planner");
    const awayBotId = await addBot(otherSpace, adaUser.userId, "Planner away");
    ada = await addMembership(adaUser, { spaceId: space, botId: homeBotId });
    bea = await addMembership(beaUser, { spaceId: space, botId: homeBotId });
    awayMember = await addMembership(adaUser, { spaceId: otherSpace, botId: awayBotId });
    home = { spaceId: space, botId: homeBotId, threadId: ada.threadId, userId: ada.userId };
    beaChat = { spaceId: space, botId: homeBotId, threadId: bea.threadId, userId: bea.userId };
    away = {
      spaceId: otherSpace,
      botId: awayBotId,
      threadId: awayMember.threadId,
      userId: ada.userId,
    };
  });

  afterAll(async () => {
    if (!prisma) return;
    try {
      await system.goal.deleteMany({ where: { spaceId: { in: [space, otherSpace] } } });
      await system.organization.deleteMany({ where: { id: organization } });
      await system.user.deleteMany({ where: { id: { in: userIds } } });
      expect(drainUnscopedDatabaseAccess()).toEqual([]);
    } finally {
      await runtime.prisma.$disconnect();
      await runtime.pool.end();
      await owner.prisma.$disconnect();
      await owner.pool.end();
    }
  });

  // 1. Catalog.
  it("has the eight columns, the key, the four checks, the window key, one index, two triggers, three policies and the grant", async () => {
    const [table] = await owner.prisma.$queryRaw<Array<{ name: string | null }>>`
      SELECT to_regclass('public.goal_reservations')::text AS name`;
    expect(table).toEqual({ name: "goal_reservations" });

    const columns = await owner.prisma.$queryRaw<
      Array<{
        name: string;
        type: string;
        nullable: string;
        fallback: string | null;
        precision: number | null;
      }>
    >`
      SELECT column_name AS name, data_type AS type, is_nullable AS nullable,
        column_default AS fallback, datetime_precision AS precision
      FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'goal_reservations'
      ORDER BY ordinal_position`;
    expect(columns).toEqual([
      { name: "goalId", type: "text", nullable: "NO", fallback: null, precision: null },
      {
        name: "startsAt",
        type: "timestamp with time zone",
        nullable: "NO",
        fallback: null,
        precision: 6,
      },
      { name: "callId", type: "text", nullable: "NO", fallback: null, precision: null },
      { name: "payerRef", type: "text", nullable: "NO", fallback: null, precision: null },
      { name: "priceVersion", type: "text", nullable: "NO", fallback: null, precision: null },
      { name: "upperMicros", type: "bigint", nullable: "NO", fallback: null, precision: null },
      { name: "state", type: "text", nullable: "NO", fallback: null, precision: null },
      { name: "actualMicros", type: "bigint", nullable: "YES", fallback: null, precision: null },
    ]);

    // PG 18 lists the NOT NULL constraints here too; they are left out.
    const constraints = await owner.prisma.$queryRaw<
      Array<{ name: string; type: string; definition: string }>
    >`
      SELECT c.conname AS name, c.contype::text AS type, pg_get_constraintdef(c.oid) AS definition
      FROM pg_constraint c
      JOIN pg_class t ON t.oid = c.conrelid
      JOIN pg_namespace n ON n.oid = t.relnamespace
      WHERE n.nspname = 'public' AND t.relname = 'goal_reservations' AND c.contype <> 'n'
      ORDER BY c.conname`;
    expect(constraints.map((row) => [row.name, row.type])).toEqual([
      ["goal_reservations_actualMicros_check", "c"],
      ["goal_reservations_goalId_startsAt_fkey", "f"],
      ["goal_reservations_pkey", "p"],
      ["goal_reservations_settled_check", "c"],
      ["goal_reservations_state_check", "c"],
      ["goal_reservations_upperMicros_check", "c"],
    ]);
    expect(Object.fromEntries(constraints.map((row) => [row.name, row.definition]))).toEqual({
      goal_reservations_actualMicros_check: expect.stringMatching(
        /CHECK \(\("actualMicros" >= 0\)\)/,
      ),
      goal_reservations_goalId_startsAt_fkey: expect.stringMatching(
        /FOREIGN KEY \("goalId", "startsAt"\) REFERENCES goal_budget_windows\("goalId", "startsAt"\) ON UPDATE CASCADE ON DELETE CASCADE/,
      ),
      goal_reservations_pkey: expect.stringMatching(/PRIMARY KEY \("callId"\)/),
      goal_reservations_settled_check: expect.stringMatching(
        /CHECK \(\(\(state = 'settled'::text\) = \("actualMicros" IS NOT NULL\)\)\)/,
      ),
      goal_reservations_state_check: expect.stringMatching(
        /CHECK \(\(state = ANY \(ARRAY\['held'::text, 'unknown'::text, 'settled'::text, 'released'::text\]\)\)\)/,
      ),
      goal_reservations_upperMicros_check: expect.stringMatching(/CHECK \(\("upperMicros" > 0\)\)/),
    });

    const indexes = await owner.prisma.$queryRaw<Array<{ indexname: string; indexdef: string }>>`
      SELECT indexname, indexdef FROM pg_indexes
      WHERE schemaname = 'public' AND tablename = 'goal_reservations' ORDER BY indexname`;
    expect(indexes).toEqual([
      {
        indexname: "goal_reservations_goalId_startsAt_idx",
        indexdef: expect.stringMatching(/\("goalId", "startsAt"\)$/),
      },
      {
        indexname: "goal_reservations_pkey",
        indexdef: expect.stringMatching(/\("callId"\)$/),
      },
    ]);

    const [relation] = await owner.prisma.$queryRaw<Array<{ rowsecurity: boolean }>>`
      SELECT relrowsecurity AS rowsecurity FROM pg_class
      WHERE relnamespace = 'public'::regnamespace AND relname = 'goal_reservations'`;
    expect(relation).toEqual({ rowsecurity: true });

    const policies = await owner.prisma.$queryRaw<
      Array<{
        name: string;
        cmd: string;
        permissive: string;
        qual: string;
        withCheck: string | null;
      }>
    >`
      SELECT policyname AS name, cmd, permissive, qual, with_check AS "withCheck"
      FROM pg_policies
      WHERE schemaname = 'public' AND tablename = 'goal_reservations' ORDER BY policyname`;
    expect(policies).toHaveLength(3);
    const [noDelete, read, systemPolicy] = policies;
    // No row is ever deleted directly, on any session of the runtime login.
    expect(noDelete).toEqual({
      name: "goal_reservations_no_delete",
      cmd: "DELETE",
      permissive: "RESTRICTIVE",
      qual: "false",
      withCheck: null,
    });
    // The read policy reads goals through goals' own policies; the system policy is the bypass.
    expect(read).toMatchObject({
      name: "goal_reservations_read",
      cmd: "SELECT",
      permissive: "PERMISSIVE",
      withCheck: null,
    });
    expect(read!.qual.replace(/\s+/g, " ")).toMatch(
      /EXISTS \( SELECT 1 FROM goals g WHERE \(g\.id = goal_reservations\."goalId"\)\)/,
    );
    expect(systemPolicy).toEqual({
      name: "goal_reservations_system",
      cmd: "ALL",
      permissive: "PERMISSIVE",
      qual: "( SELECT app_rls_bypass() AS app_rls_bypass)",
      withCheck: null,
    });

    // The runtime login reads, reserves and moves reservations; TRUNCATE, which skips row
    // policies, is not granted. The provisioner grants DELETE on every public table, so no
    // privilege of the login removes a row: the restrictive policy above does (case 11).
    const [privileges] = await prisma.$queryRaw<Array<Record<string, boolean>>>`
      SELECT has_table_privilege(current_user, 'goal_reservations', 'SELECT') AS "select",
             has_table_privilege(current_user, 'goal_reservations', 'INSERT') AS "insert",
             has_table_privilege(current_user, 'goal_reservations', 'UPDATE') AS "update",
             has_table_privilege(current_user, 'goal_reservations', 'TRUNCATE') AS "truncate",
             has_table_privilege(current_user, 'goal_reservations', 'REFERENCES') AS "references",
             has_table_privilege(current_user, 'goal_reservations', 'TRIGGER') AS "trigger"`;
    expect(privileges).toEqual({
      select: true,
      insert: true,
      update: true,
      truncate: false,
      references: false,
      trigger: false,
    });

    const triggers = await owner.prisma.$queryRaw<Array<{ name: string; definition: string }>>`
      SELECT t.tgname AS name, pg_get_triggerdef(t.oid) AS definition
      FROM pg_trigger t
      JOIN pg_class c ON c.oid = t.tgrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relname = 'goal_reservations' AND NOT t.tgisinternal
      ORDER BY t.tgname`;
    expect(triggers).toHaveLength(2);
    expect(triggers[1]).toEqual({
      name: "goal_unknown_call_change",
      definition:
        "CREATE TRIGGER goal_unknown_call_change AFTER INSERT OR DELETE OR UPDATE OF state ON public.goal_reservations FOR EACH ROW EXECUTE FUNCTION notify_goal_member()",
    });
    expect(triggers[0]!.name).toBe("goal_reservations_move_forward");
    expect(triggers[0]!.definition).toMatch(
      /BEFORE UPDATE ON public\.goal_reservations FOR EACH ROW EXECUTE FUNCTION goal_reservation_moves_forward\(\)/,
    );
    // The function runs as its caller: it reads no table and needs no owner rights.
    const functions = await owner.prisma.$queryRaw<Array<{ name: string; security: boolean }>>`
      SELECT p.proname AS name, p.prosecdef AS security
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'public' AND p.proname = 'goal_reservation_moves_forward'`;
    expect(functions).toEqual([{ name: "goal_reservation_moves_forward", security: false }]);
  });

  // 2. Round trip.
  it("round-trips microseconds and 64-bit amounts on another connection, and keeps the currency of its window", async () => {
    const shaped = await addGoal("round");
    const startsAt = "2027-04-01T00:00:00.123456Z";
    await addWindow(
      budgetWindow(shaped, startsAt, "2027-05-01T12:30:59.654321Z", { currency: "EUR" }),
    );
    const big = reservation(shaped, startsAt, call("big"), {
      payerRef: "payer-bea",
      priceVersion: "price/2027-02",
      upperMicros: 9007199254740993n,
    });
    const forty = reservation(shaped, startsAt, call("forty"));
    await insert(forty);
    await insert(big);
    expect(await stored(shaped)).toEqual([big, forty]);

    // No currency is stored: a reservation's currency is its window's.
    const currencies = await runAsSystem(
      reason,
      () =>
        owner.prisma.$queryRaw<Array<{ callId: string; currency: string }>>`
          SELECT r."callId", w."currency" FROM "goal_reservations" r
          JOIN "goal_budget_windows" w ON w."goalId" = r."goalId" AND w."startsAt" = r."startsAt"
          WHERE r."goalId" = ${shaped} ORDER BY r."callId"`,
    );
    expect(currencies).toEqual([
      { callId: big.callId, currency: "EUR" },
      { callId: forty.callId, currency: "EUR" },
    ]);
  });

  // 3. Unknown keeps the hold.
  it("keeps the hold of a reservation that turns unknown: by its call it still names its window, payer and price, with no actual amount", async () => {
    const goalId = await addGoal("unknown");
    await addWindow(budgetWindow(goalId, JAN_1, FEB_1, { heldMicros: 40n }));
    const held = reservation(goalId, JAN_1, call("unknown"));
    await insert(held);
    await expect(update(held.callId, { state: "unknown" })).resolves.toBe(1);
    expect(await storedCall(held.callId)).toEqual({ ...held, state: "unknown" });
    expect(await storedWindows(goalId)).toEqual([
      budgetWindow(goalId, JAN_1, FEB_1, { heldMicros: 40n }),
    ]);
  });

  // 4. One call, one reservation.
  it("reserves a call once: its id is refused for the same window, another window and another payer, and a replay rewrites nothing", async () => {
    const once = await addGoal("once");
    const other = await addGoal("once-other");
    await addWindow(budgetWindow(once, JAN_1, FEB_1));
    await addWindow(budgetWindow(other, JAN_1, FEB_1));
    const first = reservation(once, JAN_1, call("once"));
    await insert(first);
    await expect(
      insert(reservation(once, JAN_1, first.callId)),
      "the same goal and window",
    ).rejects.toSatisfy(duplicateRefused);
    await expect(
      insert(reservation(other, JAN_1, first.callId)),
      "another goal's window",
    ).rejects.toSatisfy(duplicateRefused);
    await expect(
      insert(reservation(once, JAN_1, first.callId, { payerRef: "someone-else" })),
      "another payer",
    ).rejects.toSatisfy(duplicateRefused);

    // An upsert cannot re-attribute the call to another payer: the trigger refuses its update...
    const replay = reservation(once, JAN_1, first.callId, { payerRef: "someone-else" });
    await expect(
      system.$executeRawUnsafe(
        `${INSERT} ON CONFLICT ("callId") DO UPDATE SET "payerRef" = EXCLUDED."payerRef"`,
        ...pgValues(replay),
      ),
    ).rejects.toSatisfy(triggerRefused(KEEPS));
    // ...and doing nothing on the conflict writes nothing.
    await expect(
      system.$executeRawUnsafe(`${INSERT} ON CONFLICT ("callId") DO NOTHING`, ...pgValues(replay)),
    ).resolves.toBe(0);
    expect(await stored(once)).toEqual([first]);
    expect(await storedCount(other)).toBe(0);
  });

  // 5. Unknown is not zero.
  it("refuses to read an unknown cost as zero and to reuse its call id for another goal, leaving the row for its payer to read", async () => {
    const goalId = await addGoal("not-zero");
    const other = await addGoal("not-zero-other");
    await addWindow(budgetWindow(goalId, JAN_1, FEB_1, { heldMicros: 40n }));
    await addWindow(budgetWindow(other, JAN_1, FEB_1));
    const unknown = reservation(goalId, JAN_1, call("not-zero"), {
      payerRef: ada.userId,
      state: "unknown",
    });
    await insert(unknown);
    await expect(
      update(unknown.callId, { actualMicros: 0n }),
      "zero for an unknown cost",
    ).rejects.toSatisfy(checkRefused("goal_reservations_settled_check"));
    await expect(
      insert(reservation(other, JAN_1, unknown.callId, { payerRef: bea.userId })),
      "the call id for another goal",
    ).rejects.toSatisfy(duplicateRefused);
    expect(await stored(goalId)).toEqual([unknown]);
    // After both failures the payer's member still reads the row through the request role.
    expect(await visibleTo(as(ada), goalId)).toEqual([unknown.callId]);
    expect(await visibleTo(as(bea), goalId)).toEqual([]);
  });

  // 6. Bounds and states.
  it("refuses a bound that is not above zero, a state outside the four, an amount that does not match the state and a missing column, leaving nothing", async () => {
    const goalId = await addGoal("bounds");
    await addWindow(budgetWindow(goalId, JAN_1, FEB_1));
    const refusals: Array<[string, Reservation, string]> = [
      [
        "a bound of zero",
        reservation(goalId, JAN_1, call("zero"), { upperMicros: 0n }),
        "goal_reservations_upperMicros_check",
      ],
      [
        "a negative bound",
        reservation(goalId, JAN_1, call("negative"), { upperMicros: -1n }),
        "goal_reservations_upperMicros_check",
      ],
      [
        "a negative actual amount on a settled row",
        reservation(goalId, JAN_1, call("below-zero"), { state: "settled", actualMicros: -1n }),
        "goal_reservations_actualMicros_check",
      ],
      [
        "a state outside the four",
        reservation(goalId, JAN_1, call("pending"), { state: "pending" }),
        "goal_reservations_state_check",
      ],
      [
        "an actual amount on a held row",
        reservation(goalId, JAN_1, call("held-amount"), { actualMicros: 5n }),
        "goal_reservations_settled_check",
      ],
      [
        "a settled row without an amount",
        reservation(goalId, JAN_1, call("unsettled"), { state: "settled" }),
        "goal_reservations_settled_check",
      ],
    ];
    for (const [name, row, constraint] of refusals) {
      await expect(insert(row), name).rejects.toSatisfy(checkRefused(constraint));
    }

    // Every column without a default is required.
    const whole: Record<string, string> = {
      goalId,
      startsAt: JAN_1,
      callId: call("whole"),
      payerRef: "payer-ada",
      priceVersion: "price/2027-01",
      upperMicros: "40",
      state: "held",
    };
    for (const column of Object.keys(whole)) {
      const incomplete = Object.fromEntries(
        Object.entries(whole).filter(([name]) => name !== column),
      );
      await expect(insertColumns(system, incomplete), column).rejects.toSatisfy(
        missingRefused(column),
      );
    }
    expect(await storedCount(goalId)).toBe(0);
  });

  // 7. A window of its own goal only.
  it("names a window of its own goal only: a start the goal has no window at, and the start of another goal's window, are refused", async () => {
    const own = await addGoal("own-window");
    const other = await addGoal("other-window");
    await addWindow(budgetWindow(own, JAN_1, FEB_1));
    await addWindow(budgetWindow(other, FEB_1, MAR_1));
    await expect(
      insert(reservation(own, FEB_15, call("no-window"))),
      "a start no window of the goal has",
    ).rejects.toSatisfy(windowRefused);
    await expect(
      insert(reservation(own, FEB_1, call("foreign-window"))),
      "the start of another goal's window",
    ).rejects.toSatisfy(windowRefused);
    const accepted = reservation(own, JAN_1, call("own-window"));
    await insert(accepted);
    expect(await stored(own)).toEqual([accepted]);
    expect(await storedCount(other)).toBe(0);
  });

  // 8. Forward only, once.
  it("lets the state move forward only, once: a backward move, a second amount or a changed key is refused and leaves the row as it was", async () => {
    const goalId = await addGoal("forward");
    await addWindow(budgetWindow(goalId, JAN_1, FEB_1));
    await addWindow(budgetWindow(goalId, FEB_1, MAR_1));
    const settled = reservation(goalId, JAN_1, call("settled"));
    const zeroed = reservation(goalId, JAN_1, call("zeroed"));
    const released = reservation(goalId, JAN_1, call("released"));
    const late = reservation(goalId, JAN_1, call("late"));
    const dropped = reservation(goalId, JAN_1, call("dropped"));
    const pending = reservation(goalId, JAN_1, call("pending"));
    for (const row of [settled, zeroed, released, late, dropped, pending]) await insert(row);

    // Accepted: held to settled with its actual amount, also zero; held to released; held to
    // unknown; unknown to settled; unknown to released.
    const moves: Array<[string, string, Partial<Reservation>]> = [
      ["held to settled", settled.callId, { state: "settled", actualMicros: 40n }],
      ["held to settled at zero", zeroed.callId, { state: "settled", actualMicros: 0n }],
      ["held to released", released.callId, { state: "released" }],
      ["held to unknown", late.callId, { state: "unknown" }],
      ["held to unknown again", dropped.callId, { state: "unknown" }],
      ["held to unknown a third time", pending.callId, { state: "unknown" }],
      ["unknown to settled", late.callId, { state: "settled", actualMicros: 12n }],
      ["unknown to released", dropped.callId, { state: "released" }],
    ];
    for (const [name, callId, data] of moves) {
      await expect(update(callId, data), name).resolves.toBe(1);
    }
    const before = [
      { ...dropped, state: "released" },
      { ...late, state: "settled", actualMicros: 12n },
      { ...pending, state: "unknown" },
      { ...released, state: "released" },
      { ...settled, state: "settled", actualMicros: 40n },
      { ...zeroed, state: "settled", actualMicros: 0n },
    ];
    expect(await stored(goalId)).toEqual(before);

    // Refused by the trigger, each leaving every row as it was.
    const refusals: Array<[string, string, Partial<Reservation>, RegExp]> = [
      ["settled to released", settled.callId, { state: "released" }, FORWARD],
      ["released to held", dropped.callId, { state: "held" }, FORWARD],
      ["unknown to held", pending.callId, { state: "held" }, FORWARD],
      ["a second actual amount on a settled row", settled.callId, { actualMicros: 41n }, FINAL],
      ["a changed call id", settled.callId, { callId: call("other") }, KEEPS],
      ["a changed goal", settled.callId, { goalId: goal("nowhere") }, KEEPS],
      ["a changed window start", settled.callId, { startsAt: FEB_1 }, KEEPS],
      ["a changed payer", settled.callId, { payerRef: "someone-else" }, KEEPS],
      ["a changed price", settled.callId, { priceVersion: "price/2027-02" }, KEEPS],
      ["a changed bound", settled.callId, { upperMicros: 41n }, KEEPS],
    ];
    for (const [name, callId, data, words] of refusals) {
      await expect(update(callId, data), name).rejects.toSatisfy(triggerRefused(words));
      expect(await stored(goalId), name).toEqual(before);
    }
    // An update that changes nothing is accepted.
    await expect(
      update(settled.callId, { state: "settled", actualMicros: 40n, payerRef: settled.payerRef }),
    ).resolves.toBe(1);
    expect(await stored(goalId)).toEqual(before);
  });

  // 9. With its window.
  it("moves and removes reservations only with their window or their goal, through the foreign key's cascade", async () => {
    const carried = await addGoal("carried");
    const keeper = await addGoal("keeper");
    await addWindow(budgetWindow(carried, JAN_1, FEB_1));
    await addWindow(budgetWindow(carried, FEB_1, MAR_1));
    await addWindow(budgetWindow(keeper, JAN_1, FEB_1));
    const moves = reservation(carried, JAN_1, call("moves"));
    const second = reservation(carried, FEB_1, call("second"));
    const stays = reservation(keeper, JAN_1, call("stays"));
    for (const row of [moves, second, stays]) await insert(row);

    // A direct write could not move a reservation to another start...
    await expect(update(moves.callId, { startsAt: JAN_15 }), "a direct move").rejects.toSatisfy(
      triggerRefused(KEEPS),
    );
    expect(await storedCall(moves.callId)).toEqual(moves);
    // ...while the window that moves takes it along.
    const moved = { ...moves, startsAt: JAN_15 };
    await expect(
      system.$executeRawUnsafe(
        `UPDATE "goal_budget_windows" SET "startsAt" = $1::timestamptz
         WHERE "goalId" = $2 AND "startsAt" = $3::timestamptz`,
        JAN_15,
        carried,
        JAN_1,
      ),
    ).resolves.toBe(1);
    expect(await storedCall(moves.callId)).toEqual(moved);

    // Deleting a window takes its reservations and no other window's.
    await expect(
      system.$executeRawUnsafe(
        `DELETE FROM "goal_budget_windows" WHERE "goalId" = $1 AND "startsAt" = $2::timestamptz`,
        carried,
        FEB_1,
      ),
    ).resolves.toBe(1);
    expect(await storedCall(second.callId)).toBeUndefined();
    expect(await stored(carried)).toEqual([moved]);
    expect(await stored(keeper)).toEqual([stays]);

    // A goal that is renamed carries its reservations too, one cascade deeper.
    const renamed = goal("carried-renamed");
    await expect(
      system.$executeRawUnsafe(`UPDATE "goals" SET "id" = $1 WHERE "id" = $2`, renamed, carried),
    ).resolves.toBe(1);
    expect(await storedCall(moves.callId)).toEqual({ ...moved, goalId: renamed });

    // Deleting the goal takes its reservations and leaves another goal's.
    await system.goal.delete({ where: { id: renamed } });
    expect(await storedCall(moves.callId)).toBeUndefined();
    expect(await stored(keeper)).toEqual([stays]);
  });

  it("refuses to move a budget window to another member's goal and keeps its reservation private", async () => {
    const own = await addGoal("window-own");
    const theirs = await addGoal("window-theirs", beaChat, bea);
    const original = budgetWindow(own, JAN_1, FEB_1);
    const other = budgetWindow(theirs, FEB_1, MAR_1);
    await addWindow(original);
    await addWindow(other);
    const row = reservation(own, JAN_1, call("window-own"));
    await insert(row);

    await expect(
      system.$executeRaw`UPDATE "goal_budget_windows" SET "goalId" = ${theirs}
        WHERE "goalId" = ${own} AND "startsAt" = ${JAN_1}::timestamptz`,
    ).rejects.toSatisfy(triggerRefused(KEEPS));
    expect(await storedWindows(own)).toEqual([original]);
    expect(await storedWindows(theirs)).toEqual([other]);
    expect(await storedCall(row.callId)).toEqual(row);
    expect(await visibleTo(as(ada), own)).toEqual([row.callId]);
    expect(await visibleTo(as(bea), own)).toEqual([]);
    expect(await visibleTo(as(bea), theirs)).toEqual([]);
  });

  it("keeps a reservation's payer when another trigger tries to change it", async () => {
    const id = await addGoal("nested-update");
    await addWindow(budgetWindow(id, JAN_1, FEB_1));
    const row = reservation(id, JAN_1, call("nested-update"));
    await insert(row);

    await expect(
      owner.prisma.$transaction(async (tx) => {
        await tx.$executeRaw`CREATE TEMP TABLE rewrite_reservation_payer ("callId" text)`;
        await tx.$executeRaw`
          CREATE FUNCTION pg_temp.rewrite_reservation_payer() RETURNS trigger AS $$
          BEGIN
            UPDATE public.goal_reservations SET "payerRef" = 'changed-payer'
              WHERE "callId" = NEW."callId";
            RETURN NEW;
          END;
          $$ LANGUAGE plpgsql`;
        await tx.$executeRaw`
          CREATE TRIGGER rewrite_reservation_payer AFTER INSERT ON rewrite_reservation_payer
            FOR EACH ROW EXECUTE FUNCTION pg_temp.rewrite_reservation_payer()`;
        await tx.$executeRaw`INSERT INTO rewrite_reservation_payer VALUES (${row.callId})`;
      }),
    ).rejects.toSatisfy(triggerRefused(KEEPS));
    expect(await storedCall(row.callId)).toEqual(row);
  });

  // 10. The request role.
  it("lets the request role read the reservations of the goals she may read, and none of another member's nor once the chat anchor is gone, and take no write", async () => {
    const own = await addGoal("read-own");
    const theirs = await addGoal("read-theirs", beaChat, bea);
    const far = await addGoal("read-far", away, awayMember);
    await addWindow(budgetWindow(own, JAN_1, FEB_1));
    await addWindow(budgetWindow(theirs, JAN_1, FEB_1));
    await addWindow(budgetWindow(far, JAN_1, FEB_1, { currency: "EUR" }));
    const mine = reservation(own, JAN_1, call("read-own"));
    const hers = reservation(theirs, JAN_1, call("read-theirs"));
    const afar = reservation(far, JAN_1, call("read-far"));
    for (const row of [mine, hers, afar]) await insert(row);

    expect(await visibleTo(as(ada), own)).toEqual([mine.callId]);
    expect(await visibleTo(as(bea), own)).toEqual([]);
    expect(await visibleTo(as(bea), theirs)).toEqual([hers.callId]);
    // The same member in her other Space is another tenant to these reservations.
    const elsewhere = { spaceId: otherSpace, userId: ada.userId };
    expect(await visibleTo(elsewhere, own)).toEqual([]);
    expect(await visibleTo(elsewhere, far)).toEqual([afar.callId]);
    // A system context on the same login reads any goal's reservations.
    const total = await runAsSystem(
      reason,
      () =>
        prisma.$queryRaw<Array<{ count: number }>>`
          SELECT count(*)::int AS count FROM "goal_reservations"
          WHERE "goalId" IN (${own}, ${theirs}, ${far})`,
    );
    expect(total).toEqual([{ count: 3 }]);

    const before = await stored(own);
    // The request role reaches no row to update or delete, cannot insert, and cannot wipe.
    expect(
      await runAsTenant(
        as(ada),
        () =>
          prisma.$executeRaw`UPDATE "goal_reservations" SET "state" = 'released'
          WHERE "goalId" = ${own}`,
      ),
    ).toBe(0);
    expect(
      await runAsTenant(
        as(ada),
        () => prisma.$executeRaw`DELETE FROM "goal_reservations" WHERE "goalId" = ${own}`,
      ),
    ).toBe(0);
    await expect(
      runAsTenant(as(ada), () =>
        prisma.$executeRawUnsafe(INSERT, ...pgValues(reservation(own, JAN_1, call("forged")))),
      ),
      "an insert",
    ).rejects.toThrow(/row-level security/);
    await expect(
      runAsTenant(as(ada), () => prisma.$executeRawUnsafe('TRUNCATE "goal_reservations"')),
    ).rejects.toSatisfy(refused("42501", /permission denied/));
    expect(await stored(own)).toEqual(before);

    // A goal whose private chat is gone no longer shows its reservations; the rows stay.
    const chat = await newChat(ada);
    const anchored = await addGoal("anchor-gone", chat);
    await addWindow(budgetWindow(anchored, JAN_1, FEB_1));
    const anchoredRow = reservation(anchored, JAN_1, call("anchored"));
    await insert(anchoredRow);
    expect(await visibleTo(as(ada), anchored)).toEqual([anchoredRow.callId]);
    await system.thread.delete({ where: { id: chat.threadId } });
    expect(await visibleTo(as(ada), anchored)).toEqual([]);
    expect(await stored(anchored)).toEqual([anchoredRow]);

    // What SQL run for a member could do to its own session, with no key and with a guess: the
    // flag alone changes nothing.
    const client = await runtime.pool.connect();
    try {
      for (const keyGuess of ["", "guess"]) {
        await client.query(
          "SELECT set_config('app.space_id', $1, false), set_config('app.user_id', $2, false), set_config('app.rls_bypass', 'on', false), set_config('app.rls_bypass_key', $3, false)",
          [space, ada.userId, keyGuess],
        );
        // Straight from the table: a join to goals would hide behind that table's own policies.
        const visible = await client.query<{ count: number }>(
          `SELECT count(*)::int AS count FROM "goal_reservations"`,
        );
        const ownRows = await client.query<{ count: number }>(
          `SELECT count(*)::int AS count FROM "goal_reservations" r
           JOIN "goals" g ON g.id = r."goalId" WHERE g."spaceId" = $1 AND g."ownerId" = $2`,
          [space, ada.userId],
        );
        // Hers to read, and not one row more: the key is what a bypass needs.
        expect(ownRows.rows[0]!.count, keyGuess).toBeGreaterThan(0);
        expect(visible.rows[0]!.count, keyGuess).toBe(ownRows.rows[0]!.count);
        const reached = await client.query(
          `UPDATE "goal_reservations" SET "state" = 'released' WHERE "callId" = $1`,
          [mine.callId],
        );
        expect(reached.rowCount, keyGuess).toBe(0);
        await expect(
          client.query(INSERT, pgValues(reservation(own, JAN_1, call("forged")))),
          keyGuess,
        ).rejects.toThrow(/row-level security/);
      }
    } finally {
      client.release(true);
    }
    expect(await stored(own)).toEqual([mine]);
  });

  // 11. No direct removal.
  it("removes no reservation by a direct DELETE, not even in a system context: only the cascade of a deleted window does", async () => {
    const kept = await addGoal("kept");
    const doomed = await addGoal("doomed");
    await addWindow(budgetWindow(kept, JAN_1, FEB_1));
    await addWindow(budgetWindow(doomed, JAN_1, FEB_1));
    const row = reservation(kept, JAN_1, call("kept"));
    await insert(row);
    await insert(reservation(doomed, JAN_1, call("gone")));

    // The restrictive policy holds the runtime login, whatever command its grant gives it.
    expect(
      await system.$executeRawUnsafe(`DELETE FROM "goal_reservations" WHERE "goalId" = $1`, kept),
    ).toBe(0);
    expect(await system.$executeRawUnsafe(`DELETE FROM "goal_reservations"`)).toBe(0);
    expect(await stored(kept)).toEqual([row]);
    expect(await storedCount(doomed)).toBe(1);

    // The rows go when their window goes, through the cascade.
    await expect(
      system.$executeRawUnsafe(`DELETE FROM "goal_budget_windows" WHERE "goalId" = $1`, doomed),
    ).resolves.toBe(1);
    expect(await storedCount(doomed)).toBe(0);
    expect(await stored(kept)).toEqual([row]);
  });

  // 12. Zero residue.
  it("commits nothing of a transaction that inserts a good reservation and then a refused one", async () => {
    const residue = await addGoal("residue");
    await addWindow(budgetWindow(residue, JAN_1, FEB_1));
    const before = reservation(residue, JAN_1, call("before"));
    await insert(before);
    const good = reservation(residue, JAN_1, call("good"));
    const bad = reservation(residue, JAN_1, call("bad"), { upperMicros: 0n });
    await expect(
      system.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(INSERT, ...pgValues(good));
        await tx.$executeRawUnsafe(INSERT, ...pgValues(bad));
      }),
    ).rejects.toSatisfy(checkRefused("goal_reservations_upperMicros_check"));
    expect(await stored(residue)).toEqual([before]);
  });

  // 13. Through the model, system context.
  it("reaches the table through the model from a system context, with its window from either side", async () => {
    const goalId = await addGoal("model-reach");
    const row = budgetWindow(goalId, JAN_1, FEB_1, { heldMicros: 40n });
    await addWindow(row);
    const made = {
      goalId,
      startsAt: new Date(JAN_1),
      callId: call("model"),
      payerRef: "payer-ada",
      priceVersion: "price/2027-01",
      upperMicros: 40n,
      state: "held",
    };
    // No actual amount is given: it stays null until a receipt settles the call.
    expect(await system.goalReservation.create({ data: made })).toEqual({
      ...made,
      actualMicros: null,
    });
    expect(await stored(goalId)).toEqual([reservation(goalId, JAN_1, made.callId)]);

    // The owner's second pool reads the row with BigInt amounts and its real window.
    const rows = await runAsSystem(reason, () =>
      owner.prisma.goalReservation.findMany({ where: { goalId }, include: { window: true } }),
    );
    expect(rows).toEqual([{ ...made, actualMicros: null, window: datedWindow(row) }]);
    // From the window's side, the same row.
    expect(
      await runAsSystem(reason, () =>
        owner.prisma.goalBudgetWindow.findUnique({
          where: { goalId_startsAt: { goalId, startsAt: new Date(JAN_1) } },
          select: { reservations: { orderBy: { callId: "asc" } } },
        }),
      ),
    ).toEqual({ reservations: [{ ...made, actualMicros: null }] });
  });

  // 14. Through the model, protected table.
  it("treats the model as a protected table: a read without a context reaches nothing and is logged", async () => {
    const goalId = await addGoal("model-unscoped");
    await addWindow(budgetWindow(goalId, JAN_1, FEB_1));
    await insert(reservation(goalId, JAN_1, call("unscoped")));
    expect(ROW_SECURITY_MODELS.has("GoalReservation")).toBe(true);

    // No context reaches the stored row, and the call is logged for the run to fail on.
    expect(await prisma.goalReservation.findMany({ where: { goalId } })).toEqual([]);
    expect(drainUnscopedDatabaseAccess()).toContainEqual(
      expect.stringMatching(/^GoalReservation\.findMany\n/),
    );
  });

  // 15. Through the model, refusals.
  it("maps the table's refusals through the model and leaves the stored rows as they were", async () => {
    const goalId = await addGoal("model-refusals");
    const other = await addGoal("model-refusals-other");
    await addWindow(budgetWindow(goalId, JAN_1, FEB_1));
    await addWindow(budgetWindow(other, FEB_1, MAR_1));
    const made = {
      goalId,
      startsAt: new Date(JAN_1),
      callId: call("model-refusal"),
      payerRef: "payer-ada",
      priceVersion: "price/2027-01",
      upperMicros: 40n,
    };
    await system.goalReservation.create({ data: { ...made, state: "held" } });
    // A system context reaches the row: held to unknown goes through...
    await expect(
      system.goalReservation.update({ where: { callId: made.callId }, data: { state: "unknown" } }),
    ).resolves.toMatchObject({ state: "unknown", actualMicros: null });
    const before = await stored(goalId);
    // ...and unknown back to held is refused by the trigger, with its words.
    await expect(
      system.goalReservation.update({ where: { callId: made.callId }, data: { state: "held" } }),
    ).rejects.toThrow(FORWARD);

    // The restrictive delete policy holds every session of the runtime login, a system
    // context included.
    await expect(system.goalReservation.deleteMany({ where: { goalId } })).resolves.toEqual({
      count: 0,
    });

    // The same call again is a duplicate, and a start another goal's window holds is no
    // window of this goal.
    await expect(
      system.goalReservation.create({ data: { ...made, state: "held" } }),
      "the same call again",
    ).rejects.toSatisfy(isUniqueViolation);
    await expect(
      system.goalReservation.create({
        data: { ...made, callId: call("foreign-window"), startsAt: new Date(FEB_1), state: "held" },
      }),
      "another goal's window",
    ).rejects.toSatisfy(isForeignKeyViolation);

    // The bounds hold through the model as they hold through raw SQL.
    const refused: Array<[string, Prisma.GoalReservationUncheckedCreateInput, RegExp]> = [
      [
        "a bound of zero",
        { ...made, callId: call("zero"), upperMicros: 0n, state: "held" },
        /violates check constraint "goal_reservations_upperMicros_check"/,
      ],
      [
        "a negative actual amount",
        { ...made, callId: call("below-zero"), state: "settled", actualMicros: -1n },
        /violates check constraint "goal_reservations_actualMicros_check"/,
      ],
      [
        "settled without an amount",
        { ...made, callId: call("unsettled"), state: "settled" },
        /violates check constraint "goal_reservations_settled_check"/,
      ],
    ];
    for (const [name, data, words] of refused) {
      await expect(system.goalReservation.create({ data }), name).rejects.toThrow(words);
    }
    expect(await stored(goalId)).toEqual(before);
  });

  // 16. Through the model, request role.
  it("lets the request role read her own goal's reservations through the model and take no write", async () => {
    const own = await addGoal("model-rls-own");
    const mate = await addGoal("model-rls-mate", beaChat, bea);
    await addWindow(budgetWindow(own, JAN_1, FEB_1));
    await addWindow(budgetWindow(mate, JAN_1, FEB_1));
    const made = (goalId: string, name: string, state = "held") => ({
      goalId,
      startsAt: new Date(JAN_1),
      callId: call(name),
      payerRef: "payer-ada",
      priceVersion: "price/2027-01",
      upperMicros: 40n,
      state,
    });
    await system.goalReservation.create({ data: made(own, "rls-a") });
    await system.goalReservation.create({ data: made(own, "rls-b", "unknown") });
    await system.goalReservation.create({ data: made(mate, "rls-mate-a") });
    const before = await stored(own);

    // A member reads the reservations of her own goal, and none of another member's.
    const visible = (reader: { spaceId: string; userId: string }, goalId: string) =>
      runAsTenant(reader, () =>
        prisma.goalReservation.findMany({
          where: { goalId },
          orderBy: { callId: "asc" },
          select: { callId: true, state: true, upperMicros: true, actualMicros: true },
        }),
      );
    expect(await visible(as(ada), own)).toEqual([
      { callId: call("rls-a"), state: "held", upperMicros: 40n, actualMicros: null },
      { callId: call("rls-b"), state: "unknown", upperMicros: 40n, actualMicros: null },
    ]);
    expect(await visible(as(ada), mate)).toEqual([]);
    expect(await visible(as(bea), mate)).toEqual([
      { callId: call("rls-mate-a"), state: "held", upperMicros: 40n, actualMicros: null },
    ]);

    // The request role has no policy for a write: its insert is refused, an update reaches no
    // row (which the model reports as a missing record), and a delete reaches no row.
    await expect(
      runAsTenant(as(ada), () => prisma.goalReservation.create({ data: made(own, "rls-c") })),
    ).rejects.toThrow(/violates row-level security/);
    await expect(
      runAsTenant(as(ada), () =>
        prisma.goalReservation.update({
          where: { callId: call("rls-a") },
          data: { state: "released" },
        }),
      ),
    ).rejects.toSatisfy(isRecordNotFound);
    await expect(
      runAsTenant(as(ada), () => prisma.goalReservation.deleteMany({ where: { goalId: own } })),
    ).resolves.toEqual({ count: 0 });
    expect(await stored(own)).toEqual(before);
  });
});
