import { createHash, randomUUID } from "node:crypto";
import { goalJobKey } from "@rakazo/adapter-kit";
import { ClientError } from "@rakazo/core";
import { stableJsonValue } from "@rakazo/core/node/approval-effect-key";
import { goalActionRequestDigest } from "@rakazo/core/node/goal-action-key";
import {
  bindDeliveryAttemptIn,
  prepareDeliveryDestinationKeys,
} from "@rakazo/db/goal-delivery-attempt-binding";
import { wrapJobPayload } from "@rakazo/logging";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MEASURED_COST_SOURCE } from "../billing/usage.js";
import type { Prisma, PrismaClient } from "../database/client.js";
import { createDb } from "../database/client.js";
import { asSystem, runAsSystem, runAsTenant } from "../database/row-security.js";
import { IsolationError } from "../database/scope.js";
import type { GoalTraceScope, GoalTraceStart } from "../index.js";
import { createGoalBudgetService, traceGoal } from "../index.js";
import { provisionMessagingIdentity } from "../messaging/messaging.js";
import { commitGoalAnswerRunInput } from "../threads/thread-ask.js";
import { recordDeliveryReceiptIn } from "./delivery-receipt.js";
import { stageDeliveryIn } from "./outbox.js";

const databaseUrl = process.env.DATABASE_URL;
const migrationUrl = process.env.DATABASE_MIGRATION_URL;
const describePostgres = process.env.VERIFY_DATABASE && databaseUrl ? describe : describe.skip;
const dest = { deliveryKey: "report@2", recipientKey: "recipient", channel: "external" };
const deliveryStart = (delivery = dest, callId?: string): GoalTraceStart => ({
  kind: "delivery",
  delivery,
  callId,
});
const budgetStart = (attemptKey: string): GoalTraceStart => ({ kind: "budget_wait", attemptKey });
const secret = "SECRET_trace_fixture";
const broken = (at: string, key: string, reason: string) => ({ kind: "broken", at, key, reason });
const missingDelivery = broken("delivery", "deliveryKey", "missing");
const missingApproval = broken("approval", "waitMessageId", "missing");

