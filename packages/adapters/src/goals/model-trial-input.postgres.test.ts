import { randomUUID } from "node:crypto";
import type { JobPublisher } from "@rakazo/adapter-kit";
import { createGoalWebhookReceiver } from "@rakazo/adapters/goal-webhook";
import {
  asSystem,
  createDb,
  provisionMessagingIdentity,
  runAsSystem,
  runAsTenant,
} from "@rakazo/db";
import { prepareQuoteSnapshotKeys, readQuoteSnapshotIn } from "@rakazo/db/goal-quote-snapshot";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ExecutorDeps } from "../runs/executor/executor-deps.js";
import { startAttempt } from "../runs/lifecycle/run-attempt.js";
import { claimRun } from "../runs/lifecycle/run-lifecycle.js";
import { GraphileJobPublisher } from "../runs/wakeups/wakeup.js";
import type { GoalModelTrial, HeldGoalInterpretation } from "./model-trial-input.js";
import { prepareGoalModelTrialInput } from "./model-trial-input.js";

const url = process.env.DATABASE_URL;
describe.runIf(process.env.VERIFY_DATABASE === "1" && url)(
  "held goal model input (PostgreSQL)",
  () => {
    let api: ReturnType<typeof createDb>;
    let inspector: typeof api;
    let pool: Pool;
    let jobs: GraphileJobPublisher;
    const spaces: string[] = [],
      users: string[] = [],
      addresses: string[] = [];
    beforeAll(() => {
      api = createDb(url!, { encryptContent: true });
      inspector = createDb(url!);
      pool = new Pool({ connectionString: url!, max: 3 });
      jobs = new GraphileJobPublisher(pool);
    });
    afterAll(async () => {
      try {
        const db = asSystem(api.prisma);
        await db.goal.deleteMany({ where: { spaceId: { in: spaces } } });
        await db.routine.deleteMany({ where: { spaceId: { in: spaces } } });
        await db.secret.deleteMany({ where: { spaceId: { in: spaces } } });
        await db.messagingIdentity.deleteMany({ where: { address: { in: addresses } } });
        await db.organization.deleteMany({ where: { id: { in: spaces } } });
        await db.user.deleteMany({ where: { id: { in: users } } });
      } finally {
        await jobs.close();
        await pool.end();
        for (const db of [api, inspector]) {
          await db.prisma.$disconnect();
          await db.pool.end();
        }
      }
    });

    async function fixture() {
      const db = asSystem(api.prisma);
      const address = `${randomUUID()}@example.test`;
      const { spaceId, userId, botId, threadId } = await runAsSystem(
        "create an isolated webhook subscription",
        () => provisionMessagingIdentity(api.prisma, { provider: "email", address }),
      );
      spaces.push(spaceId);
      users.push(userId);
      addresses.push(address);
      const { id: membershipId } = await db.spaceMember.findFirstOrThrow({
        where: { spaceId, userId },
      });
      const chat = await db.thread.create({
        data: { spaceId, userId, memberUserId: userId, memberBotId: botId },
      });
      const { id: secretId } = await db.secret.create({
        data: { spaceId, userId, kind: "webhook", ciphertext: "sealed" },
      });
      await db.bot.update({ where: { id: botId }, data: { webhookSecretId: secretId } });
      const connection = await db.connection.create({
        data: {
          spaceId,
          userId,
          connectorId: "mail",
          provider: "imap",
          displayName: "Inbox",
          status: "connected",
        },
      });
      const routine = await db.routine.create({
        data: {
          spaceId,
          userId,
          botId,
          threadId,
          name: "Inbox",
          prompt: "Read",
          crons: [],
          active: true,
          webhookEnabled: true,
        },
      });
      const goalId = randomUUID();
      await db.goal.create({
        data: {
          id: goalId,
          spaceId,
          ownerId: userId,
          membershipId,
          botId,
          threadId: chat.id,
          creationKey: goalId,
          creationHash: "synthetic",
          instructionRef: "private",
          policyRef: "read",
        },
      });
      const sourceId = randomUUID();
      await db.goalSource.create({
        data: {
          goalId,
          sourceId,
          bindingRef: connection.id,
          mode: "append",
          routineId: routine.id,
        },
      });
      const readback = asSystem(inspector.prisma);
      const delivery = {
        spaceId,
        userId,
        botId,
        secretId,
        routineIds: [routine.id],
        eventId: "k7",
        body: "synthetic update",
      };
      return {
        goalId,
        sourceId,
        delivery,
        connection: connection.id,
        routine: routine.id,
        membershipId,
        db,
        readback,
      };
    }

    async function claimQuoteRun(
      target: Awaited<ReturnType<typeof fixture>>,
      runId: string,
      batchId: string,
      generation: bigint,
      workerId: string,
    ) {
      const row = await target.readback.run.findUniqueOrThrow({ where: { id: runId } });
      const claimed = await runAsTenant(target.delivery, () =>
        claimRun({ prisma: api.prisma, jobs } as unknown as ExecutorDeps, row, workerId, {
          batchId,
          generation: String(generation),
        }),
      );
      if (!claimed) throw new Error("The test run was not claimed");
      const attempt = await startAttempt(target.db, runId, { workerId, fence: claimed.fence });
      if (!attempt) throw new Error("The test attempt was not opened");
      const { grantEpoch } = await target.readback.goal.findUniqueOrThrow({
        where: { id: target.goalId },
      });
      return { fence: claimed.fence, attemptId: attempt.id, grantEpoch };
    }

    async function heldFixture() {
      const target = await fixture();
      const publisher: Pick<JobPublisher, "enqueue" | "enqueueIn" | "cancelIn"> = {
        async enqueue() {},
        enqueueIn: (tx, job) => jobs.enqueueIn(tx, job),
        cancelIn: (tx, key) => jobs.cancelIn(tx, key),
      };
      const { spaceId, userId, botId, secretId } = target.delivery;
      const receiver = createGoalWebhookReceiver(api.prisma, publisher, (binding) =>
        binding.goalId === target.goalId &&
        binding.sourceId === target.sourceId &&
        binding.epoch === 1n &&
        binding.bindingRef === target.connection &&
        binding.spaceId === spaceId &&
        binding.userId === userId &&
        binding.botId === botId &&
        binding.secretId === secretId &&
        binding.routineId === target.routine
          ? { protocol: "synthetic-quote-v1", currency: "USD", minorDigits: 2 }
          : undefined,
      );
      await receiver.receive({
        ...target.delivery,
        body: JSON.stringify({
          protocol: "synthetic-quote-v1",
          version: "2",
          amountMinor: "2450",
          currency: "USD",
        }),
      });
      const batch = await target.readback.goalBatch.findFirstOrThrow({
        where: { goalId: target.goalId },
      });
      if (!batch.runId) throw new Error("Quote was not attached to a run");
      const runId = batch.runId;
      const workerId = "goal-model-test-worker";
      const execution = await claimQuoteRun(
        target,
        runId,
        batch.batchId,
        batch.generation,
        workerId,
      );
      const row = await target.readback.goalInbox.findFirstOrThrow({
        where: { goalId: target.goalId, batchId: batch.batchId },
      });
      const { leaseExpiresAt } = await target.readback.run.findUniqueOrThrow({
        where: { id: runId },
      });
      if (!leaseExpiresAt) throw new Error("The claim did not establish a lease");
      const claim = {
        goalId: target.goalId,
        batchId: batch.batchId,
        runId,
        generation: batch.generation,
        workerId,
        ...execution,
        spaceId,
        userId,
      };
      const quote = await runAsTenant({ spaceId, userId }, async () => {
        const keys = await prepareQuoteSnapshotKeys(inspector.prisma, spaceId, "read");
        return inspector.prisma.$transaction((tx) =>
          readQuoteSnapshotIn(keys, tx, { ...claim, seq: row.seq }),
        );
      });
      if (quote.kind !== "quote") throw new Error("The claimed source could not be read");
      const scope = {
        ...claim,
        memberId: target.membershipId,
        source: { seq: row.seq, stepKey: quote.stepKey, payloadHash: quote.payloadHash },
      };
      const metering = {
        payerRef: spaceId,
        fundingSource: "operator" as const,
        priceVersion: "fixture-price",
        upperMicros: 1n,
        window: {
          startsAt: new Date(0),
          endsAt: new Date(8e12),
          capMicros: 10n,
          currency: "USD",
        },
      };
      const trial: GoalModelTrial = {
        kind: "offline",
        scope: structuredClone(scope),
        metering: structuredClone(metering),
        fixtureResponse: "An offline summary",
      };
      const held: HeldGoalInterpretation = {
        scope,
        metering,
        leaseExpiresAt,
        decision: { kind: "interpret", input: quote.quoteMicros },
      };
      const signal = new AbortController().signal;
      const prepare = (grant: GoalModelTrial | undefined, facts = held) =>
        prepareGoalModelTrialInput(
          { prisma: inspector.prisma, goalModelTrial: grant },
          facts,
          signal,
        );
      const reservations = () =>
        target.readback.goalReservation.count({
          where: { goalId: target.goalId },
        });
      return { claim, held, prepare, reservations, target, trial };
    }

    it("prepares the separate offline model for the original live claim without reserving", async () => {
      const { claim, prepare, reservations, trial } = await heldFixture();
      const input = await prepare(trial);
      expect(input?.budget).toMatchObject({
        goalId: claim.goalId,
        runId: claim.runId,
        spaceId: claim.spaceId,
        userId: claim.userId,
        payerRef: trial.metering.payerRef,
        fundingSource: "operator",
        model: "offline-fixture",
      });
      expect((await prepare(trial))?.budget.callId).toBe(input?.budget.callId);
      expect(await reservations()).toBe(0);
    });

    it("refuses absent or different grants, changed payer and unnecessary interpretation", async () => {
      const { held, prepare, reservations, trial } = await heldFixture();
      expect(await prepare(undefined)).toBeUndefined();
      expect(
        await prepare({ ...trial, kind: "remote" } as unknown as GoalModelTrial),
      ).toBeUndefined();
      expect(
        await prepare({ ...trial, scope: { ...trial.scope, memberId: randomUUID() } }),
      ).toBeUndefined();
      expect(
        await prepare(trial, { ...held, metering: { ...held.metering, payerRef: "other" } }),
      ).toBeUndefined();
      for (const kind of ["unchanged", "complete"] as const) {
        expect(await prepare(trial, { ...held, decision: { kind } })).toBeUndefined();
      }
      expect(await reservations()).toBe(0);
    });

    it("rechecks member and frozen source even when both supplied scopes agree", async () => {
      const { held, prepare, reservations, trial } = await heldFixture();
      for (const scope of [
        { ...held.scope, memberId: randomUUID() },
        { ...held.scope, source: { ...held.scope.source, payloadHash: "other" } },
      ]) {
        expect(await prepare({ ...trial, scope }, { ...held, scope })).toBeUndefined();
      }
      expect(await reservations()).toBe(0);
    });

    it("rejects a previously authorized attempt after its fence changes", async () => {
      const { claim, prepare, reservations, target, trial } = await heldFixture();
      await target.db.run.update({
        where: { id: claim.runId },
        data: { leaseFence: { increment: 1 } },
      });
      expect(await prepare(trial)).toBeUndefined();
      expect(await reservations()).toBe(0);
    });

    it("rejects a previously authorized attempt after the goal grant is revoked", async () => {
      const { claim, prepare, reservations, target, trial } = await heldFixture();
      await target.db.goal.update({
        where: { id: claim.goalId },
        data: { grantEpoch: { increment: 1 } },
      });
      expect(await prepare(trial)).toBeUndefined();
      expect(await reservations()).toBe(0);
    });
  },
);
