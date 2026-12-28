import { randomUUID } from "node:crypto";
import type { Prisma } from "@rakazo/db";
import {
  asSystem,
  createDb,
  IsolationError,
  matchesDeliveryResult,
  runAsSystem,
  runAsTenant,
} from "@rakazo/db";
import {
  bindDeliveryAttemptIn,
  prepareDeliveryDestinationKeys,
} from "@rakazo/db/goal-delivery-attempt-binding";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { GraphileJobPublisher } from "../runs/wakeups/wakeup.js";
import { stageOwnerDelivery } from "./delivery.fixture.js";
import { createStartDelivery } from "./send.js";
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
    const leaseUntil = new Date(Date.now() + 300_000);
    const { goalId, identity, destination, generation, effectId, requestHash, row, session } =
      await stageOwnerDelivery(db.prisma, { generation: 8n, expiresAt: leaseUntil });
    const system = asSystem(db.prisma);
    await system.goalOutbox.updateMany({
      where: { goalId, deliveryKey: row.deliveryKey },
      data: { state: "sending", attempt: 1n, leaseUntil },
    });
    return {
      claim: {
        keys: await runAsSystem("prepare delivery verification", () =>
          prepareDeliveryDestinationKeys(db.prisma, session.spaceId, "write"),
        ),
        goalId,
        workId: row.workId,
        deliveryKey: row.deliveryKey,
        recipientKey: identity.id,
        channel: row.channel,
        generation,
        grantEpoch: 9n,
        attempt: 1n,
        actionId: "a1",
        actionAttempt: 7n,
        effectId,
        leaseUntil,
        payloadHash: row.payloadHash,
        bodyRef: row.bodyRef,
        requestHash,
        connectionVersion: 1n,
      },
      channel: { id: randomUUID(), kind: "dm" as const, identityId: identity.id },
      destination,
      session,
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
    return bindDeliveryAttemptIn(
      tx,
      fixture.claim,
      fixture.channel,
      fixture.destination,
      () => enqueue(tx, fixture),
      fixture.claim.keys,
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

  it.each([null, "rkz1:unreadable"])(
    "keeps an unverified destination private when the original proof is %s",
    async (proof) => {
      const fixture = await setup();
      const { claim, session } = fixture;
      await asSystem(db.prisma).$transaction(async (tx) => {
        const id = await enqueue(tx, fixture);
        await tx.messagingOutbound.update({ where: { id }, data: { status: "sent" } });
        await tx.$executeRaw`
          INSERT INTO goal_delivery_attempt_bindings
            ("channelRowId", "goalId", "deliveryKey", "recipientKey", channel,
             generation, "grantEpoch", attempt, "actionId", "actionAttempt", "effectId", "destinationProof")
          VALUES (${id}, ${claim.goalId}, ${claim.deliveryKey}, ${claim.recipientKey}, ${claim.channel},
                  ${claim.generation}, ${claim.grantEpoch}, ${claim.attempt}, ${claim.actionId},
                  ${claim.actionAttempt}, ${claim.effectId}, ${proof})
        `;
      });
      const key = await uncertain(fixture, false);
      const jobs = new GraphileJobPublisher(db.pool);
      const lookup = vi.fn(async () => undefined);
      try {
        const recover = createStartDelivery(db.prisma, jobs, session.spaceId, undefined, lookup);
        await expect(recover(key.workId, String(key.generation))).rejects.toMatchObject({
          held: true,
        });
        expect(lookup).not.toHaveBeenCalled();
        expect(await read(key)).toEqual({ kind: "pending" });
      } finally {
        await jobs.close();
      }
    },
  );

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

  it("ties a frozen attachment to the specific publication and recipient", async () => {
    const { request, artifactRef, row } = await stageOwnerDelivery(db.prisma);
    expect(matchesDeliveryResult(request, row)).toBe(true);
    for (const attachment of [artifactRef, `${artifactRef}@3`, `${artifactRef}@04`]) {
      expect(matchesDeliveryResult({ ...request, attachment, inputs: [attachment] }, row)).toBe(
        false,
      );
    }
    expect(matchesDeliveryResult({ ...request, recipientKey: "another" }, row)).toBe(false);
    expect(matchesDeliveryResult({ ...request, inputs: [...request.inputs, "other@1"] }, row)).toBe(
      false,
    );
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
