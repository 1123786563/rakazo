import { randomUUID } from "node:crypto";
import { ClientError } from "@rakazo/core";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Prisma, PrismaClient } from "../database/client.js";
import { createDb } from "../database/client.js";
import { asSystem, runAsTenant } from "../database/row-security.js";
import { SpaceDeletionInProgressError, SpacePausedError } from "../spaces/spaces.js";
import { openBudgetWindowIn } from "./budget-window.js";
import type { ReservationBinding, VerifiedUsage } from "./settle.js";
import {
  consumeReservationIn,
  InvalidSettlementError,
  SettlementConflictError,
  StaleSettlementGoalError,
  settleIn,
} from "./settle.js";

const runtimeUrl = process.env.DATABASE_URL;
const migrationUrl = process.env.DATABASE_MIGRATION_URL;
const describePostgres =
  process.env.VERIFY_DATABASE && runtimeUrl && migrationUrl && runtimeUrl !== migrationUrl
    ? describe
    : describe.skip;

const LONG = { maxWait: 15_000, timeout: 20_000 };
const MAX = 9223372036854775807n;
const payer = "payer-one";
type Tx = Prisma.TransactionClient;
describePostgres("settleIn (PostgreSQL)", () => {
  let runtime: ReturnType<typeof createDb>;
  let owner: ReturnType<typeof createDb>;
  let system: PrismaClient;
  const addHome = async (wallet: boolean) => {
    const organizationId = randomUUID();
    const spaceId = randomUUID();
    const ownerId = randomUUID();
    const membershipId = randomUUID();
    const createdAt = new Date();
    await system.organization.create({
      data: { id: organizationId, name: "Settlements", slug: organizationId, createdAt },
    });
    if (wallet) await system.modelCreditAccount.create({ data: { organizationId } });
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

  beforeAll(async () => {
    runtime = createDb(runtimeUrl!);
    owner = createDb(migrationUrl!);
    system = asSystem(runtime.prisma);
    home = await addHome(true);
    bare = await addHome(false);
  });

  afterAll(async () => {
    if (!runtime) return;
    try {
      for (const at of [home, bare]) {
        if (!at) continue;
        await system.goal.deleteMany({ where: { spaceId: at.goal.spaceId } });
        await system.organization.delete({ where: { id: at.organizationId } });
        await system.user.delete({ where: { id: at.goal.ownerId } });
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

  const open = (goalId: string, startsAt: Date, endsAt: Date) =>
    system.$transaction(
      (tx) => openBudgetWindowIn(tx, goalId, { startsAt, endsAt, capMicros: 10n }, "USD"),
      LONG,
    );

  const funded = async (microseconds = "000") => {
    const goalId = await addGoal();
    const callId = randomUUID();
    const [{ now }] = await owner.prisma.$queryRaw<[{ now: Date }]>`SELECT now() AS now`;
    const day = 86_400_000;
    const start = new Date(now.getTime() - day);
    const next = new Date(now.getTime() + day);
    await open(goalId, start, next);
    const startsAt = start.toISOString().replace(/\.(\d{3})Z$/, `.$1${microseconds}Z`);
    await system.$transaction(async (tx) => {
      await tx.$executeRaw`
        UPDATE "goal_budget_windows" SET "heldMicros" = 7, "startsAt" = ${startsAt}::timestamptz
        WHERE "goalId" = ${goalId} AND "startsAt" = ${start.toISOString()}::timestamptz
      `;
      await tx.$executeRaw`
        INSERT INTO "goal_reservations"
          ("goalId", "startsAt", "callId", "payerRef", "priceVersion", "upperMicros", "state")
        VALUES (${goalId}, ${startsAt}::timestamptz, ${callId}, ${payer}, 'fixture-v1', 7, 'held')
      `;
    });
    return { goalId, callId, startsAt, next, nextEnd: new Date(next.getTime() + day) };
  };

  type Fixture = Awaited<ReturnType<typeof funded>>;
  const identity = ({ goalId, callId, startsAt }: Fixture) => ({
    goalId,
    callId,
    startsAt,
    payerRef: payer,
    upperMicros: 7n,
  });
  const unknown = (fixture: Fixture) => ({
    ...identity(fixture),
    code: "unknown",
    heldMicros: 7n,
    availableMicros: 3n,
  });
  const charged = (fixture: Fixture, actualMicros = 5n) => ({
    ...identity(fixture),
    code: "settled",
    actualMicros,
    heldMicros: 0n,
    spentMicros: actualMicros,
    availableMicros: actualMicros > 10n ? 0n : 10n - actualMicros,
  });
  const tenant = <T>(fn: () => Promise<T>) =>
    runAsTenant({ spaceId: home.goal.spaceId, userId: home.goal.ownerId }, fn);
  const settle = (callId: string, usage?: VerifiedUsage) =>
    tenant(() => runtime.prisma.$transaction((tx) => settleIn(tx, callId, usage), LONG));
  const receipt = { actualMicros: 5n };

  const balances = (goalId: string) => owner.prisma.$queryRaw`
    SELECT "heldMicros", "spentMicros" FROM "goal_budget_windows"
    WHERE "goalId" = ${goalId} ORDER BY "startsAt"`;
  const calls = (goalId: string) => owner.prisma.$queryRaw`
    SELECT "callId", "goalId", "payerRef", "upperMicros", "state", "actualMicros",
      to_char("startsAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "startsAt"
    FROM "goal_reservations" WHERE "goalId" = ${goalId} ORDER BY "callId"`;
  const snapshot = async (goalId: string) => ({
    balances: await balances(goalId),
    calls: await calls(goalId),
    versions: await owner.prisma.$queryRaw`
      SELECT "startsAt", xmin::text AS version FROM "goal_budget_windows"
      WHERE "goalId" = ${goalId} ORDER BY "startsAt"`,
    callVersions: await owner.prisma.$queryRaw`
      SELECT "callId", xmin::text AS version FROM "goal_reservations"
      WHERE "goalId" = ${goalId} ORDER BY "callId"`,
  });
  const balance = (heldMicros: bigint, spentMicros: bigint) => ({ heldMicros, spentMicros });
  const expectCall = (fixture: Fixture, state: string, actualMicros: bigint | null = null) =>
    expect(calls(fixture.goalId)).resolves.toEqual([{ ...identity(fixture), state, actualMicros }]);

  async function expectRefusal(
    attempt: Promise<unknown>,
    error: typeof ClientError,
    kind: string,
    code: string,
  ) {
    await expect(attempt).rejects.toBeInstanceOf(error);
    await expect(attempt).rejects.toMatchObject({ kind, code });
  }

  it("records a verified charge of five and clears the seven-unit hold", async () => {
    const fixture = await funded();
    await expect(settle(fixture.callId, receipt)).resolves.toEqual(charged(fixture));
    await expectCall(fixture, "settled", 5n);
    await expect(balances(fixture.goalId)).resolves.toEqual([balance(0n, 5n)]);
  });

  it("replays an identical receipt without writing and rejects a different amount", async () => {
    const fixture = await funded();
    await settle(fixture.callId, receipt);
    const before = await snapshot(fixture.goalId);
    await expect(settle(fixture.callId, receipt)).resolves.toEqual(charged(fixture));
    expect(await snapshot(fixture.goalId)).toEqual(before);
    await expectRefusal(
      settle(fixture.callId, { actualMicros: 6n }),
      SettlementConflictError,
      "CONFLICT",
      "idempotency_conflict",
    );
    expect(await snapshot(fixture.goalId)).toEqual(before);
  });

  it("charges only the winning amount when different first receipts race", async () => {
    const fixture = await funded();
    const amounts = [5n, 6n] as const;
    const results = await Promise.allSettled([
      settle(fixture.callId, { actualMicros: amounts[0] }),
      settle(fixture.callId, { actualMicros: amounts[1] }),
    ]);
    const winner = results[0].status === "fulfilled" ? 0 : 1;
    const amount = amounts[winner];
    expect(results[winner]).toEqual({ status: "fulfilled", value: charged(fixture, amount) });
    expect(results[1 - winner]).toMatchObject({
      status: "rejected",
      reason: { kind: "CONFLICT", code: "idempotency_conflict" },
    });
    await expectCall(fixture, "settled", amount);
    await expect(balances(fixture.goalId)).resolves.toEqual([balance(0n, amount)]);
  });

  it("keeps an unknown hold across adjacent windows and charges its original window", async () => {
    const fixture = await funded();
    const { goalId, callId, next, nextEnd } = fixture;
    await settle(callId);
    await open(goalId, next, nextEnd);
    await expectCall(fixture, "unknown");
    await expect(balances(goalId)).resolves.toEqual([balance(7n, 0n), balance(0n, 0n)]);
    await expect(settle(callId, receipt)).resolves.toEqual(charged(fixture));
    await expectCall(fixture, "settled", 5n);
    await expect(balances(goalId)).resolves.toEqual([balance(0n, 5n), balance(0n, 0n)]);
  });

  it("charges the original window once when two receipts arrive after the next window opens", async () => {
    const fixture = await funded();
    const { goalId, callId, next, nextEnd } = fixture;
    await open(goalId, next, nextEnd);
    await expect(settle(callId, receipt)).resolves.toEqual(charged(fixture));
    const first = await snapshot(goalId);
    await expect(settle(callId, receipt)).resolves.toEqual(charged(fixture));
    expect(await snapshot(goalId)).toEqual(first);
    await expectCall(fixture, "settled", 5n);
    await expect(balances(goalId)).resolves.toEqual([balance(0n, 5n), balance(0n, 0n)]);
  });

  it("leaves the unknown call and its hold untouched on repeated missing proofs", async () => {
    const fixture = await funded();
    const { goalId, callId } = fixture;
    await settle(callId);
    await expectCall(fixture, "unknown");
    await expect(balances(goalId)).resolves.toEqual([balance(7n, 0n)]);
    const before = await snapshot(goalId);
    for (let delivery = 0; delivery < 2; delivery += 1) {
      await expect(settle(callId)).resolves.toEqual(unknown(fixture));
      expect(await snapshot(goalId)).toEqual(before);
    }
  });

  it("settles an unknown call above its upper bound and clamps availability to zero", async () => {
    const fixture = await funded();
    await settle(fixture.callId);
    await expect(settle(fixture.callId, { actualMicros: 12n })).resolves.toEqual(
      charged(fixture, 12n),
    );
    await expectCall(fixture, "settled", 12n);
    await expect(balances(fixture.goalId)).resolves.toEqual([balance(0n, 12n)]);
  });

  it("rejects a released call with or without proof and preserves the ledger", async () => {
    const fixture = await funded();
    const { goalId, callId } = fixture;
    await owner.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`UPDATE "goal_budget_windows" SET "heldMicros" = 0 WHERE "goalId" = ${goalId}`;
      await tx.$executeRaw`UPDATE "goal_reservations" SET "state" = 'released' WHERE "callId" = ${callId}`;
    }, LONG);
    const before = await snapshot(goalId);
    for (const usage of [undefined, receipt]) {
      await expectRefusal(
        settle(callId, usage),
        SettlementConflictError,
        "CONFLICT",
        "idempotency_conflict",
      );
      expect(await snapshot(goalId)).toEqual(before);
    }
  });

  it("reports an unknown call ID as not found and leaves the existing hold untouched", async () => {
    const { goalId } = await funded();
    const before = await snapshot(goalId);
    await expectRefusal(settle(randomUUID(), receipt), ClientError, "NOT_FOUND", "not_found");
    expect(await snapshot(goalId)).toEqual(before);
  });

  it("rejects malformed call IDs and proofs without changing either ledger row", async () => {
    const { goalId, callId } = await funded();
    const before = await snapshot(goalId);
    for (const bad of ["", "a b", "\u007f", "x".repeat(257), 1 as unknown as string]) {
      await expectRefusal(
        settle(bad, receipt),
        InvalidSettlementError,
        "BAD_REQUEST",
        "invalid_settlement",
      );
    }
    for (const bad of [
      { actualMicros: -1n },
      { actualMicros: MAX + 1n },
      { actualMicros: 5 },
      { actualMicros: 5n, extra: true },
      Object.create({ actualMicros: 5n }) as unknown,
      null,
    ]) {
      await expectRefusal(
        settle(callId, bad as VerifiedUsage),
        InvalidSettlementError,
        "BAD_REQUEST",
        "invalid_settlement",
      );
    }
    expect(await snapshot(goalId)).toEqual(before);
  });

  it("rejects int64 spend overflow and keeps the hold and existing spend", async () => {
    const { goalId, callId } = await funded();
    await owner.prisma.$executeRaw`
      UPDATE "goal_budget_windows" SET "spentMicros" = ${MAX} WHERE "goalId" = ${goalId}`;
    const before = await snapshot(goalId);
    await expectRefusal(
      settle(callId, receipt),
      InvalidSettlementError,
      "BAD_REQUEST",
      "invalid_settlement",
    );
    expect(await snapshot(goalId)).toEqual(before);
  });

  it("rolls back both settlement writes and preserves the unknown reservation", async () => {
    const fixture = await funded();
    const { goalId, callId } = fixture;
    await settle(callId);
    const before = await snapshot(goalId);
    const rollback = new Error("rollback settlement");
    await expect(
      tenant(() =>
        runtime.prisma.$transaction(async (tx) => {
          expect(await settleIn(tx, callId, receipt)).toEqual(charged(fixture));
          expect(await snapshot(goalId)).toEqual(before);
          throw rollback;
        }, LONG),
      ),
    ).rejects.toBe(rollback);
    expect(await snapshot(goalId)).toEqual(before);
    await expectCall(fixture, "unknown");
  });

  it("finds the original microsecond window in a non-UTC session", async () => {
    const fixture = await funded("123");
    const readKeys = async (tx: Tx) => {
      await tx.$executeRaw`SET LOCAL TIME ZONE 'America/Los_Angeles'`;
      return tx.$queryRaw`
        SELECT
          to_char(r."startsAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS reservation,
          to_char(w."startsAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS window
        FROM "goal_reservations" r
        JOIN "goal_budget_windows" w USING ("goalId", "startsAt")
        WHERE r."callId" = ${fixture.callId}
      `;
    };
    await expect(owner.prisma.$transaction(readKeys)).resolves.toEqual([
      { reservation: fixture.startsAt, window: fixture.startsAt },
    ]);
    await expect(
      tenant(() =>
        runtime.prisma.$transaction(async (tx) => {
          await tx.$executeRaw`SET LOCAL TIME ZONE 'America/Los_Angeles'`;
          return settleIn(tx, fixture.callId, receipt);
        }, LONG),
      ),
    ).resolves.toEqual(charged(fixture));
    await expect(balances(fixture.goalId)).resolves.toEqual([balance(0n, 5n)]);
  });

  it("refuses when the call has moved to another window while its settlement waited", async () => {
    const fixture = await funded();
    const { goalId, callId, startsAt, next, nextEnd } = fixture;
    await open(goalId, next, nextEnd);
    const earlier = new Date(new Date(startsAt).getTime() - 86_400_000).toISOString();
    const wallet = await owner.pool.connect();
    let attempt: Promise<unknown> | undefined;
    try {
      await wallet.query("BEGIN");
      const held = await wallet.query(
        `SELECT "organizationId" FROM "model_credit_accounts" WHERE "organizationId" = $1 FOR UPDATE`,
        [home.organizationId],
      );
      expect(held.rowCount).toBe(1);
      const [{ pid }] = (await wallet.query("SELECT pg_backend_pid() AS pid")).rows;
      attempt = settle(callId, receipt);
      attempt.catch(() => undefined);
      await vi.waitFor(
        async () => {
          const waiting = await owner.prisma.$queryRaw<Array<{ pid: number }>>`
            SELECT pid FROM pg_stat_activity
            WHERE wait_event_type = 'Lock' AND ${pid}::int = ANY(pg_blocking_pids(pid))`;
          expect(waiting.length).toBe(1);
        },
        { timeout: 10_000, interval: 50 },
      );
      const moved = await system.$transaction(async (tx) => {
        await tx.$executeRaw`SET LOCAL lock_timeout = '2s'`;
        return tx.$executeRaw`
          UPDATE "goal_budget_windows" SET "startsAt" = ${earlier}::timestamptz
          WHERE "goalId" = ${goalId} AND "startsAt" = ${startsAt}::timestamptz`;
      }, LONG);
      expect(moved).toBe(1);
      await wallet.query("COMMIT");
      await expectRefusal(attempt, StaleSettlementGoalError, "CONFLICT", "stale");
    } finally {
      await wallet.query("ROLLBACK").catch(() => undefined);
      wallet.release(true);
      await Promise.allSettled([attempt]);
    }
    expect(await calls(goalId)).toMatchObject([{ callId, state: "held", actualMicros: null }]);
    await expect(balances(goalId)).resolves.toEqual([balance(7n, 0n), balance(0n, 0n)]);
  });

  const binding = (fixture: Fixture): ReservationBinding => ({
    ...identity(fixture),
    priceVersion: "fixture-v1",
  });
  const consume = (value: ReturnType<typeof binding>) =>
    tenant(() => runtime.prisma.$transaction((tx) => consumeReservationIn(tx, value), LONG));

  it("allows just one of two competing dispatches and keeps the hold", async () => {
    const fixture = await funded();
    const value = binding(fixture);
    const before = await snapshot(fixture.goalId);
    await expect(consume({ ...value, priceVersion: "other" })).resolves.toBe(false);
    expect(await snapshot(fixture.goalId)).toEqual(before);
    expect((await Promise.all([consume(value), consume(value)])).sort()).toEqual([false, true]);
    await expectCall(fixture, "unknown");
    await expect(balances(fixture.goalId)).resolves.toEqual([balance(7n, 0n)]);
  });

  it("refuses a dispatch whose payer, goal or bound differs from the reservation without writing", async () => {
    const fixture = await funded();
    const value = binding(fixture);
    const before = await snapshot(fixture.goalId);
    for (const wrong of [
      { ...value, payerRef: "wrong-payer" },
      { ...value, goalId: randomUUID() },
      { ...value, upperMicros: 8n },
    ]) {
      await expect(consume(wrong)).resolves.toBe(false);
      expect(await snapshot(fixture.goalId)).toEqual(before);
    }
    await expect(consume(value)).resolves.toBe(true);
    await expectCall(fixture, "unknown");
  });

  it("rolls back a dispatch and leaves the hold for a later dispatch", async () => {
    const fixture = await funded();
    const value = binding(fixture);
    const before = await snapshot(fixture.goalId);
    const rollback = new Error("rollback dispatch");
    await expect(
      tenant(() =>
        runtime.prisma.$transaction(async (tx) => {
          expect(await consumeReservationIn(tx, value)).toBe(true);
          expect(await snapshot(fixture.goalId)).toEqual(before);
          throw rollback;
        }, LONG),
      ),
    ).rejects.toBe(rollback);
    expect(await snapshot(fixture.goalId)).toEqual(before);
    await expectCall(fixture, "held");
    await expect(consume(value)).resolves.toBe(true);
    await expect(consume(value)).resolves.toBe(false);
    await expectCall(fixture, "unknown");
  });

  it.each(["paused", "deleting"] as const)(
    "keeps a late receipt on the original window across a real cutoff while %s",
    async (status) => {
      const fixture = await funded("123");
      const { goalId, callId } = fixture;
      await expect(consume(binding(fixture))).resolves.toBe(true);
      await expect(settle(callId)).resolves.toEqual(unknown(fixture));
      const [today] = await owner.prisma.$queryRaw<Array<{ cutoff: Date }>>`
        SELECT date_trunc('day', now()) AS cutoff`;
      const cutoff = today!.cutoff;
      await system.$executeRaw`
        UPDATE "goal_budget_windows" SET "endsAt" = ${cutoff.toISOString()}::timestamptz
        WHERE "goalId" = ${goalId}`;
      await open(goalId, cutoff, fixture.nextEnd);
      const where = { id: home.goal.spaceId };
      await system.space.update({
        where,
        data:
          status === "paused"
            ? { pausedAt: new Date() }
            : { deletingAt: new Date(), deletionClaimId: randomUUID() },
      });
      try {
        await expect(settle(callId)).resolves.toEqual(unknown(fixture));
        await expect(balances(goalId)).resolves.toEqual([balance(7n, 0n), balance(0n, 0n)]);
        await expect(settle(callId, receipt)).resolves.toEqual(charged(fixture));
        const first = await snapshot(goalId);
        await expect(settle(callId, receipt)).resolves.toEqual(charged(fixture));
        expect(await snapshot(goalId)).toEqual(first);
        await expect(balances(goalId)).resolves.toEqual([balance(0n, 5n), balance(0n, 0n)]);
      } finally {
        await system.space.update({
          where,
          data: { pausedAt: null, deletingAt: null, deletionClaimId: null },
        });
      }
    },
  );

  it.each(["paused", "deleting"] as const)(
    "refuses dispatch in a %s Space but settles receipts",
    async (status) => {
      const fixture = await funded();
      const before = await snapshot(fixture.goalId);
      const where = { id: home.goal.spaceId };
      await system.space.update({
        where,
        data:
          status === "paused"
            ? { pausedAt: new Date() }
            : { deletingAt: new Date(), deletionClaimId: randomUUID() },
      });
      try {
        await expect(consume(binding(fixture))).rejects.toBeInstanceOf(
          status === "paused" ? SpacePausedError : SpaceDeletionInProgressError,
        );
        expect(await snapshot(fixture.goalId)).toEqual(before);
        await expect(settle(fixture.callId, receipt)).resolves.toEqual(charged(fixture));
        await expectCall(fixture, "settled", 5n);
      } finally {
        await system.space.update({
          where,
          data: { pausedAt: null, deletingAt: null, deletionClaimId: null },
        });
      }
    },
  );

  it("returns the same not-found error before inspecting invisible bindings", async () => {
    const fixture = await funded();
    const before = await snapshot(fixture.goalId);
    const wrongSpace = randomUUID();
    await system.space.create({
      data: { id: wrongSpace, name: "Other", organizationId: home.organizationId },
    });
    const check = async () => {
      await expect(
        runtime.prisma.$transaction((tx) => settleIn(tx, fixture.callId, receipt), LONG),
      ).rejects.toMatchObject({ kind: "NOT_FOUND", code: "not_found" });
      await expect(
        runtime.prisma.$transaction(
          (tx) => consumeReservationIn(tx, { ...binding(fixture), priceVersion: "wrong" }),
          LONG,
        ),
      ).rejects.toMatchObject({ kind: "NOT_FOUND", code: "not_found" });
    };
    await check();
    await runAsTenant({ spaceId: bare.goal.spaceId, userId: bare.goal.ownerId }, check);
    await runAsTenant({ spaceId: wrongSpace, userId: home.goal.ownerId }, check);
    await runAsTenant({ spaceId: home.goal.spaceId, userId: bare.goal.ownerId }, check);
    expect(await snapshot(fixture.goalId)).toEqual(before);
  });
});
