import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PrismaClient } from "../database/client.js";
import { createDb } from "../database/client.js";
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

type Chat = { spaceId: string; botId: string };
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

/** UTC instants with microseconds, cast in SQL: a JS Date would keep the milliseconds only. */
const JAN_1 = "2027-01-01T00:00:00.000000Z";
const JAN_15 = "2027-01-15T00:00:00.000000Z";
const FEB_1 = "2027-02-01T00:00:00.000000Z";
const FEB_15 = "2027-02-15T00:00:00.000000Z";
const MAR_1 = "2027-03-01T00:00:00.000000Z";
const APR_1 = "2027-04-01T00:00:00.000000Z";

// The SQLSTATE and words of each refusal the migration raises itself.
const OVERLAP = /may not overlap another window of its goal/;
const CURRENCY = /uses the currency of its goal/;

describePostgres("goal budget windows (PostgreSQL)", () => {
  const suffix = randomUUID();
  const organization = `goal-window-org-${suffix}`;
  const space = `goal-window-space-${suffix}`;
  const otherSpace = `goal-window-other-${suffix}`;
  const reason = "goal budget window test";
  let runtime: ReturnType<typeof createDb>;
  let owner: ReturnType<typeof createDb>;
  let prisma: PrismaClient;
  let system: PrismaClient;
  let away: Chat;
  let ada: Member;
  let bea: Member;
  let adaAway: Member;
  const userIds: string[] = [];
  const goal = (name: string) => `goal-window-${name}-${suffix}`;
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
  const addGoal = async (member: Member, name: string, chat: Chat = home) => {
    const id = goal(name);
    await system.goal.create({ data: goalFor(member, id, chat) });
    return id;
  };
  const addMember = async (name: string): Promise<{ userId: string }> => {
    const userId = `goal-window-${name}-${suffix}`;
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

  const window = (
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
  // The same window as the model reads it: instants are Dates, and these all fall on a whole
  // second.
  const dated = (row: BudgetWindow) => ({
    ...row,
    startsAt: new Date(row.startsAt),
    endsAt: new Date(row.endsAt),
  });

  const CAST: Record<string, string> = {
    goalId: "text",
    startsAt: "timestamptz",
    endsAt: "timestamptz",
    currency: "text",
    capMicros: "bigint",
    heldMicros: "bigint",
    spentMicros: "bigint",
  };
  const PG_INSERT = `INSERT INTO "goal_budget_windows"
    ("goalId", "startsAt", "endsAt", "currency", "capMicros", "heldMicros", "spentMicros")
    VALUES ($1, $2::timestamptz, $3::timestamptz, $4, $5::bigint, $6::bigint, $7::bigint)`;
  const pgValues = (row: BudgetWindow) => [
    row.goalId,
    row.startsAt,
    row.endsAt,
    row.currency,
    row.capMicros.toString(),
    row.heldMicros.toString(),
    row.spentMicros.toString(),
  ];
  // A window written through the runtime login in a system context.
  const insert = (row: BudgetWindow) => system.$executeRawUnsafe(PG_INSERT, ...pgValues(row));
  // Inserts only the columns named, so a caller can leave one out.
  const insertColumns = (row: Record<string, string>) => {
    const columns = Object.keys(row);
    return system.$executeRawUnsafe(
      `INSERT INTO "goal_budget_windows" (${columns.map((column) => `"${column}"`).join(", ")})
       VALUES (${columns.map((column, index) => `$${index + 1}::${CAST[column]}`).join(", ")})`,
      ...columns.map((column) => row[column]!),
    );
  };

  // The stored rows, read from the table owner's connection on a second pool. Instants come back
  // as text in UTC with their six fractional digits, never through a Date.
  const stored = (goalId: string) =>
    runAsSystem(
      reason,
      () =>
        owner.prisma.$queryRaw<BudgetWindow[]>`
        SELECT "goalId", "currency", "capMicros", "heldMicros", "spentMicros",
          to_char("startsAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "startsAt",
          to_char("endsAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "endsAt"
        FROM "goal_budget_windows" WHERE "goalId" = ${goalId} ORDER BY "startsAt"`,
    );
  const storedCount = (goalId: string) =>
    runAsSystem(
      reason,
      () =>
        owner.prisma.$queryRaw<Array<{ count: number }>>`
        SELECT count(*)::int AS count FROM "goal_budget_windows" WHERE "goalId" = ${goalId}`,
    ).then((rows) => rows[0]!.count);
  // The window of one goal that owns an instant: left-closed and right-open.
  const windowAt = (goalId: string, instant: string) =>
    runAsSystem(
      reason,
      () =>
        owner.prisma.$queryRaw<Array<{ startsAt: string }>>`
        SELECT to_char("startsAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "startsAt"
        FROM "goal_budget_windows"
        WHERE "goalId" = ${goalId}
          AND "startsAt" <= ${instant}::timestamptz
          AND "endsAt" > ${instant}::timestamptz
        ORDER BY "startsAt"`,
    ).then((rows) => rows.map((row) => row.startsAt));
  // What the request role may read of one goal's windows.
  const visibleTo = (reader: { spaceId: string; userId: string }, goalId: string) =>
    runAsTenant(
      reader,
      () =>
        prisma.$queryRaw<Array<{ startsAt: string }>>`
        SELECT to_char("startsAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "startsAt"
        FROM "goal_budget_windows" WHERE "goalId" = ${goalId} ORDER BY "startsAt"`,
    ).then((rows) => rows.map((row) => row.startsAt));

  // A raw statement reports a refusal as its SQLSTATE under the driver error, with its reason.
  const refused = (code: string, pattern: RegExp) => (error: unknown) => {
    const raw = error as {
      message?: string;
      meta?: { driverAdapterError?: { cause?: { originalCode?: string } } };
    };
    return (
      raw.meta?.driverAdapterError?.cause?.originalCode === code && pattern.test(raw.message ?? "")
    );
  };
  // A pg client reports the SQLSTATE on the error itself.
  const pgRefused = (code: string, pattern: RegExp) => (error: unknown) => {
    const raw = error as { code?: string; message?: string };
    return raw.code === code && pattern.test(raw.message ?? "");
  };
  const checkRefused = (constraint: string) =>
    refused("23514", new RegExp(`check constraint "${constraint}"`));
  const overlapRefused = refused("23P01", OVERLAP);
  const currencyRefused = refused("23514", CURRENCY);

  // A second connection of the runtime login in a system context, with bounded waits so a
  // regression ends instead of leaving a connection idle in a transaction on the shared host.
  const connect = async () => {
    const client = await runAsSystem(reason, () => runtime.pool.connect());
    await client.query("SET lock_timeout = '5s'");
    await client.query("SET statement_timeout = '10s'");
    return client;
  };
  // Holds `first` in an open transaction on one connection while `during` runs on others.
  const whileHeld = async (
    first: BudgetWindow,
    during: (commit: () => Promise<void>) => Promise<void>,
  ) => {
    const holder = await connect();
    let open = true;
    const commit = async () => {
      await holder.query("COMMIT");
      open = false;
    };
    try {
      await holder.query("BEGIN");
      await holder.query(PG_INSERT, pgValues(first));
      await during(commit);
      if (open) await commit();
    } finally {
      holder.release(true);
    }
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
      data: {
        id: organization,
        name: "Goal budget windows",
        slug: organization,
        createdAt: new Date(),
      },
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
    // Ada also belongs to a second Space, with a chat of her own there.
    await system.space.create({
      data: { id: otherSpace, organizationId: organization, name: "Other" },
    });
    away = {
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
    adaAway = await addMembership(adaUser, away);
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

  it("has the seven columns, the constraints, one index, two triggers and two policies", async () => {
    const [table] = await owner.prisma.$queryRaw<Array<{ name: string | null }>>`
      SELECT to_regclass('public.goal_budget_windows')::text AS name`;
    expect(table).toEqual({ name: "goal_budget_windows" });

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
      WHERE table_schema = 'public' AND table_name = 'goal_budget_windows'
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
      {
        name: "endsAt",
        type: "timestamp with time zone",
        nullable: "NO",
        fallback: null,
        precision: 6,
      },
      { name: "currency", type: "text", nullable: "NO", fallback: null, precision: null },
      { name: "capMicros", type: "bigint", nullable: "NO", fallback: null, precision: null },
      { name: "heldMicros", type: "bigint", nullable: "NO", fallback: "0", precision: null },
      { name: "spentMicros", type: "bigint", nullable: "NO", fallback: "0", precision: null },
    ]);

    const constraints = await owner.prisma.$queryRaw<
      Array<{ name: string; type: string; definition: string }>
    >`
      SELECT c.conname AS name, c.contype::text AS type, pg_get_constraintdef(c.oid) AS definition
      FROM pg_constraint c
      JOIN pg_class t ON t.oid = c.conrelid
      JOIN pg_namespace n ON n.oid = t.relnamespace
      WHERE n.nspname = 'public' AND t.relname = 'goal_budget_windows' AND c.contype <> 'n'
      ORDER BY c.conname`;
    expect(constraints.map((row) => [row.name, row.type])).toEqual([
      ["goal_budget_windows_capMicros_check", "c"],
      ["goal_budget_windows_endsAt_check", "c"],
      ["goal_budget_windows_goalId_fkey", "f"],
      ["goal_budget_windows_heldMicros_check", "c"],
      ["goal_budget_windows_pkey", "p"],
      ["goal_budget_windows_spentMicros_check", "c"],
    ]);
    expect(Object.fromEntries(constraints.map((row) => [row.name, row.definition]))).toEqual({
      goal_budget_windows_capMicros_check: expect.stringMatching(/CHECK \(\("capMicros" >= 0\)\)/),
      goal_budget_windows_endsAt_check: expect.stringMatching(
        /CHECK \(\("endsAt" > "startsAt"\)\)/,
      ),
      goal_budget_windows_goalId_fkey: expect.stringMatching(
        /FOREIGN KEY \("goalId"\) REFERENCES goals\(id\) ON UPDATE CASCADE ON DELETE CASCADE/,
      ),
      goal_budget_windows_heldMicros_check: expect.stringMatching(
        /CHECK \(\("heldMicros" >= 0\)\)/,
      ),
      goal_budget_windows_pkey: expect.stringMatching(/PRIMARY KEY \("goalId", "startsAt"\)/),
      goal_budget_windows_spentMicros_check: expect.stringMatching(
        /CHECK \(\("spentMicros" >= 0\)\)/,
      ),
    });

    const indexes = await owner.prisma.$queryRaw<Array<{ indexname: string }>>`
      SELECT indexname FROM pg_indexes
      WHERE schemaname = 'public' AND tablename = 'goal_budget_windows' ORDER BY indexname`;
    expect(indexes).toEqual([{ indexname: "goal_budget_windows_pkey" }]);

    const [relation] = await owner.prisma.$queryRaw<Array<{ rowsecurity: boolean }>>`
      SELECT relrowsecurity AS rowsecurity FROM pg_class
      WHERE relnamespace = 'public'::regnamespace AND relname = 'goal_budget_windows'`;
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
      WHERE schemaname = 'public' AND tablename = 'goal_budget_windows' ORDER BY policyname`;
    expect(policies).toHaveLength(2);
    const [readPolicy, systemPolicy] = policies;
    expect(readPolicy).toMatchObject({
      name: "goal_budget_windows_read",
      cmd: "SELECT",
      permissive: "PERMISSIVE",
      withCheck: null,
    });
    // The read policy reads goals through goals' own policies; the system policy is the bypass.
    expect(readPolicy!.qual.replace(/\s+/g, " ")).toMatch(
      /EXISTS \( SELECT 1 FROM goals g WHERE \(g\.id = goal_budget_windows\."goalId"\)\)/,
    );
    expect(systemPolicy).toEqual({
      name: "goal_budget_windows_system",
      cmd: "ALL",
      permissive: "PERMISSIVE",
      qual: "( SELECT app_rls_bypass() AS app_rls_bypass)",
      withCheck: null,
    });

    // The runtime login holds the four row commands and nothing else on the table.
    const [privileges] = await prisma.$queryRaw<Array<Record<string, boolean>>>`
      SELECT has_table_privilege(current_user, 'goal_budget_windows', 'SELECT') AS "select",
             has_table_privilege(current_user, 'goal_budget_windows', 'INSERT') AS "insert",
             has_table_privilege(current_user, 'goal_budget_windows', 'UPDATE') AS "update",
             has_table_privilege(current_user, 'goal_budget_windows', 'DELETE') AS "delete",
             has_table_privilege(current_user, 'goal_budget_windows', 'TRUNCATE') AS "truncate",
             has_table_privilege(current_user, 'goal_budget_windows', 'REFERENCES') AS "references",
             has_table_privilege(current_user, 'goal_budget_windows', 'TRIGGER') AS "trigger"`;
    expect(privileges).toEqual({
      select: true,
      insert: true,
      update: true,
      delete: true,
      truncate: false,
      references: false,
      trigger: false,
    });

    const triggers = await owner.prisma.$queryRaw<Array<{ name: string; definition: string }>>`
      SELECT t.tgname AS name, pg_get_triggerdef(t.oid) AS definition
      FROM pg_trigger t
      JOIN pg_class c ON c.oid = t.tgrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relname = 'goal_budget_windows' AND NOT t.tgisinternal
      ORDER BY t.tgname`;
    expect(triggers).toHaveLength(2);
    expect(triggers[0]).toEqual({
      name: "goal_budget_change",
      definition:
        'CREATE TRIGGER goal_budget_change AFTER INSERT OR DELETE OR UPDATE OF "startsAt", "endsAt", currency, "capMicros", "heldMicros", "spentMicros" ON public.goal_budget_windows FOR EACH ROW EXECUTE FUNCTION notify_goal_member()',
    });
    expect(triggers[1]!.name).toBe("goal_budget_window_fits_its_goal");
    expect(triggers[1]!.definition).toMatch(
      /BEFORE INSERT OR UPDATE OF "goalId", "startsAt", "endsAt", currency ON public\.goal_budget_windows FOR EACH ROW EXECUTE FUNCTION goal_budget_window_fits_its_goal\(\)/,
    );

    const functions = await owner.prisma.$queryRaw<
      Array<{ name: string; security: boolean; config: string[] | null; publicExecute: boolean }>
    >`
      SELECT p.proname AS name, p.prosecdef AS security, p.proconfig AS config,
        has_function_privilege('public', p.oid, 'EXECUTE') AS "publicExecute"
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'public' AND p.proname LIKE 'goal_budget_window%'`;
    expect(functions).toEqual([
      {
        name: "goal_budget_window_fits_its_goal",
        security: true,
        config: ["search_path=pg_catalog, pg_temp"],
        publicExecute: false,
      },
    ]);
  });

  it("round-trips microseconds, the currency and 64-bit amounts on another connection", async () => {
    const shaped = await addGoal(ada, "round");
    const big = {
      capMicros: 9007199254740993n,
      heldMicros: 9007199254740995n,
      spentMicros: 9007199254740997n,
    };
    const written = window(
      shaped,
      "2027-04-01T00:00:00.123456Z",
      "2027-05-01T12:30:59.654321Z",
      big,
    );
    await insert(written);
    // A window written without the two amounts that have a default.
    await insertColumns({
      goalId: shaped,
      startsAt: "2027-06-01T00:00:00.000000Z",
      endsAt: "2027-07-01T00:00:00.000000Z",
      currency: "USD",
      capMicros: "1",
    });
    expect(await stored(shaped)).toEqual([
      written,
      window(shaped, "2027-06-01T00:00:00.000000Z", "2027-07-01T00:00:00.000000Z", {
        capMicros: 1n,
      }),
    ]);
  });

  it("gives a shared endpoint to the later window only", async () => {
    const adjacent = await addGoal(ada, "adjacent");
    await insert(window(adjacent, JAN_1, FEB_1));
    await insert(window(adjacent, FEB_1, MAR_1));
    expect(await stored(adjacent)).toEqual([
      window(adjacent, JAN_1, FEB_1),
      window(adjacent, FEB_1, MAR_1),
    ]);
    expect(await windowAt(adjacent, "2027-01-01T00:00:00.000000Z")).toEqual([JAN_1]);
    expect(await windowAt(adjacent, "2027-01-31T23:59:59.999999Z")).toEqual([JAN_1]);
    expect(await windowAt(adjacent, "2027-02-01T00:00:00.000000Z")).toEqual([FEB_1]);
    expect(await windowAt(adjacent, "2027-02-28T23:59:59.999999Z")).toEqual([FEB_1]);
    expect(await windowAt(adjacent, MAR_1)).toEqual([]);
    expect(await windowAt(adjacent, "2026-12-31T23:59:59.999999Z")).toEqual([]);
  });

  it("refuses an empty or inverted range and a negative amount, and needs every column", async () => {
    const bounded = await addGoal(ada, "bounded");
    const refusals: Array<[string, BudgetWindow, string]> = [
      ["ends at its start", window(bounded, JAN_1, JAN_1), "goal_budget_windows_endsAt_check"],
      ["ends before its start", window(bounded, FEB_1, JAN_1), "goal_budget_windows_endsAt_check"],
      [
        "cap below zero",
        window(bounded, JAN_1, FEB_1, { capMicros: -1n }),
        "goal_budget_windows_capMicros_check",
      ],
      [
        "held below zero",
        window(bounded, JAN_1, FEB_1, { heldMicros: -1n }),
        "goal_budget_windows_heldMicros_check",
      ],
      [
        "spent below zero",
        window(bounded, JAN_1, FEB_1, { spentMicros: -1n }),
        "goal_budget_windows_spentMicros_check",
      ],
    ];
    for (const [name, row, constraint] of refusals) {
      await expect(insert(row), name).rejects.toSatisfy(checkRefused(constraint));
    }
    // One microsecond is a window, and zero is a fair cap, hold and spend.
    const brief = window(bounded, "2027-02-10T00:00:00.000000Z", "2027-02-10T00:00:00.000001Z", {
      capMicros: 0n,
    });
    await insert(brief);
    expect(await stored(bounded)).toEqual([brief]);

    // Every column without a default is required.
    const whole: Record<string, string> = {
      goalId: bounded,
      startsAt: "2027-03-01T00:00:00.000000Z",
      endsAt: APR_1,
      currency: "USD",
      capMicros: "100",
      heldMicros: "0",
      spentMicros: "0",
    };
    for (const column of ["goalId", "startsAt", "endsAt", "currency", "capMicros"]) {
      const incomplete = Object.fromEntries(
        Object.entries(whole).filter(([name]) => name !== column),
      );
      await expect(insertColumns(incomplete), column).rejects.toSatisfy(
        refused("23502", new RegExp(`null value in column "${column}"`)),
      );
    }
    // A window for a goal that does not exist names no goal.
    await expect(insert(window(goal("nowhere"), JAN_1, FEB_1))).rejects.toSatisfy(
      refused("23503", /goal_budget_windows_goalId_fkey|foreign key constraint/),
    );
    expect(await stored(bounded)).toEqual([brief]);
    expect(await storedCount(goal("nowhere"))).toBe(0);
  });

  it("refuses a second window under the same goal and start, leaving the first unchanged", async () => {
    const unique = await addGoal(ada, "unique");
    const first = window(unique, JAN_1, FEB_1, { heldMicros: 3n });
    await insert(first);
    await expect(insert(window(unique, JAN_1, MAR_1, { capMicros: 7n }))).rejects.toSatisfy(
      refused("23505", /goal_budget_windows_pkey/),
    );
    expect(await stored(unique)).toEqual([first]);
  });

  it("lets another goal hold a window at the same start", async () => {
    const unique = await addGoal(ada, "shared-start");
    const other = await addGoal(ada, "shared-start-other");
    await insert(window(unique, JAN_1, FEB_1));
    await insert(window(other, JAN_1, MAR_1, { capMicros: 7n }));
    expect((await stored(other)).map((row) => row.startsAt)).toEqual([JAN_1]);
  });

  it("records a spend above the cap and a hold and spend together above it", async () => {
    const overspent = await addGoal(ada, "overspend");
    const over = window(overspent, JAN_1, FEB_1, { capMicros: 100n, spentMicros: 101n });
    await insert(over);
    expect(await stored(overspent)).toEqual([over]);
    const [compared] = await runAsSystem(
      reason,
      () =>
        owner.prisma.$queryRaw<Array<{ overspent: boolean }>>`
        SELECT "spentMicros" > "capMicros" AS overspent FROM "goal_budget_windows"
        WHERE "goalId" = ${overspent} AND "startsAt" = ${JAN_1}::timestamptz`,
    );
    expect(compared).toEqual({ overspent: true });

    const committed = await addGoal(ada, "committed");
    const overHeld = window(committed, JAN_1, FEB_1, {
      capMicros: 100n,
      heldMicros: 60n,
      spentMicros: 60n,
    });
    await insert(overHeld);
    expect(await stored(committed)).toEqual([overHeld]);
  });

  it("refuses an overlapping window and accepts the same interval for another goal", async () => {
    const overlapped = await addGoal(ada, "overlap");
    const held = window(overlapped, JAN_1, FEB_1);
    await insert(held);
    const refusals: Array<[string, BudgetWindow]> = [
      ["start a microsecond earlier", window(overlapped, "2027-01-31T23:59:59.999999Z", MAR_1)],
      ["inside", window(overlapped, JAN_15, FEB_15)],
      ["covering", window(overlapped, "2026-12-01T00:00:00.000000Z", APR_1)],
      [
        "contained",
        window(overlapped, "2027-01-05T00:00:00.000000Z", "2027-01-10T00:00:00.000000Z"),
      ],
    ];
    for (const [name, row] of refusals) {
      await expect(insert(row), name).rejects.toSatisfy(overlapRefused);
      expect(await stored(overlapped), name).toEqual([held]);
      expect(await windowAt(overlapped, "2027-01-31T23:59:59.999999Z"), name).toEqual([JAN_1]);
    }
    const other = await addGoal(ada, "overlap-other");
    const same = window(other, JAN_15, FEB_15);
    await insert(same);
    expect(await stored(other)).toEqual([same]);
  });

  it("refuses an update into a neighbour, lets an end meet one, and never conflicts with itself", async () => {
    const moves = await addGoal(ada, "moves");
    await insert(window(moves, JAN_1, FEB_1));
    await insert(window(moves, FEB_1, MAR_1));
    // Moving a start into the neighbour before it...
    await expect(
      system.$executeRaw`UPDATE "goal_budget_windows" SET "startsAt" = ${JAN_15}::timestamptz
        WHERE "goalId" = ${moves} AND "startsAt" = ${FEB_1}::timestamptz`,
    ).rejects.toSatisfy(overlapRefused);
    // ...and extending an end into the neighbour after it are refused.
    await expect(
      system.$executeRaw`UPDATE "goal_budget_windows" SET "endsAt" = ${FEB_15}::timestamptz
        WHERE "goalId" = ${moves} AND "startsAt" = ${JAN_1}::timestamptz`,
    ).rejects.toSatisfy(overlapRefused);
    expect(await stored(moves)).toEqual([window(moves, JAN_1, FEB_1), window(moves, FEB_1, MAR_1)]);

    // An end that meets the neighbour's start exactly touches it.
    const meets = await addGoal(ada, "meets");
    await insert(window(meets, JAN_1, JAN_15));
    await insert(window(meets, FEB_1, MAR_1));
    await expect(
      system.$executeRaw`UPDATE "goal_budget_windows" SET "endsAt" = ${FEB_1}::timestamptz
        WHERE "goalId" = ${meets} AND "startsAt" = ${JAN_1}::timestamptz`,
    ).resolves.toBe(1);
    expect(await stored(meets)).toEqual([window(meets, JAN_1, FEB_1), window(meets, FEB_1, MAR_1)]);

    // A window does not conflict with itself when its end moves away from every neighbour.
    const alone = await addGoal(ada, "alone");
    await insert(window(alone, JAN_1, FEB_1));
    await expect(
      system.$executeRaw`UPDATE "goal_budget_windows" SET "endsAt" = ${MAR_1}::timestamptz
        WHERE "goalId" = ${alone} AND "startsAt" = ${JAN_1}::timestamptz`,
    ).resolves.toBe(1);
    expect(await stored(alone)).toEqual([window(alone, JAN_1, MAR_1)]);
    // A start that moves inside the window's own old range conflicts with nothing either: the
    // row being updated never counts as its own overlap.
    await expect(
      system.$executeRaw`UPDATE "goal_budget_windows" SET "startsAt" = ${JAN_15}::timestamptz
        WHERE "goalId" = ${alone} AND "startsAt" = ${JAN_1}::timestamptz`,
    ).resolves.toBe(1);
    expect(await stored(alone)).toEqual([window(alone, JAN_15, MAR_1)]);

    // Updating only the amounts changes them without firing the trigger's goal lock: the update
    // ends while another session still holds the goal row locked. The bound fails a regression.
    const amounts = await addGoal(ada, "amounts");
    await insert(window(amounts, JAN_1, FEB_1, { heldMicros: 1n, spentMicros: 2n }));
    const holder = await connect();
    const updater = await connect();
    try {
      await holder.query("BEGIN");
      await holder.query(`SELECT 1 FROM "goals" WHERE "id" = $1 FOR UPDATE`, [amounts]);
      const updated = await updater.query(
        `UPDATE "goal_budget_windows" SET "heldMicros" = $1::bigint, "spentMicros" = $2::bigint
         WHERE "goalId" = $3`,
        ["60", "61", amounts],
      );
      expect(updated.rowCount).toBe(1);
    } finally {
      await holder.query("ROLLBACK").catch(() => undefined);
      holder.release(true);
      updater.release(true);
    }
    expect(await stored(amounts)).toEqual([
      window(amounts, JAN_1, FEB_1, { heldMicros: 60n, spentMicros: 61n }),
    ]);
  });

  it("rolls back a transaction that inserts a good window and then an overlapping one", async () => {
    const residue = await addGoal(ada, "residue");
    const before = window(residue, JAN_1, FEB_1, { heldMicros: 4n });
    await insert(before);
    const good = window(residue, MAR_1, APR_1, { heldMicros: 9n });
    const overlap = window(residue, "2027-03-15T00:00:00.000000Z", "2027-04-15T00:00:00.000000Z");
    await expect(
      system.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(PG_INSERT, ...pgValues(good));
        await tx.$executeRawUnsafe(PG_INSERT, ...pgValues(overlap));
      }),
    ).rejects.toSatisfy(overlapRefused);
    expect(await stored(residue)).toEqual([before]);
  });

  it("fixes the currency per goal", async () => {
    const usd = await addGoal(ada, "usd");
    const first = window(usd, JAN_1, FEB_1);
    const second = window(usd, MAR_1, APR_1, { capMicros: 50n });
    await insert(first);
    await insert(second);
    // A later, non-overlapping window in another currency is refused and writes nothing.
    const euros = window(usd, "2027-05-01T00:00:00.000000Z", "2027-06-01T00:00:00.000000Z", {
      currency: "EUR",
    });
    await expect(insert(euros)).rejects.toSatisfy(currencyRefused);
    // A window that both overlaps and uses another currency is refused for the overlap.
    await expect(insert(window(usd, JAN_15, FEB_15, { currency: "EUR" }))).rejects.toSatisfy(
      overlapRefused,
    );
    // An UPDATE of an existing window to another currency is refused while another window of
    // the goal keeps the old one.
    await expect(
      system.$executeRaw`UPDATE "goal_budget_windows" SET "currency" = 'EUR'
        WHERE "goalId" = ${usd} AND "startsAt" = ${JAN_1}::timestamptz`,
    ).rejects.toSatisfy(currencyRefused);
    expect(await stored(usd)).toEqual([first, second]);

    // Another goal's first window is EUR, and its second EUR window is accepted...
    const euroGoal = await addGoal(ada, "eur");
    const eurFirst = window(euroGoal, JAN_1, FEB_1, { currency: "EUR" });
    const eurSecond = window(euroGoal, FEB_1, MAR_1, { currency: "EUR" });
    await insert(eurFirst);
    await insert(eurSecond);
    expect(await stored(euroGoal)).toEqual([eurFirst, eurSecond]);
    // ...while a USD window of that goal is refused.
    await expect(insert(window(euroGoal, MAR_1, APR_1, { currency: "USD" }))).rejects.toSatisfy(
      currencyRefused,
    );
    expect(await stored(euroGoal)).toEqual([eurFirst, eurSecond]);

    // A goal's first window may be any currency.
    const yen = await addGoal(ada, "jpy");
    const yenFirst = window(yen, JAN_1, FEB_1, { currency: "JPY" });
    await insert(yenFirst);
    expect(await stored(yen)).toEqual([yenFirst]);

    // A sole window fixes its goal's currency too: a system update of its currency is refused
    // and leaves the row as it was, and a later window must still use the goal's currency.
    await expect(
      system.$executeRaw`UPDATE "goal_budget_windows" SET "currency" = 'EUR'
        WHERE "goalId" = ${yen} AND "startsAt" = ${JAN_1}::timestamptz`,
    ).rejects.toSatisfy(currencyRefused);
    expect(await stored(yen)).toEqual([yenFirst]);
    await expect(insert(window(yen, FEB_1, MAR_1, { currency: "EUR" }))).rejects.toSatisfy(
      currencyRefused,
    );
    await insert(window(yen, FEB_1, MAR_1, { currency: "JPY" }));
    expect(await stored(yen)).toEqual([yenFirst, window(yen, FEB_1, MAR_1, { currency: "JPY" })]);

    // A sole window that already holds and spends keeps its currency: renaming it would rewrite
    // settled amounts as another currency.
    const spent = await addGoal(ada, "sole-spent");
    const sole = window(spent, JAN_1, FEB_1, {
      capMicros: 0n,
      heldMicros: 9n,
      spentMicros: 101n,
    });
    await insert(sole);
    await expect(
      system.$executeRaw`UPDATE "goal_budget_windows" SET "currency" = 'EUR'
        WHERE "goalId" = ${spent} AND "startsAt" = ${JAN_1}::timestamptz`,
    ).rejects.toSatisfy(currencyRefused);
    expect(await stored(spent)).toEqual([sole]);
  });

  it("takes its windows with the goal and leaves other goals' windows alone", async () => {
    const doomed = await addGoal(ada, "doomed");
    const keeper = await addGoal(ada, "keeper");
    await insert(window(doomed, JAN_1, FEB_1));
    await insert(window(doomed, FEB_1, MAR_1));
    const kept = window(keeper, JAN_1, FEB_1);
    await insert(kept);
    await system.goal.delete({ where: { id: doomed } });
    expect(await storedCount(doomed)).toBe(0);
    expect(await stored(keeper)).toEqual([kept]);
  });

  it("lets the request role read the windows of the goals it may read, and write none", async () => {
    const own = await addGoal(ada, "read-own");
    const theirs = await addGoal(bea, "read-bea");
    const far = await addGoal(adaAway, "read-far", away);
    await insert(window(own, JAN_1, FEB_1, { heldMicros: 2n, spentMicros: 3n }));
    await insert(window(theirs, JAN_1, FEB_1));
    await insert(window(far, JAN_1, FEB_1, { currency: "EUR" }));

    expect(await visibleTo(as(ada), own)).toEqual([JAN_1]);
    expect(await visibleTo(as(bea), own)).toEqual([]);
    expect(await visibleTo(as(bea), theirs)).toEqual([JAN_1]);
    // The same member in her other Space is another tenant to these windows.
    expect(await visibleTo({ spaceId: otherSpace, userId: ada.userId }, own)).toEqual([]);
    expect(await visibleTo({ spaceId: otherSpace, userId: ada.userId }, far)).toEqual([JAN_1]);
    // A system context on the same login reads any goal's windows.
    const total = await runAsSystem(
      reason,
      () =>
        prisma.$queryRaw<Array<{ count: number }>>`
        SELECT count(*)::int AS count FROM "goal_budget_windows"
        WHERE "goalId" IN (${own}, ${theirs}, ${far})`,
    );
    expect(total).toEqual([{ count: 3 }]);

    const before = await stored(own);
    // The request role reaches no row to update or delete, cannot insert, and cannot wipe.
    expect(
      await runAsTenant(
        as(ada),
        () =>
          prisma.$executeRaw`UPDATE "goal_budget_windows" SET "heldMicros" = 99
          WHERE "goalId" = ${own}`,
      ),
    ).toBe(0);
    expect(
      await runAsTenant(
        as(ada),
        () => prisma.$executeRaw`DELETE FROM "goal_budget_windows" WHERE "goalId" = ${own}`,
      ),
    ).toBe(0);
    await expect(
      runAsTenant(
        as(ada),
        () =>
          prisma.$executeRaw`INSERT INTO "goal_budget_windows"
          ("goalId", "startsAt", "endsAt", "currency", "capMicros")
          VALUES (${own}, '2028-01-01T00:00:00Z'::timestamptz, '2028-02-01T00:00:00Z'::timestamptz,
            'USD', 100)`,
      ),
    ).rejects.toThrow(/row-level security/);
    // A request role is refused for every insert into a goal whose windows she cannot read,
    // whatever the overlap and currency checks would answer: one refusal, no hidden answer.
    expect(await visibleTo(as(ada), theirs)).toEqual([]);
    const probes = [
      window(theirs, JAN_15, FEB_15),
      window(theirs, FEB_1, MAR_1, { currency: "EUR" }),
      window(theirs, FEB_1, MAR_1),
    ];
    for (const probe of probes) {
      await expect(
        runAsTenant(as(ada), () => prisma.$executeRawUnsafe(PG_INSERT, ...pgValues(probe))),
      ).rejects.toSatisfy(refused("42501", /row-level security/));
    }
    expect(await stored(theirs)).toEqual([window(theirs, JAN_1, FEB_1)]);
    await expect(
      runAsTenant(as(ada), () => prisma.$executeRawUnsafe('TRUNCATE "goal_budget_windows"')),
    ).rejects.toSatisfy(refused("42501", /permission denied/));
    expect(await stored(own)).toEqual(before);
  });

  it("ignores a bypass that a tenant session turns on itself, without the key", async () => {
    const mine = await addGoal(ada, "bypass-ada");
    const hidden = await addGoal(bea, "bypass-bea");
    await insert(window(mine, JAN_1, FEB_1));
    await insert(window(hidden, JAN_1, FEB_1));
    expect(await storedCount(hidden)).toBeGreaterThan(0);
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
          `SELECT count(*)::int AS count FROM "goal_budget_windows"`,
        );
        const own = await client.query<{ count: number }>(
          `SELECT count(*)::int AS count FROM "goal_budget_windows" w
           JOIN "goals" g ON g.id = w."goalId" WHERE g."spaceId" = $1 AND g."ownerId" = $2`,
          [space, ada.userId],
        );
        expect(own.rows[0]!.count, keyGuess).toBeGreaterThan(0);
        expect(visible.rows[0]!.count, keyGuess).toBe(own.rows[0]!.count);
        await expect(
          client.query(
            PG_INSERT,
            pgValues(window(mine, "2028-01-01T00:00:00.000000Z", "2028-02-01T00:00:00.000000Z")),
          ),
          keyGuess,
        ).rejects.toThrow(/row-level security/);
      }
    } finally {
      client.release(true);
    }
  });

  // A window exists for other connections only once the transaction that wrote it commits:
  // while that transaction is open, another system connection and the request role read none
  // of it.
  it("shows a window to other connections only once its transaction commits", async () => {
    const pending = await addGoal(ada, "pending");
    const held = window(pending, JAN_1, FEB_1, { heldMicros: 2n });
    await whileHeld(held, async (commit) => {
      expect(await storedCount(pending)).toBe(0);
      expect(await stored(pending)).toEqual([]);
      expect(await visibleTo(as(ada), pending)).toEqual([]);
      await commit();
      expect(await storedCount(pending)).toBe(1);
      expect(await stored(pending)).toEqual([held]);
      expect(await visibleTo(as(ada), pending)).toEqual([JAN_1]);
    });
  });

  // Writers of one goal's windows wait for each other on the goal row lock, so the second reads
  // what the first committed. That is airtight at READ COMMITTED; a REPEATABLE READ or
  // SERIALIZABLE writer whose snapshot predates a concurrent commit is TASK-0080's boundary.
  it("makes two writers of one goal's windows wait for each other", async () => {
    // Overlapping: the second waits, then is refused for the window the first committed.
    const overlapped = await addGoal(ada, "race-overlap");
    await whileHeld(window(overlapped, JAN_1, FEB_1), async (commit) => {
      const second = await connect();
      try {
        const late = expect(
          second.query(PG_INSERT, pgValues(window(overlapped, JAN_15, FEB_15))),
        ).rejects.toSatisfy(pgRefused("23P01", OVERLAP));
        expect(await stillWaiting(late)).toBe("waiting");
        await commit();
        await late;
      } finally {
        second.release(true);
      }
    });
    expect(await stored(overlapped)).toEqual([window(overlapped, JAN_1, FEB_1)]);

    // Another currency: the second waits, then is refused for the first window's currency.
    const currency = await addGoal(ada, "race-currency");
    await whileHeld(window(currency, JAN_1, FEB_1), async (commit) => {
      const second = await connect();
      try {
        const late = expect(
          second.query(PG_INSERT, pgValues(window(currency, FEB_1, MAR_1, { currency: "EUR" }))),
        ).rejects.toSatisfy(pgRefused("23514", CURRENCY));
        expect(await stillWaiting(late)).toBe("waiting");
        await commit();
        await late;
      } finally {
        second.release(true);
      }
    });
    expect(await stored(currency)).toEqual([window(currency, JAN_1, FEB_1)]);

    // Adjacent: the second waits and is then accepted beside the first.
    const adjacent = await addGoal(ada, "race-adjacent");
    const other = await addGoal(ada, "race-other");
    const secondRow = window(adjacent, FEB_1, MAR_1);
    const elsewhere = window(other, JAN_15, FEB_15);
    await whileHeld(window(adjacent, JAN_1, FEB_1), async (commit) => {
      const second = await connect();
      try {
        const late = second.query(PG_INSERT, pgValues(secondRow));
        expect(await stillWaiting(late)).toBe("waiting");
        // A window of another goal takes no shared goal row lock and ends while the first is open.
        const third = await connect();
        try {
          expect((await third.query(PG_INSERT, pgValues(elsewhere))).rowCount).toBe(1);
        } finally {
          third.release(true);
        }
        expect(await stored(other)).toEqual([elsewhere]);
        await commit();
        expect((await late).rowCount).toBe(1);
      } finally {
        second.release(true);
      }
    });
    expect(await stored(adjacent)).toEqual([window(adjacent, JAN_1, FEB_1), secondRow]);
  });

  it("reaches the table through the model from a system context and reads its windows back from its goal", async () => {
    const goalId = await addGoal(ada, "model-reach");
    const first = window(goalId, JAN_1, FEB_1, { heldMicros: 2n, spentMicros: 3n });
    const second = window(goalId, FEB_1, MAR_1, { capMicros: 5_000_000_000n });
    const plain = { ...second, heldMicros: 0n, spentMicros: 0n };
    expect(await system.goalBudgetWindow.create({ data: dated(first) })).toEqual(dated(first));
    // heldMicros and spentMicros hold zero when the caller leaves them out.
    expect(
      await system.goalBudgetWindow.create({
        data: {
          goalId,
          startsAt: new Date(FEB_1),
          endsAt: new Date(MAR_1),
          currency: "USD",
          capMicros: second.capMicros,
        },
      }),
    ).toEqual(dated(plain));
    // The table itself holds every column as written, read by its owner on another pool.
    expect(await stored(goalId)).toEqual([first, plain]);

    // The same rows read through the model from the owner's second pool, in start order.
    expect(
      await runAsSystem(reason, () =>
        owner.prisma.goalBudgetWindow.findMany({
          where: { goalId },
          orderBy: { startsAt: "asc" },
        }),
      ),
    ).toEqual([dated(first), dated(plain)]);
    // A window is found by its key and names the goal it belongs to; from the goal the windows
    // read oldest first.
    expect(
      await runAsSystem(reason, () =>
        owner.prisma.goalBudgetWindow.findUnique({
          where: { goalId_startsAt: { goalId, startsAt: new Date(FEB_1) } },
          select: {
            currency: true,
            capMicros: true,
            goal: { select: { id: true, ownerId: true } },
          },
        }),
      ),
    ).toEqual({
      currency: "USD",
      capMicros: 5_000_000_000n,
      goal: { id: goalId, ownerId: ada.userId },
    });
    expect(
      await system.goal.findUnique({
        where: { id: goalId },
        select: {
          budgetWindows: {
            orderBy: { startsAt: "asc" },
            select: { startsAt: true, currency: true, capMicros: true },
          },
        },
      }),
    ).toEqual({
      budgetWindows: [
        { startsAt: new Date(JAN_1), currency: "USD", capMicros: 100n },
        { startsAt: new Date(FEB_1), currency: "USD", capMicros: 5_000_000_000n },
      ],
    });
  });

  it("treats the model as a protected table: a read without a context reaches nothing and is logged", async () => {
    const goalId = await addGoal(ada, "model-unscoped");
    await insert(window(goalId, JAN_1, FEB_1));
    expect(ROW_SECURITY_MODELS.has("GoalBudgetWindow")).toBe(true);

    // No context reaches the stored row, and the call is logged for the run to fail on.
    expect(await prisma.goalBudgetWindow.findMany({ where: { goalId } })).toEqual([]);
    expect(drainUnscopedDatabaseAccess()).toContainEqual(
      expect.stringMatching(/^GoalBudgetWindow\.findMany\n/),
    );
  });

  it("lets the request role read her own goal's windows through the model and take no write", async () => {
    const own = await addGoal(ada, "model-rls-own");
    const mate = await addGoal(bea, "model-rls-mate");
    await system.goalBudgetWindow.create({ data: dated(window(own, JAN_1, FEB_1)) });
    await system.goalBudgetWindow.create({
      data: dated(window(own, FEB_1, MAR_1, { capMicros: 250n })),
    });
    await system.goalBudgetWindow.create({ data: dated(window(mate, JAN_1, FEB_1)) });
    const before = await stored(own);

    const visible = (goalId: string) =>
      runAsTenant(as(ada), () =>
        prisma.goalBudgetWindow.findMany({
          where: { goalId },
          orderBy: { startsAt: "asc" },
          select: { startsAt: true, capMicros: true },
        }),
      );
    expect(await visible(own)).toEqual([
      { startsAt: new Date(JAN_1), capMicros: 100n },
      { startsAt: new Date(FEB_1), capMicros: 250n },
    ]);
    expect(await visible(mate)).toEqual([]);

    // The request role has no policy for a write: its insert is refused, and an update or a
    // delete reaches no row.
    await expect(
      runAsTenant(as(ada), () =>
        prisma.goalBudgetWindow.create({ data: dated(window(own, MAR_1, APR_1)) }),
      ),
    ).rejects.toThrow(/violates row-level security/);
    await expect(
      runAsTenant(as(ada), () =>
        prisma.goalBudgetWindow.updateMany({ where: { goalId: own }, data: { heldMicros: 99n } }),
      ),
    ).resolves.toEqual({ count: 0 });
    await expect(
      runAsTenant(as(ada), () => prisma.goalBudgetWindow.deleteMany({ where: { goalId: own } })),
    ).resolves.toEqual({ count: 0 });
    expect(await stored(own)).toEqual(before);
  });
});
