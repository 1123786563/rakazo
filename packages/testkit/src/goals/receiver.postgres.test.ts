import { createHash, randomUUID } from "node:crypto";
import type { MessagingSurface } from "@rakazo/adapter-kit";
import { goalJobKey, RetryJobLaterError } from "@rakazo/adapter-kit";
import { createRunRuntime, GraphileJobPublisher } from "@rakazo/adapters";
import { stableJsonValue } from "@rakazo/core/node/approval-effect-key";
import { goalActionRequestDigest } from "@rakazo/core/node/goal-action-key";
import type { PrismaClient } from "@rakazo/db";
import {
  asSystem,
  createDb,
  MEASURED_COST_SOURCE,
  provisionMessagingIdentity,
  runAsSystem,
  stageDeliveryIn,
  traceGoal,
} from "@rakazo/db";
import { describe, expect, it, vi } from "vitest";

type Delivery = {
  goalId: string;
  deliveryKey: string;
  recipientKey: string;
  channel: string;
  actionId: string;
  attempt: bigint;
  generation: bigint;
};

const destination = { deliveryKey: "report@2", recipientKey: "fixture", channel: "external" };
const original = {
  ...destination,
  goalId: "goal",
  actionId: "action",
  attempt: 1n,
  generation: 1n,
};

function localReceiver() {
  const effects: { delivery: Delivery; receiptRef: string; dedupUntil: number }[] = [];
  let now = 0;
  const sameDestination = (left: Delivery, right: Delivery) =>
    left.goalId === right.goalId &&
    left.deliveryKey === right.deliveryKey &&
    left.recipientKey === right.recipientKey &&
    left.channel === right.channel;

  return {
    expireDedup: () => {
      now = 1;
    },
    lookup: (key: Delivery) => effects.filter(({ delivery }) => sameDestination(delivery, key)),
    send(
      delivery: Delivery,
      {
        disconnect,
        dedup,
      }: {
        disconnect?: "before" | "after";
        dedup: boolean;
      },
    ) {
      if (disconnect === "before") throw new Error("Disconnected before acceptance");
      const prior =
        dedup &&
        effects.find(
          (entry) => now < entry.dedupUntil && sameDestination(entry.delivery, delivery),
        );
      const receiptRef = prior ? prior.receiptRef : randomUUID();
      if (!prior) effects.push({ delivery: { ...delivery }, receiptRef, dedupUntil: now + 1 });
      if (disconnect === "after") throw new Error("Disconnected after acceptance");
      return receiptRef;
    },
  };
}

describe("J07 local receiver controls", () => {
  it("records nothing before acceptance and finds the original receipt by full destination", () => {
    const receiver = localReceiver();
    expect(() => receiver.send(original, { disconnect: "before", dedup: true })).toThrow();
    expect(receiver.lookup(original)).toHaveLength(0);
    expect(() => receiver.send(original, { disconnect: "after", dedup: true })).toThrow();
    for (const key of ["goalId", "deliveryKey", "recipientKey", "channel"] as const) {
      receiver.send({ ...original, [key]: "other" }, { dedup: false });
    }
    const [effect] = receiver.lookup(original);
    expect(effect?.delivery).toEqual(original);
    expect(receiver.send(original, { dedup: true })).toBe(effect?.receiptRef);
    expect(receiver.lookup(original)).toHaveLength(1);
  });

  it.each([{ blindControl: true }, { blindControl: false }])(
    "observes a second raw effect on direct replay with blindControl=$blindControl",
    ({ blindControl }) => {
      const receiver = localReceiver();
      expect(() => receiver.send(original, { disconnect: "after", dedup: true })).toThrow();
      const first = receiver.lookup(original);
      expect(first).toHaveLength(1);
      if (!blindControl) receiver.expireDedup();
      const replay = receiver.send({ ...original, attempt: 2n }, { dedup: !blindControl });
      const effects = receiver.lookup(original);
      expect(effects).toHaveLength(2);
      expect(replay).not.toBe(first[0]?.receiptRef);
      expect(effects[1]?.delivery.attempt).toBe(2n);
    },
  );
});

