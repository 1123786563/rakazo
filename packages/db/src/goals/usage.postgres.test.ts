import { randomUUID } from "node:crypto";
import { deferred } from "@rakazo/core/test-async";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { MeasuredUsageAttribution } from "../billing/usage.js";
import {
  InvalidUsageError,
  MEASURED_COST_SOURCE,
  recordUsage,
  recordUsageIn,
  UsageAttributionMismatchError,
  UsageConflictError,
} from "../billing/usage.js";
import type { Prisma } from "../database/client.js";
import { createDb } from "../database/client.js";
import { asSystem } from "../database/row-security.js";
import { openBudgetWindowIn } from "./budget-window.js";
import { reserveIn } from "./reserve.js";
import { settleIn, settleUsageIn } from "./settle.js";

const runtimeUrl = process.env.DATABASE_URL;
const migrationUrl = process.env.DATABASE_MIGRATION_URL;
const describePostgres =
  process.env.VERIFY_DATABASE && runtimeUrl && migrationUrl && runtimeUrl !== migrationUrl
    ? describe
    : describe.skip;

type Tx = Prisma.TransactionClient;
const LONG = { maxWait: 15_000, timeout: 20_000 };
const payer = "payer-one";

async function pidOf(tx: Tx) {
  const [{ pid }] = await tx.$queryRaw<[{ pid: number }]>`SELECT pg_backend_pid() AS pid`;
  return pid;
}

