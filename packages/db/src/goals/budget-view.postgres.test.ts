import { randomUUID } from "node:crypto";
import { deferred } from "@rakazo/core/test-async";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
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

  it.each(["tomorrow", "2000-01-01T00:00:00Z\n", "2000-13-01T00:00:00Z"])(
    "rejects a malformed or impossible budget window at %j",
    async (startsAt) => {
      const { scope } = await funded();
      await expect(read({ scope, window: { startsAt } })).rejects.toMatchObject({
        kind: "BAD_REQUEST",
        code: "invalid_budget_view",
      });
    },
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

  async function goalRun(goalId: string) {
    const system = asSystem(runtime.prisma);
    const binding = { ...goalHome, spaceId, userId };
    const task = await system.task.create({
      data: { ...binding, prompt: "Budget fixture", status: "running" },
    });
    const run = await system.run.create({
      data: { ...binding, taskId: task.id, status: "running", trigger: "goal" },
    });
    await system.goalBatch.create({
      data: { goalId, batchId: run.id, runId: run.id, generation: 1n, state: "open" },
    });
    return run.id;
  }

  async function serviceFixture(capMicros = 10n) {
    const { scope, window } = await funded();
    const startsAt = new Date(new Date(window.startsAt).getTime() + 1000);
    await asSystem(runtime.prisma).$executeRaw`
      DELETE FROM "goal_budget_windows" WHERE "goalId" = ${scope.goalId}
    `;
    const input = {
      ...scope,
      callId: randomUUID(),
      runId: await goalRun(scope.goalId),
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

  it.each(["generation", "batch", "deadline", "window"] as const)(
    "refuses first dispatch after the %s no longer covers a reservation",
    async (reason) => {
      const { input, service } = await serviceFixture();
      const { goalId, callId, runId } = input;
      const db = asSystem(runtime.prisma);
      await runAsTenant(input, () => service.reserve(input));
      if (reason === "generation")
        await db.goal.update({ where: { id: goalId }, data: { generation: { increment: 1n } } });
      if (reason === "batch")
        await db.goalBatch.update({ where: { runId }, data: { state: "closed" } });
      if (reason === "deadline")
        await db.goal.update({ where: { id: goalId }, data: { endsAt: new Date(0) } });
      if (reason === "window")
        await db.goalBudgetWindow.updateMany({
          where: { goalId },
          data: { endsAt: new Date(Date.now() - 1000) },
        });
      await expect(runAsTenant(input, () => service.consume(input))).rejects.toMatchObject({
        code: "stale",
      });
      expect(await db.goalReservation.findUniqueOrThrow({ where: { callId } })).toMatchObject({
        state: "held",
      });
    },
  );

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

  it("blocks held and new calls after a charge exceeds its quote but still settles sent work", async () => {
    const { input, service } = await serviceFixture(30n);
    const sent = { ...input, callId: randomUUID() };
    const held = { ...input, callId: randomUUID() };
    await runAsTenant(input, async () => {
      for (const call of [input, sent, held])
        expect(await service.reserve(call)).toMatchObject({ code: "held", replayed: false });
      expect(await service.consume(input)).toBe(true);
      expect(await service.consume(sent)).toBe(true);
      // A lower charge on another call must not hide this breach of a quoted bound.
      await service.settle(input, 5n);
      expect(await service.consume(held)).toBe(false);
      expect(await service.settle(sent, 1n)).toMatchObject({ spentMicros: 6n, heldMicros: 4n });
      expect(await service.reserve({ ...input, callId: randomUUID() })).toMatchObject({
        code: "budget_wait",
        reason: "insufficient_budget",
      });
      expect(await service.reserve(held)).toMatchObject({ replayed: true, state: "held" });
      expect(await service.consume(held)).toBe(false);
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
  it("refuses a first denial for a run belonging to another goal in the same chat", async () => {
    const { input, service } = await serviceFixture(3n);
    const { input: other } = await serviceFixture();

    await runAsTenant(input, async () => {
      await expect(service.reserve({ ...input, runId: other.runId })).rejects.toMatchObject({
        code: "attribution_mismatch",
      });
    });
    const system = asSystem(reader.prisma);
    expect(await system.goalJournal.count({ where: { goalId: input.goalId } })).toBe(0);
    expect(await system.goalBudgetWindow.count({ where: { goalId: input.goalId } })).toBe(0);
    expect(await system.usageRecord.findUnique({ where: { callId: input.callId } })).toBeNull();
    await expect(runAsTenant(input, () => service.reserve(input))).resolves.toMatchObject({
      code: "budget_wait",
      attemptKey: input.callId,
    });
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
  it.each([
    { capMicros: 0n, requestNext: false },
    { capMicros: 10n, requestNext: false },
    { capMicros: 0n, requestNext: true },
  ])(
    "rolls back across a locked window boundary (next cap $capMicros, request next $requestNext)",
    async ({ capMicros, requestNext }) => {
      const { input, service } = await serviceFixture();
      const system = asSystem(runtime.prisma);
      const [{ boundary }] = await reader.prisma.$queryRaw<[{ boundary: Date }]>`
      SELECT date_trunc('milliseconds', clock_timestamp()) + interval '2 seconds' AS boundary
    `;
      const first = { ...input.window, endsAt: boundary };
      const next = { startsAt: boundary, endsAt: input.window.endsAt, capMicros };
      await system.$transaction(async (tx) => {
        for (const { startsAt, endsAt, capMicros } of [first, next]) {
          await openBudgetWindowIn(tx, input.goalId, { startsAt, endsAt, capMicros }, "USD");
        }
      }, LONG);

      const locked = deferred<number>();
      const released = deferred<void>();
      const holder = system.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT "startsAt" FROM "goal_budget_windows"
        WHERE "goalId" = ${input.goalId} FOR UPDATE`;
        const [{ pid }] = await tx.$queryRaw<[{ pid: number }]>`SELECT pg_backend_pid() AS pid`;
        locked.resolve(pid);
        await released.promise;
      }, LONG);
      const pid = await Promise.race([
        locked.promise,
        holder.then(() => {
          throw new Error("Window holder exited before acquiring its lock");
        }),
      ]);
      const window = { ...(requestNext ? next : first), currency: "USD" };
      const attempt = runAsTenant(input, () => service.reserve({ ...input, window }));
      const rejected = expect(attempt).rejects.toMatchObject({ code: "idempotency_conflict" });
      try {
        await vi.waitFor(async () => {
          const [{ blocked }] = await reader.prisma.$queryRaw<[{ blocked: boolean }]>`
          SELECT EXISTS (SELECT FROM pg_stat_activity WHERE ${pid}::int = ANY(pg_blocking_pids(pid))) AS blocked
        `;
          expect(blocked).toBe(true);
        });
        await vi.waitFor(
          async () => {
            const [{ crossed }] = await reader.prisma.$queryRaw<[{ crossed: boolean }]>`
          SELECT clock_timestamp() >= ${boundary.toISOString()}::timestamptz + interval '500 milliseconds' AS crossed
        `;
            expect(crossed).toBe(true);
          },
          { timeout: 5000 },
        );
      } finally {
        released.resolve();
        await Promise.all([holder, rejected]);
      }
      const other = asSystem(reader.prisma);
      expect(await other.goalJournal.count({ where: { goalId: input.goalId } })).toBe(0);
      expect(await other.usageRecord.findUnique({ where: { callId: input.callId } })).toBeNull();
      const [{ reservations }] = await other.$queryRaw<[{ reservations: bigint }]>`
      SELECT count(*) AS reservations FROM "goal_reservations" WHERE "goalId" = ${input.goalId}
    `;
      expect(reservations).toBe(0n);
      const balances = await other.$queryRaw<Array<{ heldMicros: bigint; spentMicros: bigint }>>`
        SELECT "heldMicros", "spentMicros" FROM "goal_budget_windows" WHERE "goalId" = ${input.goalId}
      `;
      expect(balances).toEqual([
        { heldMicros: 0n, spentMicros: 0n },
        { heldMicros: 0n, spentMicros: 0n },
      ]);
      if (capMicros === 0n) {
        expect(
          await runAsTenant(input, () =>
            service.reserve({
              ...input,
              window: { ...next, currency: "USD" },
            }),
          ),
        ).toMatchObject({ code: "budget_wait" });
      }
    },
  );

  it("rejects reservations while a Space is paused or deleting", async () => {
    const { input, service } = await serviceFixture();
    const system = asSystem(runtime.prisma);
    try {
      await system.space.update({ where: { id: spaceId }, data: { pausedAt: new Date() } });
      await expect(runAsTenant(input, () => service.reserve(input))).rejects.toMatchObject({
        name: "SpacePausedError",
      });
      await system.space.update({
        where: { id: spaceId },
        data: {
          pausedAt: null,
          deletingAt: new Date(),
          deletionClaimId: randomUUID(),
        },
      });
      await expect(runAsTenant(input, () => service.reserve(input))).rejects.toMatchObject({
        name: "SpaceDeletionInProgressError",
      });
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
    expect(
      await asSystem(reader.prisma).goalJournal.count({ where: { goalId: input.goalId } }),
    ).toBe(0);
  });
  it("rolls back the window and hold when trailing attribution fails", async () => {
    const { input, service } = await serviceFixture();
    const system = asSystem(reader.prisma);
    const prior = await system.usageRecord.create({
      data: {
        callId: input.callId,
        spaceId,
        userId,
        provider: input.provider,
        model: "different",
      },
    });
    await expect(runAsTenant(input, () => service.reserve(input))).rejects.toMatchObject({
      code: "attribution_mismatch",
    });
    const [counts] = await system.$queryRaw<[{ windows: bigint; holds: bigint }]>`
      SELECT (SELECT count(*) FROM "goal_budget_windows" WHERE "goalId" = ${input.goalId}) AS windows,
        (SELECT count(*) FROM "goal_reservations" WHERE "goalId" = ${input.goalId}) AS holds
    `;
    expect(counts).toEqual({ windows: 0n, holds: 0n });
    expect(await system.goalJournal.count({ where: { goalId: input.goalId } })).toBe(0);
    expect(await system.usageRecord.findUnique({ where: { callId: input.callId } })).toEqual(prior);
  });

  it("preserves the six-digit UTC window key in a non-UTC session", async () => {
    const { input } = await serviceFixture();
    const url = new URL(runtimeUrl!);
    url.searchParams.set("options", "-c timezone=Asia/Kathmandu");
    const zoned = createDb(url.href);
    try {
      const [zone] = await zoned.prisma.$queryRaw<[{ name: string }]>`
        SELECT current_setting('TimeZone') AS name
      `;
      expect(zone.name).toBe("Asia/Kathmandu");
      const startsAt = input.window.startsAt;
      startsAt.setUTCHours(23, 59, 59, 123);
      const request = { ...input, window: { ...input.window, startsAt } };
      const service = createGoalBudgetService(zoned.prisma);
      await runAsTenant(input, async () => {
        expect(await service.reserve(request)).toMatchObject({
          code: "held",
          startsAt: startsAt.toISOString().replace(/Z$/, "000Z"),
        });
        expect(await service.consume(input)).toBe(true);
        expect(await service.settle(input, 5n)).toMatchObject({
          startsAt: startsAt.toISOString().replace(/Z$/, "000Z"),
          actualMicros: 5n,
        });
      });
    } finally {
      await zoned.prisma.$disconnect();
      await zoned.pool.end();
    }
  });
  it("keeps separate denial receipts for separate attempts", async () => {
    const { input, service } = await serviceFixture(0n);
    const second = { ...input, callId: randomUUID() };
    await runAsTenant(input, async () => {
      for (const request of [input, second]) {
        expect(await service.reserve(request)).toMatchObject({
          code: "budget_wait",
          attemptKey: request.callId,
        });
      }
    });
    const rows = await asSystem(reader.prisma).goalJournal.findMany({
      where: { goalId: input.goalId },
      select: { commandKey: true },
    });
    expect(rows.map(({ commandKey }) => commandKey).sort()).toEqual(
      [input.callId, second.callId].map((id) => `budget-denied:${id}`).sort(),
    );
  });

  // A deferred constraint trigger refuses the transaction only at COMMIT, after every statement
  // succeeded. Each file runs on its own copy of the migrated database and the trigger is dropped
  // in finally, so the refusal never leaves this test's database copy.
  it("fails at commit after the hold and usage row were written and commits nothing", async () => {
    const { input, service } = await serviceFixture();
    const owner = createDb(migrationUrl!);
    const system = asSystem(reader.prisma);
    await owner.prisma.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION goal_commit_failure_test() RETURNS trigger AS $$
      BEGIN
        IF NEW."callId" = '${input.callId}' THEN
          RAISE EXCEPTION 'simulated commit failure' USING ERRCODE = 'P0001';
        END IF;
        RETURN NULL;
      END $$ LANGUAGE plpgsql`);
    await owner.prisma.$executeRawUnsafe(`
      CREATE CONSTRAINT TRIGGER goal_commit_failure_test AFTER INSERT ON "goal_reservations"
      DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION goal_commit_failure_test()`);
    try {
      await expect(runAsTenant(input, () => service.reserve(input))).rejects.toThrow(
        /simulated commit failure/,
      );
    } finally {
      await owner.prisma.$executeRawUnsafe(
        'DROP TRIGGER IF EXISTS goal_commit_failure_test ON "goal_reservations"',
      );
      await owner.prisma.$executeRawUnsafe("DROP FUNCTION IF EXISTS goal_commit_failure_test()");
      await owner.prisma.$disconnect();
      await owner.pool.end();
    }
    const [counts] = await system.$queryRaw<[{ windows: bigint; holds: bigint; usage: bigint }]>`
      SELECT (SELECT count(*) FROM "goal_budget_windows" WHERE "goalId" = ${input.goalId}) AS windows,
        (SELECT count(*) FROM "goal_reservations" WHERE "goalId" = ${input.goalId}) AS holds,
        (SELECT count(*) FROM "usage_records" WHERE "callId" = ${input.callId}) AS usage
    `;
    expect(counts).toEqual({ windows: 0n, holds: 0n, usage: 0n });
    expect(await system.goalJournal.count({ where: { goalId: input.goalId } })).toBe(0);
    // Nothing committed, so the same call reserves again as a first attempt rather than a replay.
    await runAsTenant(input, async () => {
      expect(await service.reserve(input)).toMatchObject({
        code: "held",
        replayed: false,
        upperMicros: 4n,
        committedReservation: { callId: input.callId, committed: true },
      });
    });
  });

  it("fails at commit of a budget denial and records no prior denial", async () => {
    const { input, service } = await serviceFixture(0n);
    const owner = createDb(migrationUrl!);
    const system = asSystem(reader.prisma);
    const commandKey = `budget-denied:${input.callId}`;
    await owner.prisma.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION goal_denial_commit_failure_test() RETURNS trigger AS $$
      BEGIN
        IF NEW."goalId" = '${input.goalId}' AND NEW."commandKey" = '${commandKey}' THEN
          RAISE EXCEPTION 'simulated denial commit failure' USING ERRCODE = 'P0001';
        END IF;
        RETURN NULL;
      END $$ LANGUAGE plpgsql`);
    await owner.prisma.$executeRawUnsafe(`
      CREATE CONSTRAINT TRIGGER goal_denial_commit_failure_test AFTER INSERT ON "goal_journal"
      DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION goal_denial_commit_failure_test()`);
    try {
      await expect(runAsTenant(input, () => service.reserve(input))).rejects.toThrow(
        /simulated denial commit failure/,
      );
    } finally {
      await owner.prisma.$executeRawUnsafe(
        'DROP TRIGGER IF EXISTS goal_denial_commit_failure_test ON "goal_journal"',
      );
      await owner.prisma.$executeRawUnsafe(
        "DROP FUNCTION IF EXISTS goal_denial_commit_failure_test()",
      );
      await owner.prisma.$disconnect();
      await owner.pool.end();
    }
    const [counts] = await system.$queryRaw<[{ windows: bigint; holds: bigint }]>`
      SELECT (SELECT count(*) FROM "goal_budget_windows" WHERE "goalId" = ${input.goalId}) AS windows,
        (SELECT count(*) FROM "goal_reservations" WHERE "goalId" = ${input.goalId}) AS holds
    `;
    expect(counts).toEqual({ windows: 0n, holds: 0n });
    expect(await system.goalJournal.count({ where: { goalId: input.goalId } })).toBe(0);
    // The refused commit is not a prior denial: retrying records the denial once.
    await runAsTenant(input, async () => {
      expect(await service.reserve(input)).toMatchObject({
        code: "budget_wait",
        reason: "insufficient_budget",
        attemptKey: input.callId,
      });
    });
    expect(await system.goalJournal.count({ where: { goalId: input.goalId } })).toBe(1);
  });
});