const databaseUrl = process.env.VERIFY_DATABASE === "1" && process.env.DATABASE_URL;
const postgres = databaseUrl ? it : it.skip;

postgres(
  "commits the receiver effect before losing the response and deduplicates a retry",
  async () => {
    const ownerUrl = process.env.DATABASE_MIGRATION_URL;
    if (!databaseUrl || !ownerUrl) throw new Error("J07 requires the integration database");
    const owner = createDb(ownerUrl);
    const table = `j07_receiver_${randomUUID().replaceAll("-", "")}`;
    const key = JSON.stringify([
      original.goalId,
      original.deliveryKey,
      original.recipientKey,
      original.channel,
    ]);
    const transport = await owner.pool.connect();
    try {
      await transport.query(
        `CREATE TABLE "${table}" (delivery_key text PRIMARY KEY, receipt uuid NOT NULL)`,
      );
      const lookup = async () =>
        (
          await owner.pool.query<{ receipt: string }>(
            `SELECT receipt FROM "${table}" WHERE delivery_key = $1`,
            [key],
          )
        ).rows;

      const send = async (disconnect: "before" | "after" | undefined) => {
        if (disconnect === "before") throw new Error("Disconnected before acceptance");
        await transport.query(
          `INSERT INTO "${table}" (delivery_key, receipt) VALUES ($1, $2)
         ON CONFLICT (delivery_key) DO NOTHING`,
          [key, randomUUID()],
        );
        if (disconnect === "after") throw new Error("Disconnected after acceptance");
        return lookup();
      };

      await expect(send("before")).rejects.toThrow("Disconnected before acceptance");
      expect(await lookup()).toEqual([]);
      await expect(send("after")).rejects.toThrow("Disconnected after acceptance");
      const committed = await lookup();
      expect(committed).toEqual([{ receipt: expect.any(String) }]);
      await expect(send(undefined)).resolves.toEqual(committed);
      expect(await lookup()).toEqual(committed);
    } finally {
      try {
        await transport.query(`DROP TABLE IF EXISTS "${table}"`);
      } finally {
        transport.release();
        await owner.prisma.$disconnect();
        await owner.pool.end();
      }
    }
  },
);