describePostgres("measured goal usage (PostgreSQL)", () => {
  let runtime: ReturnType<typeof createDb>;
  let owner: ReturnType<typeof createDb>;
  const organizationId = randomUUID();
  const spaceId = randomUUID();
  const userId = randomUUID();
  const membershipId = randomUUID();
  const attribution: MeasuredUsageAttribution = {
    spaceId,
    userId,
    provider: "fixture",
    model: "test",
    fundingSource: "customer",
  };
  let goalHome: { botId: string; threadId: string };

  beforeAll(async () => {
    runtime = createDb(runtimeUrl!);
    owner = createDb(migrationUrl!);
    const system = asSystem(runtime.prisma);
    const createdAt = new Date();
    await system.organization.create({
      data: { id: organizationId, name: "Usage", slug: organizationId, createdAt },
    });
    await system.modelCreditAccount.create({ data: { organizationId } });
    await system.space.create({ data: { id: spaceId, organizationId, name: "Planner" } });
    await system.user.create({
      data: { id: userId, name: "Ada", email: `${userId}@example.test`, emailVerified: false },
    });
    await system.member.create({
      data: { id: randomUUID(), organizationId, userId, role: "owner", createdAt },
    });
    await system.spaceMember.create({
      data: { id: membershipId, organizationId, spaceId, userId, role: "owner", createdAt },
    });
    const bot = await system.bot.create({
      data: { spaceId, userId, name: "Planner", color: "blue" },
    });
    const thread = await system.thread.create({
      data: { spaceId, userId, memberBotId: bot.id, memberUserId: userId },
    });
    goalHome = { botId: bot.id, threadId: thread.id };
  });

  afterAll(async () => {
    if (!runtime) return;
    try {
      const system = asSystem(runtime.prisma);
      await system.usageRecord.deleteMany({ where: { spaceId } });
      await system.goal.deleteMany({ where: { spaceId } });
      await system.organization.deleteMany({ where: { id: organizationId } });
      await system.user.deleteMany({ where: { id: userId } });
    } finally {
      for (const db of [runtime, owner]) {
        await db.prisma.$disconnect();
        await db.pool.end();
      }
    }
  });

  const reserve = (goalId: string, callId: string, upperMicros: bigint) =>
    runtime.prisma.$transaction((tx) => reserveIn(tx, goalId, callId, payer, upperMicros), LONG);

  async function funded() {
    const goalId = randomUUID();
    const callId = randomUUID();
    await asSystem(runtime.prisma).goal.create({
      data: {
        ...goalHome,
        id: goalId,
        spaceId,
        ownerId: userId,
        membershipId,
        creationKey: goalId,
        creationHash: `hash-${goalId}`,
        instructionRef: `instruction-${goalId}`,
        policyRef: `policy-${goalId}`,
      },
    });
    const [{ now }] = await owner.prisma.$queryRaw<[{ now: Date }]>`SELECT now() AS now`;
    const day = 86_400_000;
    const startsAt = new Date(now.getTime() - day);
    const endsAt = new Date(now.getTime() + day);
    await runtime.prisma.$transaction(
      (tx) => openBudgetWindowIn(tx, goalId, { startsAt, endsAt, capMicros: 10n }, "USD"),
      LONG,
    );
    await expect(reserve(goalId, callId, 7n)).resolves.toMatchObject({ code: "held" });
    return { goalId, callId };
  }

  type Fixture = Awaited<ReturnType<typeof funded>>;
  type UsageRow = MeasuredUsageAttribution & {
    id: string;
    costUsd: number | null;
    costSource: string | null;
    operationKind: string;
    inputTokens: number | null;
    outputTokens: number | null;
    auditRevision: number;
    version: string;
  };

  const usage = (callId: string) => owner.prisma.$queryRaw<UsageRow[]>`
    SELECT "id", "spaceId", "userId", "provider", "model", "fundingSource", "costUsd",
      "costSource", "operationKind", "inputTokens", "outputTokens", "auditRevision",
      xmin::text AS version
    FROM "usage_records" WHERE "callId" = ${callId}`;

  const snapshot = async ({ goalId, callId }: Fixture) => ({
    usage: await usage(callId),
    windows: await owner.prisma.$queryRaw`
      SELECT "capMicros", "heldMicros", "spentMicros", xmin::text AS version
      FROM "goal_budget_windows" WHERE "goalId" = ${goalId}`,
    reservations: await owner.prisma.$queryRaw`
      SELECT "callId", "upperMicros", "state", "actualMicros", xmin::text AS version
      FROM "goal_reservations" WHERE "goalId" = ${goalId} ORDER BY "callId"`,
  });

  async function seedEmpty(callId: string) {
    await recordUsage(
      asSystem(runtime.prisma),
      {
        type: "usage",
        callId,
        provider: attribution.provider,
        model: attribution.model,
        inputTokens: 10,
        outputTokens: 2,
      },
      attribution,
    );
    const rows = await usage(callId);
    expect(rows).toEqual([
      expect.objectContaining({ ...attribution, costUsd: null, costSource: null }),
    ]);
    return rows[0]!;
  }

  const settle = (callId: string, actualMicros: bigint, measuredAttribution = attribution) =>
    runtime.prisma.$transaction(
      (tx) => settleUsageIn(tx, callId, measuredAttribution, actualMicros),
      LONG,
    );

  const charged = (actualMicros: bigint) => ({
    code: "settled",
    heldMicros: 0n,
    spentMicros: actualMicros,
    actualMicros,
    availableMicros: actualMicros > 10n ? 0n : 10n - actualMicros,
  });

  async function expectCharged(fixture: Fixture, actualMicros: bigint, original?: UsageRow) {
    const stored = await snapshot(fixture);
    expect(stored.usage).toEqual([
      expect.objectContaining({
        ...attribution,
        costUsd: Number(actualMicros) / 1e6,
        costSource: "goal-measured",
        operationKind: "answer",
        // Filling an empty cost is an UPDATE: the existing audit trigger raises the revision by
        // one. A row this call inserted is new and still at zero.
        auditRevision: original ? original.auditRevision + 1 : 0,
        ...(original && {
          id: original.id,
          inputTokens: original.inputTokens,
          outputTokens: original.outputTokens,
        }),
      }),
    ]);
    expect(stored.windows).toEqual([
      expect.objectContaining({ capMicros: 10n, heldMicros: 0n, spentMicros: actualMicros }),
    ]);
    expect(stored.reservations).toEqual([
      expect.objectContaining({
        callId: fixture.callId,
        upperMicros: 7n,
        state: "settled",
        actualMicros,
      }),
    ]);
  }

  async function whileHeld<T>(attempt: (tx: Tx) => Promise<T>, inspect: () => Promise<void>) {
    const ready = deferred<number>();
    const waiting = deferred<number>();
    const release = deferred();
    const holder = runtime.prisma.$transaction(async (tx) => {
      const pid = await pidOf(tx);
      const value = await attempt(tx);
      ready.resolve(pid);
      await release.promise;
      return value;
    }, LONG);
    let waiter: Promise<T> | undefined;
    try {
      const holderPid = await Promise.race([
        ready.promise,
        holder.then(() => {
          throw new Error("holder exited before acquiring its lock");
        }),
      ]);
      waiter = runtime.prisma.$transaction(
        async (tx) => {
          waiting.resolve(await pidOf(tx));
          return attempt(tx);
        },
        { ...LONG, isolationLevel: "ReadCommitted" },
      );
      const exited = waiter.then(() => {
        throw new Error("waiter exited before PostgreSQL showed a lock wait");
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
      await inspect();
    } finally {
      release.resolve();
      await Promise.allSettled([holder, waiter]);
    }
    return { holder: await holder, waiter: await waiter };
  }

  it("inserts measured usage for a new call and settles its hold once", async () => {
    const fixture = await funded();
    await expect(usage(fixture.callId)).resolves.toEqual([]);
    expect(MEASURED_COST_SOURCE).toBe("goal-measured");
    await expect(settle(fixture.callId, 5n)).resolves.toMatchObject(charged(5n));
    await expectCharged(fixture, 5n);

    const newCall = randomUUID();
    await expect(
      runtime.prisma.$transaction((tx) => recordUsageIn(tx, newCall, attribution, 5n), LONG),
    ).resolves.toBe("inserted");
    await expect(usage(newCall)).resolves.toEqual([
      expect.objectContaining({ ...attribution, costUsd: 0.000005 }),
    ]);
  });

  it("fills empty usage once and settles once when identical deliveries contend", async () => {
    const fixture = await funded();
    const { callId } = fixture;
    const empty = await seedEmpty(callId);
    const before = await snapshot(fixture);
    // Capture the recording outcome before settling in the same transaction.
    const result = await whileHeld(
      async (tx) => {
        const recorded = await recordUsageIn(tx, callId, attribution, 11n);
        const settled = await settleIn(tx, callId, { actualMicros: 11n });
        const [{ version }] = await tx.$queryRaw<[{ version: string }]>`
        SELECT (pg_current_xact_id()::text::bigint % 4294967296)::text AS version`;
        return { recorded, settled, version };
      },
      async () => {
        expect(await snapshot(fixture)).toEqual(before);
      },
    );
    expect(result.holder).toMatchObject({ recorded: "filled", settled: charged(11n) });
    expect(result.waiter).toMatchObject({ recorded: "duplicate", settled: charged(11n) });
    await expectCharged(fixture, 11n, empty);
    const committed = await snapshot(fixture);
    for (const rows of [committed.usage, committed.reservations, committed.windows]) {
      expect(rows).toEqual([expect.objectContaining({ version: result.holder.version })]);
    }
  });

  it("records one usage row when two first deliveries of the same call contend", async () => {
    await funded();
    const newCall = randomUUID();
    const { holder, waiter } = await whileHeld(
      (tx) => recordUsageIn(tx, newCall, attribution, 11n),
      async () => {
        await expect(usage(newCall)).resolves.toEqual([]);
      },
    );
    expect(holder).toBe("inserted");
    expect(waiter).toBe("duplicate");
    await expect(usage(newCall)).resolves.toEqual([
      expect.objectContaining({
        ...attribution,
        costUsd: 0.000011,
        costSource: MEASURED_COST_SOURCE,
        auditRevision: 0,
      }),
    ]);
    const [counted] = await owner.prisma.$queryRaw<Array<{ count: bigint }>>`
      SELECT COUNT(*) AS count FROM "usage_records" WHERE "callId" = ${newCall}`;
    expect(counted?.count).toBe(1n);
  });

  it("rejects each mismatched attribution without writing and then accepts the correct receipt", async () => {
    const fixture = await funded();
    const empty = await seedEmpty(fixture.callId);
    const before = await snapshot(fixture);
    const mismatches: Partial<MeasuredUsageAttribution>[] = [
      { userId: randomUUID() },
      { model: "other-model" },
      { fundingSource: "operator" },
      { spaceId: randomUUID() },
      { provider: "other-provider" },
    ];
    for (const mismatch of mismatches) {
      const attempt = settle(fixture.callId, 11n, { ...attribution, ...mismatch });
      await expect(attempt, JSON.stringify(mismatch)).rejects.toBeInstanceOf(
        UsageAttributionMismatchError,
      );
      await expect(attempt).rejects.toMatchObject({
        kind: "CONFLICT",
        code: "attribution_mismatch",
      });
      expect(await snapshot(fixture)).toEqual(before);
    }
    await expect(settle(fixture.callId, 11n)).resolves.toMatchObject(charged(11n));
    await expectCharged(fixture, 11n, empty);
    const committed = await snapshot(fixture);
    await expect(settle(fixture.callId, 11n)).resolves.toMatchObject(charged(11n));
    expect(await snapshot(fixture)).toEqual(committed);
  });

  it("charges above the reserved upper bound and blocks the next reservation", async () => {
    const fixture = await funded();
    await expect(settle(fixture.callId, 11n)).resolves.toMatchObject(charged(11n));
    await expect(reserve(fixture.goalId, randomUUID(), 1n)).resolves.toEqual({
      code: "blocked",
      reason: "insufficient_budget",
      availableMicros: 0n,
    });
    await expectCharged(fixture, 11n);
  });

  it("rejects a different amount for a charged call without changing any row", async () => {
    const fixture = await funded();
    await expect(settle(fixture.callId, 5n)).resolves.toMatchObject(charged(5n));
    const before = await snapshot(fixture);
    const attempt = settle(fixture.callId, 6n);
    await expect(attempt).rejects.toBeInstanceOf(UsageConflictError);
    await expect(attempt).rejects.toMatchObject({ kind: "CONFLICT", code: "idempotency_conflict" });
    expect(await snapshot(fixture)).toEqual(before);
  });

  it("rolls back the usage fill and settlement together and lets a retry charge once", async () => {
    const fixture = await funded();
    const empty = await seedEmpty(fixture.callId);
    const before = await snapshot(fixture);
    const rollback = new Error("rollback measured usage");
    await expect(
      runtime.prisma.$transaction(async (tx) => {
        expect(await settleUsageIn(tx, fixture.callId, attribution, 11n)).toMatchObject(
          charged(11n),
        );
        expect(await snapshot(fixture)).toEqual(before);
        throw rollback;
      }, LONG),
    ).rejects.toBe(rollback);
    expect(await snapshot(fixture)).toEqual(before);
    await expect(settle(fixture.callId, 11n)).resolves.toMatchObject(charged(11n));
    await expectCharged(fixture, 11n, empty);
    const committed = await snapshot(fixture);
    await expect(settle(fixture.callId, 11n)).resolves.toMatchObject(charged(11n));
    expect(await snapshot(fixture)).toEqual(committed);
  });

  it("rejects invalid call IDs, attribution and amounts before accessing the transaction", async () => {
    const fixture = await funded();
    await seedEmpty(fixture.callId);
    const before = await snapshot(fixture);
    const inaccessible = new Proxy({} as Tx, {
      get(_target, key) {
        throw new Error(`invalid usage accessed transaction member ${String(key)}`);
      },
    });
    const cases: Array<[string, MeasuredUsageAttribution, bigint]> = [
      ["", attribution, 11n],
      ["bad call", attribution, 11n],
      ["x".repeat(257), attribution, 11n],
      [fixture.callId, { ...attribution, spaceId: "" }, 11n],
      [fixture.callId, { ...attribution, userId: "bad user" }, 11n],
      [fixture.callId, { ...attribution, provider: "\u0000provider" }, 11n],
      [fixture.callId, { ...attribution, model: "\uD800" }, 11n],
      [fixture.callId, { ...attribution, fundingSource: "unknown" as "customer" }, 11n],
      [fixture.callId, attribution, -1n],
      [fixture.callId, attribution, 11 as unknown as bigint],
      [fixture.callId, attribution, 8_796_093_022_209n],
    ];
    for (const [callId, measuredAttribution, actualMicros] of cases) {
      const attempt = recordUsageIn(inaccessible, callId, measuredAttribution, actualMicros);
      await expect(attempt).rejects.toBeInstanceOf(InvalidUsageError);
      await expect(attempt).rejects.toMatchObject({ kind: "BAD_REQUEST", code: "invalid_usage" });
    }
    expect(await snapshot(fixture)).toEqual(before);
  });

  it("rolls back the usage insert when there is no reservation for the call", async () => {
    const callId = randomUUID();
    await expect(usage(callId)).resolves.toEqual([]);
    await expect(settle(callId, 11n)).rejects.toMatchObject({
      kind: "NOT_FOUND",
      code: "not_found",
    });
    await expect(usage(callId)).resolves.toEqual([]);
  });

  it("settles an unknown reservation when its measured usage arrives", async () => {
    const fixture = await funded();
    const empty = await seedEmpty(fixture.callId);
    await expect(
      runtime.prisma.$transaction((tx) => settleIn(tx, fixture.callId), LONG),
    ).resolves.toMatchObject({ code: "unknown", heldMicros: 7n, availableMicros: 3n });
    const unknown = await snapshot(fixture);
    expect(unknown.usage).toEqual([empty]);
    expect(unknown.reservations).toEqual([
      expect.objectContaining({ callId: fixture.callId, state: "unknown", actualMicros: null }),
    ]);
    await expect(settle(fixture.callId, 11n)).resolves.toMatchObject(charged(11n));
    await expectCharged(fixture, 11n, empty);
  });
});
