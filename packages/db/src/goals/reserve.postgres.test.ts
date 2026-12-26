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
import { openBudgetWindowIn } from "./budget-window.js";
import {
  InvalidReservationError,
  ReservationConflictError,
  reserveIn,
  StaleReservationGoalError,
} from "./reserve.js";

const runtimeUrl = process.env.DATABASE_URL;
const migrationUrl = process.env.DATABASE_MIGRATION_URL;
const describePostgres =
  process.env.VERIFY_DATABASE && runtimeUrl && migrationUrl && runtimeUrl !== migrationUrl
    ? describe
    : describe.skip;

const LONG = { maxWait: 15_000, timeout: 20_000 };
const MAX = 9223372036854775807n;
const payer = "payer-one";
const priceVersion = "price-v1";
type Tx = Prisma.TransactionClient;
type Isolation = "ReadCommitted" | "RepeatableRead" | "Serializable";

const pidOf = async (tx: Tx) =>
  (await tx.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid() AS pid`)[0]!.pid;
const sqlState = (error: unknown) => {
  const failure = error as {
    meta?: { driverAdapterError?: { cause?: { originalCode?: string } } };
    cause?: { originalCode?: string };
    code?: string;
  };
  return (
    failure.meta?.driverAdapterError?.cause?.originalCode ??
    failure.cause?.originalCode ??
    failure.code
  );
};

describePostgres("reserveIn (PostgreSQL)", () => {
  let runtime: ReturnType<typeof createDb>;
  let owner: ReturnType<typeof createDb>;
  let system: PrismaClient;
  const addHome = async (wallet: boolean, existingOrg?: string, existingSpace?: string) => {
    const organizationId = existingOrg ?? randomUUID();
    const spaceId = existingSpace ?? randomUUID();
    const ownerId = randomUUID();
    const membershipId = randomUUID();
    const createdAt = new Date();
    if (!existingOrg)
      await system.organization.create({
        data: { id: organizationId, name: "Reservations", slug: organizationId, createdAt },
      });
    if (wallet) await system.modelCreditAccount.create({ data: { organizationId } });
    if (!existingSpace)
      await system.space.create({ data: { id: spaceId, organizationId, name: "Planner" } });
    await system.user.create({
      data: { id: ownerId, name: "Ada", email: `${ownerId}@example.test`, emailVerified: false },
    });
    await system.member.create({
      data: { id: randomUUID(), organizationId, userId: ownerId, role: "owner", createdAt },
    });
    await system.spaceMember.create({
      data: {
        id: membershipId,
        organizationId,
        spaceId,
        userId: ownerId,
        role: "owner",
        createdAt,
      },
    });
    const bot = await system.bot.create({
      data: { spaceId, userId: ownerId, name: "Planner", color: "blue" },
    });
    const thread = await system.thread.create({
      data: { spaceId, userId: ownerId, memberBotId: bot.id, memberUserId: ownerId },
    });
    return {
      organizationId,
      goal: { spaceId, ownerId, membershipId, botId: bot.id, threadId: thread.id },
    };
  };
  let home: Awaited<ReturnType<typeof addHome>>;
  let bare: typeof home;
  let sister: typeof home;
  let mate: typeof home;
  let observer: PrismaClient;

  beforeAll(async () => {
    runtime = createDb(runtimeUrl!);
    owner = createDb(migrationUrl!);
    system = asSystem(runtime.prisma);
    observer = asSystem(owner.prisma);
    home = await addHome(true);
    bare = await addHome(false);
    sister = await addHome(false, home.organizationId);
    mate = await addHome(false, home.organizationId, home.goal.spaceId);
  });

  afterAll(async () => {
    if (!runtime) return;
    try {
      for (const at of [home, bare]) {
        if (!at) continue;
        await system.goal.deleteMany({ where: { spaceId: at.goal.spaceId } });
        await system.organization.delete({ where: { id: at.organizationId } });
      }
      for (const at of [home, bare, sister, mate]) {
        if (at) await system.user.delete({ where: { id: at.goal.ownerId } });
      }
    } finally {
      for (const db of [runtime, owner]) {
        await db.prisma.$disconnect();
        await db.pool.end();
      }
    }
  });

  const addGoal = async (at = home) => {
    const id = randomUUID();
    await system.goal.create({
      data: {
        ...at.goal,
        id,
        creationKey: id,
        creationHash: `hash-${id}`,
        instructionRef: `instruction-${id}`,
        policyRef: `policy-${id}`,
      },
    });
    return id;
  };

  const day = 86_400_000;
  const open = (goalId: string, start: number, end: number, capMicros = 10n) =>
    system.$transaction(
      (tx) =>
        openBudgetWindowIn(
          tx,
          goalId,
          {
            startsAt: new Date(start),
            endsAt: new Date(end),
            capMicros,
          },
          "USD",
        ),
      LONG,
    );

  const funded = async (at = home, cap = 10n, spent = 0n) => {
    const goalId = await addGoal(at);
    const now = Date.now();
    const window = await open(goalId, now - day, now + day, cap);
    if (spent > 0n) {
      await system.$executeRaw`UPDATE "goal_budget_windows" SET "spentMicros" = ${spent} WHERE "goalId" = ${goalId}`;
    }
    return { goalId, startsAt: window.startsAt.toISOString().replace("Z", "000Z") };
  };

  const reserveAsCaller = (goalId: string, callId: string) =>
    runtime.prisma.$transaction(
      (tx) => reserveIn(tx, goalId, callId, payer, 7n, priceVersion),
      LONG,
    );

  const reserve = (
    goalId: string,
    callId: string,
    upper = 7n,
    account = payer,
    price = priceVersion,
  ) => system.$transaction((tx) => reserveIn(tx, goalId, callId, account, upper, price), LONG);

  const balances = (goalId: string) => owner.prisma.$queryRaw`
    SELECT "heldMicros", "spentMicros" FROM "goal_budget_windows"
    WHERE "goalId" = ${goalId} ORDER BY "startsAt"`;
  const calls = (goalId: string) => observer.$queryRaw`
    SELECT "callId", "goalId", "payerRef", "priceVersion", "upperMicros", "state", "actualMicros",
      to_char("startsAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "startsAt"
    FROM "goal_reservations" WHERE "goalId" = ${goalId} ORDER BY "callId"`;
  const empty = { heldMicros: 0n, spentMicros: 0n };
  const blocked = { code: "blocked", reason: "insufficient_budget", availableMicros: 3n };
  const held = (window: Awaited<ReturnType<typeof funded>>, callId: string) => ({
    ...window,
    callId,
    payerRef: payer,
    priceVersion,
    state: "held",
    replayed: false,
    upperMicros: 7n,
    code: "held",
    heldMicros: 7n,
    availableMicros: 3n,
  });
  const onlyWinner = async (window: Awaited<ReturnType<typeof funded>>, callId: string) => {
    expect(await balances(window.goalId)).toEqual([{ heldMicros: 7n, spentMicros: 0n }]);
    expect(await calls(window.goalId)).toEqual([
      {
        ...window,
        callId,
        payerRef: payer,
        priceVersion,
        upperMicros: 7n,
        state: "held",
        actualMicros: null,
      },
    ]);
  };

  it("replays one hold, refuses a payer change and blocks another four without consuming a call id", async () => {
    const window = await funded();
    const callId = randomUUID();
    const first = await reserve(window.goalId, callId);
    expect(first).toEqual(held(window, callId));
    await expect(reserve(window.goalId, callId)).resolves.toEqual({
      ...held(window, callId),
      replayed: true,
    });
    await onlyWinner(window, callId);
    await expect(reserve(window.goalId, callId, 7n, payer, "price-v2")).rejects.toBeInstanceOf(
      ReservationConflictError,
    );
    await expect(reserve(window.goalId, callId, 7n, "payer-two")).rejects.toMatchObject({
      kind: "CONFLICT",
      code: "idempotency_conflict",
    });
    const another = randomUUID();
    await expect(reserve(window.goalId, another, 4n)).resolves.toEqual(blocked);
    await onlyWinner(window, callId);
    await expect(reserve(window.goalId, another, 3n)).resolves.toMatchObject({
      code: "held",
      heldMicros: 10n,
      availableMicros: 0n,
    });
  });

  it("locates the original six-digit window key in a non-UTC session", async () => {
    const window = await funded();
    const startsAt = window.startsAt.replace(/000Z$/, "456Z");
    const callId = randomUUID();
    await system.$executeRaw`
      UPDATE "goal_budget_windows" SET "startsAt" = ${startsAt}::timestamptz
      WHERE "goalId" = ${window.goalId} AND "startsAt" = ${window.startsAt}::timestamptz
    `;
    const initial = await system.$transaction(async (tx) => {
      await tx.$executeRaw`SET LOCAL TIME ZONE 'America/Los_Angeles'`;
      return reserveIn(tx, window.goalId, callId, payer, 7n, priceVersion);
    }, LONG);
    expect(initial).toEqual(held({ ...window, startsAt }, callId));
    const stored = await observer.$transaction(async (tx) => {
      await tx.$executeRaw`SET LOCAL TIME ZONE 'America/Los_Angeles'`;
      return tx.$queryRaw`
        SELECT to_char(w."startsAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "windowKey",
          to_char(r."startsAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "reservationKey",
          w."heldMicros"
        FROM "goal_budget_windows" w JOIN "goal_reservations" r USING ("goalId", "startsAt")
        WHERE w."goalId" = ${window.goalId} AND w."startsAt" = ${startsAt}::timestamptz
          AND r."callId" = ${callId}
      `;
    }, LONG);
    expect(stored).toEqual([{ windowKey: startsAt, reservationKey: startsAt, heldMicros: 7n }]);
    await expect(reserve(window.goalId, callId)).resolves.toEqual({
      ...held({ ...window, startsAt }, callId),
      replayed: true,
    });
  });

  it("binds the global call id to its goal and its upper bound", async () => {
    const window = await funded();
    const other = await funded(bare);
    const callId = randomUUID();
    await reserve(window.goalId, callId);
    await expect(reserve(window.goalId, callId, 2n)).rejects.toBeInstanceOf(
      ReservationConflictError,
    );
    await expect(reserve(other.goalId, callId)).rejects.toBeInstanceOf(ReservationConflictError);
    await onlyWinner(window, callId);
    expect(await balances(other.goalId)).toEqual([empty]);
    expect(await calls(other.goalId)).toEqual([]);
  });

  it("counts spend and existing holds and admits the exact remainder", async () => {
    const { goalId } = await funded(home, 10n, 4n);
    const callId = randomUUID();
    await reserve(goalId, callId, 3n);
    await expect(reserve(goalId, randomUUID(), 4n)).resolves.toEqual(blocked);
    await expect(reserve(goalId, randomUUID(), 3n)).resolves.toMatchObject({
      code: "held",
      heldMicros: 6n,
      availableMicros: 0n,
    });
    await expect(reserve(goalId, callId, 3n)).resolves.toMatchObject({
      code: "held",
      heldMicros: 6n,
      availableMicros: 0n,
    });
    expect(await balances(goalId)).toEqual([{ heldMicros: 6n, spentMicros: 4n }]);
  });

  it("handles the int64 limit and blocks after an overrun without overflowing", async () => {
    const { goalId } = await funded(home, MAX);
    await expect(reserve(goalId, randomUUID(), MAX)).resolves.toMatchObject({
      code: "held",
      heldMicros: MAX,
      availableMicros: 0n,
    });
    await owner.prisma
      .$executeRaw`UPDATE "goal_budget_windows" SET "spentMicros" = 1 WHERE "goalId" = ${goalId}`;
    await expect(reserve(goalId, randomUUID(), MAX)).resolves.toEqual({
      ...blocked,
      availableMicros: 0n,
    });
    expect(await balances(goalId)).toEqual([{ heldMicros: MAX, spentMicros: 1n }]);
    expect(await calls(goalId)).toHaveLength(1);
  });

  it("blocks in the gap between an expired and a future window", async () => {
    const goalId = await addGoal();
    const now = Date.now();
    await open(goalId, now - 2 * day, now - day);
    await open(goalId, now + day, now + 2 * day);
    await expect(reserve(goalId, randomUUID())).resolves.toEqual({
      code: "blocked",
      reason: "no_window",
      availableMicros: 0n,
    });
    expect(await balances(goalId)).toEqual([empty, empty]);
    expect(await calls(goalId)).toEqual([]);
  });

  it("does not transfer an earlier window's call into the current one", async () => {
    const { goalId } = await funded();
    const callId = randomUUID();
    await reserve(goalId, callId);
    const boundary = Date.now() - 3_600_000;
    await system.$executeRaw`UPDATE "goal_budget_windows" SET "endsAt" = ${new Date(boundary)} WHERE "goalId" = ${goalId}`;
    await expect(reserve(goalId, callId)).rejects.toBeInstanceOf(ReservationConflictError);
    await open(goalId, boundary, boundary + day);
    await expect(reserve(goalId, callId)).rejects.toBeInstanceOf(ReservationConflictError);
    expect(await balances(goalId)).toEqual([{ ...empty, heldMicros: 7n }, empty]);
    expect(await calls(goalId)).toHaveLength(1);
  });

  it("blocks a first hold whose window ends while it waits for the window row", async () => {
    const { goalId } = await funded();
    const callId = randomUUID();
    const [pending] = await system.$queryRaw<Array<{ endsAt: Date }>>`
      UPDATE "goal_budget_windows"
      SET "endsAt" = date_trunc('milliseconds', clock_timestamp() + interval '2500 milliseconds')
      WHERE "goalId" = ${goalId} RETURNING "endsAt"`;
    const endsAt = pending!.endsAt;
    const attempt = contend(
      (tx) =>
        tx.$queryRaw`SELECT 1 FROM "goal_budget_windows" WHERE "goalId" = ${goalId} FOR UPDATE`,
      (tx) => reserveIn(tx, goalId, callId, payer, 7n, priceVersion),
      "ReadCommitted",
      async () => {
        await vi.waitFor(
          async () => {
            const [clock] = await owner.prisma.$queryRaw<Array<{ ended: boolean }>>`
              SELECT clock_timestamp() >= ${endsAt}::timestamptz AS ended`;
            expect(clock?.ended).toBe(true);
          },
          { timeout: 15_000, interval: 20 },
        );
      },
    );
    await expect(attempt).resolves.toMatchObject({
      waiter: { code: "blocked", reason: "no_window", availableMicros: 0n },
      failures: [],
    });
    expect(await balances(goalId)).toEqual([empty]);
    expect(await calls(goalId)).toEqual([]);
  });

  it("refuses an old call id and holds a new one in the adjacent window after the old one ends while waiting", async () => {
    for (const kind of ["new", "replay"] as const) {
      const window = await funded();
      const { goalId } = window;
      const oldCall = randomUUID();
      if (kind === "replay") await reserve(goalId, oldCall);
      const [pending] = await system.$queryRaw<Array<{ endsAt: Date }>>`
        UPDATE "goal_budget_windows"
        SET "endsAt" = date_trunc('milliseconds', clock_timestamp() + interval '2500 milliseconds')
        WHERE "goalId" = ${goalId} RETURNING "endsAt"`;
      const boundary = pending!.endsAt;
      await open(goalId, boundary.getTime(), boundary.getTime() + day);
      const next = boundary.toISOString().replace("Z", "000Z");
      const callId = kind === "new" ? randomUUID() : oldCall;
      const attempt = contend(
        (tx) => tx.$queryRaw`
          SELECT 1 FROM "goal_budget_windows" WHERE "goalId" = ${goalId}
          ORDER BY "startsAt" FOR UPDATE`,
        (tx) => reserveIn(tx, goalId, callId, payer, 7n, priceVersion),
        "ReadCommitted",
        async () => {
          await vi.waitFor(
            async () => {
              const [clock] = await owner.prisma.$queryRaw<Array<{ ended: boolean }>>`
                SELECT clock_timestamp() >= ${boundary}::timestamptz AS ended`;
              expect(clock?.ended).toBe(true);
            },
            { timeout: 15_000, interval: 20 },
          );
        },
      );
      if (kind === "new") {
        expect((await attempt).waiter).toEqual(held({ goalId, startsAt: next }, callId));
        expect(await balances(goalId)).toEqual([empty, { heldMicros: 7n, spentMicros: 0n }]);
        expect(await calls(goalId)).toEqual([
          {
            callId,
            goalId,
            startsAt: next,
            payerRef: payer,
            priceVersion,
            upperMicros: 7n,
            state: "held",
            actualMicros: null,
          },
        ]);
      } else {
        await expect(attempt).rejects.toBeInstanceOf(ReservationConflictError);
        expect(await balances(goalId)).toEqual([{ heldMicros: 7n, spentMicros: 0n }, empty]);
        expect(await calls(goalId)).toEqual([
          {
            ...window,
            callId: oldCall,
            payerRef: payer,
            priceVersion,
            upperMicros: 7n,
            state: "held",
            actualMicros: null,
          },
        ]);
      }
    }
  });

  it.each(["unknown", "released", "settled"])(
    "reports unknown and refuses final replays (%s)",
    async (state) => {
      const { goalId } = await funded();
      const callId = randomUUID();
      await reserve(goalId, callId);
      await system.$executeRaw`
      UPDATE "goal_reservations" SET "state" = ${state},
        "actualMicros" = CASE WHEN ${state} = 'settled' THEN 5 ELSE NULL END
      WHERE "callId" = ${callId}`;
      if (state !== "unknown") {
        await owner.prisma.$executeRaw`
        UPDATE "goal_budget_windows" SET "heldMicros" = 0, "spentMicros" = ${state === "settled" ? 5n : 0n}
        WHERE "goalId" = ${goalId}`;
      }
      const before = await balances(goalId);
      const attempt = reserve(goalId, callId);
      if (state === "unknown") {
        await expect(attempt).resolves.toMatchObject({
          code: "held",
          state,
          replayed: true,
          heldMicros: 7n,
          availableMicros: 3n,
        });
      } else {
        await expect(attempt).rejects.toBeInstanceOf(ReservationConflictError);
      }
      expect(await balances(goalId)).toEqual(before);
      expect(await calls(goalId)).toMatchObject([{ callId, state }]);
    },
  );

  it("rolls back both writes and leaves the call id reusable", async () => {
    const window = await funded();
    const callId = randomUUID();
    await expect(
      system.$transaction(async (tx) => {
        await reserveIn(tx, window.goalId, callId, payer, 7n, priceVersion);
        expect(await balances(window.goalId)).toEqual([empty]);
        expect(await calls(window.goalId)).toEqual([]);
        throw new Error("rollback");
      }, LONG),
    ).rejects.toThrow("rollback");
    expect(await balances(window.goalId)).toEqual([empty]);
    expect(await calls(window.goalId)).toEqual([]);
    await reserve(window.goalId, callId);
    await onlyWinner(window, callId);
  });

  it("rejects invalid tokens and amounts before writing", async () => {
    const { goalId } = await funded();
    const callId = randomUUID();
    const invalid = {
      name: InvalidReservationError.name,
      kind: "BAD_REQUEST",
      code: "invalid_reservation",
    };
    for (const bad of ["", "a b", "\u007f", "x".repeat(257), 1 as unknown as string]) {
      await expect(reserve(bad, callId)).rejects.toMatchObject(invalid);
      await expect(reserve(goalId, bad)).rejects.toMatchObject(invalid);
      await expect(reserve(goalId, callId, 1n, bad)).rejects.toMatchObject(invalid);
      await expect(reserve(goalId, callId, 1n, payer, bad)).rejects.toMatchObject(invalid);
    }
    for (const bad of [0n, -1n, MAX + 1n, 1 as unknown as bigint]) {
      await expect(reserve(goalId, callId, bad)).rejects.toMatchObject(invalid);
    }
    expect(await calls(goalId)).toEqual([]);
    expect(await balances(goalId)).toEqual([empty]);
  });

  it("returns a domain error for a missing goal", async () => {
    const call = reserve(randomUUID(), randomUUID());
    await expect(call).rejects.toBeInstanceOf(ClientError);
    await expect(call).rejects.toMatchObject({ kind: "NOT_FOUND", code: "not_found" });
  });

  const tenant = (at: typeof home) => ({ ...at.goal, userId: at.goal.ownerId });

  it("lets the owning tenant reserve before returning to the caller context", async () => {
    const window = await funded();
    const callId = randomUUID();
    await expect(
      runAsTenant(tenant(home), () => reserveAsCaller(window.goalId, callId)),
    ).resolves.toEqual(held(window, callId));
    await onlyWinner(window, callId);
  });

  it.each([
    ["another organization", (): ReturnType<typeof tenant> => tenant(bare)],
    ["another Space", (): ReturnType<typeof tenant> => tenant(sister)],
    ["another person", (): ReturnType<typeof tenant> => tenant(mate)],
    ["no context", (): undefined => undefined],
  ] as const)("refuses %s with no writes", async (_, context) => {
    const { goalId } = await funded();
    const caller = context();
    const attempt = () => reserveAsCaller(goalId, randomUUID());
    await expect(caller ? runAsTenant(caller, attempt) : attempt()).rejects.toMatchObject({
      kind: "NOT_FOUND",
      code: "not_found",
    });
    expect(await calls(goalId)).toEqual([]);
    expect(await balances(goalId)).toEqual([empty]);
  });

  it("keeps the payer, price and upper bound fixed and refuses backward state changes", async () => {
    const { goalId } = await funded();
    const callId = randomUUID();
    await reserve(goalId, callId);
    const before = await calls(goalId);
    for (const data of [
      { payerRef: "payer-two" },
      { priceVersion: "price-v2" },
      { upperMicros: 8n },
    ]) {
      await expect(system.goalReservation.update({ where: { callId }, data })).rejects.toThrow(
        "A reservation keeps the call, window, payer, price and bound",
      );
    }
    expect(await calls(goalId)).toEqual(before);
    await system.goalReservation.update({ where: { callId }, data: { state: "unknown" } });
    await expect(
      system.goalReservation.update({ where: { callId }, data: { state: "held" } }),
    ).rejects.toThrow("A reservation moves from held");
    expect(await calls(goalId)).toMatchObject([{ callId, state: "unknown", actualMicros: null }]);
    expect(await balances(goalId)).toEqual([{ ...empty, heldMicros: 7n }]);
  });

  // Observe the actual blocker before allowing the first transaction to commit. A waiter
  // that finishes early must fail the test even if its final balance happens to be correct.
  async function contend<T>(
    write: (tx: Tx) => Promise<T>,
    wait: (tx: Tx) => ReturnType<typeof reserveIn>,
    isolationLevel: Isolation = "ReadCommitted",
    inspect?: () => Promise<void>,
  ) {
    const ready = deferred<number>();
    const waiting = deferred<number>();
    const commit = deferred();
    const first = system.$transaction(async (tx) => {
      const result = await write(tx);
      ready.resolve(await pidOf(tx));
      await commit.promise;
      return result;
    }, LONG);
    const holderPid = await Promise.race([
      ready.promise,
      first.then(() => {
        throw new Error("holder exited");
      }),
    ]);
    const failures: (string | undefined)[] = [];
    const second = withTransactionRetry(async () => {
      try {
        return await system.$transaction(
          async (tx) => {
            waiting.resolve(await pidOf(tx));
            return wait(tx);
          },
          { ...LONG, isolationLevel },
        );
      } catch (error) {
        failures.push(sqlState(error));
        throw error;
      }
    });
    const observe = async () => {
      const waiterPid = await waiting.promise;
      expect(waiterPid).not.toBe(holderPid);
      await vi.waitFor(
        async () => {
          const [row] = await owner.prisma.$queryRaw<Array<{ blocked: boolean }>>`
          SELECT ${holderPid}::int = ANY(pg_blocking_pids(pid)) AS blocked
          FROM pg_stat_activity WHERE pid = ${waiterPid}::int AND wait_event_type = 'Lock'`;
          expect(row?.blocked).toBe(true);
        },
        { timeout: 10_000, interval: 50 },
      );
      await inspect?.();
    };
    try {
      await Promise.race([
        observe(),
        second.then(() => {
          throw new Error("waiter did not block");
        }),
      ]);
    } finally {
      commit.resolve();
      await Promise.allSettled([first, second]);
    }
    return { winner: await first, waiter: await second, failures };
  }

  it("waits for the Space deletion lock while the wallet stays free, then reserves", async () => {
    const window = await funded();
    const callId = randomUUID();
    const result = await contend(
      (tx) => lockSpaceDeletion(tx, home.goal.spaceId),
      (tx) => reserveIn(tx, window.goalId, callId, payer, 7n, priceVersion),
      "ReadCommitted",
      async () => {
        const wallet = await owner.prisma.$queryRaw`
          SELECT "organizationId" FROM "model_credit_accounts"
          WHERE "organizationId" = ${home.organizationId} FOR UPDATE NOWAIT`;
        expect(wallet).toEqual([{ organizationId: home.organizationId }]);
      },
    );
    expect(result.waiter).toEqual(held(window, callId));
    await onlyWinner(window, callId);
  });

  it.each(["ReadCommitted", "RepeatableRead"] as const)(
    "waits for the Space row and refuses a concurrent pause at %s",
    async (level) => {
      const { goalId } = await funded();
      const spaceId = home.goal.spaceId;
      try {
        const attempt = contend(
          async (tx) => {
            await tx.$queryRaw`SELECT id FROM "spaces" WHERE id = ${spaceId} FOR UPDATE`;
            await tx.space.update({ where: { id: spaceId }, data: { pausedAt: new Date() } });
          },
          (tx) => reserveIn(tx, goalId, randomUUID(), payer, 7n, priceVersion),
          level,
          async () => {
            await owner.prisma.$queryRaw`
              SELECT 1 FROM "model_credit_accounts"
              WHERE "organizationId" = ${home.organizationId} FOR UPDATE NOWAIT`;
          },
        );
        await expect(attempt).rejects.toBeInstanceOf(SpacePausedError);
        expect(await calls(goalId)).toEqual([]);
        expect(await balances(goalId)).toEqual([empty]);
      } finally {
        await system.space.update({ where: { id: spaceId }, data: { pausedAt: null } });
      }
    },
  );

  it("rejects a reservation in a paused Space without writing", async () => {
    const { goalId } = await funded();
    const where = { id: home.goal.spaceId };
    await system.space.update({ where, data: { pausedAt: new Date() } });
    try {
      const attempt = reserve(goalId, randomUUID());
      await expect(attempt).rejects.toBeInstanceOf(SpacePausedError);
      await expect(attempt).rejects.toMatchObject({ kind: "FORBIDDEN", code: "SPACE_PAUSED" });
      expect(await calls(goalId)).toEqual([]);
      expect(await balances(goalId)).toEqual([empty]);
    } finally {
      await system.space.update({ where, data: { pausedAt: null } });
    }
  });

  it("rejects a reservation in a deleting Space without writing", async () => {
    const { goalId } = await funded();
    const where = { id: home.goal.spaceId };
    await system.space.update({
      where,
      data: { deletingAt: new Date(), deletionClaimId: randomUUID() },
    });
    try {
      const attempt = reserve(goalId, randomUUID());
      await expect(attempt).rejects.toBeInstanceOf(SpaceDeletionInProgressError);
      await expect(attempt).rejects.toMatchObject({ kind: "CONFLICT", code: "CONFLICT" });
      expect(await calls(goalId)).toEqual([]);
      expect(await balances(goalId)).toEqual([empty]);
    } finally {
      await system.space.update({ where, data: { deletingAt: null, deletionClaimId: null } });
    }
  });

  it("rejects the wallet waiter without writing when the goal moves to another organization", async () => {
    const { goalId } = await funded();
    const destination = bare.goal;
    const attempt = contend(
      (tx) => tx.$queryRaw`
        SELECT 1 FROM "model_credit_accounts"
        WHERE "organizationId" = ${home.organizationId} FOR UPDATE`,
      (tx) => reserveIn(tx, goalId, randomUUID(), payer, 7n, priceVersion),
      "ReadCommitted",
      async () => {
        const updated = await owner.prisma.$transaction(async (tx) => {
          await tx.$executeRaw`SET LOCAL lock_timeout = '2s'`;
          return tx.$executeRaw`
            UPDATE "goals" SET "spaceId" = ${destination.spaceId},
              "ownerId" = ${destination.ownerId}, "membershipId" = ${destination.membershipId},
              "botId" = ${destination.botId}, "threadId" = ${destination.threadId}
            WHERE "id" = ${goalId}`;
        }, LONG);
        expect(updated).toBe(1);
      },
    );
    await expect(attempt).rejects.toBeInstanceOf(StaleReservationGoalError);
    await expect(attempt).rejects.toMatchObject({ kind: "CONFLICT", code: "stale" });
    expect(await calls(goalId)).toEqual([]);
    expect(await balances(goalId)).toEqual([empty]);
  });

  it("blocks the second seven after it waits for the first, rejects a payer change and preserves the hold", async () => {
    const window = await funded(home, 10n);
    const firstCallId = randomUUID();
    const { winner, waiter, failures } = await contend(
      (tx) => reserveIn(tx, window.goalId, firstCallId, payer, 7n, priceVersion),
      (tx) => reserveIn(tx, window.goalId, randomUUID(), payer, 7n, priceVersion),
    );
    expect(winner).toEqual(held(window, firstCallId));
    expect(waiter).toEqual(blocked);
    expect(failures).toEqual([]);
    if (winner.code !== "held") throw new Error("first reservation did not hold");
    await expect(reserve(window.goalId, winner.callId, 7n, "payer-two")).rejects.toMatchObject({
      kind: "CONFLICT",
      code: "idempotency_conflict",
    });
    await expect(reserve(window.goalId, randomUUID(), 4n)).resolves.toEqual(blocked);
    await onlyWinner(window, winner.callId);
  });

  it.each([true, false])(
    "serializes two sevens against ten with a wallet present = %s",
    async (wallet) => {
      const window = await funded(wallet ? home : bare);
      const callId = randomUUID();
      const result = await contend(
        (tx) => reserveIn(tx, window.goalId, callId, payer, 7n, priceVersion),
        (tx) => reserveIn(tx, window.goalId, randomUUID(), payer, 7n, priceVersion),
      );
      expect(result).toEqual({ winner: held(window, callId), waiter: blocked, failures: [] });
      await expect(reserve(window.goalId, callId)).resolves.toEqual({
        ...held(window, callId),
        replayed: true,
      });
      await onlyWinner(window, callId);
    },
  );

  it("recognizes a simultaneous replay after the first writer commits", async () => {
    const window = await funded();
    const callId = randomUUID();
    const same = (tx: Tx) => reserveIn(tx, window.goalId, callId, payer, 7n, priceVersion);
    const result = await contend(same, same);
    expect(result.waiter).toEqual({ ...held(window, callId), replayed: true });
    await onlyWinner(window, callId);
  });

  it("settles a global call id race across unrelated wallets as a domain conflict", async () => {
    const window = await funded();
    const other = await funded(bare);
    const callId = randomUUID();
    await expect(
      contend(
        (tx) => reserveIn(tx, window.goalId, callId, payer, 7n, priceVersion),
        (tx) => reserveIn(tx, other.goalId, callId, payer, 7n, priceVersion),
      ),
    ).rejects.toBeInstanceOf(ReservationConflictError);
    await onlyWinner(window, callId);
    expect(await balances(other.goalId)).toEqual([empty]);
    expect(await calls(other.goalId)).toEqual([]);
  });

  it("waits for the wallet while the goal is still free", async () => {
    const { goalId } = await funded();
    const result = await contend(
      (tx) =>
        tx.$queryRaw`SELECT 1 FROM "model_credit_accounts" WHERE "organizationId" = ${home.organizationId} FOR UPDATE`,
      (tx) => reserveIn(tx, goalId, randomUUID(), payer, 7n, priceVersion),
      "ReadCommitted",
      async () => {
        await owner.prisma.$queryRaw`SELECT 1 FROM "goals" WHERE id = ${goalId} FOR UPDATE NOWAIT`;
      },
    );
    expect(result.waiter.code).toBe("held");
  });

  it("holds the wallet but leaves the window free while waiting for the goal", async () => {
    const { goalId } = await funded();
    const result = await contend(
      (tx) => tx.$queryRaw`SELECT 1 FROM "goals" WHERE id = ${goalId} FOR UPDATE`,
      (tx) => reserveIn(tx, goalId, randomUUID(), payer, 7n, priceVersion),
      "ReadCommitted",
      async () => {
        await expect(owner.prisma.$queryRaw`
          SELECT 1 FROM "model_credit_accounts" WHERE "organizationId" = ${home.organizationId} FOR UPDATE NOWAIT
        `).rejects.toSatisfy((error) => sqlState(error) === "55P03");
        await owner.prisma
          .$queryRaw`SELECT 1 FROM "goal_budget_windows" WHERE "goalId" = ${goalId} FOR UPDATE NOWAIT`;
      },
    );
    expect(result.waiter.code).toBe("held");
  });

  it("locks the goal even without a wallet and reads the spend after waiting on the window", async () => {
    const { goalId } = await funded(bare);
    const result = await contend(
      (tx) =>
        tx.$executeRaw`UPDATE "goal_budget_windows" SET "spentMicros" = 7 WHERE "goalId" = ${goalId}`,
      (tx) => reserveIn(tx, goalId, randomUUID(), payer, 7n, priceVersion),
      "ReadCommitted",
      async () => {
        await expect(owner.prisma.$queryRaw`
          SELECT 1 FROM "goals" WHERE id = ${goalId} FOR UPDATE NOWAIT
        `).rejects.toSatisfy((error) => sqlState(error) === "55P03");
      },
    );
    expect(result.waiter).toEqual(blocked);
    expect(await calls(goalId)).toEqual([]);
    expect(await balances(goalId)).toEqual([{ heldMicros: 0n, spentMicros: 7n }]);
  });

  for (const level of ["RepeatableRead", "Serializable"] as const) {
    it(`retries a stale window at ${level} and sees only three remaining`, async () => {
      const window = await funded(bare);
      const callId = randomUUID();
      const other = randomUUID();
      const result = await contend(
        (tx) => reserveIn(tx, window.goalId, callId, payer, 7n, priceVersion),
        (tx) => reserveIn(tx, window.goalId, other, payer, 7n, priceVersion),
        level,
      );
      expect(result.failures).toEqual(["40001"]);
      expect(result.waiter).toEqual(blocked);
      await onlyWinner(window, callId);
    });

    it(`retries at the goal after a concurrent window opens at ${level}`, async () => {
      const goalId = await addGoal();
      const [clock] = await owner.prisma.$queryRaw<Array<{ ms: bigint }>>`
        SELECT (extract(epoch FROM clock_timestamp()) * 1000)::bigint AS ms`;
      const now = Number(clock!.ms);
      const callId = randomUUID();
      const result = await contend(
        (tx) =>
          openBudgetWindowIn(
            tx,
            goalId,
            {
              startsAt: new Date(now - 86400000),
              endsAt: new Date(now + 86400000),
              capMicros: 10n,
            },
            "USD",
          ),
        (tx) => reserveIn(tx, goalId, callId, payer, 7n, priceVersion),
        level,
      );
      expect(result.failures).toEqual(["40001"]);
      expect(result.waiter).toMatchObject({ code: "held", callId, availableMicros: 3n });
      expect(await balances(goalId)).toEqual([{ ...empty, heldMicros: 7n }]);
    });

    it(`retries a changed wallet at ${level} before reserving once`, async () => {
      const window = await funded();
      const callId = randomUUID();
      const result = await contend(
        (tx) => tx.$executeRaw`
          UPDATE "model_credit_accounts" SET "balanceMicros" = "balanceMicros" + 1
          WHERE "organizationId" = ${home.organizationId}`,
        (tx) => reserveIn(tx, window.goalId, callId, payer, 7n, priceVersion),
        level,
      );
      expect(result.failures).toEqual(["40001"]);
      expect(result.waiter).toEqual(held(window, callId));
      await onlyWinner(window, callId);
    });
  }
});
