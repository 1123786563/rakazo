import { randomUUID } from "node:crypto";
import { ClientError } from "@rakazo/core";
import { deferred } from "@rakazo/core/test-async";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { MeasuredUsageAttribution } from "../billing/usage.js";
import { recordUsage, recordUsageIn } from "../billing/usage.js";
import type { Prisma } from "../database/client.js";
import { createDb } from "../database/client.js";
import { asSystem, runAsTenant } from "../database/row-security.js";
import { IsolationError } from "../database/scope.js";
import { InvalidBudgetViewError, readBudgetView } from "./budget-view.js";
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

describePostgres("goal budget view (PostgreSQL)", () => {
  let runtime: ReturnType<typeof createDb>;
  let owner: ReturnType<typeof createDb>;
  const organizationId = randomUUID();
  const spaceId = randomUUID();
  const userId = randomUUID();
  const otherSpaceId = randomUUID();
  const otherUserId = randomUUID();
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
    await system.space.create({
      data: { id: otherSpaceId, organizationId, name: "Other Space" },
    });
    await system.user.create({
      data: {
        id: otherUserId,
        name: "Grace",
        email: `${otherUserId}@example.test`,
        emailVerified: false,
      },
    });
    await system.member.create({
      data: { id: randomUUID(), organizationId, userId: otherUserId, role: "member", createdAt },
    });
    await system.spaceMember.createMany({
      data: [
        {
          id: randomUUID(),
          organizationId,
          spaceId,
          userId: otherUserId,
          role: "member",
          createdAt,
        },
        {
          id: randomUUID(),
          organizationId,
          spaceId: otherSpaceId,
          userId,
          role: "owner",
          createdAt,
        },
      ],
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
      await system.usageRecord.deleteMany({ where: { spaceId: { in: [spaceId, otherSpaceId] } } });
      await system.goal.deleteMany({ where: { spaceId } });
      await system.organization.deleteMany({ where: { id: organizationId } });
      await system.user.deleteMany({ where: { id: { in: [userId, otherUserId] } } });
    } finally {
      for (const db of [runtime, owner]) {
        await db.prisma.$disconnect();
        await db.pool.end();
      }
    }
  });

  async function funded() {
    const goalId = randomUUID();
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
    return { scope: { goalId, spaceId, userId }, window: { startsAt: startsAt.toISOString() } };
  }

  type Fixture = Awaited<ReturnType<typeof funded>>;
  const empty = {
    currency: "USD",
    cap: 10n,
    spent: 0n,
    held: 0n,
    unknownCount: 0,
    available: 10n,
    settledUpper: 0n,
    estimateDifference: 0n,
    excludedCalls: 0,
  };

  async function read({ scope, window }: Fixture, payerRef = payer) {
    const view = await runAsTenant(scope, () =>
      runtime.prisma.$transaction((tx) => readBudgetView(tx, scope, window, payerRef), LONG),
    );
    expect(Object.keys(view).sort()).toEqual(Object.keys(empty).sort());
    return view;
  }

  async function reserve({ scope, window }: Fixture, upper: bigint, payerRef = payer) {
    const callId = randomUUID();
    const result = await runtime.prisma.$transaction(
      (tx) => reserveIn(tx, scope.goalId, callId, payerRef, upper),
      LONG,
    );
    expect(result.code).toBe("held");
    if (result.code !== "held") throw new Error("fixture reservation failed");
    expect(new Date(result.startsAt).toISOString()).toBe(window.startsAt);
    return callId;
  }

  async function markUnknown(callId: string) {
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
    expect(
      await asSystem(owner.prisma).usageRecord.findUniqueOrThrow({ where: { callId } }),
    ).toMatchObject({
      costUsd: null,
    });
    await expect(
      runtime.prisma.$transaction((tx) => settleIn(tx, callId), LONG),
    ).resolves.toMatchObject({ code: "unknown" });
  }

  const settle = (callId: string, actual: bigint) =>
    runtime.prisma.$transaction((tx) => settleUsageIn(tx, callId, attribution, actual), LONG);

  it("returns the nine budget fields for settled, held, and unknown calls", async () => {
    const fixture = await funded();
    await settle(await reserve(fixture, 3n), 3n);
    await reserve(fixture, 3n);
    await markUnknown(await reserve(fixture, 1n));
    expect(await read(fixture)).toEqual({
      ...empty,
      spent: 3n,
      held: 4n,
      unknownCount: 1,
      available: 3n,
      settledUpper: 3n,
    });
  });

  it("counts an unknown call once while preserving its hold", async () => {
    const fixture = await funded();
    await markUnknown(await reserve(fixture, 4n));
    expect(await read(fixture)).toEqual({ ...empty, held: 4n, unknownCount: 1, available: 6n });
  });

  it("charges a replayed measured usage event once", async () => {
    const fixture = await funded();
    const callId = await reserve(fixture, 3n);
    await expect(settle(callId, 3n)).resolves.toMatchObject({ code: "settled", actualMicros: 3n });
    const charged = { ...empty, spent: 3n, available: 7n, settledUpper: 3n };
    expect(await read(fixture)).toEqual(charged);
    await expect(settle(callId, 3n)).resolves.toMatchObject({
      code: "settled",
      actualMicros: 3n,
    });
    await expect(
      runtime.prisma.$transaction((tx) => recordUsageIn(tx, callId, attribution, 3n), LONG),
    ).resolves.toBe("duplicate");
    expect(await asSystem(owner.prisma).usageRecord.count({ where: { callId } })).toBe(1);
    expect(await read(fixture)).toEqual(charged);
  });

  it("keeps another currency out of the window balance", async () => {
    const fixture = await funded();
    await settle(await reserve(fixture, 2n), 2n);
    await reserve(fixture, 1n);
    const before = { ...empty, spent: 2n, settledUpper: 2n, held: 1n, available: 7n };
    expect(await read(fixture)).toEqual(before);
    const callId = await reserve(fixture, 3n);
    await settle(callId, 3n);
    await asSystem(owner.prisma).usageRecord.update({
      where: { callId },
      data: { currency: "EUR" },
    });
    expect(await read(fixture)).toEqual({ ...before, excludedCalls: 1 });
  });

  it("keeps each payer's calls in its own view", async () => {
    const fixture = await funded();
    await settle(await reserve(fixture, 2n), 2n);
    await markUnknown(await reserve(fixture, 1n));
    const before = await read(fixture);
    await settle(await reserve(fixture, 3n, "payer-two"), 2n);
    await reserve(fixture, 1n, "payer-two");
    expect(await read(fixture)).toEqual(before);
    expect(await read(fixture, "payer-two")).toEqual({
      ...empty,
      spent: 2n,
      held: 1n,
      available: 7n,
      settledUpper: 3n,
      estimateDifference: -1n,
    });
  });

  it.each(["userId", "spaceId"] as const)("excludes usage with another %s", async (field) => {
    const fixture = await funded();
    const callId = await reserve(fixture, 3n);
    await settle(callId, 3n);
    expect(await read(fixture)).toEqual({ ...empty, spent: 3n, settledUpper: 3n, available: 7n });
    await asSystem(owner.prisma).usageRecord.update({
      where: { callId },
      data: { [field]: field === "userId" ? otherUserId : otherSpaceId },
    });
    expect(await read(fixture)).toEqual({ ...empty, excludedCalls: 1 });
  });

  it("treats a different user's or Space's target as absent", async () => {
    const fixture = await funded();
    for (const override of [
      { userId: otherUserId },
      { spaceId: otherSpaceId },
      { goalId: randomUUID() },
    ]) {
      await expect(
        read({ ...fixture, scope: { ...fixture.scope, ...override } }),
      ).rejects.toBeInstanceOf(IsolationError);
    }
  });

  it("reports a missing budget window for an authorized goal", async () => {
    const fixture = await funded();
    const result = read({ ...fixture, window: { startsAt: "2000-01-01T00:00:00Z" } });
    await expect(result).rejects.toBeInstanceOf(ClientError);
    await expect(result).rejects.toMatchObject({ kind: "NOT_FOUND", code: "not_found" });
  });

  it("validates malformed tokens and timestamp syntax before querying the database", async () => {
    const { scope, window } = await funded();
    await runtime.prisma
      .$transaction(async (tx) => {
        // PostgreSQL rejects every subsequent query in this transaction with 25P02.
        await expect(tx.$queryRaw`SELECT 1 / 0`).rejects.toThrow();
        const requests = [
          { scope, window, payerRef: "" },
          { scope, window, payerRef: "payer one" },
          { scope: { ...scope, goalId: "" }, window, payerRef: payer },
          { scope: { ...scope, spaceId: "" }, window, payerRef: payer },
          { scope: { ...scope, userId: "" }, window, payerRef: payer },
          ...["", "2000-01-01T00:00:00Z\n", "tomorrow"].map((startsAt) => ({
            scope,
            window: { startsAt },
            payerRef: payer,
          })),
        ];
        for (const request of requests) {
          await expect(
            readBudgetView(tx, request.scope, request.window, request.payerRef),
          ).rejects.toBeInstanceOf(InvalidBudgetViewError);
        }
        // Explicitly roll back this deliberately aborted transaction.
        throw validationFinished;
      }, LONG)
      .catch((error: unknown) => {
        expect(error).toBe(validationFinished);
      });
  });

  const validationFinished = new Error("validation assertions completed");

  it("maps a PostgreSQL timestamp conversion error to invalid budget view", async () => {
    const fixture = await funded();
    const result = read({ ...fixture, window: { startsAt: "2000-13-01T00:00:00Z" } });
    await expect(result).rejects.toBeInstanceOf(InvalidBudgetViewError);
    await expect(result).rejects.toMatchObject({
      kind: "BAD_REQUEST",
      code: "invalid_budget_view",
    });
  });

  it.each([
    { actual: 11n, difference: 4n, available: 0n },
    { actual: 2n, difference: -5n, available: 8n },
  ])(
    "reports actual cost $actual against the estimate and clamps availability",
    async ({ actual, difference, available }) => {
      const fixture = await funded();
      await settle(await reserve(fixture, 7n), actual);
      expect(await read(fixture)).toEqual({
        ...empty,
        spent: actual,
        settledUpper: 7n,
        estimateDifference: difference,
        available,
      });
    },
  );

  it("ignores released reservations", async () => {
    const fixture = await funded();
    const callId = await reserve(fixture, 4n);
    expect(await read(fixture)).toEqual({ ...empty, held: 4n, available: 6n });
    expect(
      await owner.prisma.$executeRaw`
      UPDATE "goal_reservations" SET state = 'released' WHERE "callId" = ${callId}
    `,
    ).toBe(1);
    expect(await read(fixture)).toEqual(empty);
  });

  it.each([false, true])(
    "reads the reservation only if the blocking writer commits (%s)",
    async (commit) => {
      const { scope, window } = await funded();
      const ready = deferred<number>();
      const waiting = deferred<number>();
      const release = deferred();
      const rolledBack = new Error("roll back the blocking writer");
      const holder = runtime.prisma.$transaction(async (tx) => {
        const pid = await pidOf(tx);
        expect(await reserveIn(tx, scope.goalId, randomUUID(), payer, 4n)).toMatchObject({
          code: "held",
        });
        ready.resolve(pid);
        await release.promise;
        if (!commit) throw rolledBack;
      }, LONG);
      let reader: ReturnType<typeof readBudgetView> | undefined;
      try {
        const holderPid = await Promise.race([
          ready.promise,
          holder.then(() => {
            throw new Error("writer exited before taking its lock");
          }),
        ]);
        reader = runAsTenant(scope, () =>
          runtime.prisma.$transaction(async (tx) => {
            waiting.resolve(await pidOf(tx));
            return readBudgetView(tx, scope, window, payer);
          }, LONG),
        );
        const exited = reader.then(() => {
          throw new Error("view returned before writer release");
        });
        const readerPid = await Promise.race([waiting.promise, exited]);
        expect(readerPid).not.toBe(holderPid);
        await Promise.race([
          vi.waitFor(
            async () => {
              const [row] = await owner.prisma.$queryRaw<Array<{ blocked: boolean }>>`
              SELECT ${holderPid}::int = ANY(pg_blocking_pids(pid)) AS blocked
              FROM pg_stat_activity
              WHERE pid = ${readerPid}::int AND wait_event_type = 'Lock' AND wait_event = 'advisory' `;
              expect(row?.blocked).toBe(true);
            },
            { timeout: 8_000, interval: 50 },
          ),
          exited,
        ]);
      } finally {
        release.resolve();
        await Promise.allSettled([holder, reader]);
      }
      if (commit) await expect(holder).resolves.toBeUndefined();
      else await expect(holder).rejects.toBe(rolledBack);
      expect(await reader).toStrictEqual(commit ? { ...empty, held: 4n, available: 6n } : empty);
    },
    30_000,
  );

  it("leaves no rows or row changes after rolling back a transaction that read the view", async () => {
    const fixture = await funded();
    const { scope, window } = fixture;
    await settle(await reserve(fixture, 2n), 2n);
    const callId = randomUUID();
    const snapshot = () => owner.prisma.$queryRaw`
      SELECT 'window' AS relation, to_jsonb(w)::text AS row, xmin::text AS version
        FROM "goal_budget_windows" w WHERE w."goalId" = ${scope.goalId}
      UNION ALL
      SELECT 'reservation', to_jsonb(r)::text, xmin::text
        FROM "goal_reservations" r WHERE r."goalId" = ${scope.goalId}
      UNION ALL
      SELECT 'usage', to_jsonb(u)::text, u.xmin::text FROM "usage_records" u
        WHERE u."callId" = ${callId} OR u."callId" IN (
          SELECT r."callId" FROM "goal_reservations" r WHERE r."goalId" = ${scope.goalId}
        )
      ORDER BY relation, row`;
    const before = await snapshot();
    const rollback = new Error("rollback after budget view");
    await expect(
      runAsTenant(scope, () =>
        runtime.prisma.$transaction(async (tx) => {
          expect(await reserveIn(tx, scope.goalId, callId, payer, 4n)).toMatchObject({
            code: "held",
          });
          expect(await readBudgetView(tx, scope, window, payer)).toStrictEqual({
            ...empty,
            spent: 2n,
            settledUpper: 2n,
            held: 4n,
            available: 4n,
          });
          throw rollback;
        }, LONG),
      ),
    ).rejects.toBe(rollback);
    expect(await snapshot()).toEqual(before);
    expect(await read(fixture)).toEqual({ ...empty, spent: 2n, settledUpper: 2n, available: 8n });
  });
});
