import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { MeasuredUsageAttribution } from "../billing/usage.js";
import {
  MEASURED_COST_SOURCE,
  recordUsage,
  recordUsageIn,
  UsageAttributionMismatchError,
  UsageConflictError,
} from "../billing/usage.js";
import type { Prisma } from "../database/client.js";
import { createDb } from "../database/client.js";
import { asSystem, runAsTenant } from "../database/row-security.js";
import { openBudgetWindowIn } from "./budget-window.js";
import { settleUsageIn } from "./settle.js";

const runtimeUrl = process.env.DATABASE_URL;
const migrationUrl = process.env.DATABASE_MIGRATION_URL;
const describePostgres =
  process.env.VERIFY_DATABASE && runtimeUrl && migrationUrl && runtimeUrl !== migrationUrl
    ? describe
    : describe.skip;

type Tx = Prisma.TransactionClient;
const LONG = { maxWait: 15_000, timeout: 20_000 };
const payer = "payer-one";

describePostgres("measured goal usage (PostgreSQL)", () => {
  let runtime: ReturnType<typeof createDb>;
  let owner: ReturnType<typeof createDb>;
  const organizationId = randomUUID();
  const spaceId = randomUUID();
  const userId = randomUUID();
  const membershipId = randomUUID();
  const attribution = {
    spaceId,
    userId,
    provider: "fixture",
    model: "test",
    fundingSource: "customer" as const,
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

  async function funded(payerRef = payer) {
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
    const system = asSystem(runtime.prisma);
    await system.$transaction(
      (tx) => openBudgetWindowIn(tx, goalId, { startsAt, endsAt, capMicros: 10n }, "USD"),
      LONG,
    );
    const binding = { goalId, payerRef, priceVersion: "fixture-v1", upperMicros: 7n };
    await system.$transaction(async (tx) => {
      await tx.goalBudgetWindow.update({
        where: { goalId_startsAt: { goalId, startsAt } },
        data: { heldMicros: binding.upperMicros },
      });
      await tx.$executeRaw`
        INSERT INTO "goal_reservations"
          ("goalId", "startsAt", "callId", "payerRef", "priceVersion", "upperMicros", "state")
        VALUES (${goalId}, ${startsAt.toISOString()}::timestamptz, ${callId},
          ${payerRef}, ${binding.priceVersion}, ${binding.upperMicros}, 'held')
      `;
    });
    return { goalId, callId, attribution: { ...attribution, ...binding } };
  }

  type Fixture = Awaited<ReturnType<typeof funded>>;
  type UsageRow = typeof attribution & {
    pricingVersion: string | null;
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
      "costSource", "pricingVersion", "operationKind", "inputTokens", "outputTokens", "auditRevision",
      xmin::text AS version
    FROM "usage_records" WHERE "callId" = ${callId}`;

  const snapshot = async ({ goalId, callId }: Fixture) => ({
    usage: await usage(callId),
    audit: await owner.prisma.$queryRaw`
      SELECT kind FROM "billing_audit_events" WHERE "callId" = ${callId} ORDER BY "createdAt", id
    `,
    windows: await owner.prisma.$queryRaw`
      SELECT "capMicros", "heldMicros", "spentMicros", xmin::text AS version
      FROM "goal_budget_windows" WHERE "goalId" = ${goalId}`,
    reservations: await owner.prisma.$queryRaw`
      SELECT "callId", "payerRef", "upperMicros", "state", "actualMicros", xmin::text AS version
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

  const transact = <T>(fn: (tx: Tx) => Promise<T>) =>
    runAsTenant(attribution, () => runtime.prisma.$transaction(fn, LONG));

  const settle = (
    fixture: Fixture,
    actualMicros: bigint,
    measured: MeasuredUsageAttribution = fixture.attribution,
  ) =>
    transact((tx) => settleUsageIn(tx, fixture.callId, measured, actualMicros));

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
        costSource: MEASURED_COST_SOURCE,
        pricingVersion: fixture.attribution.priceVersion,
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
        payerRef: fixture.attribution.payerRef,
        upperMicros: 7n,
        state: "settled",
        actualMicros,
      }),
    ]);
  }

  it("records the original price version and settles once across replays", async () => {
    const fixture = await funded();
    const record = () =>
      transact((tx) => recordUsageIn(tx, fixture.callId, fixture.attribution, 5n));
    await expect(record()).resolves.toBe("inserted");
    const recorded = await snapshot(fixture);
    expect(recorded.usage[0]?.pricingVersion).toBe(fixture.attribution.priceVersion);
    expect(recorded.audit).toHaveLength(1);
    await expect(record()).resolves.toBe("duplicate");
    expect(await snapshot(fixture)).toEqual(recorded);
    await expect(settle(fixture, 5n)).resolves.toMatchObject(charged(5n));
    await expectCharged(fixture, 5n);
    const committed = await snapshot(fixture);
    await expect(settle(fixture, 5n)).resolves.toMatchObject(charged(5n));
    await expect(settle(fixture, 6n)).rejects.toBeInstanceOf(UsageConflictError);
    expect(await snapshot(fixture)).toEqual(committed);
  });

  it.each([
    { goalId: "wrong-goal" },
    { payerRef: "wrong-payer" },
    { priceVersion: "wrong-price" },
    { upperMicros: 8n },
    { spaceId: "wrong-space" },
    { userId: "wrong-user" },
  ] satisfies Partial<MeasuredUsageAttribution>[])(
    "rejects first delivery with %o before writing",
    async (wrong) => {
      const fixture = await funded();
      const before = await snapshot(fixture);
      await expect(
        settle(fixture, 5n, { ...fixture.attribution, ...wrong }),
      ).rejects.toBeInstanceOf(UsageAttributionMismatchError);
      expect(await snapshot(fixture)).toEqual(before);
    },
  );

  it("fills an empty usage once, preserving tokens and auditing only one correction", async () => {
    const fixture = await funded();
    const empty = await seedEmpty(fixture.callId);
    const record = () =>
      transact((tx) => recordUsageIn(tx, fixture.callId, fixture.attribution, 5n));
    expect((await Promise.all([record(), record()])).sort()).toEqual(["duplicate", "filled"]);
    await expect(settle(fixture, 5n)).resolves.toMatchObject(charged(5n));
    await expectCharged(fixture, 5n, empty);
    expect((await snapshot(fixture)).audit).toHaveLength(2);
  });

  it("preserves the original charge after a later call changes payer", async () => {
    const original = await funded();
    const next = await funded("payer-two");
    await expect(settle(next, 2n)).resolves.toMatchObject(charged(2n));
    const nextState = await snapshot(next);
    await expect(settle(original, 11n)).resolves.toMatchObject(charged(11n));
    await expectCharged(original, 11n);
    expect(await snapshot(next)).toEqual(nextState);
  });

  it.each([false, true])(
    "rolls back usage, audit and settlement with preexisting empty usage %s",
    async (preexisting) => {
      const fixture = await funded();
      if (preexisting) await seedEmpty(fixture.callId);
      const before = await snapshot(fixture);
      const rollback = new Error("rollback measured usage");
      await expect(
        transact(async (tx) => {
          expect(await settleUsageIn(tx, fixture.callId, fixture.attribution, 11n)).toMatchObject(
            charged(11n),
          );
          throw rollback;
        }),
      ).rejects.toBe(rollback);
      expect(await snapshot(fixture)).toEqual(before);
    },
  );

  it("rejects an unscoped first delivery without leaving usage or audit", async () => {
    const fixture = await funded();
    const before = await snapshot(fixture);
    await expect(
      runtime.prisma.$transaction(
        (tx) => recordUsageIn(tx, fixture.callId, fixture.attribution, 5n),
        LONG,
      ),
    ).rejects.toMatchObject({ kind: "NOT_FOUND", code: "not_found" });
    expect(await snapshot(fixture)).toEqual(before);
  });
});
