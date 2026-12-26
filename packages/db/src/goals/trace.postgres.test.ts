import { createHash, randomUUID } from "node:crypto";
import { ClientError } from "@rakazo/core";
import { stableJsonValue } from "@rakazo/core/node/approval-effect-key";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PrismaClient } from "../database/client.js";
import { createDb } from "../database/client.js";
import { asSystem, runAsSystem, runAsTenant } from "../database/row-security.js";
import { IsolationError } from "../database/scope.js";
import type { GoalTraceScope, GoalTraceStart } from "./trace.js";
import { traceGoal } from "./trace.js";

const databaseUrl = process.env.DATABASE_URL;
const describePostgres = process.env.VERIFY_DATABASE && databaseUrl ? describe : describe.skip;
const dest = { deliveryKey: "report@2", recipientKey: "recipient", channel: "external" };
const secret = "SECRET_trace_fixture";
const broken = (at: string, key: string, reason: string) => ({ kind: "broken", at, key, reason });
const missingDelivery = broken("delivery", "deliveryKey", "missing");
const missingApproval = broken("approval", "waitMessageId", "missing");
const unprovenInput = broken("input", "seq", "unproven");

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
    } = {},
  ) {
    const other = createDb(databaseUrl!);
    const query = () =>
      other.prisma.$transaction(
        async (tx) => {
          await tx.$executeRaw`SET TRANSACTION READ ONLY`;
          const traceTx = options.forbidQueries
            ? new Proxy(tx, {
                get() {
                  throw new Error("Trace queried before rejecting the scope");
                },
              })
            : tx;
          const result = await traceGoal(traceTx, scope, ...start);
          await options.afterRead?.(result);
          if (options.rollback) throw options.rollback;
          return options.afterRead ? traceGoal(tx, scope, ...start) : result;
        },
        { isolationLevel: "RepeatableRead", timeout: 20_000 },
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
      usage?: "none" | "wrong-user" | "wrong-space" | "speech" | "two";
      effect?: boolean;
      approval?: "card-only" | "recorded" | "wrong-version" | "wrong-hash" | "wrong-digest";
    } = {},
  ) {
    const scope = await goal(options.owner ?? (await member()));
    const { goalId, botId, userId, threadId } = scope;
    const anchor = { spaceId, botId, userId, threadId };
    const task = await system.task.create({
      data: { ...anchor, status: "queued", prompt: secret },
    });
    const addRun = () =>
      system.run.create({
        data: { ...anchor, taskId: task.id, status: "queued", trigger: "user" },
      });
    const { id: runId } = await addRun();
    await system.goalBatch.create({
      data: { goalId, batchId: "b1", runId, generation: 1n, state: "open" },
    });
    const effect =
      options.effect &&
      (await system.externalEffect.create({
        data: {
          runId,
          spaceId,
          kind: "send",
          status: "pending",
          request: { secret },
          idempotencyKey: goalId,
        },
      }));
    const message =
      options.approval &&
      (await system.message.create({
        data: {
          threadId,
          botId,
          runId,
          role: "bot",
          seq: 1,
          blocks: [
            {
              kind: "ask",
              text: secret,
              status: "answered",
              answer: "allow",
              selectedIds: ["allow"],
              actions: [{ id: "allow", label: "Approve" }],
            },
          ],
        },
      }));
    if (message) {
      await system.goalCheckpoint.create({
        data: {
          goalId,
          batchId: "b1",
          version: 1n,
          generation: 1n,
          stepKey: "wait",
          progress: {
            artifactRef: message.id,
            digest: options.approval === "wrong-digest" ? "other" : secret,
            inputs: ["brief@2"],
          },
        },
      });
      await system.goal.update({ where: { id: goalId }, data: { checkpointVersion: 1n } });
    }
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
        requestHash: secret,
        effectId: effect ? effect.id : null,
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
          commandKey: randomUUID(),
          revision: 2n,
          inputHash,
          actorKind: "member",
          disposition: "ready",
          subjectRef: "a1",
          reason: "approve",
          ruleVersion: options.approval === "wrong-version" ? "2" : "1",
        },
      });
    }
    if (effect)
      await system.externalEffect.update({
        where: { id: effect.id },
        data: { runId: (await addRun()).id },
      });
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
    await system.goalBudgetWindow.create({
      data: { goalId, startsAt, endsAt: new Date("2028-02-01"), currency: "USD", capMicros: 100n },
    });
    const callId = randomUUID();
    const state = options.reservation ?? "settled";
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
    const usage = {
      callId,
      runId,
      botId,
      userId: options.usage === "wrong-user" ? randomUUID() : userId,
      spaceId: options.usage === "wrong-space" ? otherSpace : spaceId,
      provider: "fixture",
      model: "test",
    };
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
      await system.usageRecord.create({ data: usage });
      if (options.usage === "two")
        await system.usageRecord.create({ data: { ...usage, callId: randomUUID() } });
    }
    return { scope, callId, outbox, runId };
  }

  it("locates a missing delivery on a visible goal", async () => {
    const scope = await goal(await member());
    await expect(read(scope, [dest])).resolves.toStrictEqual(missingDelivery);
  });

  it("rejects blank or missing lookup keys", async () => {
    const scope = await goal(await member());
    for (const keys of [[], [undefined, " "], [{ ...dest, channel: " " }]]) {
      const result = read(scope, keys as unknown as GoalTraceStart);
      await expect(result).rejects.toBeInstanceOf(ClientError);
      await expect(result).rejects.toMatchObject({ kind: "BAD_REQUEST" });
    }
  });

  it("returns missing for an unknown call without inspecting unrelated reservations", async () => {
    const { scope } = await seed();
    await expect(read(scope, [undefined, randomUUID()])).resolves.toStrictEqual(
      broken("reservation", "callId", "missing"),
    );
  });

  it("hides foreign and absent goals under tenant and system contexts", async () => {
    const scope = await goal(await member());
    const stranger = await member();
    for (const system of [false, true]) {
      for (const goalId of [scope.goalId, randomUUID()]) {
        const result = read({ ...stranger, goalId }, [dest], { system });
        await expect(result).rejects.toBeInstanceOf(IsolationError);
        await expect(result).rejects.toThrow(/^Resource not found$/);
      }
    }
  });

  it("stops at the receipt for a pending delivery and rejects an accepted row without receipt", async () => {
    const { scope, outbox } = await seed({ state: "pending" });
    await expect(read(scope, [dest])).resolves.toStrictEqual(
      broken("receipt", "receiptRef", "missing"),
    );
    await expect(
      system.goalOutbox.create({
        data: { ...outbox, deliveryKey: "missing-receipt", state: "accepted" },
      }),
    ).rejects.toThrow(/goal_outbox_receipt_check/);
  });

  it("verifies the T5 decision and stops at opaque input versions without exposing secrets", async () => {
    const { scope, callId } = await seed({ approval: "recorded" });
    const result = await read(scope, [dest, callId]);
    expect(result).toStrictEqual(unprovenInput);
    expect(JSON.stringify(result)).not.toMatch(
      /SECRET_|payloadHash|requestHash|payerRef|commandKey|intentRef|bodyRef|inputRef|stack/,
    );
  });

  it.each([
    ["card-only", missingApproval],
    ["wrong-version", broken("approval", "ruleVersion", "mismatch")],
    ["wrong-hash", broken("approval", "waitMessageId", "mismatch")],
    ["wrong-digest", broken("input", "seq", "mismatch")],
  ] as const)("rejects approval evidence with %s", async (approval, expected) => {
    const { scope, callId } = await seed({ approval });
    await expect(read(scope, [dest, callId])).resolves.toStrictEqual(expected);
  });

  it("does not borrow a sibling goal's approval or call", async () => {
    const owner = await member();
    const first = await seed({ owner });
    const second = await seed({ owner, approval: "recorded" });
    await expect(read(first.scope, [dest, first.callId])).resolves.toStrictEqual(missingApproval);
    await expect(read(second.scope, [dest, second.callId])).resolves.toStrictEqual(unprovenInput);
    await expect(read(first.scope, [dest, second.callId])).resolves.toStrictEqual(
      broken("reservation", "callId", "mismatch"),
    );
    await expect(read(first.scope, [{ ...dest, recipientKey: "other" }])).resolves.toStrictEqual(
      missingDelivery,
    );
    await expect(read(first.scope, [{ ...dest, channel: "other" }])).resolves.toStrictEqual(
      missingDelivery,
    );
  });

  it.each([
    ["grant epoch", { epoch: 2n }, broken("action", "grantEpoch", "mismatch")],
    ["generation", { generation: 2n }, broken("batch", "generation", "mismatch")],
    ["effect run", { effect: true }, broken("action", "effectId", "mismatch")],
  ] as const)("rejects inconsistent %s evidence", async (_name, options, result) => {
    const { scope } = await seed(options);
    await expect(read(scope, [dest])).resolves.toStrictEqual(result);
  });

  it.each(["unknown", "held", "released", "settled"])(
    "checks a %s call-only reservation",
    async (state) => {
      const { scope, callId } = await seed({ reservation: state });
      const expected =
        state === "settled"
          ? missingReverseDelivery
          : broken("reservation", "callId", state === "released" ? "mismatch" : "unsettled");
      await expect(read(scope, [undefined, callId])).resolves.toStrictEqual(expected);
    },
  );

  const missingReverseDelivery = broken("delivery", "deliveryKey", "unproven");

  it.each(["none", "speech", "wrong-user", "wrong-space"] as const)(
    "does not use %s as authorized usage",
    async (usage) => {
      const { scope, callId } = await seed({ usage });
      await expect(read(scope, [undefined, callId])).resolves.toStrictEqual(
        broken("usage", "callId", "missing"),
      );
    },
  );

  it("does not find a same-name sibling delivery or use its reservation", async () => {
    const owner = await member();
    const scope = await goal(owner);
    const sibling = await seed({ owner });
    await expect(read(scope, [dest])).resolves.toStrictEqual(missingDelivery);
    await expect(read(scope, [undefined, sibling.callId])).resolves.toStrictEqual(
      broken("reservation", "callId", "missing"),
    );
    await expect(read(scope, [dest, sibling.callId])).resolves.toStrictEqual(
      broken("reservation", "callId", "mismatch"),
    );
  });

  it("rejects a tenant scope for another member before querying", async () => {
    const tenant = await member();
    const scope = await goal(await member());
    const result = read(scope, [dest], { tenant, forbidQueries: true });
    await expect(result).rejects.toBeInstanceOf(IsolationError);
    await expect(result).rejects.toThrow(/^Resource not found$/);
  });

  it.each(["pausedAt", "deletingAt"] as const)(
    "hides a Space with %s in system context",
    async (field) => {
      const scope = await goal(await member());
      await expect(read(scope, [dest], { system: true })).resolves.toStrictEqual(missingDelivery);
      await system.space.update({ where: { id: spaceId }, data: { [field]: new Date() } });
      try {
        const result = read(scope, [dest], { system: true });
        await expect(result).rejects.toBeInstanceOf(IsolationError);
        await expect(result).rejects.toThrow(/^Resource not found$/);
      } finally {
        await system.space.update({ where: { id: spaceId }, data: { [field]: null } });
      }
    },
  );

  it("matches only the requested call when the same run has another measured call", async () => {
    const { scope, callId } = await seed({ usage: "two" });
    await expect(read(scope, [undefined, callId])).resolves.toStrictEqual(missingReverseDelivery);
  });

  it("rejects a batch run that now belongs to another private thread", async () => {
    const { scope, callId, runId } = await seed();
    const stranger = await member();
    await system.run.update({ where: { id: runId }, data: { threadId: stranger.threadId } });
    await expect(read(scope, [dest])).resolves.toStrictEqual(broken("batch", "runId", "mismatch"));
    await expect(read(scope, [undefined, callId])).resolves.toStrictEqual(
      broken("usage", "callId", "missing"),
    );
  });

  it("cannot select a call based on two usage records for the same run", async () => {
    const { scope } = await seed({ usage: "two" });
    await expect(read(scope, [dest])).resolves.toStrictEqual(missingApproval);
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
    await expect(read(scope, [key])).resolves.toStrictEqual(missingDelivery);
    await expect(
      read(scope, [key], {
        afterRead: async (result) => {
          expect(result).toStrictEqual(missingDelivery);
          await system.goalOutbox.create({ data: { ...outbox, ...key } });
        },
      }),
    ).resolves.toStrictEqual(missingDelivery);
    await expect(read(scope, [key], { rollback })).rejects.toBe(rollback);
    await expect(read(scope, [key])).resolves.toStrictEqual(missingApproval);
  });
});
