import { randomUUID } from "node:crypto";
import { ClientError } from "@rakazo/core";
import { deferred } from "@rakazo/core/test-async";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Prisma, PrismaClient } from "../database/client.js";
import { createDb } from "../database/client.js";
import { asSystem, runAsTenant } from "../database/row-security.js";
import { withTransactionRetry } from "../database/transaction-retry.js";
import {
  lockSpaceDeletion,
  SpaceDeletionInProgressError,
  SpacePausedError,
} from "../spaces/spaces.js";
import type { BudgetWindowInterval } from "./budget-window.js";
import {
  BudgetWindowCurrencyError,
  BudgetWindowOverlapError,
  InvalidBudgetWindowError,
  openBudgetWindowIn,
  StaleBudgetWindowGoalError,
} from "./budget-window.js";

// Needs DATABASE_URL as the runtime login and DATABASE_MIGRATION_URL as the table owner,
// as `pnpm test:integration` provides after `pnpm db:migrate`.
const runtimeUrl = process.env.DATABASE_URL;
const migrationUrl = process.env.DATABASE_MIGRATION_URL;
const describePostgres =
  process.env.VERIFY_DATABASE && runtimeUrl && migrationUrl && runtimeUrl !== migrationUrl
    ? describe
    : describe.skip;

type StoredWindow = {
  goalId: string;
  startsAt: string;
  endsAt: string;
  currency: string;
  capMicros: bigint;
  heldMicros: bigint;
  spentMicros: bigint;
};

const USD = "USD";
const EUR = "EUR";
const JAN_1 = new Date("2027-01-01T00:00:00.000Z");
const JAN_9 = new Date("2027-01-09T00:00:00.000Z");
const JAN_10 = new Date("2027-01-10T00:00:00.000Z");
const JAN_15 = new Date("2027-01-15T00:00:00.000Z");
const FEB_1 = new Date("2027-02-01T00:00:00.000Z");

/** The stored rendering of an instant: UTC with all six fractional digits. */
const micros = (instant: Date) => instant.toISOString().replace(/\.(\d{3})Z$/, ".$1000Z");
const interval = (startsAt: Date, endsAt: Date, capMicros = 100n): BudgetWindowInterval => ({
  startsAt,
  endsAt,
  capMicros,
});

const LONG = { maxWait: 15_000, timeout: 15_000 };
const READ_COMMITTED = { isolationLevel: "ReadCommitted" as const, ...LONG };
const REPEATABLE_READ = { isolationLevel: "RepeatableRead" as const, ...LONG };
const SERIALIZABLE = { isolationLevel: "Serializable" as const, ...LONG };