postgres(
  "reads committed J07 evidence by destination, action and explicit producer call",
  async () => {
    if (!databaseUrl) throw new Error("J07 requires the integration database");
    const writer = createDb(databaseUrl);
    const reader = createDb(databaseUrl);
    const system = asSystem(writer.prisma, "J07 fixture");
    const userId = randomUUID();
    const spaceId = randomUUID();
    const organizationId = randomUUID();
    const goalId = randomUUID();
    const batchId = "batch";
    const digest = "fixture-preview";
    const producerCallId = randomUUID();
    const otherCallId = randomUUID();
    const commandId = randomUUID();
    const sourceId = "brief";
    const stepKey = `wait:${original.actionId}`;
    const delivery = { ...original, goalId };
    const receiver = localReceiver();
    const rollback = new Error("Fixture rollback");

    try {
      const { runId, messageId } = await runAsSystem("J07 synthetic evidence", () =>
        writer.prisma.$transaction(async (tx) => {
          await tx.organization.create({
            data: { id: organizationId, slug: organizationId, name: "J07", createdAt: new Date() },
          });
          await tx.user.create({
            data: { id: userId, name: "Member", email: `${userId}@example.test` },
          });
          await tx.space.create({ data: { id: spaceId, organizationId, name: "J07" } });
          await tx.member.create({
            data: {
              id: randomUUID(),
              organizationId,
              userId,
              role: "owner",
              createdAt: new Date(),
            },
          });
          const membership = await tx.spaceMember.create({
            data: {
              id: randomUUID(),
              organizationId,
              spaceId,
              userId,
              role: "owner",
              createdAt: new Date(),
            },
          });
          const { id: botId } = await tx.bot.create({
            data: { spaceId, userId, name: "Fixture", color: "blue" },
          });
          const { id: threadId } = await tx.thread.create({
            data: { spaceId, userId, memberBotId: botId, memberUserId: userId },
          });
          await tx.goal.create({
            data: {
              id: goalId,
              spaceId,
              ownerId: userId,
              membershipId: membership.id,
              threadId,
              botId,
              creationKey: goalId,
              creationHash: digest,
              instructionRef: digest,
              policyRef: digest,
              checkpointVersion: 1n,
            },
          });
          const anchor = { spaceId, botId, userId, threadId };
          const task = await tx.task.create({
            data: { ...anchor, status: "queued", prompt: "Fixture" },
          });
          const { id: runId } = await tx.run.create({
            data: { ...anchor, taskId: task.id, status: "queued", trigger: "user" },
          });
          await tx.goalBatch.create({
            data: { goalId, batchId, runId, generation: 1n, state: "open" },
          });
          const effectId = randomUUID();
          const request = { text: "Fixture" };
          await tx.externalEffect.create({
            data: {
              id: effectId,
              spaceId,
              runId,
              kind: "send",
              status: "approved",
              idempotencyKey: effectId,
              request,
            },
          });
          const { id: messageId } = await tx.message.create({
            data: {
              threadId,
              botId,
              runId,
              role: "bot",
              seq: 1,
              blocks: [
                {
                  kind: "ask",
                  text: "Fixture",
                  status: "answered",
                  answer: "allow",
                  approvalEffectId: effectId,
                  selectedIds: ["allow"],
                  actions: [{ id: "allow", label: "Approve" }],
                },
              ],
            },
          });
          const { id: bindingRef } = await tx.connection.create({
            data: {
              spaceId,
              userId,
              connectorId: "mail",
              provider: "imap",
              displayName: "Fixture",
              status: "connected",
            },
          });
          await tx.goalSource.create({ data: { goalId, sourceId, bindingRef, mode: "delta" } });
          await tx.goalInbox.create({
            data: {
              goalId,
              batchId,
              seq: 1n,
              sourceId,
              epoch: 1n,
              generation: 1n,
              sourceVersion: 2n,
              inputRef: "brief@2",
              eventKey: "fixture",
              kind: "changed",
              payloadHash: digest,
              state: "attached",
            },
          });
          const startsAt = new Date("2028-01-01");
          await tx.goalBudgetWindow.create({
            data: {
              goalId,
              startsAt,
              endsAt: new Date("2028-02-01"),
              currency: "USD",
              capMicros: 100n,
            },
          });
          for (const callId of [otherCallId, producerCallId]) {
            await tx.goalReservation.create({
              data: {
                goalId,
                startsAt,
                callId,
                state: "settled",
                upperMicros: 10n,
                actualMicros: 1n,
                payerRef: "fixture",
                priceVersion: "1",
              },
            });
            await tx.usageRecord.create({
              data: {
                callId,
                runId,
                spaceId,
                botId,
                userId,
                provider: "fixture",
                model: "fixture",
                costSource: MEASURED_COST_SOURCE,
              },
            });
          }
          await tx.goalCheckpoint.create({
            data: {
              goalId,
              batchId,
              version: 1n,
              generation: 1n,
              stepKey,
              progress: {
                artifactRef: messageId,
                digest,
                inputs: ["brief@2"],
                inputRefs: [{ seq: "1", sourceId, epoch: "1", sourceVersion: "2" }],
                producerCallId,
              },
            },
          });
          await tx.goalAction.create({
            data: {
              goalId,
              batchId,
              actionId: delivery.actionId,
              grantEpoch: 1n,
              connectionVersion: 1n,
              expiresAt: new Date("2030-01-01"),
              state: "approved",
              intentRef: digest,
              waitMessageId: messageId,
              effectId,
              requestHash: goalActionRequestDigest(request),
            },
          });
          return { runId, messageId };
        }),
      );

      const outbox = {
        ...destination,
        goalId,
        actionId: delivery.actionId,
        generation: delivery.generation,
        attempt: 0n,
        grantEpoch: 1n,
        payloadHash: digest,
        bodyRef: digest,
        notBefore: new Date("2030-01-01"),
      };
      expect(() => receiver.send(delivery, { disconnect: "after", dedup: true })).toThrow(
        "Disconnected after acceptance",
      );
      await expect(
        runAsSystem("J07 rollback control", () =>
          writer.prisma.$transaction(async (tx) => {
            await tx.goalOutbox.create({ data: { ...outbox, state: "pending" } });
            throw rollback;
          }),
        ),
      ).rejects.toBe(rollback);

      const [effect] = receiver.lookup(delivery);
      if (!effect) throw new Error("Missing local receipt");
      expect(effect.delivery).toEqual(delivery);
      const observer = asSystem(reader.prisma, "J07 observer");
      const where = { ...destination, goalId };
      expect(await observer.goalOutbox.count({ where })).toBe(0);
      await system.goalOutbox.create({
        data: {
          ...outbox,
          state: "confirmed",
          attempt: delivery.attempt,
          receiptRef: effect.receiptRef,
        },
      });

      const scope = { goalId, spaceId, userId };
      const start = { kind: "delivery", delivery: destination, callId: producerCallId } as const;
      const missingApproval = await runAsSystem("J07 missing approval", () =>
        reader.prisma.$transaction(
          async (tx) => {
            await tx.$executeRaw`SET TRANSACTION READ ONLY`;
            return traceGoal(tx, scope, start);
          },
          { isolationLevel: "RepeatableRead" },
        ),
      );
      expect(missingApproval).toEqual({
        kind: "broken",
        at: "approval",
        key: "waitMessageId",
        reason: "missing",
      });
      const inputHash = approvalHash(goalId, runId, messageId);
      await system.goalJournal.create({
        data: {
          goalId,
          commandKey: commandId,
          revision: 2n,
          inputHash,
          actorKind: "member",
          disposition: "ready",
          subjectRef: delivery.actionId,
          reason: "approve",
          ruleVersion: "1",
        },
      });

      await runAsSystem("J07 evidence readback", () =>
        reader.prisma.$transaction(
          async (tx) => {
            await tx.$executeRaw`SET TRANSACTION READ ONLY`;
            const row = await tx.goalOutbox.findFirstOrThrow({ where });
            expect(row).toMatchObject({
              ...where,
              actionId: delivery.actionId,
              receiptRef: effect.receiptRef,
              attempt: effect.delivery.attempt,
              generation: effect.delivery.generation,
            });
            if (row.actionId === null) throw new Error("Missing original action");
            const action = await tx.goalAction.findUniqueOrThrow({
              where: {
                goalId_actionId: { goalId: row.goalId, actionId: row.actionId },
              },
            });
            if (action.waitMessageId === null) throw new Error("Missing wait card");
            const checkpoint = await tx.goalCheckpoint.findUniqueOrThrow({
              where: {
                goalId_stepKey: { goalId: row.goalId, stepKey: `wait:${row.actionId}` },
              },
            });
            const batch = await tx.goalBatch.findUniqueOrThrow({
              where: {
                goalId_batchId: { goalId: row.goalId, batchId: action.batchId },
              },
            });
            expect(checkpoint).toMatchObject({
              batchId: batch.batchId,
              generation: row.generation,
            });
            const inbox = await tx.goalInbox.findUniqueOrThrow({
              where: { goalId_seq: { goalId, seq: 1n } },
            });
            expect(inbox).toMatchObject({ batchId, generation: row.generation, state: "attached" });
            expect(checkpoint.progress).toEqual({
              artifactRef: action.waitMessageId,
              digest: action.intentRef,
              inputs: ["brief@2"],
              inputRefs: [
                {
                  seq: String(inbox.seq),
                  sourceId: inbox.sourceId,
                  epoch: String(inbox.epoch),
                  sourceVersion: String(inbox.sourceVersion),
                },
              ],
              producerCallId,
            });
            expect(
              await tx.goalJournal.findFirstOrThrow({ where: { goalId, commandKey: commandId } }),
            ).toMatchObject({
              subjectRef: row.actionId,
              actorKind: "member",
              reason: "approve",
              disposition: "ready",
              ruleVersion: String(action.grantEpoch),
              inputHash: approvalHash(goalId, batch.runId, action.waitMessageId),
            });
            const progress = checkpoint.progress;
            if (
              !progress ||
              typeof progress !== "object" ||
              Array.isArray(progress) ||
              typeof progress.producerCallId !== "string"
            ) {
              throw new Error("Missing producer call evidence");
            }
            expect(
              await tx.goalReservation.findFirstOrThrow({
                where: { goalId, callId: progress.producerCallId },
              }),
            ).toMatchObject({ state: "settled", actualMicros: 1n });
            expect(
              await tx.usageRecord.findUniqueOrThrow({
                where: { callId: progress.producerCallId },
              }),
            ).toMatchObject({ runId: batch.runId, spaceId, userId });
            const originalUsage = await tx.usageRecord.findUniqueOrThrow({
              where: { callId: producerCallId },
            });
            expect(await traceGoal(tx, scope, start)).toMatchObject({
              kind: "chain",
              inputs: [{ version: "brief@2" }],
              reservation: { op: "settled" },
              usage: { reference: originalUsage.id },
            });
            expect(await traceGoal(tx, scope, { ...start, callId: otherCallId })).toEqual({
              kind: "broken",
              at: "reservation",
              key: "callId",
              reason: "mismatch",
            });
            expect(await tx.usageRecord.count({ where: { runId: batch.runId } })).toBe(2);
          },
          { isolationLevel: "RepeatableRead" },
        ),
      );
      expect(receiver.lookup(delivery)).toHaveLength(1);
    } finally {
      try {
        await system.goal.deleteMany({ where: { id: goalId } });
        await system.usageRecord.deleteMany({ where: { spaceId } });
        await system.organization.deleteMany({ where: { id: organizationId } });
        await system.user.deleteMany({ where: { id: userId } });
      } finally {
        await writer.prisma.$disconnect();
        await reader.prisma.$disconnect();
        await writer.pool.end();
        await reader.pool.end();
      }
    }

    function approvalHash(goal: string, runId: string | null, messageId: string | null) {
      return createHash("sha256")
        .update(
          stableJsonValue({
            kind: "goal.answer.v1",
            goalId: goal,
            runId,
            messageId,
            actionId: delivery.actionId,
            approvalVersion: "1",
            previewDigest: digest,
            decision: "approve",
          }),
        )
        .digest("hex");
    }
  },
);

