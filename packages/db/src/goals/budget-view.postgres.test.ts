import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Prisma } from "../database/client.js";
import { createDb } from "../database/client.js";
import { asSystem, runAsTenant } from "../database/row-security.js";
import { createGoalBudgetService } from "./budget-service.js";
import { readBudgetView } from "./budget-view.js";
import { openBudgetWindowIn } from "./budget-window.js";

const runtimeUrl = process.env.DATABASE_URL;
const migrationUrl = process.env.DATABASE_MIGRATION_URL;
const describePostgres =
  process.env.VERIFY_DATABASE && runtimeUrl && migrationUrl && runtimeUrl !== migrationUrl
    ? describe
    : describe.skip;

type Tx = Prisma.TransactionClient;
const LONG = { maxWait: 15_000, timeout: 20_000 };
const payer = "payer-one";

describePostgres("goal budget view (PostgreSQL)", () => {
  let runtime: ReturnType<typeof createDb>;
  let reader: ReturnType<typeof createDb>;
  const organizationId = randomUUID();
  const spaceId = randomUUID();
  const userId = randomUUID();
  const foreignSpaceId = randomUUID();
  const foreignOrganizationId = randomUUID();
  const otherSpaceId = randomUUID();
  const otherUserId = randomUUID();
  const membershipId = randomUUID();
  let goalHome: { botId: string; threadId: string };

  beforeAll(async () => {
    runtime = createDb(runtimeUrl!);
    reader = createDb(runtimeUrl!);
    const system = asSystem(runtime.prisma);
    const createdAt = new Date();
    await system.organization.create({
      data: { id: organizationId, name: "Usage", slug: organizationId, createdAt },
    });
    await system.organization.create({
      data: {
        id: foreignOrganizationId,
        name: "Other Org",
        slug: foreignOrganizationId,
        createdAt,
      },
    });
    await system.space.create({
      data: { id: foreignSpaceId, organizationId: foreignOrganizationId, name: "Other Org Space" },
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
      await system.organization.deleteMany({
        where: { id: { in: [organizationId, foreignOrganizationId] } },
      });
      await system.user.deleteMany({ where: { id: { in: [userId, otherUserId] } } });
    } finally {
      for (const db of [runtime, reader]) {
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
    const [{ now }] = await reader.prisma.$queryRaw<[{ now: Date }]>`SELECT now() AS now`;
    const day = 86_400_000;
    const startsAt = new Date(now.getTime() - day);
    const endsAt = new Date(now.getTime() + day);
    await asSystem(runtime.prisma).$transaction(
      (tx) => openBudgetWindowIn(tx, goalId, { startsAt, endsAt, capMicros: 10n }, "USD"),
      LONG,
    );
    return { scope: { goalId, spaceId, userId }, window: { startsAt: startsAt.toISOString() } };
  }

  type Fixture = Awaited<ReturnType<typeof funded>>;

  async function addCall(
    { scope, window }: Fixture,
    upper: bigint,
    state: "held" | "settled" | "unknown" | "released",
    actual: bigint | null = null,
    payerRef = payer,
  ) {
    const callId = randomUUID();
    await asSystem(runtime.prisma).$transaction(async (tx: Tx) => {
      await tx.$executeRaw`
        INSERT INTO "goal_reservations"
          ("goalId", "startsAt", "callId", "payerRef", "priceVersion", "upperMicros", state, "actualMicros")
        VALUES (${scope.goalId}, ${window.startsAt}::timestamptz, ${callId}, ${payerRef},
                'fixture-v1', ${upper}, ${state}, ${actual})
      `;
      await tx.$executeRaw`
        UPDATE "goal_budget_windows"
        SET "heldMicros" = "heldMicros" + ${state === "held" || state === "unknown" ? upper : 0n},
            "spentMicros" = "spentMicros" + ${actual ?? 0n}
        WHERE "goalId" = ${scope.goalId} AND "startsAt" = ${window.startsAt}::timestamptz
      `;
    }, LONG);
    return callId;
  }

  const read = (
    { scope, window }: Fixture,
    tenant: Pick<Fixture["scope"], "spaceId" | "userId"> = scope,
  ) =>
    runAsTenant(tenant, () =>
      reader.prisma.$transaction((tx) => readBudgetView(tx, scope, window, payer), LONG),
    );

  it("reads the committed 10/3/4 window from another connection and counts the unknown hold once", async () => {
    const fixture = await funded();
    await addCall(fixture, 2n, "settled", 3n);
    await addCall(fixture, 3n, "held");
    await addCall(fixture, 1n, "unknown");
    await addCall(fixture, 2n, "released");
    const expected = {
      currency: "USD",
      startsAt: fixture.window.startsAt.replace(/Z$/, "000Z"),
      cap: 10n,
      spent: 3n,
      held: 4n,
      unknownCount: 1,
      available: 3n,
      settledUpper: 2n,
      estimateDifference: 1n,
      excludedCalls: 0,
    };
    expect(await read(fixture)).toEqual(expected);
    await expect(
      runAsTenant(fixture.scope, () =>
        runtime.prisma.$transaction(
          (tx) => readBudgetView(tx, fixture.scope, fixture.window, payer),
          LONG,
        ),
      ),
    ).resolves.toEqual(expected);
  });

  it("keeps unknown usage nullable, deduplicates replay and excludes other payers and currencies", async () => {
    const fixture = await funded();
    const settled = await addCall(fixture, 3n, "settled", 3n);
    const unknown = await addCall(fixture, 4n, "unknown");
    const ledger = asSystem(runtime.prisma).usageRecord;
    const usage = (callId: string, currency: string, costUsd: number | null) => ({
      callId,
      currency,
      costUsd,
      spaceId,
      userId,
      provider: "fixture",
      model: "test",
      pricingVersion: "fixture-v1",
    });
    const measured = usage(settled, "usd", 0.000003);
    await ledger.createMany({ data: [measured, usage(unknown, "usd", null)] });
    const before = await read(fixture);
    expect(before).toMatchObject({ spent: 3n, held: 4n, unknownCount: 1, available: 3n });
    await expect(ledger.createMany({ data: [measured], skipDuplicates: true })).resolves.toEqual({
      count: 0,
    });
    expect(await read(fixture)).toEqual(before);
    const otherCurrency = await addCall(fixture, 1n, "settled", 2n);
    const otherPayer = await addCall(fixture, 2n, "unknown", null, "payer-two");
    await ledger.createMany({
      data: [usage(otherCurrency, "EUR", 0.000002), usage(otherPayer, "usd", null)],
    });
    expect(await read(fixture)).toEqual({ ...before, excludedCalls: 2 });
    await expect(ledger.findUniqueOrThrow({ where: { callId: unknown } })).resolves.toMatchObject({
      costUsd: null,
    });
  });

  it("clamps the balance at zero when a receipt exceeds the upper estimate", async () => {
    const fixture = await funded();
    await addCall(fixture, 3n, "settled", 12n);
    expect(await read(fixture)).toMatchObject({
      spent: 12n,
      available: 0n,
      settledUpper: 3n,
      estimateDifference: 9n,
    });
  });

  it("treats a goal as absent outside the original caller's database context", async () => {
    const fixture = await funded();
    const notFound = { kind: "NOT_FOUND", code: "not_found", message: "Goal not found." };
    for (const tenant of [
      { spaceId: foreignSpaceId, userId },
      { spaceId: otherSpaceId, userId },
      { spaceId, userId: otherUserId },
    ]) {
      await expect(read(fixture, tenant)).rejects.toMatchObject(notFound);
    }
    await expect(
      reader.prisma.$transaction(
        (tx) => readBudgetView(tx, fixture.scope, fixture.window, payer),
        LONG,
      ),
    ).rejects.toMatchObject(notFound);
  });

  it("round-trips the six-digit UTC window key in a non-UTC reader session", async () => {
    const { scope, window } = await funded();
    const startsAt = window.startsAt.replace(/Z$/, "123Z");
    await asSystem(runtime.prisma).$executeRaw`
      UPDATE "goal_budget_windows"
      SET "startsAt" = ${startsAt}::timestamptz
      WHERE "goalId" = ${scope.goalId} AND "startsAt" = ${window.startsAt}::timestamptz
    `;
    await expect(
      runAsTenant(scope, () =>
        reader.prisma.$transaction(async (tx) => {
          await tx.$executeRaw`SET LOCAL TIME ZONE 'America/Los_Angeles'`;
          return readBudgetView(tx, scope, { startsAt }, payer);
        }, LONG),
      ),
    ).resolves.toMatchObject({ startsAt, currency: "USD", cap: 10n });
  });

  it("reports a missing window for a visible goal", async () => {
    const fixture = await funded();
    await expect(
      read({ ...fixture, window: { startsAt: "2020-01-01T00:00:00Z" } }),
    ).rejects.toMatchObject({ kind: "NOT_FOUND", message: "Budget window not found." });
  });

  async function serviceFixture(capMicros = 10n) {
    const { scope, window } = await funded();
    const startsAt = new Date(new Date(window.startsAt).getTime() + 1000);
    await asSystem(runtime.prisma).$executeRaw`
      DELETE FROM "goal_budget_windows" WHERE "goalId" = ${scope.goalId}
    `;
    const input = {
      ...scope,
      callId: randomUUID(),
      runId: randomUUID(),
      payerRef: payer,
      priceVersion: "price-1",
      upperMicros: 4n,
      provider: "test",
      model: "model",
      fundingSource: "operator" as const,
      window: {
        startsAt,
        endsAt: new Date(startsAt.getTime() + 172800000),
        capMicros,
        currency: "USD",
      },
    };
    return { input, service: createGoalBudgetService(runtime.prisma) };
  }

  it("binds once, verifies replays, and consumes only once", async () => {
    const { input, service } = await serviceFixture();
    await runAsTenant(input, async () => {
      expect(await service.reserve(input)).toMatchObject({
        replayed: false,
        heldMicros: 4n,
        committedReservation: {
          committed: true,
          callId: input.callId,
          modelRef: input.model,
          payer: input.fundingSource,
          payerRef: input.payerRef,
        },
      });
      const replay = await service.reserve(input);
      expect(replay).toMatchObject({ replayed: true, heldMicros: 4n });
      expect(replay).not.toHaveProperty("committedReservation");
      await expect(service.reserve({ ...input, runId: randomUUID() })).rejects.toMatchObject({
        code: "attribution_mismatch",
      });
      await expect(service.reserve({ ...input, priceVersion: "other" })).rejects.toMatchObject({
        code: "idempotency_conflict",
      });
      for (const window of [
        { ...input.window, capMicros: 11n },
        { ...input.window, currency: "EUR" },
        { ...input.window, endsAt: new Date(input.window.endsAt.getTime() + 1000) },
      ]) {
        await expect(service.reserve({ ...input, window })).rejects.toMatchObject({
          code: "idempotency_conflict",
        });
      }
      const { callId, goalId, payerRef, priceVersion, upperMicros } = input;
      const binding = { callId, goalId, payerRef, priceVersion, upperMicros };
      expect(
        (await Promise.all([service.consume(binding), service.consume(binding)])).sort(),
      ).toEqual([false, true]);
      expect(await service.consume(binding)).toBe(false);
    });
    expect(
      await asSystem(reader.prisma).usageRecord.findUnique({ where: { callId: input.callId } }),
    ).toMatchObject({
      runId: input.runId,
      pricingVersion: input.priceVersion,
      costUsd: null,
    });
  });

  it("keeps the original binding and settles late measured usage once", async () => {
    const { input, service } = await serviceFixture();
    await runAsTenant(input, async () => {
      await service.reserve(input);
      await expect(service.settle(input, 12n)).rejects.toMatchObject({
        code: "idempotency_conflict",
      });
      expect(await service.consume(input)).toBe(true);
      expect(await service.markUnknown(input)).toMatchObject({ code: "unknown", heldMicros: 4n });
      await expect(service.settle({ ...input, payerRef: "wrong" }, 12n)).rejects.toMatchObject({
        code: "attribution_mismatch",
      });
      expect(await service.settle(input, 12n)).toMatchObject({
        actualMicros: 12n,
        spentMicros: 12n,
        heldMicros: 0n,
      });
      expect(await service.settle(input, 12n)).toMatchObject({ spentMicros: 12n, heldMicros: 0n });
    });
    await runAsTenant({ spaceId, userId: otherUserId }, async () => {
      await expect(service.settle(input, 12n)).rejects.toMatchObject({ code: "not_found" });
    });
  });

  it("commits only one budget denial for concurrent replays", async () => {
    const { input, service } = await serviceFixture(3n);
    await runAsTenant(input, async () => {
      const results = await Promise.all([service.reserve(input), service.reserve(input)]);
      for (const result of results)
        expect(result).toMatchObject({ code: "budget_wait", attemptKey: input.callId });
      await expect(service.reserve({ ...input, runId: randomUUID() })).rejects.toMatchObject({
        code: "idempotency_conflict",
      });
    });
    const system = asSystem(reader.prisma);
    const goal = await system.goal.findUniqueOrThrow({ where: { id: input.goalId } });
    const receipts = await system.goalJournal.findMany({ where: { goalId: input.goalId } });
    expect(receipts).toEqual([
      expect.objectContaining({
        commandKey: `budget-denied:${input.callId}`,
        subjectRef: input.runId,
        inputHash: expect.any(String),
        revision: goal.revision,
        disposition: goal.phase,
        reason: "insufficient_budget",
      }),
    ]);
    expect(await system.usageRecord.findUnique({ where: { callId: input.callId } })).toBeNull();
  });
  it("rolls back a future window when D08 uses the current window", async () => {
    const { input, service } = await serviceFixture();
    await runAsTenant(input, async () => {
      await service.reserve(input);
      const callId = randomUUID();
      const startsAt = input.window.endsAt;
      const window = { ...input.window, startsAt, endsAt: new Date(startsAt.getTime() + 86400000) };
      for (const upperMicros of [1n, 10n]) {
        await expect(
          service.reserve({ ...input, callId, window, upperMicros }),
        ).rejects.toMatchObject({ code: "idempotency_conflict" });
      }
      expect(await service.reserve({ ...input, callId, upperMicros: 6n })).toMatchObject({
        code: "held",
        heldMicros: 10n,
        replayed: false,
      });
    });
    expect(
      await asSystem(reader.prisma).goalJournal.count({ where: { goalId: input.goalId } }),
    ).toBe(0);
  });
});
