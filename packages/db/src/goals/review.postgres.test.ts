import { createHash, randomUUID } from "node:crypto";
import { goalActionRequestDigest } from "@rakazo/core/node/goal-action-key";
import {
  bindDeliveryAttemptIn,
  prepareDeliveryDestinationKeys,
} from "@rakazo/db/goal-delivery-attempt-binding";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Prisma } from "../database/client.js";
import { createDb } from "../database/client.js";
import { asSystem, runAsSystem, runAsTenant } from "../database/row-security.js";
import { provisionMessagingIdentity } from "../messaging/messaging.js";
import { recordDeliveryReceiptIn } from "./delivery-receipt.js";
import { stageDeliveryIn } from "./outbox.js";
import { reviewDeliveryIn } from "./review.js";

const databaseUrl = process.env.DATABASE_URL;
const describePostgres = process.env.VERIFY_DATABASE && databaseUrl ? describe : describe.skip;

describePostgres("delivery review transactions", () => {
  it("records a dismissal once and keeps the original action uncertain across a denied verification", async () => {
    const db = createDb(databaseUrl!);
    const observer = createDb(process.env.DATABASE_MIGRATION_URL!);
    const admin = asSystem(observer.prisma, "delivery review test fixture");
    const organizationId = randomUUID();
    const userId = randomUUID();
    const spaceId = randomUUID();
    const goalId = randomUUID();
    const membershipId = randomUUID();
    const commandId = randomUUID();
    const session = { userId, spaceId };
    const at = new Date("2026-01-15T08:00:00Z");
    try {
      await admin.organization.create({
        data: { id: organizationId, name: "Test", slug: organizationId, createdAt: at },
      });
      await admin.user.create({
        data: { id: userId, name: "Test", email: `${userId}@example.test` },
      });
      await admin.space.create({ data: { id: spaceId, organizationId, name: "Test" } });
      await admin.member.create({
        data: { id: randomUUID(), organizationId, userId, role: "owner", createdAt: at },
      });
      await admin.spaceMember.create({
        data: { id: membershipId, organizationId, spaceId, userId, role: "owner", createdAt: at },
      });
      const { id: botId } = await admin.bot.create({
        data: { spaceId, userId, name: "Test", color: "blue" },
      });
      const { id: threadId } = await admin.thread.create({
        data: { spaceId, userId, memberBotId: botId, memberUserId: userId },
      });
      await admin.goal.create({
        data: {
          id: goalId,
          ownerId: userId,
          spaceId,
          membershipId,
          botId,
          threadId,
          creationKey: goalId,
          creationHash: "hash",
          instructionRef: "instructions",
          policyRef: "policy",
          phase: "review",
          revision: 3n,
        },
      });
      await admin.goalBatch.create({
        data: { goalId, batchId: "b1", generation: 1n, state: "open" },
      });
      await admin.goalAction.create({
        data: {
          goalId,
          actionId: "a1",
          batchId: "b1",
          requestHash: "action-hash",
          grantEpoch: 1n,
          connectionVersion: 1n,
          expiresAt: at,
          state: "uncertain",
          attempt: 2n,
        },
      });
      const command = {
        goalId,
        actionId: "a1",
        commandId,
        expectedRevision: 3n,
        resolution: "dismiss",
      } as const;
      const run = (input: Parameters<typeof reviewDeliveryIn>[2]) =>
        runAsTenant(session, () =>
          db.prisma.$transaction((tx) => reviewDeliveryIn(tx, session, input)),
        );

      await expect(run(command)).resolves.toEqual({ kind: "uncertain", revision: 4n });
      await expect(run(command)).resolves.toEqual({ kind: "uncertain", revision: 4n });
      await expect(
        run({
          ...command,
          commandId: randomUUID(),
          expectedRevision: 4n,
          resolution: "verify",
          evidenceRef: "forged",
        }),
      ).rejects.toMatchObject({ code: "invalid_delivery_evidence" });
      const stored = await admin.goalAction.findUniqueOrThrow({
        where: { goalId_actionId: { goalId, actionId: "a1" } },
      });
      expect(stored).toMatchObject({ state: "uncertain", attempt: 2n, receiptRef: null });
      expect(
        await admin.goalJournal.findMany({
          where: { goalId },
          select: { revision: true, reason: true },
        }),
      ).toEqual([{ revision: 4n, reason: "uncertain" }]);
    } finally {
      await admin.organization.deleteMany({ where: { id: organizationId } });
      await admin.user.deleteMany({ where: { id: userId } });
      await Promise.all([db.prisma.$disconnect(), observer.prisma.$disconnect()]);
      await Promise.all([db.pool.end(), observer.pool.end()]);
    }
  });
});

const url = process.env.DATABASE_URL;

describePostgres("goal delivery receipts (PostgreSQL)", () => {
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
      other,
      claim,
      channel,
      keys,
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

  function read(fixture: Fixture) {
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

  it("reviews a real confirmed receipt for an uncertain delivery and refuses a stale attempt", async () => {
    const fixture = await setup();
    const system = asSystem(db.prisma);
    await system.goalOutbox.update({
      where: outboxWhere(fixture),
      data: { state: "uncertain", leaseUntil: null },
    });
    await persistChannelEvidence(fixture, { deliveryStatus: "read" });
    expect(await record(fixture)).toBe("applied");
    const goal = await system.goal.findUniqueOrThrow({ where: { id: fixture.claim.goalId } });
    const review = (expectedRevision: bigint, commandId = randomUUID()) =>
      runAsTenant(fixture.session, () =>
        db.prisma.$transaction((tx) =>
          reviewDeliveryIn(tx, fixture.session, {
            goalId: fixture.claim.goalId,
            actionId: fixture.claim.actionId,
            commandId,
            expectedRevision,
            resolution: "verify",
            evidenceRef: fixture.channel.id,
          }),
        ),
      );

    const commandId = randomUUID();
    const reviewed = await review(goal.revision, commandId);
    expect(reviewed).toMatchObject({ kind: "verified", revision: goal.revision + 1n });
    expect(await read(fixture)).toMatchObject({
      state: "confirmed",
      receiptRef: fixture.channel.id,
    });

    expect(await review(goal.revision, commandId)).toEqual(reviewed);
    expect(await review(reviewed.revision)).toEqual(reviewed);
    expect(
      await asSystem(second.prisma).goalJournal.count({
        where: {
          goalId: fixture.claim.goalId,
          subjectRef: fixture.claim.actionId,
          reason: "verified",
        },
      }),
    ).toBe(1);

    await system.goalAction.update({
      where: {
        goalId_actionId: { goalId: fixture.claim.goalId, actionId: fixture.claim.actionId },
      },
      data: { attempt: { increment: 1n } },
    });
    const before = await read(fixture);
    await expect(review(reviewed.revision)).rejects.toMatchObject({
      code: "invalid_delivery_evidence",
    });
    expect(await read(fixture)).toEqual(before);
    expect(
      await asSystem(second.prisma).goal.findUniqueOrThrow({
        where: { id: fixture.claim.goalId },
        select: { revision: true },
      }),
    ).toEqual({ revision: reviewed.revision });
  });
});