/** Publish an owner's result, stage its approved delivery, then close the original batch. */
async function stageOwnerDelivery(prisma: PrismaClient) {
  const system = asSystem(prisma);
  const generation = 7n;
  const goalId = randomUUID();
  const address = `goal-claim-${goalId}@example.test`;
  const chat = await runAsSystem("goal claim fixture", () =>
    provisionMessagingIdentity(prisma, { provider: "email", address }),
  );
  const membership = await system.spaceMember.findFirstOrThrow({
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
  const requestHash = goalActionRequestDigest(request);
  const effectId = randomUUID();
  const row = await system.$transaction(async (tx) => {
    await tx.goal.create({
      data: {
        id: goalId,
        spaceId: chat.spaceId,
        ownerId: chat.userId,
        membershipId: membership.id,
        botId: chat.botId,
        threadId: thread.id,
        creationKey: goalId,
        creationHash: "hash",
        instructionRef: "instruction",
        policyRef: "policy",
        generation,
        grantEpoch: 9n,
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
    const anchor = {
      spaceId: chat.spaceId,
      botId: chat.botId,
      userId: chat.userId,
      threadId: thread.id,
    };
    const task = await tx.task.create({
      data: { ...anchor, prompt: "Send result", status: "queued" },
    });
    const run = await tx.run.create({
      data: { ...anchor, taskId: task.id, status: "running", trigger: "goal" },
    });
    await tx.goalBatch.create({
      data: { goalId, batchId: "b1", runId: run.id, state: "open", generation },
    });
    await tx.externalEffect.create({
      data: {
        id: effectId,
        spaceId: chat.spaceId,
        runId: run.id,
        kind: "send",
        status: "approved",
        idempotencyKey: effectId,
        request,
      },
    });
    const actionId = "a1";
    await tx.goalAction.create({
      data: {
        goalId,
        batchId: "b1",
        actionId,
        state: "approved",
        effectId,
        requestHash,
        grantEpoch: 9n,
        connectionVersion: 1n,
        attempt: 7n,
        expiresAt: new Date(Date.now() + 300_000),
      },
    });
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
    for (let current = 1n; current <= BigInt(version); current++) {
      await tx.goal.update({ where: { id: goalId }, data: { resultVersion: current } });
    }
    await tx.goalCheckpoint.create({
      data: {
        goalId,
        batchId: "b1",
        generation,
        version: 1n,
        stepKey: `result@${version}`,
        progress: { artifactRef, digest },
      },
    });
    await tx.goal.update({
      where: { id: goalId },
      data: { checkpointVersion: 1n },
    });
    const [staged] = await stageDeliveryIn(
      tx,
      { goalId, artifactRef, version },
      { recipientKey: identity.id, channels: ["external"] },
      { actionId: "a1" },
    );
    if (!staged) throw new Error("Could not stage the test delivery");
    await tx.goalBatch.update({
      where: { goalId_batchId: { goalId, batchId: "b1" } },
      data: { state: "closed" },
    });
    await tx.run.update({
      where: { id: run.id, status: "running" },
      data: { status: "completed" },
    });
    return staged;
  });

  return {
    goalId,
    generation,
    identity,
    destination,
    artifactRef,
    version,
    request,
    requestHash,
    effectId,
    row,
    session: { userId: chat.userId, spaceId: chat.spaceId },
  };
}

/** Use the real outbound queue without opening a connection to a vendor. */
function offlineGoalMessaging(
  sendToThread: MessagingSurface["sendToThread"],
  threadId: string,
): MessagingSurface {
  return {
    describe: () => ({
      id: "fixture",
      contractVersion: "1",
      adapterVersion: "0.1.0",
      capabilities: { providers: [] },
    }),
    platforms: () => [
      {
        provider: "email",
        capabilities: { direct: true, files: true, groups: false, receipt: null },
      },
    ],
    handleWebhook: () => null,
    onInbound: () => undefined,
    acknowledge: async () => {},
    openDirectThread: async () => threadId,
    sendToThread,
  };
}

postgres("recovers one committed receiver effect through registered goal.recover", async () => {
  const ownerUrl = process.env.DATABASE_MIGRATION_URL;
  if (!databaseUrl || !ownerUrl) throw new Error("J07 requires the integration database");
  const db = createDb(databaseUrl, { encryptContent: true });
  const receiver = createDb(ownerUrl);
  const jobs = new GraphileJobPublisher(db.pool);
  const table = `j07_registered_${randomUUID().replaceAll("-", "")}`;
  try {
    await receiver.pool.query(
      `CREATE TABLE "${table}" (send_key text NOT NULL, receipt uuid NOT NULL)`,
    );
    const { goalId, generation, row, session } = await stageOwnerDelivery(db.prisma);
    const system = asSystem(db.prisma);
    const sendKey = `goal-delivery:${row.deliveryKey}`;
    const read = () =>
      system.goalOutbox.findFirstOrThrow({ where: { goalId, channel: "external" } });
    const effects = async () =>
      (
        await receiver.pool.query<{ receipt: string }>(
          `SELECT receipt FROM "${table}" WHERE send_key = $1`,
          [sendKey],
        )
      ).rows;
    const accept = async (key: string) => {
      await receiver.pool.query(`INSERT INTO "${table}" VALUES ($1, $2)`, [key, randomUUID()]);
      throw new Error("Offline response lost after receiver commit");
    };
    const send = vi.fn<MessagingSurface["sendToThread"]>(async ({ idempotencyKey }) => {
      expect(idempotencyKey).toBe(sendKey);
      return accept(sendKey);
    });
    type Host = Parameters<typeof createRunRuntime>;
    type Lookup = NonNullable<Host[2]["goalDeliveryReceiptLookup"]>;
    const lookup = vi.fn<Lookup>(async ({ idempotencyKey, destination }) => {
      expect(idempotencyKey).toBe(sendKey);
      expect(destination.id).toBe(row.recipientKey);
      const matches = await effects();
      return matches.length === 1 && matches[0]
        ? { providerHandle: matches[0].receipt, status: "accepted" }
        : undefined;
    });
    const recover = async (lookup?: Lookup) => {
      const host = createRunRuntime(
        {
          defaultProvider: "fake",
          defaultModel: "fixture",
          webOrigin: "http://localhost:5173",
          encryptionKey: "test-key",
        } as Host[0],
        { stack: { connector: {} }, integrationSettings: {} } as unknown as Host[1],
        {
          prisma: db.prisma,
          jobs,
          events: {},
          runtime: { run: vi.fn() },
          pageRevisionRuntime: {},
          messaging: offlineGoalMessaging(send, `dm-${goalId}`),
          artifacts: { get: async () => Buffer.from("approved-body") },
          goalRecoveryEnabled: true,
          goalRecoveryOptions: { spaceId: session.spaceId },
          goalDeliveryReceiptLookup: lookup,
          goalTrial: {
            spaceId: session.spaceId,
            producer: 1,
            api: 1,
            worker: 1,
            allowedTools: ["read"],
            read: async () => ({ quoteMicros: "12345" }),
            producersEnabled: true,
          },
          goalTrialDeliverySpaceId: session.spaceId,
        } as unknown as Host[2],
      );
      try {
        const { payload } = goalJobKey({
          stage: "delivery",
          workId: row.workId,
          generation: String(generation),
        });
        await host.jobHandlers["goal.recover"]!(payload);
      } finally {
        host.disposeGoalWakes();
      }
    };
    await recover();
    const original = await effects();
    expect(original).toEqual([{ receipt: expect.any(String) }]);
    for (const capability of [undefined, async () => undefined]) {
      await expect(recover(capability)).rejects.toBeInstanceOf(RetryJobLaterError);
      expect(await read()).toMatchObject({ state: "uncertain", attempt: 1n, receiptRef: null });
      expect(await effects()).toEqual(original);
    }
    await recover(lookup);
    await recover(lookup);
    const channel = await system.messagingOutbound.findUniqueOrThrow({
      where: { idempotencyKey: sendKey },
    });
    expect(channel.providerHandle).toBe(original[0]?.receipt);
    expect(await read()).toMatchObject({ state: "accepted", attempt: 1n, receiptRef: channel.id });
    expect(lookup).toHaveBeenCalledOnce();
    expect(send).toHaveBeenCalledOnce();
    expect(await effects()).toEqual(original);

    await expect(accept(sendKey)).rejects.toThrow("Offline response lost after receiver commit");
    expect(await effects()).toHaveLength(2);
  } finally {
    await receiver.pool.query(`DROP TABLE IF EXISTS "${table}"`);
    await jobs.close();
    await Promise.all([db.prisma.$disconnect(), receiver.prisma.$disconnect()]);
    await Promise.all([db.pool.end(), receiver.pool.end()]);
  }
});
