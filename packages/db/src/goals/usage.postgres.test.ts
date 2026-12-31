import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { MeasuredUsageAttribution, RecordedUsage } from "../billing/usage.js";
import {
  InvalidUsageError,
  MEASURED_COST_SOURCE,
  recordUsage,
  recordUsageIn,
  settleUsageIn,
  UsageAttributionMismatchError,
  UsageConflictError,
} from "../billing/usage.js";
import type { Prisma } from "../database/client.js";
import { createDb } from "../database/client.js";
import { asSystem, runAsTenant } from "../database/row-security.js";
import { openBudgetWindowIn } from "./budget-window.js";
import { reserveIn } from "./reserve.js";
import { consumeReservationIn } from "./settle.js";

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
  const otherOrganizationId = randomUUID();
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
    await system.organization.create({
      data: {
        id: otherOrganizationId,
        name: "Other",
        slug: otherOrganizationId,
        createdAt,
      },
    });
    await system.modelCreditAccount.create({ data: { organizationId: otherOrganizationId } });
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
      await system.organization.deleteMany({ where: { id: otherOrganizationId } });
      await system.user.deleteMany({ where: { id: userId } });
    } finally {
      for (const db of [runtime, owner]) {
        await db.prisma.$disconnect();
        await db.pool.end();
      }
    }
  });

  async function funded(payerRef = payer, currency = "USD") {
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
      (tx) => openBudgetWindowIn(tx, goalId, { startsAt, endsAt, capMicros: 10n }, currency),
      LONG,
    );
    const binding = { goalId, payerRef, priceVersion: "fixture-v1", upperMicros: 7n };
    await expect(
      transact((tx) =>
        reserveIn(tx, goalId, callId, payerRef, binding.upperMicros, binding.priceVersion),
      ),
    ).resolves.toMatchObject({ code: "held" });
    return { goalId, callId, attribution: { ...attribution, ...binding } };
  }

  type Fixture = Awaited<ReturnType<typeof funded>>;
  type UsageRow = typeof attribution & {
    pricingVersion: string | null;
    currency: string;
    runId: string | null;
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
    SELECT "id", "spaceId", "userId", "runId", "provider", "model", "fundingSource", "costUsd",
      "costSource", "pricingVersion", "currency", "operationKind", "inputTokens", "outputTokens", "auditRevision",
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

  async function seedEmpty(callId: string, costUsd?: number) {
    await recordUsage(
      asSystem(runtime.prisma),
      {
        type: "usage",
        callId,
        provider: attribution.provider,
        model: attribution.model,
        inputTokens: 10,
        outputTokens: 2,
        costUsd,
      },
      attribution,
    );
    const rows = await usage(callId);
    expect(rows).toEqual([
      expect.objectContaining({ ...attribution, costUsd: costUsd ?? null, costSource: null }),
    ]);
    return rows[0]!;
  }

  const transact = <T>(fn: (tx: Tx) => Promise<T>) =>
    runAsTenant(attribution, () => runtime.prisma.$transaction(fn, LONG));

  const consume = async (fixture: Fixture) => {
    await expect(
      transact((tx) =>
        consumeReservationIn(tx, {
          ...fixture.attribution,
          callId: fixture.callId,
        }),
      ),
    ).resolves.toBe(true);
  };

  const recordUsageFor = (fixture: Fixture, actualMicros?: bigint): Promise<RecordedUsage> =>
    transact((tx) => recordUsageIn(tx, fixture.callId, fixture.attribution, actualMicros));

  const settle = (
    fixture: Fixture,
    actualMicros: bigint,
    measured: MeasuredUsageAttribution = fixture.attribution,
  ) => transact((tx) => settleUsageIn(tx, fixture.callId, measured, actualMicros));

  const charged = (actualMicros: bigint) => ({
    code: "settled",
    heldMicros: 0n,
    spentMicros: actualMicros,
    actualMicros,
    availableMicros: actualMicros > 10n ? 0n : 10n - actualMicros,
  });

  async function expectCharged(
    fixture: Fixture,
    actualMicros: bigint,
    original?: UsageRow,
    currency = "usd",
  ) {
    const stored = await snapshot(fixture);
    expect(stored.usage).toEqual([
      expect.objectContaining({
        ...attribution,
        currency,
        costUsd: original?.costUsd ?? (currency === "usd" ? Number(actualMicros) / 1e6 : null),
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

  it("records the original price version and settles once across concurrent first deliveries and replays", async () => {
    const fixture = await funded();
    await consume(fixture);
    const record = () =>
      transact((tx) => recordUsageIn(tx, fixture.callId, fixture.attribution, 5n));
    expect((await Promise.all([record(), record()])).sort()).toEqual(["duplicate", "inserted"]);
    await expectCharged(fixture, 5n);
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
      await consume(fixture);
      const before = await snapshot(fixture);
      await expect(
        settle(fixture, 5n, { ...fixture.attribution, ...wrong }),
      ).rejects.toBeInstanceOf(UsageAttributionMismatchError);
      expect(await snapshot(fixture)).toEqual(before);
    },
  );

  it("fills an empty usage once, preserving tokens and auditing only one correction", async () => {
    const fixture = await funded();
    await expect(recordUsageFor(fixture)).resolves.toBe("inserted");
    const [empty] = await usage(fixture.callId);
    await consume(fixture);
    const record = () =>
      transact((tx) => recordUsageIn(tx, fixture.callId, fixture.attribution, 5n));
    expect((await Promise.all([record(), record()])).sort()).toEqual(["duplicate", "filled"]);
    await expect(settle(fixture, 5n)).resolves.toMatchObject(charged(5n));
    await expectCharged(fixture, 5n, empty!);
    expect((await snapshot(fixture)).audit).toHaveLength(2);
  });

  it("preserves the original charge after a later call changes payer", async () => {
    const original = await funded();
    const next = await funded("payer-two");
    await consume(original);
    await consume(next);
    await expect(settle(next, 2n)).resolves.toMatchObject(charged(2n));
    const nextState = await snapshot(next);
    await expect(settle(original, 11n)).resolves.toMatchObject(charged(11n));
    await expectCharged(original, 11n);
    await expect(
      transact((tx) =>
        reserveIn(tx, original.goalId, randomUUID(), payer, 1n, original.attribution.priceVersion),
      ),
    ).resolves.toMatchObject({ code: "blocked", reason: "insufficient_budget" });
    expect(await snapshot(next)).toEqual(nextState);
  });

  it.each([false, true])(
    "rolls back usage, audit and settlement with preexisting empty usage %s",
    async (preexisting) => {
      const fixture = await funded();
      await consume(fixture);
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

  it("binds without writing amounts and requires consume before settlement", async () => {
    const fixture = await funded();
    const before = await snapshot(fixture);
    await expect(recordUsageFor(fixture, 5n)).rejects.toBeInstanceOf(UsageConflictError);
    expect(await snapshot(fixture)).toEqual(before);
    await expect(
      transact((tx) =>
        recordUsageIn(tx, fixture.callId, {
          ...fixture.attribution,
          userId: "wrong-user",
        }),
      ),
    ).rejects.toBeInstanceOf(UsageAttributionMismatchError);
    expect(await snapshot(fixture)).toEqual(before);
    await expect(recordUsageFor(fixture)).resolves.toBe("inserted");
    const bound = await snapshot(fixture);
    expect(bound.usage).toEqual([
      expect.objectContaining({
        costUsd: null,
        costSource: null,
        currency: "usd",
        pricingVersion: fixture.attribution.priceVersion,
      }),
    ]);
    expect(bound.windows).toEqual(before.windows);
    expect(bound.reservations).toEqual(before.reservations);
    await expect(recordUsageFor(fixture)).resolves.toBe("duplicate");
    expect(await snapshot(fixture)).toEqual(bound);
    await consume(fixture);
    await expect(recordUsageFor(fixture, 5n)).resolves.toBe("filled");
    await expectCharged(fixture, 5n, bound.usage[0]!);
  });

  it("keeps a wrong subject out and fills two concurrent correct costs once", async () => {
    const fixture = await funded();
    await expect(recordUsageFor(fixture)).resolves.toBe("inserted");
    await consume(fixture);
    const empty = await snapshot(fixture);
    await expect(
      settle(fixture, 5n, { ...fixture.attribution, payerRef: "wrong-payer" }),
    ).rejects.toBeInstanceOf(UsageAttributionMismatchError);
    expect(await snapshot(fixture)).toEqual(empty);
    const record = () =>
      transact((tx) => recordUsageIn(tx, fixture.callId, fixture.attribution, 5n));
    expect((await Promise.all([record(), record()])).sort()).toEqual(["duplicate", "filled"]);
    await expect(settle(fixture, 5n)).resolves.toMatchObject(charged(5n));
    const finished = await snapshot(fixture);
    expect(finished.usage).toHaveLength(1);
    expect(finished.audit).toHaveLength(2);
    expect(finished.windows).toEqual([
      expect.objectContaining({ capMicros: 10n, heldMicros: 0n, spentMicros: 5n }),
    ]);
    await expectCharged(fixture, 5n, empty.usage[0]!);
  });

  it("rejects released reservations in both modes", async () => {
    const fixture = await funded();
    // Fixture setup follows D09. The production release entry belongs to a later card.
    await owner.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`UPDATE "goal_budget_windows" SET "heldMicros" = 0 WHERE "goalId" = ${fixture.goalId}`;
      await tx.$executeRaw`UPDATE "goal_reservations" SET "state" = 'released' WHERE "callId" = ${fixture.callId}`;
    });
    const before = await snapshot(fixture);
    for (const amount of [undefined, 5n]) {
      await expect(recordUsageFor(fixture, amount)).rejects.toBeInstanceOf(UsageConflictError);
      expect(await snapshot(fixture)).toEqual(before);
    }
  });

  const seedCredit = async (
    fixture: Fixture,
    overrides: Partial<{
      organizationId: string;
      spaceId: string;
      userId: string;
      provider: string;
      model: string;
    }> = {},
  ) => {
    const id = randomUUID();
    await asSystem(runtime.prisma).modelCreditEntry.create({
      data: {
        id,
        source: `call:${id}`,
        organizationId,
        amountMicros: -5_000_000n,
        pending: true,
        callId: fixture.callId,
        spaceId,
        userId,
        provider: attribution.provider,
        model: attribution.model,
        ...overrides,
      },
    });
    return id;
  };
  const creditRow = async (id: string) =>
    (
      await owner.prisma.$queryRaw<Array<{ credit: Record<string, unknown> }>>`
        SELECT to_jsonb(e) AS credit FROM "model_credit_entries" e WHERE "id" = ${id}`
    )[0]!.credit;
  const creditAccount = () =>
    owner.prisma.$queryRaw`
      SELECT "balanceMicros", "auditedMicros", xmin::text AS version
      FROM "model_credit_accounts" WHERE "organizationId" = ${organizationId}`;

  it.each([
    ["organization", { organizationId: otherOrganizationId }],
    ["space", { spaceId: randomUUID() }],
    ["user", { userId: randomUUID() }],
    ["provider", { provider: "other-provider" }],
    ["model", { model: "other-model" }],
  ] as const)("rejects a call credit entry with the wrong %s before writing", async (_, wrong) => {
    const fixture = await funded();
    const creditId = await seedCredit(fixture, wrong);
    await consume(fixture);
    const before = await snapshot(fixture);
    const creditBefore = await creditRow(creditId);
    await expect(settle(fixture, 5n)).rejects.toBeInstanceOf(UsageAttributionMismatchError);
    expect(await snapshot(fixture)).toEqual(before);
    await expect(recordUsageFor(fixture)).rejects.toBeInstanceOf(UsageAttributionMismatchError);
    expect(await snapshot(fixture)).toEqual(before);
    expect(await creditRow(creditId)).toEqual(creditBefore);
  });

  it("accepts a matching call credit entry and never offsets customer credit for operator funding", async () => {
    const fixture = await funded();
    const creditId = await seedCredit(fixture);
    await consume(fixture);
    const creditBefore = await creditRow(creditId);
    const accountBefore = await creditAccount();
    await expect(settle(fixture, 5n)).resolves.toMatchObject(charged(5n));
    await expectCharged(fixture, 5n);
    expect(await creditRow(creditId)).toEqual(creditBefore);
    expect(await creditAccount()).toEqual(accountBefore);

    const paid = await funded();
    const operatorCredit = await seedCredit(paid);
    await consume(paid);
    const operatorBefore = await creditRow(operatorCredit);
    const accountBeforeOperator = await creditAccount();
    await expect(
      settle(paid, 5n, { ...paid.attribution, fundingSource: "operator" }),
    ).resolves.toMatchObject(charged(5n));
    const stored = await snapshot(paid);
    expect(stored.usage).toEqual([
      expect.objectContaining({
        fundingSource: "operator",
        costSource: MEASURED_COST_SOURCE,
        costUsd: Number(5n) / 1e6,
      }),
    ]);
    expect(stored.windows).toEqual([
      expect.objectContaining({ capMicros: 10n, heldMicros: 0n, spentMicros: 5n }),
    ]);
    expect(await creditRow(operatorCredit)).toEqual(operatorBefore);
    expect(await creditAccount()).toEqual(accountBeforeOperator);
  });

  it.each([
    ["paused", { pausedAt: new Date() }, "SpacePausedError"],
    [
      "deleting",
      { deletingAt: new Date(), deletionClaimId: randomUUID() },
      "SpaceDeletionInProgressError",
    ],
  ] as const)(
    "rejects binding in a %s Space and accepts in-flight receipts",
    async (_state, data, name) => {
      const fixture = await funded();
      await consume(fixture);
      const before = await snapshot(fixture);
      const system = asSystem(runtime.prisma);
      try {
        await system.space.update({ where: { id: spaceId }, data });
        await expect(recordUsageFor(fixture)).rejects.toMatchObject({ name });
        expect(await snapshot(fixture)).toEqual(before);
        await expect(recordUsageFor(fixture, 5n)).resolves.toBe("inserted");
        await expectCharged(fixture, 5n);
      } finally {
        await system.space.update({
          where: { id: spaceId },
          data: {
            pausedAt: null,
            deletingAt: null,
            deletionClaimId: null,
          },
        });
      }
    },
  );

  it.each([
    ["EUR", 11n],
    ["USD", 9_000_000_000_000n],
    ["USD", 9_223_372_036_854_775_807n],
  ] as const)("settles %s %s micros exactly", async (currency, amount) => {
    const fixture = await funded(payer, currency);
    await consume(fixture);
    const before = await snapshot(fixture);
    await expect(recordUsageFor(fixture, 9_223_372_036_854_775_808n)).rejects.toBeInstanceOf(
      InvalidUsageError,
    );
    expect(await snapshot(fixture)).toEqual(before);
    await expect(recordUsageFor(fixture, amount)).resolves.toBe("inserted");
    await expectCharged(fixture, amount, undefined, currency.toLowerCase());
  });

  it("preserves a compatibility display value and replays by integer amount", async () => {
    const fixture = await funded();
    await consume(fixture);
    const legacy = await seedEmpty(fixture.callId, 12.34);
    await expect(recordUsageFor(fixture, 5n)).resolves.toBe("filled");
    await expectCharged(fixture, 5n, legacy);
    const before = await snapshot(fixture);
    await expect(recordUsageFor(fixture, 5n)).resolves.toBe("duplicate");
    await expect(recordUsageFor(fixture, 6n)).rejects.toBeInstanceOf(UsageConflictError);
    expect(await snapshot(fixture)).toEqual(before);
  });

  it.each([
    ["currency", { currency: "eur" }],
    ["pricing version", { pricingVersion: "legacy-price" }],
    ["model", { model: "legacy-model" }],
    ["provider", { provider: "legacy-provider" }],
    ["funding source", { fundingSource: "operator" }],
    ["space", { spaceId: randomUUID() }],
    ["user", { userId: randomUUID() }],
  ] as const)("rejects a mismatched mirror %s on replay", async (_, data) => {
    const fixture = await funded();
    await consume(fixture);
    await expect(recordUsageFor(fixture, 5n)).resolves.toBe("inserted");
    // Seed a legacy mirror that disagrees with the authoritative reservation or window.
    await asSystem(owner.prisma).usageRecord.update({ where: { callId: fixture.callId }, data });
    const before = await snapshot(fixture);
    await expect(recordUsageFor(fixture, 5n)).rejects.toBeInstanceOf(UsageAttributionMismatchError);
    expect(await snapshot(fixture)).toEqual(before);
  });

  it("rejects a wrong currency on a bound empty usage before the first measured fill", async () => {
    const fixture = await funded();
    await expect(recordUsageFor(fixture)).resolves.toBe("inserted");
    await consume(fixture);
    const bound = await snapshot(fixture);
    await asSystem(owner.prisma).usageRecord.update({
      where: { callId: fixture.callId },
      data: { currency: "eur" },
    });
    const before = await snapshot(fixture);
    await expect(recordUsageFor(fixture, 11n)).rejects.toBeInstanceOf(
      UsageAttributionMismatchError,
    );
    expect(await snapshot(fixture)).toEqual(before);
    expect(before.windows).toEqual(bound.windows);
    expect(before.reservations).toEqual(bound.reservations);
  });

  it("fills a bound empty usage once in a non-USD window with its own currency", async () => {
    const fixture = await funded(payer, "EUR");
    await expect(recordUsageFor(fixture)).resolves.toBe("inserted");
    const [empty] = await usage(fixture.callId);
    expect(empty).toMatchObject({ currency: "eur", costUsd: null, costSource: null });
    await consume(fixture);
    await expect(recordUsageFor(fixture, 11n)).resolves.toBe("filled");
    await expectCharged(fixture, 11n, empty, "eur");
    const filled = await snapshot(fixture);
    await expect(recordUsageFor(fixture, 11n)).resolves.toBe("duplicate");
    expect(await snapshot(fixture)).toEqual(filled);
  });

  const recordRun = (fixture: Fixture, runId: string, actualMicros?: bigint) =>
    transact((tx) =>
      recordUsageIn(tx, fixture.callId, { ...fixture.attribution, runId }, actualMicros),
    );

  it("binds trusted run attribution and checks both binding and measured replays", async () => {
    const fixture = await funded();
    const runId = randomUUID();
    await expect(recordRun(fixture, runId)).resolves.toBe("inserted");
    const bound = await snapshot(fixture);
    expect(bound.usage).toEqual([
      expect.objectContaining({ runId, costUsd: null, costSource: null }),
    ]);
    await expect(recordRun(fixture, runId)).resolves.toBe("duplicate");
    await expect(recordRun(fixture, randomUUID())).rejects.toBeInstanceOf(
      UsageAttributionMismatchError,
    );
    expect(await snapshot(fixture)).toEqual(bound);

    await consume(fixture);
    const dispatched = await snapshot(fixture);
    await expect(recordRun(fixture, randomUUID(), 5n)).rejects.toBeInstanceOf(
      UsageAttributionMismatchError,
    );
    expect(await snapshot(fixture)).toEqual(dispatched);

    await expect(recordRun(fixture, runId, 5n)).resolves.toBe("filled");
    await expectCharged(fixture, 5n, bound.usage[0]!);
    const measured = await snapshot(fixture);
    await expect(recordRun(fixture, runId, 5n)).resolves.toBe("duplicate");
    await expect(recordRun(fixture, randomUUID(), 5n)).rejects.toBeInstanceOf(
      UsageAttributionMismatchError,
    );
    expect(await snapshot(fixture)).toEqual(measured);
  });

  it.each([false, true])(
    "fills missing run attribution once (already measured: %s)",
    async (measured) => {
      const fixture = await funded();
      if (measured) await consume(fixture);
      await expect(recordUsageFor(fixture, measured ? 5n : undefined)).resolves.toBe("inserted");
      const before = await snapshot(fixture);
      expect(before.usage[0]?.runId).toBeNull();
      const runId = randomUUID();
      expect(
        (await Promise.all([recordRun(fixture, runId), recordRun(fixture, runId)])).sort(),
      ).toEqual(["duplicate", "filled"]);
      const filled = await snapshot(fixture);
      const { version: _oldVersion, auditRevision: _oldRevision, ...oldUsage } = before.usage[0]!;
      const { version: _newVersion, auditRevision: _newRevision, ...newUsage } = filled.usage[0]!;
      expect(newUsage).toEqual({ ...oldUsage, runId });
      expect(filled.windows).toEqual(before.windows);
      expect(filled.reservations).toEqual(before.reservations);
      await expect(recordRun(fixture, runId)).resolves.toBe("duplicate");
      expect(await snapshot(fixture)).toEqual(filled);
    },
  );

  it.each([false, true])(
    "records run attribution on measured delivery (existing unbound row: %s)",
    async (existing) => {
      const fixture = await funded();
      const original = existing ? await seedEmpty(fixture.callId) : undefined;
      await consume(fixture);
      const runId = randomUUID();
      await expect(recordRun(fixture, runId, 5n)).resolves.toBe(existing ? "filled" : "inserted");
      await expectCharged(fixture, 5n, original);
      expect((await usage(fixture.callId))[0]?.runId).toBe(runId);
    },
  );

  it.each(["", " ", "run\nfixture"])(
    "rejects invalid run attribution %j without writes",
    async (runId) => {
      const fixture = await funded();
      const before = await snapshot(fixture);
      await expect(recordRun(fixture, runId)).rejects.toBeInstanceOf(InvalidUsageError);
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