describePostgres("traceGoal (PostgreSQL)", () => {
  const organizationId = randomUUID();
  const spaceId = randomUUID();
  const otherSpace = randomUUID();
  let db: ReturnType<typeof createDb>;
  let system: PrismaClient;

  beforeAll(async () => {
    db = createDb(databaseUrl!);
    system = asSystem(db.prisma, "trace fixtures");
    await system.organization.create({
      data: { id: organizationId, name: "Trace", slug: organizationId, createdAt: new Date() },
    });
    await system.space.createMany({
      data: [spaceId, otherSpace].map((id) => ({ id, organizationId, name: "Trace" })),
    });
  });

  const users: string[] = [];
  afterAll(async () => {
    if (!db) return;
    try {
      await system.goal.deleteMany({ where: { spaceId } });
      await system.usageRecord.deleteMany({ where: { spaceId: { in: [spaceId, otherSpace] } } });
      await system.speechCost.deleteMany({ where: { spaceId } });
      await system.organization.deleteMany({ where: { id: organizationId } });
      await system.user.deleteMany({ where: { id: { in: users } } });
    } finally {
      await db.prisma.$disconnect();
      await db.pool.end();
    }
  });

  async function member() {
    const userId = randomUUID();
    users.push(userId);
    await system.user.create({
      data: { id: userId, name: "Member", email: `${userId}@example.test` },
    });
    await system.member.create({
      data: { id: randomUUID(), organizationId, userId, role: "owner", createdAt: new Date() },
    });
    const membership = await system.spaceMember.create({
      data: {
        id: randomUUID(),
        organizationId,
        spaceId,
        userId,
        role: "owner",
        createdAt: new Date(),
      },
    });
    const bot = await system.bot.create({
      data: { spaceId, userId, name: "Planner", color: "blue" },
    });
    const thread = await system.thread.create({
      data: { spaceId, userId, memberBotId: bot.id, memberUserId: userId },
    });
    return { userId, spaceId, membershipId: membership.id, threadId: thread.id, botId: bot.id };
  }

  async function goal(owner: Awaited<ReturnType<typeof member>>) {
    const goalId = randomUUID();
    await system.goal.create({
      data: {
        spaceId,
        membershipId: owner.membershipId,
        threadId: owner.threadId,
        botId: owner.botId,
        id: goalId,
        ownerId: owner.userId,
        creationKey: goalId,
        creationHash: secret,
        instructionRef: secret,
        policyRef: secret,
      },
    });
    return { ...owner, goalId };
  }

  async function read(
    scope: GoalTraceScope,
    start: GoalTraceStart,
    options: {
      system?: boolean;
      afterRead?: (result: Awaited<ReturnType<typeof traceGoal>>) => Promise<void>;
      rollback?: Error;
      tenant?: Pick<GoalTraceScope, "userId" | "spaceId">;
      forbidQueries?: boolean;
      isolationLevel?: "ReadCommitted" | "RepeatableRead" | "Serializable";
      readOnly?: boolean;
    } = {},
  ) {
    const other = createDb(databaseUrl!);
    const query = () =>
      other.prisma.$transaction(
        async (tx) => {
          if (options.readOnly !== false) await tx.$executeRaw`SET TRANSACTION READ ONLY`;
          const traceTx = options.forbidQueries
            ? new Proxy(tx, {
                get() {
                  throw new Error("Trace queried before rejecting the scope");
                },
              })
            : tx;
          const result = await traceGoal(traceTx, scope, start);
          await options.afterRead?.(result);
          if (options.rollback) throw options.rollback;
          return options.afterRead ? traceGoal(tx, scope, start) : result;
        },
        { isolationLevel: options.isolationLevel ?? "RepeatableRead", timeout: 20_000 },
      );
    try {
      return await (options.system
        ? runAsSystem("trace authorization test", query)
        : runAsTenant(options.tenant ?? scope, query));
    } finally {
      await other.prisma.$disconnect();
      await other.pool.end();
    }
  }

  async function seed(
    options: {
      owner?: Awaited<ReturnType<typeof member>>;
      epoch?: bigint;
      generation?: bigint;
      state?: string;
      reservation?: string;
      omitReservation?: boolean;
      budgetRun?: boolean;
      usage?: "none" | "unmeasured" | "wrong-user" | "wrong-space" | "speech" | "two";
      effect?: "other-run" | "wrong-request";
      input?:
        | "length"
        | "seq"
        | "source"
        | "epoch"
        | "version"
        | "batch"
        | "generation"
        | "append"
        | "other-ref";
      producerMissing?: boolean;
      latestOther?: boolean;
      approval?:
        | "card-only"
        | "recorded"
        | "wrong-version"
        | "wrong-hash"
        | "wrong-digest"
        | "deny-row"
        | "system-row"
        | "idle-row"
        | "card-unanswered"
        | "card-denied"
        | "card-double"
        | "card-corrupt";
    } = {},
  ) {
    const scope = await goal(options.owner ?? (await member()));
    const { goalId, botId, userId, threadId } = scope;
    const callId = randomUUID();
    const secondCall = randomUUID();
    const commandKey = randomUUID();
    const anchor = { spaceId, botId, userId, threadId };
    const task = await system.task.create({
      data: { ...anchor, status: "queued", prompt: secret },
    });
    const addRun = (budgetRun = false) =>
      system.run.create({
        data: {
          ...anchor,
          taskId: task.id,
          status: budgetRun ? "running" : "queued",
          trigger: budgetRun ? "goal" : "user",
        },
      });
    const { id: runId } = await addRun(options.budgetRun);
    await system.goalBatch.create({
      data: { goalId, batchId: "b1", runId, generation: 1n, state: "open" },
    });
    const connection =
      options.approval &&
      (await system.connection.create({
        data: {
          spaceId,
          userId,
          connectorId: "mail",
          provider: "imap",
          displayName: "Feed",
          status: "connected",
        },
      }));
    const stagedBudget = options.budgetRun && connection;
    const request = stagedBudget
      ? {
          recipientKey: dest.recipientKey,
          inputs: [`${secret}@1`],
          connectionBindings: [{ sourceId: "brief", bindingRef: connection.id }],
        }
      : { secret };
    const effect = await system.externalEffect.create({
      data: {
        runId,
        spaceId,
        kind: "send",
        status: stagedBudget ? "approved" : "pending",
        request: options.effect === "wrong-request" ? { changed: true } : request,
        idempotencyKey: goalId,
      },
    });
    const ask = {
      kind: "ask",
      text: secret,
      approvalEffectId: effect.id,
      actions: [{ id: "allow", label: "Approve" }],
    };
    const allowedAsk = { ...ask, status: "answered", answer: "allow", selectedIds: ["allow"] };
    const blocks = {
      "card-unanswered": [{ ...ask, status: "pending" }],
      "card-denied": [{ ...allowedAsk, answer: "deny", selectedIds: ["deny"] }],
      "card-double": [allowedAsk, allowedAsk],
      "card-corrupt": [allowedAsk, "invalid block"],
    };
    const message =
      options.approval &&
      (await system.message.create({
        data: {
          threadId,
          botId,
          runId,
          role: "bot",
          seq: 1,
          blocks:
            options.approval in blocks
              ? blocks[options.approval as keyof typeof blocks]
              : [allowedAsk],
        },
      }));
    await system.goalAction.create({
      data: {
        goalId,
        actionId: "a1",
        batchId: "b1",
        grantEpoch: 1n,
        connectionVersion: 1n,
        expiresAt: new Date("2030-01-01"),
        state: "approved",
        intentRef: secret,
        waitMessageId: message ? message.id : null,
        requestHash: goalActionRequestDigest(request),
        effectId: effect.id,
      },
    });
    if (message && options.approval !== "card-only") {
      const inputHash = createHash("sha256")
        .update(
          stableJsonValue({
            kind: "goal.answer.v1",
            goalId,
            runId,
            messageId: message.id,
            actionId: "a1",
            approvalVersion: "1",
            previewDigest: secret,
            decision: options.approval === "wrong-hash" ? "deny" : "approve",
          }),
        )
        .digest("hex");
      await system.goalJournal.create({
        data: {
          goalId,
          commandKey,
          revision: 2n,
          inputHash,
          actorKind: options.approval === "system-row" ? "system" : "member",
          disposition: options.approval === "idle-row" ? "idle" : "ready",
          subjectRef: "a1",
          reason: options.approval === "deny-row" ? "deny" : "approve",
          ruleVersion: options.approval === "wrong-version" ? "2" : "1",
        },
      });
    }
    if (options.effect === "other-run") {
      await system.externalEffect.update({
        where: { id: effect.id },
        data: { runId: (await addRun()).id },
      });
    }
    const outbox = {
      ...dest,
      goalId,
      actionId: "a1",
      generation: options.generation ?? 1n,
      grantEpoch: options.epoch ?? 1n,
      payloadHash: secret,
      bodyRef: secret,
      notBefore: new Date("2030-01-01"),
      state: options.state ?? "accepted",
      receiptRef: options.state === "pending" ? null : "receipt",
    };
    await system.goalOutbox.create({ data: outbox });
    const startsAt = new Date("2028-01-01");
    if (!options.omitReservation) {
      await system.goalBudgetWindow.create({
        data: {
          goalId,
          startsAt,
          endsAt: new Date("2028-02-01"),
          currency: "USD",
          capMicros: 100n,
        },
      });
    }
    const state = options.reservation ?? "settled";
    if (!options.omitReservation)
      await system.goalReservation.create({
        data: {
          goalId,
          startsAt,
          callId,
          state,
          upperMicros: 10n,
          actualMicros: state === "settled" ? 1n : null,
          payerRef: secret,
          priceVersion: "1",
        },
      });
    if (options.usage === "two") {
      await system.goalReservation.create({
        data: {
          goalId,
          startsAt,
          callId: secondCall,
          state: "settled",
          upperMicros: 10n,
          actualMicros: 1n,
          payerRef: secret,
          priceVersion: "1",
        },
      });
    }
    if (message && connection) {
      // 「A30 与 D35 的证据设计」§2：C24 冻结 inputs、inputRefs 和 producerCallId。
      const append = options.input === "append";
      await system.goalSource.create({
        data: {
          goalId,
          sourceId: "brief",
          bindingRef: connection.id,
          epoch: 1n,
          mode: append ? "append" : "snapshot",
          enabled: true,
        },
      });
      if (options.input === "batch") {
        await system.goalBatch.create({
          data: { goalId, batchId: "b2", generation: 1n, state: "closed" },
        });
      }
      await system.goalInbox.create({
        data: {
          goalId,
          seq: 1n,
          sourceId: "brief",
          epoch: 1n,
          generation: options.input === "generation" ? 2n : 1n,
          eventKey: "event-1",
          inputRef: options.input === "other-ref" ? "other@2" : "brief@2",
          kind: "source",
          payloadHash: secret,
          sourceVersion: append ? null : 2n,
          state: "attached",
          batchId: options.input === "batch" ? "b2" : "b1",
        },
      });
      await system.goalCheckpoint.create({
        data: {
          goalId,
          batchId: "b1",
          version: 1n,
          generation: 1n,
          stepKey: "wait:a1",
          progress: {
            artifactRef: message.id,
            digest: options.approval === "wrong-digest" ? "other" : secret,
            inputs: ["brief@2"],
            inputRefs:
              options.input === "length"
                ? []
                : [
                    {
                      seq: options.input === "seq" ? "2" : "1",
                      sourceId: options.input === "source" ? "other" : "brief",
                      epoch: options.input === "epoch" ? "2" : "1",
                      sourceVersion: append ? null : options.input === "version" ? "3" : "2",
                    },
                  ],
            ...(options.producerMissing ? {} : { producerCallId: callId }),
          },
        },
      });
      if (options.latestOther) {
        await system.goalCheckpoint.create({
          data: {
            goalId,
            batchId: "b1",
            version: 2n,
            generation: 1n,
            stepKey: "later",
            progress: { artifactRef: "other", digest: "other", inputs: ["other@1"] },
          },
        });
      }
      await system.goal.update({
        where: { id: goalId },
        data: { checkpointVersion: options.latestOther ? 2n : 1n },
      });
    }
    const usage = {
      callId,
      runId,
      botId,
      userId: options.usage === "wrong-user" ? randomUUID() : userId,
      spaceId: options.usage === "wrong-space" ? otherSpace : spaceId,
      provider: "fixture",
      model: "test",
      costSource: options.usage === "unmeasured" ? null : MEASURED_COST_SOURCE,
    };
    let usageId: string | undefined;
    if (options.usage === "speech") {
      await system.speechCost.create({
        data: {
          id: randomUUID(),
          ...{ spaceId, userId, callId },
          provider: "fixture",
          operation: "tts",
          model: "test",
          unit: "character",
          accountedMicros: 1n,
          reservedMicros: 1n,
          microsPerUnit: 1,
          pricingSource: "fixture",
          pricingVersion: "1",
        },
      });
    } else if (options.usage !== "none") {
      usageId = (await system.usageRecord.create({ data: usage })).id;
      if (options.usage === "two")
        await system.usageRecord.create({ data: { ...usage, callId: secondCall } });
    }
    return { scope, callId, outbox, runId, secondCall, commandKey, usageId };
  }

  async function denyBudget(
    goalId: string,
    runId: string,
    attemptKey: string,
    reason = "insufficient_budget",
    actorKind = "system",
  ) {
    return system.goalJournal.create({
      data: {
        goalId,
        commandKey: `budget-denied:${attemptKey}`,
        inputHash: secret,
        actorKind,
        disposition: "idle",
        revision: 1n,
        reason,
        subjectRef: runId,
      },
    });
  }

  async function budgetRequest(approve = false) {
    const { scope, runId, callId } = await seed({
      omitReservation: true,
      budgetRun: true,
      usage: "none",
      ...(approve ? { approval: "recorded" as const } : {}),
    });
    const [{ now }] = await system.$queryRaw<[{ now: Date }]>`SELECT now() AS now`;
    const day = 86_400_000;
    const input = {
      ...scope,
      runId,
      callId,
      payerRef: organizationId,
      priceVersion: "fixture-v1",
      upperMicros: 4n,
      provider: "fixture",
      model: "test",
      fundingSource: "operator" as const,
      window: {
        startsAt: new Date(now.getTime() - day),
        endsAt: new Date(now.getTime() + day),
        capMicros: approve ? 10n : 0n,
        currency: "USD",
      },
    };
    const service = createGoalBudgetService(db.prisma);
    return {
      scope,
      input,
      service,
      reserve: () => runAsTenant(scope, () => service.reserve(input)),
    };
  }

  it("traces measured usage written by the budget service for the frozen call", async () => {
    const { scope, input, service, reserve } = await budgetRequest(true);
    await system.goal.update({ where: { id: scope.goalId }, data: { resultVersion: 1n } });
    await system.goalCheckpoint.create({
      data: {
        goalId: scope.goalId,
        batchId: "b1",
        generation: 1n,
        version: 2n,
        stepKey: "result@1",
        progress: { artifactRef: secret, digest: "result-digest" },
      },
    });
    const [staged] = await runAsTenant(scope, () =>
      db.prisma.$transaction((tx) =>
        stageDeliveryIn(
          tx,
          { goalId: scope.goalId, artifactRef: secret, version: "1" },
          { recipientKey: dest.recipientKey, channels: [dest.channel] },
          { actionId: "a1" },
        ),
      ),
    );
    expect(staged).toMatchObject({ code: "staged", state: "pending" });
    const { deliveryKey, recipientKey, channel } = staged!;
    const start = deliveryStart({ deliveryKey, recipientKey, channel }, input.callId);
    await expect(read(scope, start)).resolves.toStrictEqual(
      broken("receipt", "receiptRef", "missing"),
    );
    await system.goalOutbox.update({
      where: {
        goalId_deliveryKey_recipientKey_channel: {
          goalId: scope.goalId,
          deliveryKey,
          recipientKey,
          channel,
        },
      },
      data: { state: "accepted", receiptRef: "staged-receipt" },
    });
    await expect(reserve()).resolves.toMatchObject({
      committedReservation: { callId: input.callId, committed: true },
    });
    await expect(read(scope, start)).resolves.toStrictEqual(
      broken("reservation", "callId", "unsettled"),
    );
    await runAsTenant(scope, async () => {
      expect(await service.consume(input)).toBe(true);
      expect(await service.settle(input, 1n)).toMatchObject({ code: "settled" });
    });
    const usage = await system.usageRecord.findUniqueOrThrow({
      where: { callId: input.callId },
      select: { id: true, botId: true },
    });
    expect(usage.botId).toBeNull();
    await expect(read(scope, start)).resolves.toMatchObject({
      kind: "chain",
      delivery: { reference: "staged-receipt" },
      reservation: { op: "settled" },
      usage: { reference: usage.id, op: "measured" },
    });
  });

  it("reads a committed service denial without a reservation", async () => {
    const [{ role }] = await system.$queryRaw<[{ role: string }]>`SELECT current_user AS role`;
    expect(role).toBe("rakazo_app");
    const { scope, input, reserve } = await budgetRequest();
    const start = budgetStart(input.callId);
    await expect(read(scope, start)).resolves.toStrictEqual(
      broken("journal", "attemptKey", "missing"),
    );
    const denied = {
      code: "budget_wait",
      reason: "insufficient_budget",
      attemptKey: input.callId,
    };
    await expect(reserve()).resolves.toStrictEqual(denied);
    await expect(reserve()).resolves.toStrictEqual(denied);
    const rows = await system.goalJournal.findMany({
      where: { goalId: input.goalId, commandKey: `budget-denied:${input.callId}` },
    });
    expect(rows).toHaveLength(1);
    await expect(system.goalReservation.count({ where: { goalId: input.goalId } })).resolves.toBe(
      0,
    );
    await expect(read(scope, start)).resolves.toStrictEqual({
      kind: "budget_wait",
      attemptKey: input.callId,
      refusal: { at: rows[0]?.createdAt, reason: "insufficient_budget" },
    });
  });

  it.skipIf(!migrationUrl || migrationUrl === databaseUrl)(
    "has no trace when the service's denial transaction fails at commit",
    async () => {
      const { scope, input, reserve } = await budgetRequest();
      const admin = createDb(migrationUrl!);
      // The generated UUID limits the fault to this attempt in the isolated test database.
      try {
        await admin.prisma.$executeRawUnsafe(`
          CREATE FUNCTION goal_trace_fail_denial() RETURNS trigger AS $$
          BEGIN
            RAISE EXCEPTION 'trace denial commit failed' USING ERRCODE = 'P0001';
          END $$ LANGUAGE plpgsql`);
        await admin.prisma.$executeRawUnsafe(`
          CREATE CONSTRAINT TRIGGER goal_trace_fail_denial AFTER INSERT ON "goal_journal"
          DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
          WHEN (NEW."goalId" = '${input.goalId}')
          EXECUTE FUNCTION goal_trace_fail_denial()`);
        await expect(reserve()).rejects.toThrow(/trace denial commit failed/);
        await expect(read(scope, budgetStart(input.callId))).resolves.toStrictEqual(
          broken("journal", "attemptKey", "missing"),
        );
      } finally {
        try {
          await admin.prisma.$executeRawUnsafe(
            'DROP TRIGGER IF EXISTS goal_trace_fail_denial ON "goal_journal"',
          );
          await admin.prisma.$executeRawUnsafe("DROP FUNCTION IF EXISTS goal_trace_fail_denial()");
        } finally {
          await admin.prisma.$disconnect();
          await admin.pool.end();
        }
      }
      await expect(reserve()).resolves.toMatchObject({ code: "budget_wait" });
      await expect(read(scope, budgetStart(input.callId))).resolves.toMatchObject({
        kind: "budget_wait",
        attemptKey: input.callId,
      });
    },
  );

  it("ignores a member journal row using the budget denial key", async () => {
    const { scope, runId, callId } = await seed({ omitReservation: true, usage: "none" });
    await denyBudget(scope.goalId, runId, callId, "insufficient_budget", "member");
    await expect(read(scope, budgetStart(callId))).resolves.toStrictEqual(
      broken("journal", "attemptKey", "missing"),
    );
  });

  it("ignores a budget denial recorded for a different attempt key", async () => {
    const { scope, runId, callId } = await seed({ omitReservation: true, usage: "none" });
    await denyBudget(scope.goalId, runId, `${callId}-x`);
    await expect(read(scope, budgetStart(callId))).resolves.toStrictEqual(
      broken("journal", "attemptKey", "missing"),
    );
  });

  it("ignores a journal row with the budget denial key and an unrelated reason", async () => {
    const { scope, runId, callId } = await seed({ omitReservation: true, usage: "none" });
    await denyBudget(scope.goalId, runId, callId, "approve");
    await expect(read(scope, budgetStart(callId))).resolves.toStrictEqual(
      broken("journal", "attemptKey", "missing"),
    );
  });

  it("does not borrow a sibling's budget denial with the same key", async () => {
    const owner = await member();
    const { scope, runId, callId } = await seed({ owner });
    const sibling = await goal(owner);
    await denyBudget(sibling.goalId, runId, callId);
    await expect(read(scope, budgetStart(callId))).resolves.toStrictEqual(
      broken("journal", "attemptKey", "missing"),
    );
    await expect(read(sibling, budgetStart(callId))).resolves.toStrictEqual(
      broken("journal", "attemptKey", "mismatch"),
    );
  });

  it("hides a budget denial pointing to another member's run", async () => {
    const scope = await goal(await member());
    const { runId, callId } = await seed();
    await denyBudget(scope.goalId, runId, callId);
    for (const system of [false, true]) {
      const result = read(scope, budgetStart(callId), { system });
      await expect(result).rejects.toBeInstanceOf(IsolationError);
      await expect(result).rejects.toThrow(/^Resource not found$/);
    }
  });

  it("locates a missing delivery on a visible goal", async () => {
    const scope = await goal(await member());
    await expect(read(scope, deliveryStart())).resolves.toStrictEqual(missingDelivery);
  });

  it("rejects blank or missing lookup keys", async () => {
    const scope = await goal(await member());
    for (const keys of [[], [undefined, " "], deliveryStart({ ...dest, channel: " " })]) {
      const result = read(scope, keys as unknown as GoalTraceStart);
      await expect(result).rejects.toBeInstanceOf(ClientError);
      await expect(result).rejects.toMatchObject({ kind: "BAD_REQUEST" });
    }
  });

  it("rejects an unknown call without inspecting unrelated reservations", async () => {
    const { scope } = await seed({ approval: "recorded" });
    await expect(read(scope, deliveryStart(dest, randomUUID()))).resolves.toStrictEqual(
      broken("reservation", "callId", "mismatch"),
    );
  });

  it("hides foreign and absent goals under tenant and system contexts", async () => {
    const scope = await goal(await member());
    const stranger = await member();
    for (const system of [false, true]) {
      for (const goalId of [scope.goalId, randomUUID()]) {
        const result = read({ ...stranger, goalId }, deliveryStart(), { system });
        await expect(result).rejects.toBeInstanceOf(IsolationError);
        await expect(result).rejects.toThrow(/^Resource not found$/);
      }
    }
  });

  it("stops at the receipt for a pending delivery and rejects an accepted row without receipt", async () => {
    const { scope, outbox } = await seed({ state: "pending" });
    await expect(read(scope, deliveryStart())).resolves.toStrictEqual(
      broken("receipt", "receiptRef", "missing"),
    );
    await expect(
      system.goalOutbox.create({
        data: { ...outbox, deliveryKey: "missing-receipt", state: "accepted" },
      }),
    ).rejects.toThrow(/goal_outbox_receipt_check/);
  });

  it.each([{}, { latestOther: true }, { input: "append" as const }])(
    "traces the frozen chain with options %j",
    async (options) => {
      const { scope, callId, commandKey, usageId } = await seed({
        approval: "recorded",
        ...options,
      });
      const result = await read(scope, deliveryStart(dest, callId));
      expect(result).toMatchObject({
        kind: "chain",
        delivery: { op: "accepted", at: null, reference: "receipt" },
        action: { op: "approved", policyVersion: "1" },
        batch: { op: "open" },
        approval: { actor: "member", approvalVersion: "1", op: "approve" },
        inputs: [{ version: "brief@2", op: "attached" }],
        journal: [
          { commandKey, revision: "2", at: expect.any(Date), actor: "member", op: "approve" },
        ],
        reservation: { op: "settled" },
        usage: { op: "measured", reference: usageId },
      });
      expect(JSON.stringify(result)).not.toMatch(
        /SECRET_|payloadHash|requestHash|payerRef|intentRef|bodyRef|inputRef|stack/,
      );
    },
  );

  it.each([
    "length",
    "seq",
    "source",
    "epoch",
    "version",
    "batch",
    "generation",
    "other-ref",
  ] as const)("rejects inconsistent frozen input %s", async (input) => {
    const { scope, callId } = await seed({ approval: "recorded", input });
    await expect(read(scope, deliveryStart(dest, callId))).resolves.toStrictEqual(
      broken("input", "seq", input === "seq" ? "missing" : "mismatch"),
    );
  });

  it("does not use a second measured and settled call from the same run", async () => {
    const { scope, secondCall } = await seed({ approval: "recorded", usage: "two" });
    await expect(read(scope, deliveryStart(dest, secondCall))).resolves.toStrictEqual(
      broken("reservation", "callId", "mismatch"),
    );
  });

  it("requires a frozen producer call", async () => {
    const { scope, callId } = await seed({ approval: "recorded", producerMissing: true });
    await expect(read(scope, deliveryStart(dest, callId))).resolves.toStrictEqual(
      broken("reservation", "callId", "unproven"),
    );
  });

  it.each([
    ["deny-row", missingApproval],
    ["system-row", missingApproval],
    ["idle-row", missingApproval],
    ["card-unanswered", broken("approval", "waitMessageId", "mismatch")],
    ["card-denied", broken("approval", "waitMessageId", "mismatch")],
    ["card-double", broken("approval", "waitMessageId", "mismatch")],
    ["card-corrupt", broken("approval", "waitMessageId", "mismatch")],
    ["card-only", missingApproval],
    ["wrong-version", broken("approval", "ruleVersion", "mismatch")],
    ["wrong-hash", broken("approval", "waitMessageId", "mismatch")],
    ["wrong-digest", broken("input", "seq", "mismatch")],
  ] as const)("rejects approval evidence with %s", async (approval, expected) => {
    const { scope, callId } = await seed({ approval });
    await expect(read(scope, deliveryStart(dest, callId))).resolves.toStrictEqual(expected);
  });

  it("does not borrow a sibling goal's approval or call", async () => {
    const owner = await member();
    const first = await seed({ owner });
    const second = await seed({ owner, approval: "recorded" });
    await expect(read(first.scope, deliveryStart(dest, first.callId))).resolves.toStrictEqual(
      missingApproval,
    );
    await expect(read(second.scope, deliveryStart(dest, second.callId))).resolves.toMatchObject({
      kind: "chain",
    });
    await expect(read(first.scope, deliveryStart(dest, second.callId))).resolves.toStrictEqual(
      missingApproval,
    );
    await expect(
      read(first.scope, deliveryStart({ ...dest, recipientKey: "other" })),
    ).resolves.toStrictEqual(missingDelivery);
    await expect(
      read(first.scope, deliveryStart({ ...dest, channel: "other" })),
    ).resolves.toStrictEqual(missingDelivery);
  });

  it.each([
    ["grant epoch", { epoch: 2n }, broken("action", "grantEpoch", "mismatch")],
    ["generation", { generation: 2n }, broken("batch", "generation", "mismatch")],
    ["effect run", { effect: "other-run" as const }, broken("action", "effectId", "mismatch")],
    [
      "effect request",
      { effect: "wrong-request" as const },
      broken("action", "requestHash", "mismatch"),
    ],
  ] as const)("rejects inconsistent %s evidence", async (_name, options, result) => {
    const { scope } = await seed(options);
    await expect(read(scope, deliveryStart())).resolves.toStrictEqual(result);
  });

  it.each(["unknown", "held", "released", "settled"])(
    "checks a %s reservation from its delivery",
    async (state) => {
      const { scope, callId } = await seed({ reservation: state, approval: "recorded" });
      const result = read(scope, deliveryStart(dest, callId));
      if (state === "settled") {
        await expect(result).resolves.toMatchObject({ kind: "chain" });
      } else {
        await expect(result).resolves.toStrictEqual(
          broken("reservation", "callId", state === "released" ? "mismatch" : "unsettled"),
        );
      }
    },
  );

  it.each(["none", "speech", "wrong-user", "wrong-space", "unmeasured"] as const)(
    "does not use %s as authorized usage",
    async (usage) => {
      const { scope, callId } = await seed({ usage, approval: "recorded" });
      await expect(read(scope, deliveryStart(dest, callId))).resolves.toStrictEqual(
        broken("usage", "callId", "missing"),
      );
    },
  );

  it("does not find a same-name sibling delivery or use its reservation", async () => {
    const owner = await member();
    const scope = await goal(owner);
    const sibling = await seed({ owner });
    await expect(read(scope, deliveryStart())).resolves.toStrictEqual(missingDelivery);
    await expect(read(scope, deliveryStart(dest, sibling.callId))).resolves.toStrictEqual(
      missingDelivery,
    );
  });

  it("rejects a tenant scope for another member before querying", async () => {
    const tenant = await member();
    const scope = await goal(await member());
    const result = read(scope, deliveryStart(), { tenant, forbidQueries: true });
    await expect(result).rejects.toBeInstanceOf(IsolationError);
    await expect(result).rejects.toThrow(/^Resource not found$/);
  });

  it.each(["pausedAt", "deletingAt"] as const)(
    "hides a Space with %s in system context",
    async (field) => {
      const scope = await goal(await member());
      await expect(read(scope, deliveryStart(), { system: true })).resolves.toStrictEqual(
        missingDelivery,
      );
      await system.space.update({ where: { id: spaceId }, data: { [field]: new Date() } });
      try {
        const result = read(scope, deliveryStart(), { system: true });
        await expect(result).rejects.toBeInstanceOf(IsolationError);
        await expect(result).rejects.toThrow(/^Resource not found$/);
      } finally {
        await system.space.update({ where: { id: spaceId }, data: { [field]: null } });
      }
    },
  );

  it("matches only the requested call when the same run has another measured call", async () => {
    const { scope, usageId } = await seed({ usage: "two", approval: "recorded" });
    await expect(read(scope, deliveryStart())).resolves.toMatchObject({
      kind: "chain",
      usage: { reference: usageId },
    });
  });

  it("rejects a batch run that now belongs to another private thread", async () => {
    const { scope, callId, runId } = await seed();
    const stranger = await member();
    await system.run.update({ where: { id: runId }, data: { threadId: stranger.threadId } });
    await expect(read(scope, deliveryStart())).resolves.toStrictEqual(
      broken("batch", "runId", "mismatch"),
    );
    await expect(read(scope, deliveryStart(dest, callId))).resolves.toStrictEqual(
      broken("batch", "runId", "mismatch"),
    );
  });

  it("cannot select a call based on two usage records for the same run", async () => {
    const { scope } = await seed({ usage: "two" });
    await expect(read(scope, deliveryStart())).resolves.toStrictEqual(missingApproval);
  });

  it("requires a read-only transaction with a consistent snapshot", async () => {
    const { scope } = await seed();
    const start = deliveryStart();
    await expect(read(scope, start, { isolationLevel: "ReadCommitted" })).rejects.toThrow(
      "Goal trace requires a read-only, consistent snapshot.",
    );
    await expect(read(scope, start, { readOnly: false })).rejects.toThrow(
      "Goal trace requires a read-only, consistent snapshot.",
    );
    await expect(read(scope, start, { isolationLevel: "Serializable" })).resolves.toBeDefined();
  });

  it("keeps a read-only snapshot after a writer commits and leaves no uncommitted evidence", async () => {
    const { scope, outbox } = await seed();
    const key = { ...dest, deliveryKey: "snapshot" };
    const rollback = new Error("fixture rollback");
    await expect(
      system.$transaction(async (tx) => {
        await tx.goalOutbox.create({ data: { ...outbox, ...key } });
        throw rollback;
      }),
    ).rejects.toBe(rollback);
    await expect(read(scope, deliveryStart(key))).resolves.toStrictEqual(missingDelivery);
    await expect(
      read(scope, deliveryStart(key), {
        afterRead: async (result) => {
          expect(result).toStrictEqual(missingDelivery);
          await system.goalOutbox.create({ data: { ...outbox, ...key } });
        },
      }),
    ).resolves.toStrictEqual(missingDelivery);
    await expect(read(scope, deliveryStart(key), { rollback })).rejects.toBe(rollback);
    await expect(read(scope, deliveryStart(key))).resolves.toStrictEqual(missingApproval);
  });
});

