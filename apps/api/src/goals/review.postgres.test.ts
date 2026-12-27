import { randomUUID } from "node:crypto";
import { createRouterClient } from "@orpc/server";
import { applyMessagingOutboundStatus } from "@rakazo/adapters";
import { asSystem, createDb } from "@rakazo/db";
import { describe, expect, it } from "vitest";
import type { RouterDeps } from "../router.js";
import { createRouter } from "../router.js";

const databaseUrl = process.env.DATABASE_URL;
const describePostgres = process.env.VERIFY_DATABASE && databaseUrl ? describe : describe.skip;

describePostgres("goals.review across the RPC, API and database packages", () => {
  it.each([
    { scenario: "rejects an unbound delivery receipt", bound: false },
    { scenario: "verifies a bound delivery receipt once", bound: true },
  ])("$scenario", async ({ bound }) => {
    const db = createDb(databaseUrl!, { encryptContent: true });
    const observer = createDb(process.env.DATABASE_MIGRATION_URL!);
    const admin = asSystem(observer.prisma, "goal review RPC test fixture");
    const [organizationId, userId, spaceId, goalId, membershipId, effectId, runId, commandId] = [
      randomUUID(),
      randomUUID(),
      randomUUID(),
      randomUUID(),
      randomUUID(),
      randomUUID(),
      randomUUID(),
      randomUUID(),
    ] as const;
    const caller = { userId, spaceId };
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
      const { id: taskId } = await admin.task.create({
        data: { spaceId, userId, botId, threadId, prompt: "Test", status: "queued" },
      });
      await admin.run.create({
        data: {
          id: runId,
          spaceId,
          userId,
          botId,
          threadId,
          taskId,
          status: "queued",
          trigger: "user",
        },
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
        data: { goalId, batchId: "b1", runId, generation: 1n, state: "open" },
      });
      await admin.externalEffect.create({
        data: {
          id: effectId,
          spaceId,
          runId,
          kind: "send",
          status: "pending",
          request: { recipient: "u1" },
          idempotencyKey: goalId,
        },
      });
      await admin.goalAction.create({
        data: {
          goalId,
          actionId: "a1",
          batchId: "b1",
          effectId,
          requestHash: "action-hash",
          grantEpoch: 1n,
          connectionVersion: 1n,
          expiresAt: at,
          state: "uncertain",
          attempt: 2n,
        },
      });

      const outbound = await admin.messagingOutbound.create({
        data: {
          idempotencyKey: `goal-delivery:${goalId}`,
          kind: "group",
          threadId,
          body: "Synthetic result",
          provider: "linq",
          providerHandle: "fixture-handle",
          status: "sent",
          deliveryStatus: "accepted",
        },
      });
      await applyMessagingOutboundStatus(admin, {
        type: "status",
        provider: "linq",
        handle: "fixture-handle",
        status: "delivered",
      });
      expect(
        await admin.messagingOutbound.findUniqueOrThrow({ where: { id: outbound.id } }),
      ).toMatchObject({
        status: "sent",
        deliveryStatus: "delivered",
        deliveredAt: expect.any(Date),
      });

      const current = { supported: [1] };
      const router = createRouter({
        prisma: db.prisma,
        goalTrial: {
          spaceId,
          required: 1,
          producers: [current],
          consumers: { api: [current], worker: [current] },
        },
        env: {
          defaultProvider: "fake",
          defaultModel: "example",
          webOrigin: "http://127.0.0.1:5173",
          sandboxProvider: "fake",
        },
        events: {},
        jobs: {},
        dataDir: "/tmp/rakazo-goal-test",
      } as unknown as RouterDeps);
      const actor = { ...caller, email: `${userId}@example.test`, isDeploymentOwner: false };
      const client = createRouterClient(router, { context: { actor } });
      const other = createRouterClient(router, {
        context: { actor: { ...actor, userId: randomUUID() } },
      });
      const request = {
        goalId,
        actionId: "a1",
        commandId,
        expectedRevision: "3",
        resolution: "verify",
        evidenceRef: outbound.id,
      } as const;
      if (!bound) {
        const fabricated = { ...request, success: true };
        await expect(client.goals.review(fabricated)).rejects.toMatchObject({
          code: "BAD_REQUEST",
        });
        await expect(other.goals.review(request)).rejects.toMatchObject({ code: "NOT_FOUND" });
        // This row is genuinely delivered, with the same business-key convention and a known
        // destination. Its row cannot prove that the original action's attempt owns the receipt.
        await expect(client.goals.review(request)).rejects.toMatchObject({
          code: "invalid_delivery_evidence",
        });
        const stored = () =>
          admin.goalAction.findUniqueOrThrow({
            where: { goalId_actionId: { goalId, actionId: "a1" } },
          });
        expect(await stored()).toMatchObject({ state: "uncertain", receiptRef: null, attempt: 2n });
        const { evidenceRef: _unboundReceipt, ...command } = request;
        const query = { ...command, resolution: "query" } as const;
        await expect(client.goals.review(query)).rejects.toMatchObject({ code: "CONFLICT" });
        expect(await stored()).toMatchObject({ state: "uncertain", receiptRef: null, attempt: 2n });
        expect(await admin.goalJournal.count({ where: { goalId } })).toBe(0);
        expect(await admin.externalEffect.count({ where: { runId } })).toBe(1);
        return;
      }
      // Seed the committed receipt boundary. The database review suite exercises the actual writer.
      await admin.goalOutbox.create({
        data: {
          goalId,
          deliveryKey: "fixture",
          recipientKey: "recipient",
          channel: "external",
          generation: 1n,
          grantEpoch: 1n,
          actionId: "a1",
          bodyRef: "result",
          payloadHash: "hash",
          notBefore: at,
          state: "confirmed",
          attempt: 1n,
          receiptRef: outbound.id,
        },
      });
      await admin.goalDeliveryAttemptBinding.create({
        data: {
          channelRowId: outbound.id,
          goalId,
          deliveryKey: "fixture",
          recipientKey: "recipient",
          channel: "external",
          generation: 1n,
          grantEpoch: 1n,
          outboxSequence: 1n,
          actionId: "a1",
          actionSequence: 2n,
          effectId,
        },
      });
      const verified = await client.goals.review(request);
      expect(verified).toEqual({
        actionId: "a1",
        resolution: "verify",
        revision: "4",
        delivery: "confirmed",
      });
      expect(await client.goals.review(request)).toEqual(verified);
      await expect(
        client.goals.review({ ...request, evidenceRef: randomUUID() }),
      ).rejects.toMatchObject({ code: "idempotency_conflict" });
      expect(await admin.goalJournal.count({ where: { goalId } })).toBe(1);
      expect(await admin.messagingOutbound.count({ where: { threadId } })).toBe(1);
      expect(await admin.externalEffect.count({ where: { runId } })).toBe(1);
    } finally {
      await admin.organization.deleteMany({ where: { id: organizationId } });
      await admin.user.deleteMany({ where: { id: userId } });
      await Promise.all([db.prisma.$disconnect(), observer.prisma.$disconnect()]);
      await Promise.all([db.pool.end(), observer.pool.end()]);
    }
  });
});