describePostgres("openBudgetWindowIn (PostgreSQL)", () => {
  const suffix = randomUUID();
  const organization = `budget-window-org-${suffix}`;
  const bareOrganization = `budget-window-bare-org-${suffix}`;
  const otherOrganization = `budget-window-other-org-${suffix}`;
  const otherSpace = `budget-window-other-space-${suffix}`;
  const space = `budget-window-space-${suffix}`;
  const bareSpace = `budget-window-bare-space-${suffix}`;
  const sisterSpace = `budget-window-sister-space-${suffix}`;
  let runtime: ReturnType<typeof createDb>;
  let owner: ReturnType<typeof createDb>;
  let prisma: PrismaClient;
  let system: PrismaClient;
  const userIds: string[] = [];

  const goalIdOf = (name: string) => `budget-window-goal-${name}-${suffix}`;
  const addMembership = async (
    org: string,
    target: string,
    name: string,
  ): Promise<{
    spaceId: string;
    userId: string;
    membershipId: string;
    botId: string;
    threadId: string;
  }> => {
    const userId = `budget-window-user-${name}-${suffix}`;
    userIds.push(userId);
    await system.user.create({
      data: { id: userId, name, email: `${userId}@example.test`, emailVerified: false },
    });
    await system.member.create({
      data: { id: randomUUID(), organizationId: org, userId, role: "owner", createdAt: new Date() },
    });
    const membership = await system.spaceMember.create({
      data: {
        id: randomUUID(),
        organizationId: org,
        spaceId: target,
        userId,
        role: "owner",
        createdAt: new Date(),
      },
    });
    const bot = await system.bot.create({
      data: { spaceId: target, userId, name: "Planner", color: "blue" },
      select: { id: true },
    });
    const thread = await system.thread.create({
      data: { spaceId: target, userId, memberBotId: bot.id, memberUserId: userId },
    });
    return {
      spaceId: target,
      userId,
      membershipId: membership.id,
      botId: bot.id,
      threadId: thread.id,
    };
  };
  let home: Awaited<ReturnType<typeof addMembership>>;
  let other: typeof home;
  let mate: typeof home;
  let sister: typeof home;
  let bare: Awaited<ReturnType<typeof addMembership>>;

  const addGoal = async (name: string, at: typeof home = home) => {
    const id = goalIdOf(name);
    await system.goal.create({
      data: {
        id,
        spaceId: at.spaceId,
        ownerId: at.userId,
        membershipId: at.membershipId,
        botId: at.botId,
        threadId: at.threadId,
        creationKey: `k-${id}`,
        creationHash: `hash-${id}`,
        instructionRef: `instruction-${id}`,
        policyRef: `policy-${id}`,
      },
    });
    return id;
  };

  const open = (goalId: string, window: BudgetWindowInterval, currency = USD) =>
    system.$transaction((tx) => openBudgetWindowIn(tx, goalId, window, currency), LONG);
  // The same call from a session whose own time zone is not UTC.
  const openInZone = (zone: string, goalId: string, window: BudgetWindowInterval, currency = USD) =>
    system.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT set_config('TimeZone', ${zone}, true)`;
      return openBudgetWindowIn(tx, goalId, window, currency);
    }, LONG);

  // The stored rows, read from the table owner's connection on a second pool. Instants come back
  // as text in UTC with their six fractional digits, never through a Date.
  const stored = (goalId: string) =>
    owner.prisma.$queryRaw<StoredWindow[]>`
      SELECT "goalId", "currency", "capMicros", "heldMicros", "spentMicros",
        to_char("startsAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "startsAt",
        to_char("endsAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "endsAt"
      FROM "goal_budget_windows" WHERE "goalId" = ${goalId} ORDER BY "startsAt"`;
  const storedWindow = (
    goalId: string,
    startsAt: Date,
    endsAt: Date,
    fields: Partial<
      Pick<StoredWindow, "currency" | "capMicros" | "heldMicros" | "spentMicros">
    > = {},
  ): StoredWindow => ({
    goalId,
    startsAt: micros(startsAt),
    endsAt: micros(endsAt),
    currency: USD,
    capMicros: 100n,
    heldMicros: 0n,
    spentMicros: 0n,
    ...fields,
  });
  // The window of one goal that owns an instant: left-closed and right-open, compared in SQL.
  const windowAt = (goalId: string, instant: string) =>
    owner.prisma.$queryRaw<Array<{ startsAt: string }>>`
      SELECT to_char("startsAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "startsAt"
      FROM "goal_budget_windows"
      WHERE "goalId" = ${goalId}
        AND "startsAt" <= ${instant}::timestamptz
        AND "endsAt" > ${instant}::timestamptz
      ORDER BY "startsAt"`.then((rows) => rows.map((row) => row.startsAt));
  // A window written straight as the system, for bounds a Date cannot carry: the table's policy
  // takes a write from a system context only.
  const insertRaw = (
    goalId: string,
    [startsAt, endsAt]: [string, string],
    currency = USD,
    capMicros = 100n,
  ) =>
    system.$executeRawUnsafe(
      `INSERT INTO "goal_budget_windows" ("goalId", "startsAt", "endsAt", "currency", "capMicros")
       VALUES ($1, $2::timestamptz, $3::timestamptz, $4, $5::bigint)`,
      goalId,
      startsAt,
      endsAt,
      currency,
      capMicros.toString(),
    );

  const settled = <T>(call: Promise<T>) =>
    call.then(
      (value) => ({ status: "fulfilled" as const, value }),
      (reason: unknown) => ({ status: "rejected" as const, reason }),
    );
  const refusal = (outcome: Awaited<ReturnType<typeof settled>>): unknown => {
    if (outcome.status === "rejected") return outcome.reason;
    throw new Error("expected the call to be refused, but it committed");
  };
  const pidOf = async (tx: Prisma.TransactionClient) =>
    (await tx.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid() AS pid`)[0]!.pid;
  // Wait until PostgreSQL itself shows a session blocked on `holderPid`, and return its pid:
  // evidence of the interleaving from the server, not from elapsed time.
  const blockedOn = (holderPid: number, what: string) =>
    vi.waitFor(
      async () => {
        const rows = await owner.prisma.$queryRaw<Array<{ pid: number }>>`
          SELECT pid FROM pg_stat_activity
          WHERE datname = current_database() AND wait_event_type = 'Lock'
            AND pg_blocking_pids(pid) @> ARRAY[${holderPid}::int]`;
        if (rows.length !== 1)
          throw new Error(`waiting for ${what} to block on backend ${holderPid}`);
        return rows[0]!.pid;
      },
      { timeout: 15_000, interval: 50 },
    );
  // Holds what `hold` locked in a transaction of its own until `probe` ends, then commits it. The
  // holder is released also when an assertion in `probe` fails: a broken probe then leaves no
  // wallet or goal lock behind for the next test to run into. `probe` hands back in `later` what
  // is to be read only after the holder committed; it is not awaited before that commit.
  const whileHeld = async <T>(
    hold: (tx: Prisma.TransactionClient) => Promise<number>,
    probe: (holderPid: number) => Promise<{ later: T }>,
    options: typeof LONG | typeof READ_COMMITTED = LONG,
  ): Promise<T> => {
    const locked = deferred<number>();
    const release = deferred();
    const holder = system.$transaction(async (tx) => {
      locked.resolve(await hold(tx));
      await release.promise;
    }, options);
    holder.catch((error: unknown) => locked.reject(error));
    const holderPid = await locked.promise;
    let box: { later: T };
    try {
      box = await probe(holderPid);
    } catch (error) {
      release.resolve();
      await holder.catch(() => undefined);
      throw error;
    }
    release.resolve();
    await holder;
    return box.later;
  };
  // The SQLSTATE a raw statement reports under the driver adapter's error.
  const sqlState = (error: unknown) =>
    (
      error as {
        meta?: { driverAdapterError?: { cause?: { originalCode?: string } } };
        cause?: { originalCode?: string };
      }
    ).meta?.driverAdapterError?.cause?.originalCode ??
    (error as { cause?: { originalCode?: string } }).cause?.originalCode ??
    (error as { meta?: { code?: string } }).meta?.code ??
    (error as { code?: string }).code?.match(/^[0-9][0-9A-Z]{4}$/)?.[0];
  const isSerializationFailure = (error: unknown) => {
    const state = sqlState(error);
    return state === undefined ? (error as { code?: string }).code === "P2034" : state === "40001";
  };
  const isLockUnavailable = (error: unknown) => sqlState(error) === "55P03";
  const expectRefusal = async (
    call: Promise<unknown>,
    type: new (...args: never[]) => Error,
    kind: string,
    code = kind,
  ) => {
    try {
      const error = await call.then(
        () => {
          throw new Error("expected the call to be refused, but it committed");
        },
        (reason: unknown) => reason,
      );
      expect(error).toBeInstanceOf(type);
      expect(error).toHaveProperty("kind", kind);
      expect((error as ClientError).code).toBe(code);
    } catch (failure) {
      throw new Error(`${type.name} ${code}: ${(failure as Error).message}`, { cause: failure });
    }
  };

  beforeAll(async () => {
    runtime = createDb(runtimeUrl!);
    owner = createDb(migrationUrl!);
    prisma = runtime.prisma;
    system = asSystem(prisma);
    for (const [id, label] of [
      [organization, "Budget windows"],
      [bareOrganization, "Budget windows without a wallet"],
      [otherOrganization, "Budget windows with a separate wallet"],
    ] as const) {
      await system.organization.create({
        data: { id, name: label, slug: id, createdAt: new Date() },
      });
    }
    await system.space.create({
      data: { id: space, organizationId: organization, name: "Budget windows" },
    });
    await system.space.create({
      data: { id: bareSpace, organizationId: bareOrganization, name: "No wallet" },
    });
    await system.space.create({
      data: { id: otherSpace, organizationId: otherOrganization, name: "Separate wallet" },
    });
    await system.modelCreditAccount.create({ data: { organizationId: otherOrganization } });
    other = await addMembership(otherOrganization, otherSpace, "cam");
    // The wallet row of the first organization: the account lock the window writers take first.
    await system.modelCreditAccount.create({ data: { organizationId: organization } });
    home = await addMembership(organization, space, "ada");
    mate = await addMembership(organization, space, "dan");
    await system.space.create({
      data: { id: sisterSpace, organizationId: organization, name: "Separate Space" },
    });
    sister = await addMembership(organization, sisterSpace, "eve");
    bare = await addMembership(bareOrganization, bareSpace, "bea");
  });

  afterAll(async () => {
    if (!prisma) return;
    try {
      await system.goal.deleteMany({
        where: { spaceId: { in: [space, bareSpace, otherSpace, sisterSpace] } },
      });
      await system.organization.deleteMany({
        where: { id: { in: [organization, bareOrganization, otherOrganization] } },
      });
      await system.user.deleteMany({ where: { id: { in: userIds } } });
    } finally {
      await runtime.prisma.$disconnect();
      await runtime.pool.end();
      await owner.prisma.$disconnect();
      await owner.pool.end();
    }
  });

  describe("caller authorization", () => {
    const openAsCaller = (goalId: string) =>
      prisma.$transaction(
        (tx) => openBudgetWindowIn(tx, goalId, interval(JAN_1, JAN_15), USD),
        LONG,
      );

    it("lets the goal owner open a window in their tenant context", async () => {
      const goalId = await addGoal("tenant-owner");
      const opened = await runAsTenant(home, () => openAsCaller(goalId));
      expect(opened).toMatchObject({ goalId, startsAt: JAN_1, endsAt: JAN_15, currency: USD });
      expect(await stored(goalId)).toEqual([storedWindow(goalId, JAN_1, JAN_15)]);
    });

    it.each([
      { name: "another member of the same Space", tenant: () => mate },
      { name: "a member of another Space in the same organization", tenant: () => sister },
      { name: "a member of another organization", tenant: () => other },
      { name: "a caller without context", tenant: () => undefined },
    ])("refuses $name without writing a window", async ({ name, tenant }) => {
      const goalId = await addGoal(`hidden-${name.replaceAll(" ", "-")}`);
      const caller = tenant();
      const call = caller ? runAsTenant(caller, () => openAsCaller(goalId)) : openAsCaller(goalId);
      await expectRefusal(call, ClientError, "NOT_FOUND", "not_found");
      expect(await stored(goalId)).toEqual([]);
    });

    it("refuses another organization before it waits for the goal's locks", async () => {
      const goalId = await addGoal("refused-before-locks");
      const error = await whileHeld(
        async (tx) => {
          await tx.$queryRaw`
            SELECT "organizationId" FROM "model_credit_accounts"
            WHERE "organizationId" = ${organization} FOR UPDATE`;
          return pidOf(tx);
        },
        async () => ({
          // Settles while the holder still holds the payer's wallet: the caller was refused
          // before it reached a lock of this goal.
          later: await runAsTenant(other, () => openAsCaller(goalId)).then(
            () => null,
            (reason: unknown) => reason,
          ),
        }),
      );
      expect(error).toBeInstanceOf(ClientError);
      expect(error).toHaveProperty("kind", "NOT_FOUND");
      expect((error as ClientError).code).toBe("not_found");
      expect(await stored(goalId)).toEqual([]);
    });

    it("refuses the former owner after the goal changes hands while waiting for locks", async () => {
      const goalId = await addGoal("owner-while-waiting");
      const outcome = await whileHeld(
        async (tx) => {
          await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${space}, 0))::text AS "lock"`;
          await tx.goal.update({
            where: { id: goalId },
            data: {
              ownerId: mate.userId,
              membershipId: mate.membershipId,
              botId: mate.botId,
              threadId: mate.threadId,
            },
          });
          return pidOf(tx);
        },
        async (holderPid) => {
          const pending = settled(runAsTenant(home, () => openAsCaller(goalId)));
          await blockedOn(holderPid, "the former owner's window opener");
          return { later: pending };
        },
      );
      await expectRefusal(Promise.reject(refusal(outcome)), ClientError, "NOT_FOUND", "not_found");
      expect(await stored(goalId)).toEqual([]);
    });
  });

  describe("opening windows", () => {
    it("opens a window and reads it back with no holds and no spend", async () => {
      const goalId = await addGoal("first");
      const opened = await open(goalId, interval(JAN_1, JAN_15));
      expect(opened).toEqual({
        goalId,
        startsAt: JAN_1,
        endsAt: JAN_15,
        currency: USD,
        capMicros: 100n,
        heldMicros: 0n,
        spentMicros: 0n,
      });
      expect(await stored(goalId)).toEqual([storedWindow(goalId, JAN_1, JAN_15)]);
    });

    it("keeps a window invisible to other connections until its transaction commits", async () => {
      const goalId = await addGoal("visibility");
      await whileHeld(
        async (tx) => {
          await openBudgetWindowIn(tx, goalId, interval(JAN_1, JAN_15), USD);
          return pidOf(tx);
        },
        async () => {
          // While the writer's transaction is open, the table owner's second pool sees no window.
          expect(await stored(goalId)).toEqual([]);
          return { later: undefined };
        },
      );
      expect(await stored(goalId)).toEqual([storedWindow(goalId, JAN_1, JAN_15)]);
    });

    it("leaves the goal's phase, revision, generation and update time as they were", async () => {
      const goalId = await addGoal("goal-untouched");
      const rowOf = (id: string) =>
        owner.prisma.$queryRaw<
          Array<{
            phase: string;
            revision: bigint;
            generation: bigint;
            checkpointVersion: bigint;
            updatedAt: Date;
          }>
        >`
          SELECT "phase", "revision", "generation", "checkpointVersion", "updatedAt"
          FROM "goals" WHERE "id" = ${id}`;
      const before = await rowOf(goalId);
      await open(goalId, interval(JAN_1, JAN_15));
      expect(await rowOf(goalId)).toEqual(before);
    });

    it("opens a window for a goal whose organization has no wallet row", async () => {
      const goalId = await addGoal("no-wallet", bare);
      await expect(open(goalId, interval(JAN_1, JAN_15))).resolves.toMatchObject({ currency: USD });
      await expectRefusal(
        open(goalId, interval(JAN_10, FEB_1)),
        BudgetWindowOverlapError,
        "CONFLICT",
        "budget_window_overlap",
      );
      expect(await stored(goalId)).toEqual([storedWindow(goalId, JAN_1, JAN_15)]);
    });

    it("answers not found for a goal that does not exist", async () => {
      const error = await open(goalIdOf("missing"), interval(JAN_1, JAN_15)).then(
        () => {
          throw new Error("expected the open to be refused");
        },
        (reason: unknown) => reason,
      );
      expect(error).toBeInstanceOf(ClientError);
      expect(error).toHaveProperty("kind", "NOT_FOUND");
      expect(error).toHaveProperty("code", "not_found");
    });
  });

  describe("intervals, endpoints and currencies", () => {
    it("commits adjacent windows and gives the shared instant to the later one only", async () => {
      const goalId = await addGoal("adjacent");
      await open(goalId, interval(JAN_1, JAN_15, 10n));
      await open(goalId, interval(JAN_15, FEB_1, 20n));
      expect(await stored(goalId)).toEqual([
        storedWindow(goalId, JAN_1, JAN_15, { capMicros: 10n }),
        storedWindow(goalId, JAN_15, FEB_1, { capMicros: 20n }),
      ]);
      expect(await windowAt(goalId, micros(JAN_15))).toEqual([micros(JAN_15)]);
      expect(await windowAt(goalId, "2027-01-14T23:59:59.999999Z")).toEqual([micros(JAN_1)]);
    });

    it("compares window bounds in the database, to the microsecond", async () => {
      // The stored window ends one microsecond after the whole second a later window would start
      // at. A comparison in JavaScript would truncate that end to its Date and let it through.
      const late = await addGoal("micros-end");
      await insertRaw(late, ["2027-01-01T00:00:00.000000Z", "2027-01-15T00:00:00.000001Z"]);
      await expectRefusal(
        open(late, interval(JAN_15, FEB_1)),
        BudgetWindowOverlapError,
        "CONFLICT",
        "budget_window_overlap",
      );

      // The stored window starts one microsecond before the end of the new window.
      const early = await addGoal("micros-start");
      await insertRaw(early, ["2027-01-14T23:59:59.999999Z", "2027-02-01T00:00:00.000000Z"]);
      await expectRefusal(
        open(early, interval(JAN_1, JAN_15)),
        BudgetWindowOverlapError,
        "CONFLICT",
        "budget_window_overlap",
      );

      // Ending exactly on the new start is adjacent, not overlapping.
      const boundary = await addGoal("micros-boundary");
      await insertRaw(boundary, ["2027-01-01T00:00:00.000000Z", "2027-01-15T00:00:00.000000Z"]);
      await expect(open(boundary, interval(JAN_15, FEB_1))).resolves.toMatchObject({
        currency: USD,
      });
      expect(await stored(boundary)).toEqual([
        storedWindow(boundary, JAN_1, JAN_15),
        storedWindow(boundary, JAN_15, FEB_1),
      ]);
    });

    it("refuses a window that overlaps an existing one, including the same window again", async () => {
      const goalId = await addGoal("overlap");
      await open(goalId, interval(JAN_1, JAN_15));
      for (const window of [
        interval(JAN_10, FEB_1),
        interval(new Date("2026-12-20T00:00:00.000Z"), JAN_10),
        interval(new Date("2027-01-05T00:00:00.000Z"), new Date("2027-01-06T00:00:00.000Z")),
        interval(JAN_1, JAN_15),
      ]) {
        await expectRefusal(
          open(goalId, window),
          BudgetWindowOverlapError,
          "CONFLICT",
          "budget_window_overlap",
        );
      }
      expect(await stored(goalId)).toEqual([storedWindow(goalId, JAN_1, JAN_15)]);
    });

    it("refuses another currency and leaves the goal's balances unchanged", async () => {
      const goalId = await addGoal("currency");
      await open(goalId, interval(JAN_1, JAN_15));
      await owner.prisma.$executeRawUnsafe(
        `UPDATE "goal_budget_windows" SET "heldMicros" = 7, "spentMicros" = 3 WHERE "goalId" = $1`,
        goalId,
      );
      const before = await stored(goalId);
      expect(before).toEqual([
        storedWindow(goalId, JAN_1, JAN_15, { heldMicros: 7n, spentMicros: 3n }),
      ]);
      await expectRefusal(
        open(goalId, interval(JAN_15, FEB_1, 50n), EUR),
        BudgetWindowCurrencyError,
        "CONFLICT",
        "budget_window_currency",
      );
      expect(await stored(goalId)).toEqual(before);
    });

    it("reports an overlap before a currency difference", async () => {
      const goalId = await addGoal("overlap-before-currency");
      await open(goalId, interval(JAN_1, JAN_15));
      await expectRefusal(
        open(goalId, interval(JAN_10, FEB_1), EUR),
        BudgetWindowOverlapError,
        "CONFLICT",
        "budget_window_overlap",
      );
      expect(await stored(goalId)).toEqual([storedWindow(goalId, JAN_1, JAN_15)]);
    });

    it("refuses a malformed request and writes nothing", async () => {
      const goalId = await addGoal("invalid");
      const bad: Array<[string, () => Promise<unknown>]> = [
        ["empty goal id", () => open("", interval(JAN_1, JAN_15))],
        ["goal id with a space", () => open("goal one", interval(JAN_1, JAN_15))],
        ["ends before start", () => open(goalId, interval(JAN_15, JAN_1))],
        ["ends at start", () => open(goalId, interval(JAN_1, JAN_1))],
        ["invalid date", () => open(goalId, interval(new Date("not a date"), JAN_15))],
        ["negative cap", () => open(goalId, interval(JAN_1, JAN_15, -1n))],
        ["cap past int64", () => open(goalId, interval(JAN_1, JAN_15, 9223372036854775808n))],
        [
          "non-bigint cap",
          () =>
            open(goalId, {
              startsAt: JAN_1,
              endsAt: JAN_15,
              capMicros: 100 as unknown as bigint,
            }),
        ],
        ["lowercase currency", () => open(goalId, interval(JAN_1, JAN_15), "usd")],
        ["long currency", () => open(goalId, interval(JAN_1, JAN_15), "USDT")],
        [
          "extra field",
          () =>
            open(goalId, {
              ...interval(JAN_1, JAN_15),
              currency: USD,
            } as unknown as BudgetWindowInterval),
        ],
        [
          "declared key only on the prototype",
          () =>
            open(
              goalId,
              Object.assign(Object.create({ startsAt: JAN_1 }), {
                endsAt: JAN_15,
                capMicros: 10n,
                extra: true,
              }) as unknown as BudgetWindowInterval,
            ),
        ],
      ];
      for (const [label, call] of bad) {
        await expect(call(), label).rejects.toBeInstanceOf(InvalidBudgetWindowError);
      }
      await expect(open(goalId, interval(JAN_1, JAN_15), "usd")).rejects.toMatchObject({
        kind: "BAD_REQUEST",
        code: "invalid_budget_window",
      });
      expect(await stored(goalId)).toEqual([]);
    });

    it("refuses an instant outside the four-digit years, writing nothing", async () => {
      const goalId = await addGoal("out-of-range");
      const first = new Date(Date.parse("0001-01-01T00:00:00.000Z"));
      const last = new Date(Date.parse("9999-12-31T23:59:59.999Z"));
      const year10000 = () => new Date("+010000-01-01T00:00:00.000Z");
      const bad: Array<[string, BudgetWindowInterval]> = [
        ["year 10000", interval(year10000(), new Date("+010000-01-02T00:00:00.000Z"))],
        ["year 10000 as the end", interval(JAN_1, year10000())],
        ["the smallest JavaScript date", interval(new Date(-8_640_000_000_000_000), JAN_9)],
        ["the largest JavaScript date", interval(JAN_1, new Date(8_640_000_000_000_000))],
        ["the instant before the first", interval(new Date(first.getTime() - 1), JAN_9)],
        ["the instant after the last", interval(JAN_1, new Date(last.getTime() + 1))],
      ];
      for (const [label, window] of bad) {
        await expect(open(goalId, window), label).rejects.toMatchObject({
          kind: "BAD_REQUEST",
          code: "invalid_budget_window",
        });
      }
      expect(await stored(goalId)).toEqual([]);
    });

    it("reads back the first and the last instant it admits", async () => {
      const cases = [
        [await addGoal("first-instant"), "0001-01-01T00:00:00.000Z", "0001-01-02T00:00:00.000Z"],
        [await addGoal("last-instant"), "9999-12-30T00:00:00.000Z", "9999-12-31T23:59:59.999Z"],
      ] as const;
      for (const [goalId, from, to] of cases) {
        const window = interval(new Date(from), new Date(to));
        const opened = await open(goalId, window);
        expect(opened.startsAt.toISOString()).toBe(from);
        expect(opened.endsAt.toISOString()).toBe(to);
        expect(await stored(goalId)).toEqual([
          storedWindow(goalId, window.startsAt, window.endsAt),
        ]);
      }
    });

    it("reads each instant once through the built-in method", async () => {
      class Misreporting extends Date {
        override getTime() {
          return JAN_15.getTime();
        }
      }
      const goalId = await addGoal("misreporting-date");
      const window = interval(new Misreporting(JAN_1.getTime()), JAN_15);
      const opened = await open(goalId, window);
      expect(opened.startsAt.toISOString()).toBe(JAN_1.toISOString());
      expect(await stored(goalId)).toEqual([storedWindow(goalId, JAN_1, JAN_15)]);

      const other = await addGoal("date-prototype-only");
      const bare = Object.assign(Object.create(Date.prototype), {}) as Date;
      await expect(open(other, interval(bare, JAN_9))).rejects.toBeInstanceOf(
        InvalidBudgetWindowError,
      );
      expect(await stored(other)).toEqual([]);
    });

    it.each([
      {
        zone: "America/Los_Angeles",
        from: "2027-01-09T23:59:59.999Z",
        to: "2027-01-15T00:00:00.000Z",
      },
      {
        zone: "Asia/Kolkata",
        from: "2027-03-14T06:30:00.000Z",
        to: "2027-03-14T07:30:00.000Z",
      },
      {
        zone: "America/New_York",
        from: "2027-11-07T05:30:00.000Z",
        to: "2027-11-07T06:30:00.000Z",
      },
      {
        zone: "Pacific/Auckland",
        from: "9999-12-30T00:00:00.000Z",
        to: "9999-12-31T23:59:59.999Z",
      },
    ])(
      "stores the instants it was given in session time zone $zone",
      async ({ zone, from, to }) => {
        const goalId = await addGoal(`zone-${zone}`);
        const opened = await openInZone(zone, goalId, interval(new Date(from), new Date(to)));
        expect(opened.startsAt.toISOString()).toBe(from);
        expect(opened.endsAt.toISOString()).toBe(to);
        expect(await stored(goalId)).toEqual([storedWindow(goalId, new Date(from), new Date(to))]);
      },
    );

    it("compares overlap at the same instants in another session time zone", async () => {
      const goalId = await addGoal("zone-overlap");
      await open(goalId, interval(JAN_1, JAN_10));
      // One millisecond into the first window, seen from a session eight hours behind UTC.
      await expect(
        openInZone(
          "America/Los_Angeles",
          goalId,
          interval(new Date("2027-01-09T23:59:59.999Z"), JAN_15),
        ),
      ).rejects.toBeInstanceOf(BudgetWindowOverlapError);
      expect(await stored(goalId)).toEqual([storedWindow(goalId, JAN_1, JAN_10)]);
      // The window that starts where the first ends opens at that same instant in that zone.
      const next = await openInZone("America/Los_Angeles", goalId, interval(JAN_10, JAN_15));
      expect(next.startsAt.toISOString()).toBe(JAN_10.toISOString());
      expect(await stored(goalId)).toEqual([
        storedWindow(goalId, JAN_1, JAN_10),
        storedWindow(goalId, JAN_10, JAN_15),
      ]);
    });
  });

  describe("Space work and deletion locks", () => {
    it("refuses an opening in a paused Space without writing a window", async () => {
      const goalId = await addGoal("paused-space");
      await system.space.update({ where: { id: home.spaceId }, data: { pausedAt: new Date() } });
      try {
        await expectRefusal(
          open(goalId, interval(JAN_1, JAN_10)),
          SpacePausedError,
          "FORBIDDEN",
          "SPACE_PAUSED",
        );
        expect(await stored(goalId)).toEqual([]);
      } finally {
        await system.space.update({ where: { id: home.spaceId }, data: { pausedAt: null } });
      }
    });

    it("refuses an opening in a deleting Space without writing a window", async () => {
      const goalId = await addGoal("deleting-space");
      await system.space.update({ where: { id: home.spaceId }, data: { deletingAt: new Date() } });
      try {
        await expectRefusal(
          open(goalId, interval(JAN_1, JAN_10)),
          SpaceDeletionInProgressError,
          "CONFLICT",
        );
        expect(await stored(goalId)).toEqual([]);
      } finally {
        await system.space.update({ where: { id: home.spaceId }, data: { deletingAt: null } });
      }
    });

    it("fails a REPEATABLE READ or SERIALIZABLE waiter whose Space was paused or deleting when it got the lock", async () => {
      for (const [name, column, isolation] of [
        ["rr-paused-space", "pausedAt", REPEATABLE_READ],
        ["rr-deleting-space", "deletingAt", REPEATABLE_READ],
        ["serializable-paused-space", "pausedAt", SERIALIZABLE],
        ["serializable-deleting-space", "deletingAt", SERIALIZABLE],
      ] as const) {
        const goalId = await addGoal(name);
        try {
          const outcome = await whileHeld(
            async (tx) => {
              await tx.$queryRaw`
                SELECT pg_advisory_xact_lock(hashtextextended(${home.spaceId}, 0))::text AS "lock"
              `;
              await tx.$executeRawUnsafe(
                `UPDATE "spaces" SET "${column}" = now() WHERE "id" = $1`,
                home.spaceId,
              );
              return pidOf(tx);
            },
            async (holderPid) => {
              let waiterPid = 0;
              const pending = settled(
                system.$transaction(
                  async (tx) => {
                    waiterPid = await pidOf(tx);
                    return openBudgetWindowIn(tx, goalId, interval(JAN_1, JAN_10), USD);
                  },
                  { isolationLevel: isolation.isolationLevel, ...LONG },
                ),
              );
              expect(await blockedOn(holderPid, `the ${name} waiter on the Space lock`)).toBe(
                waiterPid,
              );
              return { later: pending };
            },
          );
          const reason = refusal(outcome);
          expect(isSerializationFailure(reason), `${name}: ${String(reason)}`).toBe(true);
          expect(await stored(goalId)).toEqual([]);
        } finally {
          await system.$executeRawUnsafe(
            `UPDATE "spaces" SET "${column}" = NULL WHERE "id" = $1`,
            home.spaceId,
          );
        }
      }
    });

    it("waits for the Space deletion lock with the wallet still free, then opens the window", async () => {
      const goalId = await addGoal("space-before-wallet");
      const outcome = await whileHeld(
        async (tx) => {
          await lockSpaceDeletion(tx, home.spaceId);
          return pidOf(tx);
        },
        async (holderPid) => {
          const pending = settled(open(goalId, interval(JAN_1, JAN_10)));
          await blockedOn(holderPid, "the opening behind the Space deletion lock");
          await expect(owner.prisma.$queryRaw`
            SELECT "organizationId" FROM "model_credit_accounts"
            WHERE "organizationId" = ${organization} FOR UPDATE NOWAIT
          `).resolves.toEqual([{ organizationId: organization }]);
          return { later: pending };
        },
      );
      expect(outcome.status).toBe("fulfilled");
      expect(await stored(goalId)).toEqual([storedWindow(goalId, JAN_1, JAN_10)]);
    });

    it("makes the Space deletion lock wait for the window writer to commit", async () => {
      const goalId = await addGoal("window-before-deletion");
      const outcome = await whileHeld(
        async (tx) => {
          await openBudgetWindowIn(tx, goalId, interval(JAN_1, JAN_10), USD);
          return pidOf(tx);
        },
        async (holderPid) => {
          let deletionPid = 0;
          const pending = settled(
            system.$transaction(async (tx) => {
              deletionPid = await pidOf(tx);
              await lockSpaceDeletion(tx, home.spaceId);
            }, LONG),
          );
          expect(
            await blockedOn(holderPid, "the Space deletion lock behind the window writer"),
          ).toBe(deletionPid);
          return { later: pending };
        },
      );
      expect(outcome.status).toBe("fulfilled");
      expect(await stored(goalId)).toEqual([storedWindow(goalId, JAN_1, JAN_10)]);
    });
  });

  describe("lock order: wallet before goal", () => {
    it("waits for the wallet lock before it locks the goal row", async () => {
      const goalId = await addGoal("wallet-first");
      const call = await whileHeld(
        async (tx) => {
          const pid = await pidOf(tx);
          await tx.$queryRaw`
            SELECT "organizationId" FROM model_credit_accounts
            WHERE "organizationId" = ${organization} FOR UPDATE`;
          return pid;
        },
        async (holderPid) => {
          let callPid = 0;
          const pending = settled(
            system.$transaction(async (tx) => {
              callPid = await pidOf(tx);
              return openBudgetWindowIn(tx, goalId, interval(JAN_1, JAN_15), USD);
            }, LONG),
          );
          // The call is blocked on the wallet, and the goal row is still free to lock.
          expect(await blockedOn(holderPid, "the window behind the wallet lock")).toBe(callPid);
          await expect(
            owner.prisma
              .$queryRaw`SELECT "id" FROM "goals" WHERE "id" = ${goalId} FOR UPDATE NOWAIT`,
          ).resolves.toBeDefined();
          return { later: pending };
        },
      );
      expect((await call).status).toBe("fulfilled");
    });

    it("holds the wallet lock while it waits for the goal row", async () => {
      const goalId = await addGoal("goal-second");
      const call = await whileHeld(
        async (tx) => {
          const pid = await pidOf(tx);
          await tx.$queryRaw`SELECT "id" FROM "goals" WHERE "id" = ${goalId} FOR UPDATE`;
          return pid;
        },
        async (holderPid) => {
          let callPid = 0;
          const pending = settled(
            system.$transaction(async (tx) => {
              callPid = await pidOf(tx);
              return openBudgetWindowIn(tx, goalId, interval(JAN_1, JAN_15), USD);
            }, LONG),
          );
          expect(await blockedOn(holderPid, "the window behind the goal lock")).toBe(callPid);
          // While it waits for the goal row the call already holds the wallet: nobody else can.
          await expect(
            owner.prisma
              .$queryRaw`SELECT "organizationId" FROM model_credit_accounts WHERE "organizationId" = ${organization} FOR UPDATE NOWAIT`,
          ).rejects.toSatisfy(isLockUnavailable);
          return { later: pending };
        },
      );
      expect((await call).status).toBe("fulfilled");
    });

    it("answers not found when the goal is gone before the call can lock it", async () => {
      const goalId = await addGoal("vanished");
      const call = await whileHeld(
        async (tx) => {
          const pid = await pidOf(tx);
          await tx.$queryRaw`
            SELECT "organizationId" FROM model_credit_accounts
            WHERE "organizationId" = ${organization} FOR UPDATE`;
          await tx.goal.delete({ where: { id: goalId } });
          return pid;
        },
        async (holderPid) => {
          const pending = settled(open(goalId, interval(JAN_1, JAN_15)));
          await blockedOn(holderPid, "the window for a goal being deleted");
          return { later: pending };
        },
      );
      const reason = refusal(await call);
      expect(reason).toBeInstanceOf(ClientError);
      expect(reason).toHaveProperty("kind", "NOT_FOUND");
      expect(reason).toHaveProperty("code", "not_found");
      expect(await stored(goalId)).toEqual([]);
    });
  });

  describe("concurrent writers across connections", () => {
    it("makes a walletless writer wait for the first goal window and refuse the overlap", async () => {
      const goalId = await addGoal("bare-waiter-overlap", bare);
      const outcome = await whileHeld(
        async (tx) => {
          await openBudgetWindowIn(tx, goalId, interval(JAN_1, JAN_10), USD);
          return pidOf(tx);
        },
        async (holderPid) => {
          let waiterPid = 0;
          const pending = settled(
            system.$transaction(async (tx) => {
              waiterPid = await pidOf(tx);
              return openBudgetWindowIn(tx, goalId, interval(JAN_9, FEB_1), USD);
            }, READ_COMMITTED),
          );
          expect(await blockedOn(holderPid, "the walletless overlap waiter")).toBe(waiterPid);
          return { later: pending };
        },
        READ_COMMITTED,
      );
      const reason = refusal(outcome);
      expect(reason).toBeInstanceOf(BudgetWindowOverlapError);
      expect(reason).toHaveProperty("code", "budget_window_overlap");
      expect(await stored(goalId)).toEqual([storedWindow(goalId, JAN_1, JAN_10)]);
    });

    it("makes a walletless EUR writer wait for the USD writer to roll back, then commit", async () => {
      const goalId = await addGoal("bare-waiter-rollback", bare);
      const rollback = new Error("roll back the outer USD transaction");
      const locked = deferred<number>();
      const release = deferred();
      const holder = settled(
        system.$transaction(async (tx) => {
          await openBudgetWindowIn(tx, goalId, interval(JAN_1, JAN_10), USD);
          locked.resolve(await pidOf(tx));
          await release.promise;
          throw rollback;
        }, READ_COMMITTED),
      );
      void holder.then((outcome) => {
        if (outcome.status === "rejected") locked.reject(outcome.reason);
      });
      let waiter: Promise<{ status: "fulfilled" | "rejected" }> | undefined;
      try {
        const holderPid = await locked.promise;
        let waiterPid = 0;
        waiter = settled(
          system.$transaction(async (tx) => {
            waiterPid = await pidOf(tx);
            return openBudgetWindowIn(tx, goalId, interval(JAN_9, FEB_1), EUR);
          }, READ_COMMITTED),
        );
        expect(await blockedOn(holderPid, "the EUR writer behind the USD transaction")).toBe(
          waiterPid,
        );
      } finally {
        release.resolve();
        await Promise.all([holder, waiter]);
      }
      expect(refusal(await holder)).toBe(rollback);
      expect((await waiter)?.status).toBe("fulfilled");
      expect(await stored(goalId)).toEqual([storedWindow(goalId, JAN_9, FEB_1, { currency: EUR })]);
    });

    it("lets another organization open while the same organization waits for its wallet", async () => {
      const sameOrgGoal = await addGoal("held-wallet");
      const otherOrgGoal = await addGoal("separate-wallet", other);
      const outcome = await whileHeld(
        async (tx) => {
          await tx.$queryRaw`
            SELECT "organizationId" FROM "model_credit_accounts"
            WHERE "organizationId" = ${organization} FOR UPDATE`;
          return pidOf(tx);
        },
        async (holderPid) => {
          const pending = settled(open(sameOrgGoal, interval(JAN_1, JAN_10)));
          await blockedOn(holderPid, "the opening for the organization holding the wallet");
          expect((await settled(open(otherOrgGoal, interval(JAN_1, JAN_10)))).status).toBe(
            "fulfilled",
          );
          return { later: pending };
        },
      );
      expect(outcome.status).toBe("fulfilled");
      expect(await stored(sameOrgGoal)).toEqual([storedWindow(sameOrgGoal, JAN_1, JAN_10)]);
      expect(await stored(otherOrgGoal)).toEqual([storedWindow(otherOrgGoal, JAN_1, JAN_10)]);
    });

    it("makes a second goal wait for the shared wallet and commit its own currency", async () => {
      const firstGoal = await addGoal("same-wallet-usd");
      const secondGoal = await addGoal("same-wallet-eur");
      const outcome = await whileHeld(
        async (tx) => {
          await openBudgetWindowIn(tx, firstGoal, interval(JAN_1, JAN_10), USD);
          return pidOf(tx);
        },
        async (holderPid) => {
          const pending = settled(open(secondGoal, interval(JAN_1, JAN_10), EUR));
          await blockedOn(holderPid, "the second goal behind the shared wallet");
          return { later: pending };
        },
      );
      expect(outcome.status).toBe("fulfilled");
      expect(await stored(firstGoal)).toEqual([storedWindow(firstGoal, JAN_1, JAN_10)]);
      expect(await stored(secondGoal)).toEqual([
        storedWindow(secondGoal, JAN_1, JAN_10, { currency: EUR }),
      ]);
    });

    it("refuses a wallet waiter as stale after its goal moves to another organization", async () => {
      const goalId = await addGoal("moved-while-waiting");
      const outcome = await whileHeld(
        async (tx) => {
          await tx.$queryRaw`
            SELECT "organizationId" FROM "model_credit_accounts"
            WHERE "organizationId" = ${organization} FOR UPDATE`;
          return pidOf(tx);
        },
        async (holderPid) => {
          const pending = settled(open(goalId, interval(JAN_1, JAN_10)));
          await blockedOn(holderPid, "the opening behind the original wallet");
          expect(
            await owner.prisma.$executeRaw`
            UPDATE "goals" SET "spaceId" = ${other.spaceId}, "ownerId" = ${other.userId},
              "membershipId" = ${other.membershipId}, "botId" = ${other.botId}, "threadId" = ${other.threadId}
            WHERE "id" = ${goalId}
          `,
          ).toBe(1);
          return { later: pending };
        },
      );
      const reason = refusal(outcome);
      expect(reason).toBeInstanceOf(StaleBudgetWindowGoalError);
      expect(reason).toHaveProperty("kind", "CONFLICT");
      expect(reason).toHaveProperty("code", "stale");
      // The window is keyed by goal ID regardless of which organization owns the goal.
      expect(await stored(goalId)).toEqual([]);
    });

    it("makes a waiter read the committed window under its lock and refuse the overlap", async () => {
      const goalId = await addGoal("waiter-overlap");
      const second = await whileHeld(
        async (tx) => {
          await openBudgetWindowIn(tx, goalId, interval(JAN_1, JAN_15), USD);
          return pidOf(tx);
        },
        async (firstPid) => {
          let secondPid = 0;
          const pending = settled(
            system.$transaction(async (tx) => {
              secondPid = await pidOf(tx);
              return openBudgetWindowIn(tx, goalId, interval(JAN_10, FEB_1), USD);
            }, LONG),
          );
          expect(await blockedOn(firstPid, "the overlapping waiter")).toBe(secondPid);
          return { later: pending };
        },
      );

      const reason = refusal(await second);
      expect(reason).toBeInstanceOf(BudgetWindowOverlapError);
      expect(reason).toHaveProperty("code", "budget_window_overlap");
      expect(await stored(goalId)).toEqual([storedWindow(goalId, JAN_1, JAN_15)]);
    });

    it("makes a waiter add the adjacent window once the first commits", async () => {
      const goalId = await addGoal("waiter-adjacent");
      const second = await whileHeld(
        async (tx) => {
          await openBudgetWindowIn(tx, goalId, interval(JAN_1, JAN_15), USD);
          return pidOf(tx);
        },
        async (firstPid) => {
          let secondPid = 0;
          const pending = settled(
            system.$transaction(async (tx) => {
              secondPid = await pidOf(tx);
              return openBudgetWindowIn(tx, goalId, interval(JAN_15, FEB_1), USD);
            }, LONG),
          );
          expect(await blockedOn(firstPid, "the adjacent waiter")).toBe(secondPid);
          return { later: pending };
        },
      );

      expect((await second).status).toBe("fulfilled");
      expect(await stored(goalId)).toEqual([
        storedWindow(goalId, JAN_1, JAN_15),
        storedWindow(goalId, JAN_15, FEB_1),
      ]);
      expect(await windowAt(goalId, micros(JAN_15))).toEqual([micros(JAN_15)]);
    });

    it("commits at most one of two overlapping windows started together", async () => {
      for (const name of ["overlap-pair-1", "overlap-pair-2", "overlap-pair-3"]) {
        const goalId = await addGoal(name);
        const outcomes = await Promise.allSettled([
          open(goalId, interval(JAN_1, JAN_15)),
          open(goalId, interval(JAN_10, FEB_1)),
        ]);
        expect(outcomes.filter((outcome) => outcome.status === "fulfilled")).toHaveLength(1);
        const losers = outcomes.filter(
          (outcome): outcome is PromiseRejectedResult => outcome.status === "rejected",
        );
        expect(losers).toHaveLength(1);
        expect(losers[0]!.reason).toBeInstanceOf(BudgetWindowOverlapError);
        expect(await stored(goalId)).toHaveLength(1);
      }
    });

    it("keeps the goal row as the mutex when the organization has no wallet row to lock", async () => {
      const goalId = await addGoal("overlap-pair-no-wallet", bare);
      const outcomes = await Promise.allSettled([
        open(goalId, interval(JAN_1, JAN_15)),
        open(goalId, interval(JAN_10, FEB_1)),
      ]);
      expect(outcomes.filter((outcome) => outcome.status === "fulfilled")).toHaveLength(1);
      const losers = outcomes.filter(
        (outcome): outcome is PromiseRejectedResult => outcome.status === "rejected",
      );
      expect(losers).toHaveLength(1);
      // The loser's refusal is the overlap the call read under the goal row, not the trigger's.
      expect(losers[0]!.reason).toBeInstanceOf(BudgetWindowOverlapError);
      expect(await stored(goalId)).toHaveLength(1);
    });

    it("commits both adjacent windows started together and keeps the shared instant for the later", async () => {
      const goalId = await addGoal("adjacent-pair");
      const outcomes = await Promise.allSettled([
        open(goalId, interval(JAN_1, JAN_15)),
        open(goalId, interval(JAN_15, FEB_1)),
      ]);
      expect(outcomes.map((outcome) => outcome.status)).toEqual(["fulfilled", "fulfilled"]);
      expect(await stored(goalId)).toEqual([
        storedWindow(goalId, JAN_1, JAN_15),
        storedWindow(goalId, JAN_15, FEB_1),
      ]);
      expect(await windowAt(goalId, micros(JAN_15))).toEqual([micros(JAN_15)]);
      expect(await windowAt(goalId, "2027-01-14T23:59:59.999999Z")).toEqual([micros(JAN_1)]);
    });

    it("commits at most one of two overlapping windows started together at REPEATABLE READ and SERIALIZABLE", async () => {
      for (const [name, isolation] of [
        ["overlap-rr", REPEATABLE_READ],
        ["overlap-serializable", SERIALIZABLE],
      ] as const) {
        const goalId = await addGoal(name);
        const openAt = (window: BudgetWindowInterval) =>
          withTransactionRetry(() =>
            system.$transaction((tx) => openBudgetWindowIn(tx, goalId, window, USD), isolation),
          );
        const outcomes = await Promise.allSettled([
          openAt(interval(JAN_1, JAN_15)),
          openAt(interval(JAN_10, FEB_1)),
        ]);
        expect(outcomes.filter((outcome) => outcome.status === "fulfilled")).toHaveLength(1);
        const losers = outcomes.filter(
          (outcome): outcome is PromiseRejectedResult => outcome.status === "rejected",
        );
        expect(losers).toHaveLength(1);
        expect(losers[0]!.reason).toBeInstanceOf(BudgetWindowOverlapError);
        expect(await stored(goalId)).toHaveLength(1);
      }
    });

    it("fails REPEATABLE READ and SERIALIZABLE waiters on its stale snapshot instead of committing an overlap", async () => {
      for (const [name, isolation] of [
        ["rr-stale", REPEATABLE_READ],
        ["serializable-stale", SERIALIZABLE],
      ] as const) {
        const goalId = await addGoal(name);
        const second = await whileHeld(
          async (tx) => {
            await openBudgetWindowIn(tx, goalId, interval(JAN_1, JAN_15), USD);
            return pidOf(tx);
          },
          async (firstPid) => {
            // The second transaction takes its snapshot while the first is uncommitted, then
            // waits out the wallet and goal locks the first holds.
            const snapshotted = deferred();
            let secondPid = 0;
            const pending = settled(
              system.$transaction(
                async (tx) => {
                  secondPid = await pidOf(tx);
                  await tx.$queryRaw`SELECT count(*)::int AS count FROM "goal_budget_windows" WHERE "goalId" = ${goalId}`;
                  snapshotted.resolve();
                  return openBudgetWindowIn(tx, goalId, interval(JAN_10, FEB_1), USD);
                },
                { isolationLevel: isolation.isolationLevel, ...LONG },
              ),
            );
            await snapshotted.promise;
            expect(await blockedOn(firstPid, `the stale ${isolation.isolationLevel} waiter`)).toBe(
              secondPid,
            );
            return { later: pending };
          },
        );

        const reason = refusal(await second);
        expect(isSerializationFailure(reason), `${name}: ${String(reason)}`).toBe(true);
        expect(await stored(goalId)).toEqual([storedWindow(goalId, JAN_1, JAN_15)]);
      }
    });

    it("ends rightly once stale REPEATABLE READ and SERIALIZABLE writers are retried on 40001", async () => {
      const retried = async (
        name: string,
        isolation: typeof REPEATABLE_READ | typeof SERIALIZABLE,
        second: BudgetWindowInterval,
        outcome: "fulfilled" | "rejected",
      ) => {
        const goalId = await addGoal(name);
        let attempts = 0;
        const call = await whileHeld(
          async (tx) => {
            await openBudgetWindowIn(tx, goalId, interval(JAN_1, JAN_15), USD);
            return pidOf(tx);
          },
          async (firstPid) => {
            const pending = settled(
              withTransactionRetry(() => {
                attempts += 1;
                return system.$transaction(
                  (tx) => openBudgetWindowIn(tx, goalId, second, USD),
                  isolation,
                );
              }),
            );
            // The first attempt blocks behind the open writer; once it commits, that attempt
            // fails on its stale snapshot and the retry reads the committed window.
            await blockedOn(firstPid, `the first ${isolation.isolationLevel} attempt`);
            return { later: pending };
          },
        );
        const result = await call;
        expect(result.status).toBe(outcome);
        expect(attempts).toBe(2);
        if (result.status === "rejected") {
          expect(result.reason).toBeInstanceOf(BudgetWindowOverlapError);
        }
        return goalId;
      };

      for (const isolation of [REPEATABLE_READ, SERIALIZABLE]) {
        const refused = await retried(
          `${isolation.isolationLevel}-retry-overlap`,
          isolation,
          interval(JAN_10, FEB_1),
          "rejected",
        );
        expect(await stored(refused)).toEqual([storedWindow(refused, JAN_1, JAN_15)]);

        const accepted = await retried(
          `${isolation.isolationLevel}-retry-adjacent`,
          isolation,
          interval(JAN_15, FEB_1),
          "fulfilled",
        );
        expect(await stored(accepted)).toEqual([
          storedWindow(accepted, JAN_1, JAN_15),
          storedWindow(accepted, JAN_15, FEB_1),
        ]);
        expect(await windowAt(accepted, micros(JAN_15))).toEqual([micros(JAN_15)]);
      }
    });
  });
});