describePostgres("goal delivery receipts (PostgreSQL)", () => {
  let db: ReturnType<typeof createDb>;
  let second: ReturnType<typeof createDb>;

  beforeAll(() => {
    db = createDb(databaseUrl!, { encryptContent: true });
    second = createDb(databaseUrl!);
  });

  afterAll(async () => {
    for (const connection of [second, db]) {
      await connection?.prisma.$disconnect();
      await connection?.pool.end();
    }
  });

  async function setup({ bound = true, legacy = false, trace = false } = {}) {
    const goalId = randomUUID();
    const address = `receipt-${goalId}@example.test`;
    const chat = await runAsSystem("delivery receipt fixture", () =>
      provisionMessagingIdentity(db.prisma, { provider: "email", address }),
    );
    const system = asSystem(db.prisma);
    const member = await system.spaceMember.findFirstOrThrow({
      where: { spaceId: chat.spaceId, userId: chat.userId },
    });
    const identity = await system.messagingIdentity.findFirstOrThrow({
      where: { botId: chat.botId, userId: chat.userId },
    });
    const thread = await system.thread.upsert({
      where: { memberBotId_memberUserId: { memberBotId: chat.botId, memberUserId: chat.userId } },
      create: {
        spaceId: chat.spaceId,
        userId: chat.userId,
        memberBotId: chat.botId,
        memberUserId: chat.userId,
      },
      update: {},
    });
    const destination = {
      id: identity.id,
      address,
      provider: identity.provider,
      installationId: identity.installationId,
    };
    const artifactRef = randomUUID();
    const version = "4";
    const attachment = `${artifactRef}@${version}`;
    const bindingRef = randomUUID();
    const request = {
      destination,
      recipientKey: identity.id,
      attachment,
      audience: "owner",
      inputs: [attachment],
      connectionBindings: [{ sourceId: "mail", bindingRef }],
    };
    const generation = 8n;
    const grantEpoch = 9n;
    const effectId = randomUUID();
    const leaseUntil = new Date(Date.now() + 300_000);
    const callId = randomUUID();
    const anchor = {
      spaceId: chat.spaceId,
      botId: chat.botId,
      userId: chat.userId,
      threadId: thread.id,
    };
    const run = await system.$transaction(async (tx) => {
      await tx.goal.create({
        data: {
          id: goalId,
          spaceId: anchor.spaceId,
          ownerId: anchor.userId,
          membershipId: member.id,
          botId: anchor.botId,
          threadId: anchor.threadId,
          creationKey: goalId,
          creationHash: "hash",
          instructionRef: "instruction",
          policyRef: "policy",
          generation,
          grantEpoch,
          revision: 4n,
        },
      });
      await tx.connection.create({
        data: {
          id: bindingRef,
          spaceId: chat.spaceId,
          userId: chat.userId,
          connectorId: "mail",
          provider: "imap",
          displayName: "Mail",
          status: "connected",
        },
      });
      await tx.goalSource.create({
        data: { goalId, sourceId: "mail", mode: "append", bindingRef },
      });
      const task = await tx.task.create({
        data: { ...anchor, prompt: "Send a sample", status: "queued" },
      });
      const run = await tx.run.create({
        data: { ...anchor, taskId: task.id, status: "running", trigger: "goal" },
      });
      await tx.goalBatch.create({
        data: { goalId, batchId: "b1", runId: run.id, state: "open", generation },
      });
      return run;
    });
    if (trace) {
      const [{ now }] = await system.$queryRaw<[{ now: Date }]>`SELECT now() AS now`;
      const { organizationId } = await system.space.findUniqueOrThrow({
        where: { id: chat.spaceId },
      });
      const budget = createGoalBudgetService(db.prisma);
      const input = {
        ...anchor,
        goalId,
        runId: run.id,
        callId,
        payerRef: organizationId,
        priceVersion: "1",
        upperMicros: 4n,
        provider: "fixture",
        model: "test",
        fundingSource: "operator" as const,
        window: {
          startsAt: new Date(now.getTime() - 60_000),
          endsAt: leaseUntil,
          capMicros: 10n,
          currency: "USD",
        },
      };
      await runAsTenant(anchor, async () => {
        expect(await budget.reserve(input)).toMatchObject({
          committedReservation: { committed: true },
        });
        expect(await budget.consume(input)).toBe(true);
        expect(await budget.settle(input, 1n)).toMatchObject({ code: "settled" });
      });
    }
    const { claim, channel, other } = await system.$transaction(async (tx) => {
      const stage = async (
        actionId: string,
        version: string,
        artifactRef: string,
        effectId: string,
      ) => {
        const attachment = `${artifactRef}@${version}`;
        const request = {
          destination,
          recipientKey: identity.id,
          attachment,
          audience: "owner",
          inputs: [attachment],
          connectionBindings: [{ sourceId: "mail", bindingRef }],
        };
        const pending = trace && actionId === "a1";
        await tx.externalEffect.create({
          data: {
            id: effectId,
            spaceId: anchor.spaceId,
            runId: run.id,
            kind: "send",
            status: pending ? "intended" : "approved",
            idempotencyKey: effectId,
            request,
          },
        });
        const card = pending
          ? await tx.message.create({
              data: {
                threadId: thread.id,
                botId: chat.botId,
                runId: run.id,
                role: "bot",
                seq: 1,
                blocks: [
                  {
                    kind: "ask",
                    text: "Send?",
                    status: "pending",
                    approvalEffectId: effectId,
                    actions: [{ id: "allow", label: "Approve" }],
                  },
                ],
              },
            })
          : null;
        await tx.goalAction.create({
          data: {
            goalId,
            batchId: "b1",
            actionId,
            state: pending ? "pending" : "approved",
            waitMessageId: card?.id,
            intentRef: card?.id,
            effectId,
            requestHash: goalActionRequestDigest(request),
            grantEpoch,
            connectionVersion: 1n,
            attempt: 7n,
            expiresAt: leaseUntil,
          },
        });
        if (card) {
          await tx.goal.update({ where: { id: goalId }, data: { phase: "waiting_input" } });
          await tx.run.update({ where: { id: run.id }, data: { status: "waiting_input" } });
          await tx.goalInbox.create({
            data: {
              goalId,
              seq: 1n,
              sourceId: "mail",
              epoch: 1n,
              generation,
              eventKey: callId,
              inputRef: attachment,
              kind: "source",
              payloadHash: callId,
              state: "attached",
              batchId: "b1",
            },
          });
          await tx.goalCheckpoint.create({
            data: {
              goalId,
              batchId: "b1",
              generation,
              version: 5n,
              stepKey: "wait:a1",
              progress: {
                artifactRef: card.id,
                digest: card.id,
                inputs: [attachment],
                inputRefs: [{ seq: "1", sourceId: "mail", epoch: "1", sourceVersion: null }],
                connectionBindings: request.connectionBindings,
                producerCallId: callId,
              },
            },
          });
          await runAsTenant(anchor, () =>
            commitGoalAnswerRunInput(
              tx,
              {
                ...anchor,
                goalJobKey,
                jobs: {
                  async cancelIn(tx, key) {
                    await tx.$executeRawUnsafe("SELECT graphile_worker.remove_job($1::text)", key);
                  },
                  async enqueueIn(tx, job) {
                    await tx.$executeRawUnsafe(
                      "SELECT graphile_worker.add_job($1::text, $2::json, run_at => $3::timestamptz, job_key => $4::text)",
                      job.name,
                      JSON.stringify(wrapJobPayload(job.payload)),
                      job.availableAt,
                      job.replaceKey,
                    );
                  },
                },
              },
              {
                goalId,
                runId: run.id,
                messageId: card.id,
                actionId,
                commandId: randomUUID(),
                approvalVersion: grantEpoch.toString(),
                previewDigest: card.id,
                decision: "approve",
              },
            ),
          );
        }
        const body = "approved-body";
        const digest = createHash("sha256").update(body).digest("hex");
        await tx.artifact.create({
          data: {
            id: artifactRef,
            spaceId: chat.spaceId,
            botId: chat.botId,
            userId: chat.userId,
            memberUserId: chat.userId,
            runId: run.id,
            name: "result.txt",
            mimeType: "text/plain",
            size: Buffer.byteLength(body),
            hash: digest,
            storageKey: artifactRef,
          },
        });
        // A result counter starts at zero and advances one version per publication.
        for (let current = version === "4" ? 4n : 1n; current <= BigInt(version); current++) {
          await tx.goal.update({ where: { id: goalId }, data: { resultVersion: current } });
        }
        await tx.goalCheckpoint.create({
          data: {
            goalId,
            batchId: "b1",
            generation,
            version: BigInt(version),
            stepKey: `result@${version}`,
            progress: { artifactRef, digest },
          },
        });
        await tx.goal.update({
          where: { id: goalId },
          data: { checkpointVersion: BigInt(version) },
        });
        const [staged] = await stageDeliveryIn(
          tx,
          { goalId, artifactRef, version },
          { recipientKey: identity.id, channels: ["external"] },
          { actionId },
        );
        if (!staged) throw new Error("Missing fixture delivery");
        return staged;
      };
      const other = await stage("earlier", "3", randomUUID(), randomUUID());
      const staged = await stage("a1", version, artifactRef, effectId);
      await tx.goalBatch.update({
        where: { goalId_batchId: { goalId, batchId: "b1" } },
        data: { state: "closed" },
      });
      await tx.$executeRaw`
        UPDATE goal_outbox SET state = 'sending', attempt = 1, "leaseUntil" = ${leaseUntil}
        WHERE "goalId" = ${goalId} AND "deliveryKey" = ${staged.deliveryKey}
      `;
      return {
        other,
        claim: {
          goalId,
          deliveryKey: staged.deliveryKey,
          recipientKey: identity.id,
          channel: "external",
          generation,
          grantEpoch,
          attempt: 1n,
          actionId: "a1",
          actionAttempt: 7n,
          effectId,
          leaseUntil,
          payloadHash: staged.payloadHash,
          bodyRef: staged.bodyRef,
          requestHash: goalActionRequestDigest(request),
          connectionVersion: 1n,
        },
        channel: { id: randomUUID(), kind: "dm" as const, identityId: identity.id },
      };
    });
    const keys = await runAsSystem("prepare destination proof", () =>
      prepareDeliveryDestinationKeys(db.prisma, chat.spaceId, "write"),
    );
    await system.$transaction(async (tx) => {
      const enqueue = async () => {
        const row = await tx.messagingOutbound.create({
          data: {
            ...channel,
            idempotencyKey: `goal-delivery:${claim.deliveryKey}`,
            body: "sample",
          },
        });
        return row.id;
      };
      if (legacy) {
        const id = await enqueue();
        const {
          goalId,
          deliveryKey,
          recipientKey,
          channel,
          generation,
          grantEpoch,
          attempt,
          actionId,
          actionAttempt,
          effectId,
        } = claim;
        await tx.$executeRaw`
        INSERT INTO goal_delivery_attempt_bindings (
          "channelRowId", "goalId", "deliveryKey", "recipientKey", channel,
          generation, "grantEpoch", attempt, "actionId", "actionAttempt", "effectId"
        ) VALUES (
          ${id}, ${goalId}, ${deliveryKey}, ${recipientKey}, ${channel},
          ${generation}, ${grantEpoch}, ${attempt}, ${actionId}, ${actionAttempt}, ${effectId}
        )
      `;
      } else if (bound) {
        expect(await bindDeliveryAttemptIn(tx, claim, channel, destination, enqueue, keys)).toBe(
          "bound",
        );
      } else {
        await enqueue();
      }
    });
    return {
      other,
      claim,
      channel,
      keys,
      callId,
      proof: { destination, providerHandle: `receipt-${goalId}`, status: "confirmed" as const },
      session: { spaceId: chat.spaceId, userId: chat.userId },
    };
  }

  type Fixture = Awaited<ReturnType<typeof setup>>;
  type Proof = Parameters<typeof recordDeliveryReceiptIn>[2];

  const channelWhere = (fixture: Fixture) => ({ id: fixture.channel.id });
  const outboxWhere = ({ claim }: Fixture) => ({
    goalId_deliveryKey_recipientKey_channel: {
      goalId: claim.goalId,
      deliveryKey: claim.deliveryKey,
      recipientKey: claim.recipientKey,
      channel: claim.channel,
    },
  });

  function _read(fixture: Fixture) {
    return asSystem(second.prisma).goalOutbox.findUniqueOrThrow({ where: outboxWhere(fixture) });
  }

  function persistChannelEvidence(
    fixture: Fixture,
    overrides: Prisma.MessagingOutboundUpdateInput = {},
  ) {
    return asSystem(db.prisma).messagingOutbound.update({
      where: channelWhere(fixture),
      data: {
        status: "sent",
        provider: fixture.proof.destination.provider,
        providerHandle: fixture.proof.providerHandle,
        deliveryStatus: "delivered",
        deliveredAt: new Date("2026-01-01T00:00:00Z"),
        ...overrides,
      },
    });
  }

  function record(fixture: Fixture, proof: Proof = fixture.proof) {
    return asSystem(db.prisma).$transaction((tx) =>
      recordDeliveryReceiptIn(tx, fixture.channel.id, proof, fixture.keys),
    );
  }

  it("traces a real approval and receipt for the measured producer call", async () => {
    const fixture = await setup({ trace: true });
    await persistChannelEvidence(fixture);
    expect(await record(fixture)).toBe("applied");
    const { goalId, deliveryKey, recipientKey, channel } = fixture.claim;
    const result = await runAsTenant(fixture.session, () =>
      second.prisma.$transaction(
        async (tx) => {
          await tx.$executeRaw`SET TRANSACTION READ ONLY`;
          return traceGoal(
            tx,
            { ...fixture.session, goalId },
            {
              kind: "delivery",
              delivery: { deliveryKey, recipientKey, channel },
              callId: fixture.callId,
            },
          );
        },
        { isolationLevel: "RepeatableRead" },
      ),
    );
    expect(result).toMatchObject({
      kind: "chain",
      reservation: { op: "settled" },
      usage: { op: "measured" },
    });
  });
});
