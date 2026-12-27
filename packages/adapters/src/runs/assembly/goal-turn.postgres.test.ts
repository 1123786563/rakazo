import { createHash, randomUUID } from "node:crypto";
import {
  createModels,
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
} from "@earendil-works/pi-ai";
import { deferred } from "@rakazo/core/test-async";
import type { PrismaClient } from "@rakazo/db";
import {
  asSystem,
  createDb,
  provisionMessagingIdentity,
  runAsSystem,
  runAsTenant,
} from "@rakazo/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { AuthorizedGoalTurn } from "./run-assembly.js";
import { runGoalTurn } from "./run-assembly.js";

const url = process.env.DATABASE_URL;
const describePostgres = process.env.VERIFY_DATABASE === "1" && url ? describe : describe.skip;
const source = "p1@2";
const batchId = "interpret";
const artifactRef = "fixture-private-draft";
const summary = "The input reports that the first milestone is complete.";

describePostgres("bounded goal model turn (PostgreSQL)", () => {
  const address = `goal-turn-${randomUUID()}@rakazo.test`;
  let db: ReturnType<typeof createDb>;
  let reader: ReturnType<typeof createDb>;
  let system: PrismaClient;
  let read: PrismaClient;
  let identity: Awaited<ReturnType<typeof provisionMessagingIdentity>>;
  let organizationId: string;
  let membershipId: string;
  let threadId: string;

  beforeAll(async () => {
    db = createDb(url!);
    reader = createDb(url!);
    system = asSystem(db.prisma);
    read = asSystem(reader.prisma);
    identity = await runAsSystem("goal turn fixture", () =>
      provisionMessagingIdentity(db.prisma, { provider: "email", address }),
    );
    const { spaceId, userId, botId } = identity;
    ({ organizationId } = await system.space.findUniqueOrThrow({ where: { id: spaceId } }));
    ({ id: membershipId } = await system.spaceMember.findFirstOrThrow({
      where: { spaceId, userId },
    }));
    const privateThread = await system.thread.findFirst({
      where: { memberBotId: botId, memberUserId: userId },
    });
    threadId = (
      privateThread ??
      (await system.thread.create({
        data: { spaceId, userId, memberBotId: botId, memberUserId: userId },
      }))
    ).id;
  });

  afterAll(async () => {
    if (identity) {
      await system.usageRecord.deleteMany({ where: { spaceId: identity.spaceId } });
      await system.goal.deleteMany({ where: { spaceId: identity.spaceId } });
      await system.messagingIdentity.deleteMany({ where: { address } });
      await system.organization.deleteMany({ where: { id: organizationId } });
      await system.user.deleteMany({ where: { id: identity.userId } });
    }
    for (const connection of [db, reader]) {
      if (!connection) continue;
      await connection.prisma.$disconnect();
      await connection.pool.end();
    }
  });

  async function fixture(options: { rollback?: boolean; capMicros?: bigint } = {}) {
    const goalId = randomUUID();
    const { spaceId, userId, botId } = identity;
    await system.goal.create({
      data: {
        id: goalId,
        creationKey: goalId,
        creationHash: "fixture-hash",
        ownerId: userId,
        membershipId,
        spaceId,
        botId,
        threadId,
        policyRef: "fixture-policy",
        instructionRef: "fixture-instruction",
      },
    });
    const binding = { spaceId, userId, botId, threadId };
    const task = await system.task.create({
      data: { ...binding, prompt: "goal work", status: "running" },
    });
    const run = await system.run.create({
      data: { ...binding, taskId: task.id, trigger: "goal", status: "running" },
    });
    await system.goalBatch.create({
      data: { goalId, batchId, runId: run.id, generation: 1n, state: "open" },
    });

    const models = createModels();
    const faux = fauxProvider({ models: [{ id: "offline-fixture" }] });
    models.setProvider(faux.provider);
    const model = faux.getModel();
    const [{ now }] = await read.$queryRaw<[{ now: Date }]>`SELECT now() AS now`;
    const callId = randomUUID();
    const context: Extract<AuthorizedGoalTurn, { kind: "interpret" }> = {
      kind: "interpret",
      source,
      stepKey: source,
      input: "The first milestone is complete.",
      systemPrompt: "Summarize the input in one sentence.",
      model,
      models,
      services: { executorDeps: { prisma: db.prisma } },
      budget: {
        goalId,
        callId,
        spaceId,
        userId,
        runId: run.id,
        provider: model.provider,
        model: model.id,
        fundingSource: "customer",
        payerRef: "fixture-payer",
        priceVersion: "fixture-price",
        upperMicros: 5n,
        window: {
          startsAt: new Date(now.getTime() - 86_400_000),
          endsAt: new Date(now.getTime() + 86_400_000),
          capMicros: options.capMicros ?? 10n,
          currency: "USD",
        },
      },
      payers: ["customer"],
      changedEvents: 1,
      idleHours: 0,
      limits: { maxOutputTokens: 128, timeoutMs: 5_000 },
      signal: new AbortController().signal,
      async commitCandidate(candidate) {
        await system.$transaction(async (tx) => {
          await tx.goal.update({ where: { id: goalId }, data: { checkpointVersion: 1n } });
          await tx.goalCheckpoint.create({
            data: {
              goalId,
              batchId,
              generation: 1n,
              version: 1n,
              stepKey: candidate.step.stepKey,
              progress: {
                artifactRef,
                digest: candidate.step.digest,
                producerCallId: candidate.producerCallId,
              },
            },
          });
          if (options.rollback) throw new Error("fixture rollback");
        });
      },
    };
    return {
      goalId,
      callId,
      context,
      faux,
      turn: (input: AuthorizedGoalTurn = context, steps = 1) =>
        runAsTenant({ spaceId, userId }, () => runGoalTurn(input, steps)),
      saved: () => read.goalCheckpoint.findMany({ where: { goalId } }),
      reservation: () => read.goalReservation.findUnique({ where: { callId } }),
      usage: () => read.usageRecord.findMany({ where: { callId } }),
      windows: () => read.goalBudgetWindow.findMany({ where: { goalId } }),
      journal: () => read.goalJournal.findMany({ where: { goalId } }),
      goal: () => read.goal.findUniqueOrThrow({ where: { id: goalId } }),
    };
  }

  type Fixture = Awaited<ReturnType<typeof fixture>>;

  async function expectNoBudgetWrites(f: Fixture) {
    expect(f.faux.state.callCount).toBe(0);
    expect(await f.reservation()).toBeNull();
    expect(await f.usage()).toEqual([]);
    expect(await f.journal()).toEqual([]);
    expect(await f.windows()).toEqual([]);
  }

  it("dispatches after consumption commits, releases the goal lock, and returns committed progress", async () => {
    const f = await fixture();
    const opened = deferred();
    const release = deferred();
    f.faux.setResponses([
      async (input) => {
        expect(
          input.messages.flatMap((message) =>
            message.role === "system" ? (message.toolsAdded ?? []) : [],
          ),
        ).toEqual([]);
        opened.resolve();
        await release.promise;
        return fauxAssistantMessage(summary);
      },
    ]);
    const pending = f.turn();
    const digest = createHash("sha256").update(summary).digest("hex");
    try {
      await Promise.race([
        opened.promise,
        pending.then(() => {
          throw new Error("Turn ended before opening the model");
        }),
      ]);
      expect(await f.reservation()).toMatchObject({ state: "unknown", upperMicros: 5n });
      expect(await f.usage()).toEqual([
        expect.objectContaining({
          callId: f.callId,
          runId: f.context.budget.runId,
          pricingVersion: f.context.budget.priceVersion,
          costUsd: null,
        }),
      ]);
      expect(await f.windows()).toEqual([
        expect.objectContaining({ heldMicros: 5n, spentMicros: 0n }),
      ]);
      const rows = await read.$transaction(
        (tx) => tx.$queryRaw`SELECT "id" FROM "goals" WHERE "id" = ${f.goalId} FOR UPDATE NOWAIT`,
      );
      expect(rows).toEqual([{ id: f.goalId }]);
      expect(await f.saved()).toEqual([]);
    } finally {
      release.resolve();
    }
    await expect(pending).resolves.toEqual({
      kind: "candidate",
      summary,
      step: { stepKey: source, digest },
      producerCallId: f.callId,
    });
    expect(await f.saved()).toEqual([
      expect.objectContaining({
        stepKey: source,
        progress: { artifactRef, digest, producerCallId: f.callId },
      }),
    ]);
    expect(f.faux.state.callCount).toBe(1);
  });

  it("never dispatches again for a replayed reservation", async () => {
    const f = await fixture();
    f.faux.setResponses([fauxAssistantMessage(summary), fauxAssistantMessage(summary)]);
    await expect(f.turn()).resolves.toMatchObject({ kind: "candidate" });
    const reservation = await f.reservation();
    const usage = await f.usage();
    expect(usage).toHaveLength(1);
    await expect(f.turn()).resolves.toEqual({
      kind: "wait",
      reason: "budget_wait",
      budgetReason: "uncommitted_reservation",
    });
    expect(f.faux.state.callCount).toBe(1);
    expect(await f.reservation()).toEqual(reservation);
    expect(await f.usage()).toEqual(usage);
  });

  it("stops unchanged, unauthorized, and invalid step limits before touching the budget", async () => {
    const f = await fixture();
    for (const kind of ["unchanged", "unauthorized"] as const) {
      await expect(f.turn({ kind })).resolves.toEqual({ kind: "wait", reason: kind });
    }
    await expect(f.turn({ ...f.context, changedEvents: 0 })).resolves.toEqual({
      kind: "wait",
      reason: "unchanged",
    });
    for (const limit of [0, -1, 1.5, Number.POSITIVE_INFINITY]) {
      await expect(f.turn(f.context, limit)).resolves.toEqual({
        kind: "wait",
        reason: "step_limit",
      });
    }
    await expectNoBudgetWrites(f);
  });

  it("rejects missing and invalid execution limits with no accounting writes", async () => {
    const f = await fixture();
    const goal = await f.goal();
    const valid = f.context.limits;
    for (const limits of [
      undefined,
      { ...valid, maxOutputTokens: 0 },
      { ...valid, maxOutputTokens: -1 },
      { ...valid, maxOutputTokens: 1.5 },
      { ...valid, timeoutMs: 0 },
      { ...valid, timeoutMs: -1 },
      { ...valid, timeoutMs: 1.5 },
      { ...valid, timeoutMs: 2_147_483_648 },
    ]) {
      const input = { ...f.context, limits } as typeof f.context;
      await expect(f.turn(input)).resolves.toEqual({ kind: "wait", reason: "no_permit" });
    }
    await expectNoBudgetWrites(f);
    expect(await f.goal()).toEqual(goal);
  });

  it("uses the snapshot of both trusted limits after the original values change", async () => {
    const f = await fixture();
    let tokensReads = 0;
    let timeoutReads = 0;
    const limits = {
      get maxOutputTokens() {
        return ++tokensReads === 1 ? 128 : 1;
      },
      get timeoutMs() {
        return ++timeoutReads === 1 ? 5_000 : 1;
      },
    };
    f.faux.setResponses([
      (_input, options) => {
        expect(options?.maxTokens).toBe(128);
        expect(options?.timeoutMs).toBe(5_000);
        return fauxAssistantMessage(summary);
      },
    ]);
    await expect(f.turn({ ...f.context, limits })).resolves.toMatchObject({ kind: "candidate" });
    expect([tokensReads, timeoutReads]).toEqual([1, 1]);
    expect(f.faux.state.callCount).toBe(1);
    expect(await f.reservation()).toMatchObject({ state: "unknown" });
    expect(await f.windows()).toEqual([
      expect.objectContaining({ heldMicros: 5n, spentMicros: 0n }),
    ]);
  });

  it("passes through the committed denial key and does not duplicate the journal", async () => {
    const f = await fixture({ capMicros: 4n });
    const before = await f.goal();
    for (const _ of [1, 2]) {
      await expect(f.turn()).resolves.toEqual({
        kind: "wait",
        reason: "budget_wait",
        budgetReason: "budget_wait",
        attemptKey: f.callId,
      });
    }
    expect(await f.journal()).toEqual([
      expect.objectContaining({
        commandKey: `budget-denied:${f.callId}`,
        reason: "insufficient_budget",
      }),
    ]);
    expect(await f.goal()).toEqual(before);
    expect(await f.windows()).toEqual([
      expect.objectContaining({ heldMicros: 0n, spentMicros: 0n }),
    ]);
    expect(await f.reservation()).toBeNull();
    expect(await f.usage()).toEqual([]);
    expect(f.faux.state.callCount).toBe(0);
  });

  it("waits without a call when the authorized window is closed", async () => {
    const f = await fixture();
    const { budget } = f.context;
    const closedWindow = {
      ...budget.window,
      endsAt: new Date(budget.window.startsAt.getTime() + 1000),
    };
    await expect(
      f.turn({ ...f.context, budget: { ...budget, window: closedWindow } }),
    ).resolves.toEqual({
      kind: "wait",
      reason: "budget_wait",
      budgetReason: "uncommitted_reservation",
    });
    expect(f.faux.state.callCount).toBe(0);
    expect(await f.reservation()).toBeNull();
    expect(await f.usage()).toEqual([]);
    expect(await f.journal()).toEqual([]);
  });

  it("rejects model and payer mismatches before reserving", async () => {
    const f = await fixture();
    await expect(
      f.turn({
        ...f.context,
        budget: { ...f.context.budget, provider: "different-provider" },
      }),
    ).resolves.toMatchObject({ kind: "wait", budgetReason: "reservation_mismatch" });
    await expect(f.turn({ ...f.context, payers: ["operator"] })).resolves.toMatchObject({
      kind: "wait",
      budgetReason: "payer_out_of_scope",
    });
    await expectNoBudgetWrites(f);
  });

  it("stops after the first model tool request", async () => {
    const f = await fixture();
    const reply = fauxAssistantMessage([fauxToolCall("send_message", { text: "fixture" })], {
      stopReason: "toolUse",
    });
    f.faux.setResponses([reply, reply]);
    await expect(f.turn()).resolves.toEqual({ kind: "wait", reason: "step_limit" });
    expect(f.faux.state.callCount).toBe(1);
    expect(f.faux.getPendingResponseCount()).toBe(1);
    expect(await f.saved()).toEqual([]);
  });

  it("propagates the candidate commit failure without leaving any progress", async () => {
    const f = await fixture({ rollback: true });
    f.faux.setResponses([fauxAssistantMessage(summary)]);
    await expect(f.turn()).rejects.toThrow("fixture rollback");
    expect(f.faux.state.callCount).toBe(1);
    expect(await f.reservation()).toMatchObject({ state: "unknown" });
    expect(await f.saved()).toEqual([]);
    expect((await f.goal()).checkpointVersion).toBe(0n);
  });

  it("binds the producer call to the permit even when the input and model claim a different ID", async () => {
    const f = await fixture();
    const fake = { producerCallId: "wrong-model-call" };
    const reply = { ...fauxAssistantMessage(JSON.stringify(fake)), ...fake };
    f.faux.setResponses([reply]);
    const input = { ...f.context, producerCallId: "wrong-input-call" };
    await expect(f.turn(input)).resolves.toMatchObject({
      kind: "candidate",
      producerCallId: f.callId,
    });
    expect(await f.saved()).toEqual([
      expect.objectContaining({
        progress: expect.objectContaining({ producerCallId: f.callId }),
      }),
    ]);
  });

  it("propagates D25's authorization rejection without dispatching", async () => {
    const f = await fixture();
    await expect(
      f.turn({
        ...f.context,
        budget: { ...f.context.budget, goalId: randomUUID() },
      }),
    ).rejects.toMatchObject({ kind: "NOT_FOUND", code: "not_found" });
    await expectNoBudgetWrites(f);
  });
});
