import { randomUUID } from "node:crypto";
import { goalActionRequestDigest } from "@rakazo/core/node/goal-action-key";
import type { Prisma } from "@rakazo/db";
import {
  asSystem,
  createDb,
  IsolationError,
  provisionMessagingIdentity,
  runAsSystem,
  runAsTenant,
  stageDeliveryIn,
} from "@rakazo/db";
import { bindDeliveryAttemptIn } from "@rakazo/db/goal-delivery-attempt-binding";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { authorizeDeliveryLookupIn } from "./send-claim.js";

const url = process.env.DATABASE_URL;
const describePostgres = process.env.VERIFY_DATABASE === "1" && url ? describe : describe.skip;

describePostgres("goal delivery reconciliation authority (PostgreSQL)", () => {
  let db: ReturnType<typeof createDb>;
  let second: ReturnType<typeof createDb>;

  beforeAll(() => {
    db = createDb(url!);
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
          workId: staged.workId,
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
    return { claim, channel, destination, session: { spaceId: chat.spaceId, userId: chat.userId } };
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

  async function uncertain(fixture: Fixture, withBinding = true) {
    const { claim } = fixture;
    await asSystem(db.prisma).$transaction(async (tx) => {
      if (withBinding) expect(await bind(tx, fixture)).toBe("bound");
      await tx.$executeRaw`
        UPDATE goal_outbox SET state='uncertain', "leaseUntil"=NULL
        WHERE "goalId"=${claim.goalId} AND "deliveryKey"=${claim.deliveryKey}
      `;
    });
    return { ...claim, channelRowId: fixture.channel.id };
  }

  function read(key: Parameters<typeof authorizeDeliveryLookupIn>[1]) {
    return asSystem(second.prisma).$transaction((tx) => authorizeDeliveryLookupIn(tx, key));
  }

  it("authorizes only the original currently uncertain attempt", async () => {
    const fixture = await setup();
    expect(await read({ ...fixture.claim, channelRowId: fixture.channel.id })).toEqual({
      kind: "pending",
    });
    const key = await uncertain(fixture);
    expect(await read(key)).toEqual({ kind: "authorized" });
    for (const override of [
      { channelRowId: randomUUID() },
      { actionAttempt: key.actionAttempt + 1n },
      { attempt: key.attempt + 1n },
      { connectionVersion: key.connectionVersion + 1n },
    ])
      expect(await read({ ...key, ...override })).toEqual({ kind: "pending" });
    expect(await read({ ...key, generation: key.generation - 1n })).toEqual({ kind: "stale" });
    expect(await read({ ...key, generation: key.generation + 1n })).toEqual({ kind: "pending" });
    await expect(
      runAsTenant(fixture.session, () =>
        second.prisma.$transaction((tx) => authorizeDeliveryLookupIn(tx, key)),
      ),
    ).rejects.toBeInstanceOf(IsolationError);
  });

  it("keeps the original uncertainty when writeback rolls back", async () => {
    const key = await uncertain(await setup());
    const failure = new Error("rollback the writeback");
    await expect(
      asSystem(second.prisma).$transaction(async (tx) => {
        expect(await authorizeDeliveryLookupIn(tx, key)).toEqual({ kind: "authorized" });
        expect(
          await tx.$executeRaw`
        UPDATE goal_outbox SET state='accepted', "receiptRef"='synthetic-receipt'
        WHERE "goalId"=${key.goalId} AND "deliveryKey"=${key.deliveryKey}
          AND "recipientKey"=${key.recipientKey} AND channel=${key.channel}
          AND attempt=${key.attempt} AND state='uncertain'
      `,
        ).toBe(1);
        throw failure;
      }),
    ).rejects.toBe(failure);
    expect(
      await asSystem(db.prisma).goalOutbox.findFirstOrThrow({
        where: { goalId: key.goalId },
      }),
    ).toMatchObject({ state: "uncertain", receiptRef: null, attempt: key.attempt });
  });

  it("rechecks the live destination after a separate connection rebinds it", async () => {
    const fixture = await setup();
    const key = await uncertain(fixture);
    expect(await read(key)).toEqual({ kind: "authorized" });
    await asSystem(db.prisma).messagingIdentity.update({
      where: { id: key.recipientKey },
      data: { address: `rebound-${key.goalId}@example.test` },
    });
    expect(await read(key)).toEqual({ kind: "pending" });
    const saved = await asSystem(second.prisma).goalOutbox.findFirstOrThrow({
      where: { goalId: key.goalId },
    });
    expect(saved).toMatchObject({ state: "uncertain", attempt: key.attempt, leaseUntil: null });
  });

  it("preserves unbound and revoked attempts rather than declaring them stale", async () => {
    const missing = await uncertain(await setup(), false);
    expect(await read(missing)).toEqual({ kind: "pending" });
    const key = await uncertain(await setup());
    expect(await read(key)).toEqual({ kind: "authorized" });
    await asSystem(db.prisma).goal.update({
      where: { id: key.goalId },
      data: { grantEpoch: key.grantEpoch + 1n },
    });
    expect(await read(key)).toEqual({ kind: "pending" });
    expect(
      await asSystem(second.prisma).goalOutbox.findFirstOrThrow({
        where: { goalId: key.goalId },
      }),
    ).toMatchObject({ state: "uncertain", attempt: key.attempt });
  });
});
