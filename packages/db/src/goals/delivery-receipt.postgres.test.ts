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
import { IsolationError } from "../database/scope.js";
import { provisionMessagingIdentity } from "../messaging/messaging.js";
import { checkGoalDeliveryIn } from "./check-delivery.js";
import { recordDeliveryReceiptIn } from "./delivery-receipt.js";
import { stageDeliveryIn } from "./outbox.js";
import { readGoal } from "./read.js";

const url = process.env.DATABASE_URL;
const describePostgres = process.env.VERIFY_DATABASE === "1" && url ? describe : describe.skip;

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

  async function setup({ bound = true, legacy = false, unboundRecipient = "" } = {}) {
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
      const publish = async (version: string, artifactRef: string) => {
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
      };
      const stage = async (
        actionId: string,
        version: string,
        artifactRef: string,
        effectId: string,
        recipient = destination,
      ) => {
        const attachment = `${artifactRef}@${version}`;
        const request = {
          destination: recipient,
          recipientKey: recipient.id,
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
        const [staged] = await stageDeliveryIn(
          tx,
          { goalId, artifactRef, version },
          { recipientKey: recipient.id, channels: ["external"] },
          { actionId },
        );
        if (!staged) throw new Error("Missing fixture delivery");
        return staged;
      };
      const earlierRef = randomUUID();
      await publish("3", earlierRef);
      const other = await stage("earlier", "3", earlierRef, randomUUID());
      await publish(version, artifactRef);
      const staged = await stage("a1", version, artifactRef, effectId);
      if (unboundRecipient) {
        // This other recipient has no channel binding. Only a1 can prove delivery.
        const first = await stage("unresolved", version, artifactRef, randomUUID(), {
          ...destination,
          id: unboundRecipient,
          address: "unresolved@example.test",
        });
        await tx.$executeRaw`
          UPDATE goal_outbox SET state = 'uncertain', attempt = 1
          WHERE "goalId" = ${goalId} AND "deliveryKey" = ${first.deliveryKey}
        `;
      }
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

  it.each([
    { unboundRecipient: "a", remaining: 1, checked: 2 },
    { unboundRecipient: "z".repeat(80), remaining: 2, checked: 1 },
  ])(
    "checks destination $checked without consuming its receipt for $remaining",
    async ({ unboundRecipient, remaining, checked }) => {
      const f = await setup({ unboundRecipient });
      await asSystem(db.prisma).goalOutbox.update({
        where: outboxWhere(f),
        data: { state: "uncertain", leaseUntil: null },
      });
      const { goalId, actionId } = f.claim;
      const check = (id: string) =>
        runAsTenant(f.session, () =>
          db.prisma.$transaction((tx) =>
            checkGoalDeliveryIn(
              tx,
              f.session,
              { goalId, actionId: id, expectedRevision: "4" },
              f.keys,
            ),
          ),
        );
      const snapshot = () =>
        runAsTenant(f.session, () =>
          db.prisma.$transaction((tx) => readGoal(tx, f.session, goalId)),
        );
      const unresolved = { kind: "uncertain", actionId: "unresolved", recipientNumber: remaining };
      const bound = { kind: "uncertain", actionId, recipientNumber: checked };
      expect(await snapshot()).toMatchObject({
        snapshot: {
          delivery: "uncertain",
          waiting: remaining === 1 ? [unresolved, bound] : [bound, unresolved],
        },
      });
      await persistChannelEvidence(f);
      expect(await check("unresolved")).toBe("uncertain");
      expect(await read(f)).toMatchObject({ state: "uncertain", receiptRef: null });
      expect(await check(actionId)).toBe("confirmed");
      expect(await check(actionId)).toBe("confirmed");
      expect(await snapshot()).toMatchObject({
        snapshot: { delivery: "uncertain", waiting: [unresolved] },
      });
      expect(await read(f)).toMatchObject({
        state: "confirmed",
        receiptRef: f.channel.id,
        attempt: 1n,
      });
      expect(
        await asSystem(second.prisma).goalOutbox.findFirstOrThrow({
          where: { goalId, actionId: "unresolved" },
        }),
      ).toMatchObject({ state: "uncertain", receiptRef: null, attempt: 1n });
    },
  );

  it("checks only the owner's current external attempt and never sends or invents a receipt", async () => {
    const f = await setup();
    await asSystem(db.prisma).goalOutbox.update({
      where: outboxWhere(f),
      data: { state: "uncertain", leaseUntil: null },
    });
    const { goalId, actionId } = f.claim;
    const input = { goalId, actionId, expectedRevision: "4" };
    const check = (command = input) =>
      runAsTenant(f.session, () =>
        db.prisma.$transaction((tx) => checkGoalDeliveryIn(tx, f.session, command, f.keys)),
      );
    const snapshot = () =>
      runAsTenant(f.session, () => db.prisma.$transaction((tx) => readGoal(tx, f.session, goalId)));
    expect(await snapshot()).toMatchObject({
      snapshot: { delivery: "uncertain", waiting: [{ kind: "uncertain", actionId }] },
    });
    expect(await check()).toBe("uncertain");
    await expect(check({ ...input, actionId: "earlier" })).rejects.toMatchObject({
      kind: "CONFLICT",
    });
    await expect(check({ ...input, expectedRevision: "3" })).rejects.toMatchObject({
      kind: "CONFLICT",
    });
    await persistChannelEvidence(f);
    expect(await check()).toBe("confirmed");
    expect(await check()).toBe("confirmed");
    expect(await snapshot()).toMatchObject({ snapshot: { delivery: "confirmed" } });
    expect(await read(f)).toMatchObject({
      attempt: 1n,
      state: "confirmed",
      receiptRef: f.channel.id,
    });
  });

  it("commits acceptance and confirmation on the bound row and keeps receipts monotonic", async () => {
    const fixture = await setup();
    const accepted = { ...fixture.proof, status: "accepted" as const };
    const before = await read(fixture);
    const { claim } = fixture;
    const { other } = fixture;
    await persistChannelEvidence(fixture, { deliveryStatus: "accepted", deliveredAt: null });
    expect(await record(fixture, accepted)).toBe("applied");
    expect(await read(fixture)).toEqual({
      ...before,
      state: "accepted",
      receiptRef: fixture.channel.id,
      leaseUntil: null,
    });
    expect(await record(fixture, accepted)).toBe("unchanged");
    expect(await record(fixture)).toBe("refused");

    const channelBefore = await persistChannelEvidence(fixture);
    expect(await record(fixture)).toBe("applied");
    const confirmed = {
      ...before,
      state: "confirmed",
      receiptRef: fixture.channel.id,
      leaseUntil: null,
    };
    expect(await read(fixture)).toEqual(confirmed);
    expect(await record(fixture, accepted)).toBe("unchanged");
    expect(await record(fixture)).toBe("unchanged");
    expect(await read(fixture)).toEqual(confirmed);
    const verifier = asSystem(second.prisma);
    expect(
      await verifier.goalOutbox.findFirstOrThrow({
        where: { goalId: claim.goalId, deliveryKey: other.deliveryKey },
      }),
    ).toMatchObject({ state: "pending", receiptRef: null });
    expect(
      await verifier.messagingOutbound.findUniqueOrThrow({ where: channelWhere(fixture) }),
    ).toEqual(channelBefore);
    expect(
      await verifier.messagingOutbound.count({ where: { identityId: fixture.channel.identityId } }),
    ).toBe(1);
  });

  it("can confirm uncertain delivery from persisted read evidence", async () => {
    const fixture = await setup();
    await asSystem(db.prisma).goalOutbox.update({
      where: outboxWhere(fixture),
      data: { state: "uncertain", leaseUntil: null },
    });
    await persistChannelEvidence(fixture, { deliveryStatus: "read" });
    expect(await record(fixture)).toBe("applied");
    expect(await read(fixture)).toMatchObject({
      state: "confirmed",
      receiptRef: fixture.channel.id,
      leaseUntil: null,
    });
  });

  it("refuses each mismatched destination field and a mismatched handle", async () => {
    const fixture = await setup();
    await persistChannelEvidence(fixture);
    const before = await read(fixture);
    for (const mismatch of [
      { id: randomUUID() },
      { provider: "wrong-provider" },
      { address: "wrong@example.test" },
      { installationId: randomUUID() },
    ]) {
      expect(
        await record(fixture, {
          ...fixture.proof,
          destination: { ...fixture.proof.destination, ...mismatch },
        }),
      ).toBe("refused");
      expect(await read(fixture)).toEqual(before);
    }
    expect(await record(fixture, { ...fixture.proof, providerHandle: "wrong-handle" })).toBe(
      "refused",
    );
    expect(await read(fixture)).toEqual(before);
  });

  it("leaves historical bindings without destination proof unresolved", async () => {
    const fixture = await setup({ legacy: true });
    await persistChannelEvidence(fixture);
    const before = await read(fixture);
    expect(await record(fixture)).toBe("refused");
    expect(await read(fixture)).toEqual(before);
  });

  it("refuses receipts attributed to a replacement DM installation", async () => {
    const fixture = await setup();
    await persistChannelEvidence(fixture);
    const system = asSystem(db.prisma);
    const identity = await system.messagingIdentity.findUniqueOrThrow({
      where: { id: fixture.channel.identityId },
    });
    const installation = await system.messagingInstallation.create({
      data: {
        provider: identity.provider,
        workspaceId: randomUUID(),
        workspaceName: "Replacement",
        spaceId: fixture.session.spaceId,
        userId: fixture.session.userId,
        botId: identity.botId,
        ciphertext: "fixture",
      },
    });
    await system.messagingIdentity.update({
      where: { id: identity.id },
      data: { installationId: installation.id },
    });
    const before = await read(fixture);
    expect(
      await record(fixture, {
        ...fixture.proof,
        destination: { ...fixture.proof.destination, installationId: installation.id },
      }),
    ).toBe("refused");
    expect(await read(fixture)).toEqual(before);
  });

  it("requires a sent channel row and persisted proof of delivery", async () => {
    const fixture = await setup();
    const before = await read(fixture);
    expect(await record(fixture)).toBe("refused");
    for (const evidence of [
      { status: "failed" as const },
      { provider: "wrong-provider" },
      { deliveredAt: null },
      { deliveryStatus: "sent" as const },
    ]) {
      await persistChannelEvidence(fixture, evidence);
      expect(await record(fixture)).toBe("refused");
      expect(await read(fixture)).toEqual(before);
    }
  });

  it("refuses a channel row without an original binding", async () => {
    const fixture = await setup({ bound: false });
    await persistChannelEvidence(fixture);
    const before = await read(fixture);
    expect(await record(fixture)).toBe("refused");
    expect(await read(fixture)).toEqual(before);
  });

  it.each(["generation", "delivery attempt", "action attempt"] as const)(
    "refuses a stale %s",
    async (fence) => {
      const fixture = await setup();
      const { claim } = fixture;
      const system = asSystem(db.prisma);
      await persistChannelEvidence(fixture);
      switch (fence) {
        case "generation":
          await system.goal.update({ where: { id: claim.goalId }, data: { generation: 9n } });
          break;
        case "delivery attempt":
          await system.goalOutbox.update({ where: outboxWhere(fixture), data: { attempt: 2n } });
          break;
        case "action attempt":
          await system.goalAction.update({
            where: { goalId_actionId: { goalId: claim.goalId, actionId: claim.actionId } },
            data: { attempt: 8n },
          });
          break;
      }
      const before = await read(fixture);
      expect(await record(fixture)).toBe("refused");
      expect(await read(fixture)).toEqual(before);
    },
  );

  it("refuses a tenant caller and rolls back a system receipt with its transaction", async () => {
    const fixture = await setup();
    await persistChannelEvidence(fixture);
    const before = await read(fixture);
    await expect(
      runAsTenant(fixture.session, () =>
        db.prisma.$transaction((tx) =>
          recordDeliveryReceiptIn(tx, fixture.channel.id, fixture.proof, fixture.keys),
        ),
      ),
    ).rejects.toBeInstanceOf(IsolationError);
    await expect(
      asSystem(db.prisma).$transaction(async (tx) => {
        expect(
          await recordDeliveryReceiptIn(tx, fixture.channel.id, fixture.proof, fixture.keys),
        ).toBe("applied");
        throw new Error("rollback receipt");
      }),
    ).rejects.toThrow("rollback receipt");
    expect(await read(fixture)).toEqual(before);
  });
});
