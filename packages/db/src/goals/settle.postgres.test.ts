import { randomUUID } from "node:crypto";
import { ClientError } from "@rakazo/core";
import { deferred } from "@rakazo/core/test-async";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Prisma, PrismaClient } from "../database/client.js";
import { createDb } from "../database/client.js";
import { asSystem } from "../database/row-security.js";
import { withTransactionRetry } from "../database/transaction-retry.js";
import { lockSpaceDeletion, SpaceDeletionInProgressError } from "../spaces/spaces.js";
import { openBudgetWindowIn } from "./budget-window.js";
import { reserveIn } from "./reserve.js";
import type { VerifiedUsage } from "./settle.js";
import {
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
    runtime.prisma.$transaction(
      (tx) => openBudgetWindowIn(tx, goalId, { startsAt, endsAt, capMicros: 10n }, "USD"),
      LONG,
    );

  const reserve = (goalId: string, callId: string, upperMicros: bigint) =>
    runtime.prisma.$transaction((tx) => reserveIn(tx, goalId, callId, payer, upperMicros), LONG);

  const funded = async () => {
    const goalId = await addGoal();
    const callId = randomUUID();
    const [{ now }] = await owner.prisma.$queryRaw<[{ now: Date }]>`SELECT now() AS now`;
    const day = 86_400_000;
    const start = new Date(now.getTime() - day);
    const next = new Date(now.getTime() + day);
    await open(goalId, start, next);
    const hold = await reserve(goalId, callId, 7n);
    if (hold.code !== "held") throw new Error("fixture reservation was blocked");
    const startsAt = start.toISOString().replace(/\.(\d{3})Z$/, ".$1000Z");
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
  const settle = (callId: string, usage?: VerifiedUsage) =>
    runtime.prisma.$transaction((tx) => settleIn(tx, callId, usage), LONG);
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

  it("keeps seven held after a timeout and admits only the remaining three", async () => {
    const fixture = await funded();
    const { goalId, callId } = fixture;
    await expect(settle(callId)).resolves.toEqual(unknown(fixture));
    await expectCall(fixture, "unknown");
    await expect(balances(goalId)).resolves.toEqual([balance(7n, 0n)]);
    await expect(reserve(goalId, randomUUID(), 4n)).resolves.toEqual({
      code: "blocked",
      reason: "insufficient_budget",
      availableMicros: 3n,
    });
    await expectCall(fixture, "unknown");
    const nextCall = randomUUID();
    await expect(reserve(goalId, nextCall, 3n)).resolves.toMatchObject({
      code: "held",
      heldMicros: 10n,
      availableMicros: 0n,
    });
    await expect(balances(goalId)).resolves.toEqual([balance(10n, 0n)]);
    await expect(calls(goalId)).resolves.toContainEqual({
      ...identity(fixture),
      callId: nextCall,
      upperMicros: 3n,
      state: "held",
      actualMicros: null,
    });
  });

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

  it("returns current balances for a settled call reported without proof again", async () => {
    const fixture = await funded();
    const { goalId, callId } = fixture;
    await settle(callId, receipt);
    await reserve(goalId, randomUUID(), 3n);
    const before = await snapshot(goalId);
    await expect(settle(callId)).resolves.toEqual({
      ...charged(fixture),
      heldMicros: 3n,
      availableMicros: 2n,
    });
    expect(await snapshot(goalId)).toEqual(before);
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

  async function whileHeld<T, U>(
    hold: (tx: Tx) => Promise<T>,
    wait: (tx: Tx) => Promise<U>,
    options: { isolationLevel?: Isolation; retry?: boolean; inspect?: () => Promise<void> } = {},
  ) {
    const ready = deferred<number>();
    const waiting = deferred<number>();
    const release = deferred();
    const holder = runtime.prisma.$transaction(async (tx) => {
      const pid = await pidOf(tx);
      const result = await hold(tx);
      ready.resolve(pid);
      await release.promise;
      return result;
    }, LONG);

    const failures: unknown[] = [];
    const attempt = () =>
      runtime.prisma
        .$transaction(
          async (tx) => {
            waiting.resolve(await pidOf(tx));
            return wait(tx);
          },
          { ...LONG, isolationLevel: options.isolationLevel ?? "ReadCommitted" },
        )
        .catch((error: unknown) => {
          failures.push(error);
          throw error;
        });
    let waiter: Promise<PromiseSettledResult<U>> | undefined;
    try {
      const holderPid = await Promise.race([
        ready.promise,
        holder.then(() => {
          throw new Error("holder exited before acquiring its lock");
        }),
      ]);
      const operation = options.retry ? withTransactionRetry(attempt) : attempt();
      waiter = operation.then(
        (value) => ({ status: "fulfilled", value }),
        (reason: unknown) => ({ status: "rejected", reason }),
      );
      const exited = waiter.then((result) => {
        throw new Error("waiter exited before PostgreSQL showed a lock wait", {
          cause: result.status === "rejected" ? result.reason : undefined,
        });
      });
      const waiterPid = await Promise.race([waiting.promise, exited]);
      expect(waiterPid).not.toBe(holderPid);
      await Promise.race([
        vi.waitFor(
          async () => {
            const [row] = await owner.prisma.$queryRaw<Array<{ blocked: boolean }>>`
              SELECT ${holderPid}::int = ANY(pg_blocking_pids(pid)) AS blocked
              FROM pg_stat_activity WHERE pid = ${waiterPid}::int AND wait_event_type = 'Lock'`;
            expect(row?.blocked).toBe(true);
          },
          { timeout: 8_000, interval: 50 },
        ),
        exited,
      ]);
      await options.inspect?.();
    } finally {
      release.resolve();
      await Promise.allSettled([holder, waiter]);
    }
    return { holder: await holder, waiter: await waiter, failures };
  }

  it("makes a different receipt wait for the first settlement and fail with a conflict", async () => {
    const fixture = await funded();
    const { goalId, callId } = fixture;
    const result = await whileHeld(
      (tx) => settleIn(tx, callId, receipt),
      (tx) => settleIn(tx, callId, { actualMicros: 6n }),
      {
        inspect: async () => {
          await expectCall(fixture, "held");
          await expect(balances(goalId)).resolves.toEqual([balance(7n, 0n)]);
        },
      },
    );
    expect(result.holder).toEqual(charged(fixture));
    expect(result.waiter).toMatchObject({
      status: "rejected",
      reason: { kind: "CONFLICT", code: "idempotency_conflict" },
    });
    expect(result.failures[0]).toBeInstanceOf(SettlementConflictError);
    await expectCall(fixture, "settled", 5n);
    await expect(balances(goalId)).resolves.toEqual([balance(0n, 5n)]);
  });

  it("makes a same-window reservation wait for settlement and admit five from the committed balance", async () => {
    const fixture = await funded();
    const { goalId, callId } = fixture;
    const nextCall = randomUUID();
    const result = await whileHeld(
      (tx) => settleIn(tx, callId, receipt),
      (tx) => reserveIn(tx, goalId, nextCall, payer, 5n),
    );
    expect(result.holder).toEqual(charged(fixture));
    expect(result.waiter).toMatchObject({
      status: "fulfilled",
      value: { code: "held", heldMicros: 5n, availableMicros: 0n },
    });
    await expect(balances(goalId)).resolves.toEqual([balance(5n, 5n)]);
    const stored = await calls(goalId);
    expect(stored).toHaveLength(2);
    expect(stored).toEqual(
      expect.arrayContaining([
        { ...identity(fixture), state: "settled", actualMicros: 5n },
        {
          ...identity(fixture),
          callId: nextCall,
          upperMicros: 5n,
          state: "held",
          actualMicros: null,
        },
      ]),
    );
  });

  it("rolls back both settlement writes and preserves the unknown reservation", async () => {
    const fixture = await funded();
    const { goalId, callId } = fixture;
    await settle(callId);
    const before = await snapshot(goalId);
    const rollback = new Error("rollback settlement");
    await expect(
      runtime.prisma.$transaction(async (tx) => {
        expect(await settleIn(tx, callId, receipt)).toEqual(charged(fixture));
        expect(await snapshot(goalId)).toEqual(before);
        throw rollback;
      }, LONG),
    ).rejects.toBe(rollback);
    expect(await snapshot(goalId)).toEqual(before);
    await expectCall(fixture, "unknown");
  });

  it("makes settlement wait for the Space exclusion lock while the wallet stays free", async () => {
    const fixture = await funded();
    const result = await whileHeld(
      (tx) => lockSpaceDeletion(tx, home.goal.spaceId),
      (tx) => settleIn(tx, fixture.callId, receipt),
      {
        inspect: async () => {
          await expect(owner.prisma.$queryRaw`
            SELECT "organizationId" FROM "model_credit_accounts"
            WHERE "organizationId" = ${home.organizationId} FOR UPDATE NOWAIT
          `).resolves.toEqual([{ organizationId: home.organizationId }]);
        },
      },
    );
    expect(result.waiter).toEqual({ status: "fulfilled", value: charged(fixture) });
    await expectCall(fixture, "settled", 5n);
    await expect(balances(fixture.goalId)).resolves.toEqual([balance(0n, 5n)]);
  });

  it("rejects settlement in a deleting Space without changing the hold", async () => {
    const fixture = await funded();
    const where = { id: home.goal.spaceId };
    const before = await snapshot(fixture.goalId);
    await system.space.update({
      where,
      data: { deletingAt: new Date(), deletionClaimId: randomUUID() },
    });
    try {
      await expectRefusal(
        settle(fixture.callId, receipt),
        SpaceDeletionInProgressError,
        "CONFLICT",
        "CONFLICT",
      );
      expect(await snapshot(fixture.goalId)).toEqual(before);
    } finally {
      await system.space.update({ where, data: { deletingAt: null, deletionClaimId: null } });
    }
  });

  it("settles an existing hold in a paused Space", async () => {
    const fixture = await funded();
    const where = { id: home.goal.spaceId };
    await system.space.update({ where, data: { pausedAt: new Date() } });
    try {
      await expect(settle(fixture.callId, receipt)).resolves.toEqual(charged(fixture));
      await expectCall(fixture, "settled", 5n);
      await expect(balances(fixture.goalId)).resolves.toEqual([balance(0n, 5n)]);
    } finally {
      await system.space.update({ where, data: { pausedAt: null } });
    }
  });

  it("rejects the Space lock waiter without writing if the goal moves to another organization", async () => {
    const { goalId, callId } = await funded();
    const before = await snapshot(goalId);
    const destination = bare.goal;
    const result = await whileHeld(
      (tx) => lockSpaceDeletion(tx, home.goal.spaceId),
      (tx) => settleIn(tx, callId, receipt),
      {
        inspect: async () => {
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
      },
    );
    expect(result.waiter).toMatchObject({
      status: "rejected",
      reason: { kind: "CONFLICT", code: "stale" },
    });
    expect(result.failures[0]).toBeInstanceOf(StaleSettlementGoalError);
    expect(await snapshot(goalId)).toEqual(before);
  });

  it.each(["RepeatableRead", "Serializable"] as const)(
    "surfaces raw 40001 to the %s settlement waiter and retries it without charging twice",
    async (isolationLevel) => {
      const fixture = await funded();
      const { goalId, callId } = fixture;
      const result = await whileHeld(
        (tx) => settleIn(tx, callId, receipt),
        (tx) => settleIn(tx, callId, receipt),
        { isolationLevel, retry: true },
      );
      expect(result.holder).toEqual(charged(fixture));
      expect(result.failures.map(sqlState)).toEqual(["40001"]);
      expect(result.waiter).toEqual({ status: "fulfilled", value: charged(fixture) });
      await expectCall(fixture, "settled", 5n);
      await expect(balances(goalId)).resolves.toEqual([balance(0n, 5n)]);
    },
  );
});
