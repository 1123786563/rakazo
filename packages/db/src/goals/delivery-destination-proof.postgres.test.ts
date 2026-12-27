import { randomUUID } from "node:crypto";
import { goalActionRequestDigest } from "@rakazo/core/node/goal-action-key";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Prisma } from "../database/client.js";
import { createDb } from "../database/client.js";
import { asSystem, runAsSystem } from "../database/row-security.js";
import { provisionMessagingIdentity } from "../messaging/messaging.js";
import {
  bindDeliveryAttemptIn,
  matchesDeliveryDestinationIn,
  prepareDeliveryDestinationKeys,
  readDeliveryAttemptBindingIn,
} from "./delivery-attempt-binding.js";
import { stageDeliveryIn } from "./outbox.js";

const url = process.env.DATABASE_URL;
const describePostgres = process.env.VERIFY_DATABASE === "1" && url ? describe : describe.skip;

describePostgres("goal delivery attempt attribution (PostgreSQL)", () => {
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

  async function setup() {
    const goalId = randomUUID();
    const address = `binding-${goalId}@example.test`;
    const chat = await runAsSystem("delivery attribution fixture", () =>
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
    const request = { destination, attachment: "approved-body", audience: "owner" };
    const generation = 8n;
    const grantEpoch = 9n;
    const effectId = randomUUID();
    const leaseUntil = new Date(Date.now() + 300_000);
    const { claim, channel } = await system.$transaction(async (tx) => {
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
      const task = await tx.task.create({
        data: { ...anchor, prompt: "Send a sample", status: "queued" },
      });
      const run = await tx.run.create({
        data: { ...anchor, taskId: task.id, status: "running", trigger: "user" },
      });
      await tx.goalBatch.create({
        data: { goalId, batchId: "b1", runId: run.id, state: "closed", generation },
      });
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
          actionId: "a1",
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
        { goalId, artifactRef: "approved-body", version: "4" },
        { recipientKey: identity.id, channels: ["external"] },
        { actionId: "a1" },
      );
      if (!staged) throw new Error("Missing fixture delivery");
      await tx.$executeRaw`
        UPDATE goal_outbox SET state = 'sending', attempt = 1, "leaseUntil" = ${leaseUntil}
        WHERE "goalId" = ${goalId} AND "deliveryKey" = ${staged.deliveryKey}
      `;
      return {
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
    return {
      claim,
      channel,
      destination,
      botId: chat.botId,
      session: { spaceId: chat.spaceId, userId: chat.userId },
    };
  }

  type Fixture = Awaited<ReturnType<typeof setup>>;

  async function enqueue(tx: Prisma.TransactionClient, { claim, channel }: Fixture) {
    const idempotencyKey = `goal-delivery:${claim.deliveryKey}`;
    const [row] = await tx.messagingOutbound.createManyAndReturn({
      data: {
        id: channel.id,
        idempotencyKey,
        kind: channel.kind,
        identityId: channel.identityId,
        body: "sample",
      },
      skipDuplicates: true,
      select: { id: true },
    });
    return (
      row?.id ??
      (
        await tx.messagingOutbound.findUniqueOrThrow({
          where: { idempotencyKey },
          select: { id: true },
        })
      ).id
    );
  }

  function bind(tx: Prisma.TransactionClient, fixture: Fixture) {
    return bindDeliveryAttemptIn(tx, fixture.claim, fixture.channel, fixture.destination, () =>
      enqueue(tx, fixture),
    );
  }

  const read = (id: string) =>
    asSystem(second.prisma).$transaction((tx) => readDeliveryAttemptBindingIn(tx, id));

  it("matches only the original destination and attempt, including after live rebind", async () => {
    const fixture = await setup();
    const owner = asSystem(db.prisma);
    const keys = await runAsSystem("load destination proof keys", () =>
      prepareDeliveryDestinationKeys(db.prisma, fixture.session.spaceId),
    );
    const match = (destination = fixture.destination, attempt = fixture.claim.attempt) =>
      asSystem(second.prisma).$transaction((tx) =>
        matchesDeliveryDestinationIn(
          tx,
          keys,
          { ...fixture.claim, attempt, channelRowId: fixture.channel.id },
          destination,
        ),
      );
    const send = () =>
      owner.$transaction((tx) =>
        bindDeliveryAttemptIn(
          tx,
          fixture.claim,
          fixture.channel,
          fixture.destination,
          () => enqueue(tx, fixture),
          keys,
        ),
      );
    expect(await send()).toBe("bound");
    expect(await match()).toBe(true);
    const proof = () => asSystem(second.prisma).$queryRaw<Array<{ proof: string }>>`
      SELECT "destinationProof" AS proof FROM goal_delivery_attempt_bindings
      WHERE "channelRowId" = ${fixture.channel.id}
    `;
    const original = await proof();
    expect(original[0]?.proof).toMatch(/^rkz1:/);
    expect(original[0]?.proof).not.toContain(fixture.destination.address);
    expect(await send()).toBe("replayed");
    expect(await proof()).toEqual(original);
    expect(await match(fixture.destination, 2n)).toBe(false);
    const { id: installationId } = await owner.messagingInstallation.create({
      data: {
        ...fixture.session,
        botId: fixture.botId,
        provider: fixture.destination.provider,
        workspaceId: randomUUID(),
        workspaceName: "Fixture",
        ciphertext: "fixture",
      },
    });
    const unavailable = await runAsSystem("prepare a reader without encryption", () =>
      prepareDeliveryDestinationKeys(second.prisma, randomUUID()),
    );
    expect(
      await asSystem(second.prisma).$transaction((tx) =>
        matchesDeliveryDestinationIn(
          tx,
          unavailable,
          {
            ...fixture.claim,
            channelRowId: fixture.channel.id,
          },
          fixture.destination,
        ),
      ),
    ).toBe(false);
    for (const rebind of [{ installationId }, { address: "replacement@example.test" }]) {
      await owner.messagingIdentity.update({
        where: { id: fixture.destination.id },
        data: { installationId: fixture.destination.installationId, ...rebind },
      });
      const current = { ...fixture.destination, ...rebind };
      expect(await match(current)).toBe(false);
      expect(
        await owner.$transaction((tx) =>
          bindDeliveryAttemptIn(
            tx,
            fixture.claim,
            fixture.channel,
            current,
            () => enqueue(tx, fixture),
            keys,
          ),
        ),
      ).toBe("conflict");
      expect(await proof()).toEqual(original);
    }
  });

  it("keeps legacy rows undecided and rolls a proof back with its queue row", async () => {
    const legacy = await setup();
    const owner = asSystem(db.prisma);
    expect(await owner.$transaction((tx) => bind(tx, legacy))).toBe("bound");
    const keys = await runAsSystem("load legacy fixture keys", () =>
      prepareDeliveryDestinationKeys(db.prisma, legacy.session.spaceId),
    );
    await expect(
      owner.$transaction((tx) =>
        matchesDeliveryDestinationIn(
          tx,
          keys,
          {
            ...legacy.claim,
            channelRowId: legacy.channel.id,
          },
          legacy.destination,
        ),
      ),
    ).resolves.toBe(false);
    const fresh = await setup();
    const freshKeys = await runAsSystem("load rollback fixture keys", () =>
      prepareDeliveryDestinationKeys(db.prisma, fresh.session.spaceId),
    );
    await expect(
      owner.$transaction(async (tx) => {
        expect(
          await bindDeliveryAttemptIn(
            tx,
            fresh.claim,
            fresh.channel,
            fresh.destination,
            () => enqueue(tx, fresh),
            freshKeys,
          ),
        ).toBe("bound");
        throw new Error("rollback fixture");
      }),
    ).rejects.toThrow("rollback fixture");
    expect(await read(fresh.channel.id)).toBeUndefined();
    expect(
      await asSystem(second.prisma).messagingOutbound.findUnique({
        where: { id: fresh.channel.id },
      }),
    ).toBeNull();
  });
});
