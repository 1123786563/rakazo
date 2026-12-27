import { createHash, randomUUID } from "node:crypto";
import { goalActionRequestDigest } from "@rakazo/core/node/goal-action-key";
import { deferred } from "@rakazo/core/test-async";
import {
  asSystem,
  createDb,
  goalChangesTopic,
  provisionMessagingIdentity,
  runAsSystem,
  stageDeliveryIn,
} from "@rakazo/db";
import {
  bindDeliveryAttemptIn,
  prepareDeliveryDestinationKeys,
} from "@rakazo/db/goal-delivery-attempt-binding";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applyMessagingOutboundStatus } from "./messaging-delivery-status.js";
import type { MessagingDeliveryDeps } from "./messaging-outbound-queue.js";
import { MessagingOutboundQueue } from "./messaging-outbound-queue.js";

const url = process.env.DATABASE_URL;
const describePostgres = process.env.VERIFY_DATABASE === "1" && url ? describe : describe.skip;

describePostgres("provider callback goal receipts (PostgreSQL)", () => {
  let db: ReturnType<typeof createDb>;
  let second: ReturnType<typeof createDb>;

  beforeAll(() => {
    db = createDb(url!, { encryptContent: true });
    second = createDb(url!);
  });

  afterAll(async () => {
    for (const connection of [second, db]) {
      await connection?.prisma.$disconnect();
      await connection?.pool.end();
    }
  });

  async function setup({ bound = true, legacy = false } = {}) {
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
    const { claim, channel, other } = await system.$transaction(async (tx) => {
      const anchor = {
        spaceId: chat.spaceId,
        botId: chat.botId,
        userId: chat.userId,
        threadId: thread.id,
      };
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
        await tx.externalEffect.create({
          data: {
            id: effectId,
            spaceId: anchor.spaceId,
            runId: run.id,
            kind: "send",
            status: "approved",
            idempotencyKey: effectId,
            request,
          },
        });
        await tx.goalAction.create({
          data: {
            goalId,
            batchId: "b1",
            actionId,
            state: "approved",
            effectId,
            requestHash: goalActionRequestDigest(request),
            grantEpoch,
            connectionVersion: 1n,
            attempt: 7n,
            expiresAt: leaseUntil,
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
      memberId: member.id,
      other,
      claim,
      channel,
      keys,
      proof: { destination, providerHandle: `receipt-${goalId}`, status: "confirmed" as const },
      session: { spaceId: chat.spaceId, userId: chat.userId },
    };
  }

  type Fixture = Awaited<ReturnType<typeof setup>>;

  const evidence = (f: Fixture) =>
    asSystem(db.prisma).messagingOutbound.update({
      where: { id: f.channel.id },
      data: {
        status: "sent",
        provider: f.proof.destination.provider,
        providerHandle: f.proof.providerHandle,
        deliveryStatus: "accepted",
      },
    });

  const callback = (f: Fixture, status: string, provider = f.proof.destination.provider) =>
    runAsSystem("signed provider callback fixture", () =>
      applyMessagingOutboundStatus(db.prisma, {
        type: "status",
        provider,
        handle: f.proof.providerHandle,
        status,
      }),
    );

  const read = (f: Fixture) =>
    asSystem(second.prisma).goalOutbox.findUniqueOrThrow({
      where: {
        goalId_deliveryKey_recipientKey_channel: {
          goalId: f.claim.goalId,
          deliveryKey: f.claim.deliveryKey,
          recipientKey: f.claim.recipientKey,
          channel: f.claim.channel,
        },
      },
    });

  async function observe(f: Fixture, work: () => Promise<void>) {
    const listener = await second.pool.connect();
    const marker = randomUUID();
    const received: unknown[] = [];
    const observed = deferred();
    const topic = goalChangesTopic({ spaceId: f.session.spaceId, memberId: f.memberId });
    try {
      await listener.query("LISTEN rakazo_events");
      listener.on("notification", ({ payload }) => {
        if (payload === marker) return observed.resolve();
        if (!payload) return;
        const event = JSON.parse(payload);
        if (event.topic === topic) received.push(JSON.parse(event.payload));
      });
      await work();
      await second.pool.query("SELECT pg_notify('rakazo_events', $1)", [marker]);
      await observed.promise;
      return received;
    } finally {
      listener.removeAllListeners("notification");
      await listener.query("UNLISTEN rakazo_events").finally(() => listener.release());
    }
  }

  it("confirms the bound delivery once across concurrent and late callbacks", async () => {
    const f = await setup();
    await evidence(f);
    const signals = await observe(f, async () => {
      await Promise.all([callback(f, "DELIVERED"), callback(f, "DELIVERED")]);
      await callback(f, "SENT");
      await callback(f, "READ");
    });
    expect(await read(f)).toMatchObject({ state: "confirmed", receiptRef: f.channel.id });
    expect(signals).toEqual([{ type: "goals" }]);
    const system = asSystem(second.prisma);
    expect(await system.goal.findUnique({ where: { id: f.claim.goalId } })).toMatchObject({
      readVersion: null,
    });
    expect(
      await system.messagingOutbound.findUnique({ where: { id: f.channel.id } }),
    ).toMatchObject({
      deliveryStatus: "read",
    });
    expect(
      await system.messagingOutbound.count({ where: { identityId: f.claim.recipientKey } }),
    ).toBe(1);
  });

  it("buffers status before a provider handle is recorded", async () => {
    const f = await setup();
    expect(await observe(f, () => callback(f, "DELIVERED"))).toEqual([]);
    const system = asSystem(second.prisma);
    expect(
      await system.messagingDeliveryReceipt.findUnique({
        where: {
          provider_handle: {
            provider: f.proof.destination.provider,
            handle: f.proof.providerHandle,
          },
        },
      }),
    ).toMatchObject({ status: "delivered" });
    expect(await read(f)).toMatchObject({ state: "sending" });
  });

  it.each([false, true])(
    "settles an early callback with duplicate handle = %s",
    async (duplicate) => {
      const f = await setup();
      await callback(f, "DELIVERED");
      const row = await asSystem(db.prisma).messagingOutbound.update({
        where: { id: f.channel.id },
        data: { status: "sent", providerHandle: null },
      });
      if (duplicate) {
        await asSystem(db.prisma).messagingOutbound.create({
          data: {
            kind: "dm",
            identityId: f.claim.recipientKey,
            body: "ordinary message",
            idempotencyKey: randomUUID(),
            provider: f.proof.destination.provider,
            providerHandle: f.proof.providerHandle,
            status: "sent",
          },
        });
      }
      const queue = new MessagingOutboundQueue({
        prisma: db.prisma,
        jobs: { cancelIn: async () => {} },
      } as unknown as MessagingDeliveryDeps);
      const signals = await observe(f, async () => {
        await runAsSystem("early callback", async () => {
          expect(
            await queue["finish"](row, row.updatedAt, {
              kind: "sent",
              provider: f.proof.destination.provider,
              handle: f.proof.providerHandle,
            }),
          ).toBe(true);
        });
        expect(await read(f)).toMatchObject({
          state: duplicate ? "sending" : "confirmed",
          receiptRef: duplicate ? null : f.channel.id,
        });
        await callback(f, "DELIVERED");
      });
      expect(signals).toEqual(duplicate ? [] : [{ type: "goals" }]);
    },
  );

  it("rolls back channel status, goal receipt and signal together", async () => {
    const f = await setup();
    await evidence(f);
    const owner = createDb(process.env.DATABASE_MIGRATION_URL!, { poolMax: 1 });
    try {
      await owner.prisma.$executeRawUnsafe(`
        CREATE FUNCTION goal_callback_probe() RETURNS trigger AS $$
        BEGIN
          RAISE EXCEPTION 'goal callback commit refused';
        END $$ LANGUAGE plpgsql
      `);
      await owner.prisma.$executeRawUnsafe(`
        CREATE CONSTRAINT TRIGGER goal_callback_probe AFTER UPDATE ON goal_outbox
        DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
        WHEN (NEW."goalId" = '${f.claim.goalId}' AND NEW.state = 'confirmed')
        EXECUTE FUNCTION goal_callback_probe()
      `);
      const signals = await observe(f, async () => {
        await expect(callback(f, "DELIVERED")).rejects.toThrow("goal callback commit refused");
      });
      expect(signals).toEqual([]);
      expect(await read(f)).toMatchObject({ state: "sending", receiptRef: null });
      expect(
        await asSystem(second.prisma).messagingOutbound.findUnique({
          where: { id: f.channel.id },
        }),
      ).toMatchObject({ deliveryStatus: "accepted", deliveredAt: null });
    } finally {
      await owner.prisma.$executeRawUnsafe(
        "DROP TRIGGER IF EXISTS goal_callback_probe ON goal_outbox",
      );
      await owner.prisma.$executeRawUnsafe("DROP FUNCTION IF EXISTS goal_callback_probe()");
      await owner.prisma.$disconnect();
      await owner.pool.end();
    }
  });

  it.each(["unbound", "rebound", "old attempt", "wrong provider"] as const)(
    "keeps goal state and notification unchanged for %s",
    async (mode) => {
      const f = await setup({ bound: mode !== "unbound" });
      await evidence(f);
      const system = asSystem(db.prisma);
      if (mode === "rebound") {
        await system.messagingIdentity.update({
          where: { id: f.claim.recipientKey },
          data: { address: `rebound-${randomUUID()}@example.test` },
        });
      }
      if (mode === "old attempt") {
        await system.$executeRaw`UPDATE goal_outbox SET attempt = 2 WHERE "goalId" = ${f.claim.goalId} AND "deliveryKey" = ${f.claim.deliveryKey}`;
      }
      const prior = await read(f);
      const signals = await observe(f, () =>
        callback(f, "DELIVERED", mode === "wrong provider" ? "wrong-provider" : undefined),
      );
      expect(await read(f)).toEqual(prior);
      expect(signals).toEqual([]);
    },
  );
});
