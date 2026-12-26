import { randomUUID } from "node:crypto";
import { goalActionRequestDigest } from "@rakazo/core/node/goal-action-key";
import {
  bindDeliveryAttemptIn,
  readDeliveryAttemptBindingIn,
} from "@rakazo/db/goal-delivery-attempt-binding";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb } from "../database/client.js";
import { asSystem, runAsSystem, runAsTenant } from "../database/row-security.js";
import { IsolationError } from "../database/scope.js";
import { provisionMessagingIdentity } from "../messaging/messaging.js";
import { stageDeliveryIn } from "./outbox.js";

const url = process.env.DATABASE_URL;
const describePostgres = process.env.VERIFY_DATABASE === "1" && url ? describe : describe.skip;

describePostgres("goal delivery attempt attribution (PostgreSQL)", () => {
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
      const queued = await tx.messagingOutbound.create({
        data: {
          idempotencyKey: `goal-delivery:${staged.deliveryKey}`,
          kind: "dm",
          identityId: identity.id,
          body: "sample",
        },
      });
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
        channel: { id: queued.id, kind: "dm" as const, identityId: identity.id },
      };
    });
    return { claim, channel, destination, session: { spaceId: chat.spaceId, userId: chat.userId } };
  }

  const read = (id: string) =>
    asSystem(second.prisma).$transaction((tx) => readDeliveryAttemptBindingIn(tx, id));

  it("concurrently records and independently reads one original attempt", async () => {
    const { claim, channel, destination, session } = await setup();
    expect(await read(channel.id)).toBeUndefined();
    const results = await Promise.all(
      [db, second].map((connection) =>
        asSystem(connection.prisma).$transaction((tx) =>
          bindDeliveryAttemptIn(tx, claim, channel, destination),
        ),
      ),
    );
    expect(results.sort()).toEqual(["bound", "replayed"]);
    const {
      leaseUntil: _,
      payloadHash: _payload,
      bodyRef: _body,
      requestHash: _request,
      connectionVersion: _connection,
      ...frozen
    } = claim;
    expect(await read(channel.id)).toEqual({ ...frozen, channelRowId: channel.id });
    await runAsTenant(session, () =>
      db.prisma.$transaction(async (tx) => {
        expect(
          await tx.$queryRaw`SELECT "channelRowId" FROM goal_delivery_attempt_bindings`,
        ).toEqual([]);
        await expect(readDeliveryAttemptBindingIn(tx, channel.id)).rejects.toBeInstanceOf(
          IsolationError,
        );
      }),
    );
  });

  it("refuses a different live attempt without overwriting the original channel key", async () => {
    const { claim, channel, destination } = await setup();
    const system = asSystem(db.prisma);
    const bind = (attempt: typeof claim, to = destination) =>
      system.$transaction((tx) => bindDeliveryAttemptIn(tx, attempt, channel, to));
    expect(await bind({ ...claim, actionAttempt: 6n })).toBe("conflict");
    expect(await read(channel.id)).toBeUndefined();
    expect(await bind(claim)).toBe("bound");
    expect(await bind(claim, { ...destination, address: "wrong@example.test" })).toBe("conflict");
    await system.$executeRaw`UPDATE goal_outbox SET attempt = 2 WHERE "goalId" = ${claim.goalId}`;
    expect(await bind({ ...claim, attempt: 2n })).toBe("conflict");
    await expect(system.$executeRaw`
      UPDATE goal_delivery_attempt_bindings SET attempt = 2 WHERE "channelRowId" = ${channel.id}
    `).resolves.toBe(0);
    expect(await read(channel.id)).toMatchObject({
      attempt: 1n,
      actionAttempt: 7n,
      effectId: claim.effectId,
    });
    const row = await system.messagingOutbound.findUniqueOrThrow({ where: { id: channel.id } });
    expect(row.idempotencyKey).toBe(`goal-delivery:${claim.deliveryKey}`);
  });

  it("rolls back a newly recorded binding and refuses tenant inserts", async () => {
    const { claim, channel, destination, session } = await setup();
    await expect(
      asSystem(db.prisma).$transaction(async (tx) => {
        expect(await bindDeliveryAttemptIn(tx, claim, channel, destination)).toBe("bound");
        throw new Error("rollback channel handoff");
      }),
    ).rejects.toThrow("rollback channel handoff");
    expect(await read(channel.id)).toBeUndefined();
    await expect(
      runAsTenant(session, () =>
        db.prisma.$transaction(
          (tx) => tx.$executeRaw`
      INSERT INTO goal_delivery_attempt_bindings (
        "channelRowId", "goalId", "deliveryKey", "recipientKey", channel, generation,
        "grantEpoch", attempt, "actionId", "actionAttempt", "effectId"
      ) VALUES (
        ${channel.id}, ${claim.goalId}, ${claim.deliveryKey}, ${claim.recipientKey},
        ${claim.channel}, ${claim.generation}, ${claim.grantEpoch}, ${claim.attempt},
        ${claim.actionId}, ${claim.actionAttempt}, ${claim.effectId}
      )
    `,
        ),
      ),
    ).rejects.toThrow(/row-level security|permission denied/i);
    expect(await read(channel.id)).toBeUndefined();
  });
});
