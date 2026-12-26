import { randomUUID } from "node:crypto";
import type { JobPublisher } from "@rakazo/adapter-kit";
import { createGoalWebhookReceiver } from "@rakazo/adapters/goal-webhook";
import {
  asSystem,
  createDb,
  IsolationError,
  provisionMessagingIdentity,
  runAsSystem,
  runAsTenant,
} from "@rakazo/db";
import { prepareQuoteSnapshotKeys, readQuoteSnapshotIn } from "@rakazo/db/goal-quote-snapshot";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { READ_ONLY_CAPABILITY } from "../runs/assembly/goal-read.js";
import type { ReadOnlyGoalRuntime } from "../runs/assembly/run-assembly.js";
import { assembleRunTurn } from "../runs/assembly/run-assembly.js";
import type { ExecutorDeps } from "../runs/executor/executor-deps.js";
import { startAttempt } from "../runs/lifecycle/run-attempt.js";
import { claimRun } from "../runs/lifecycle/run-lifecycle.js";
import { GraphileJobPublisher } from "../runs/wakeups/wakeup.js";

const url = process.env.DATABASE_URL;
describe.runIf(process.env.VERIFY_DATABASE === "1" && url)(
  "verified webhook quote snapshots (PostgreSQL)",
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

    async function fixture(sourceId = randomUUID(), bound = true) {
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
      if (bound)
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
      const state = async () => ({
        inbox: await readback.goalInbox.count({ where: { goalId } }),
        batches: await readback.goalBatch.count({ where: { goalId } }),
      });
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
        state,
        db,
        readback,
      };
    }

    const quoteBody = (amountMinor = "2450", currency = "USD", protocol = "synthetic-quote-v1") =>
      JSON.stringify({ protocol, version: "2", amountMinor, currency });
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

    function receiver(
      quoteDb = api,
      selected?: Awaited<ReturnType<typeof fixture>>,
      enabled = () => true,
      afterEnqueue?: (job: Parameters<JobPublisher["enqueueIn"]>[1]) => Promise<void>,
    ) {
      const started: string[] = [];
      const committedAtWake: number[] = [];
      const publisher: Pick<JobPublisher, "enqueue" | "enqueueIn" | "cancelIn"> = {
        async enqueue(job) {
          if (job.name !== "run.continue") return;
          started.push(job.payload.runId);
          committedAtWake.push(
            await asSystem(inspector.prisma).goalBatch.count({
              where: { runId: job.payload.runId },
            }),
          );
        },
        async enqueueIn(tx, job) {
          await jobs.enqueueIn(tx, job);
          await afterEnqueue?.(job);
        },
        cancelIn: (tx, key) => jobs.cancelIn(tx, key),
      };
      return {
        started,
        committedAtWake,
        ...createGoalWebhookReceiver(
          quoteDb.prisma,
          publisher,
          selected
            ? (binding) =>
                enabled() &&
                binding.goalId === selected.goalId &&
                binding.sourceId === selected.sourceId &&
                binding.epoch === 1n &&
                binding.bindingRef === selected.connection &&
                binding.spaceId === selected.delivery.spaceId &&
                binding.userId === selected.delivery.userId &&
                binding.botId === selected.delivery.botId &&
                binding.secretId === selected.delivery.secretId &&
                binding.routineId === selected.routine
                  ? { protocol: "synthetic-quote-v1", currency: "USD", minorDigits: 2 }
                  : undefined
            : undefined,
        ),
      };
    }
    it("assembles a claimed quote into a private checkpoint before model setup", async () => {
      const target = await fixture();
      await receiver(api, target).receive({ ...target.delivery, body: quoteBody() });
      const {
        goalId,
        delivery: { spaceId, userId, botId },
      } = target;
      const batch = await target.readback.goalBatch.findFirstOrThrow({ where: { goalId } });
      const { runId, batchId, generation } = batch;
      if (!runId) throw new Error("missing run");
      const workerId = "quote-reader";
      const { attemptId, grantEpoch, fence } = await claimQuoteRun(
        target,
        runId,
        batchId,
        generation,
        workerId,
      );
      const { threadId, membershipId, checkpointVersion } =
        await target.readback.goal.findUniqueOrThrow({ where: { id: goalId } });
      if (!threadId) throw new Error("missing thread");
      const { seq } = await target.readback.goalInbox.findFirstOrThrow({
        where: { goalId, batchId },
      });
      const read = [READ_ONLY_CAPABILITY] as const;
      const results: unknown[] = [];
      const readOnlyGoal: ReadOnlyGoalRuntime = {
        spaceId,
        select: async () => ({
          claim: { goalId, batchId, generation, runId },
          seq,
          memberId: membershipId,
          grantEpoch,
          checkpointVersion,
          context: {
            account: { spaceId, userId },
            goal: { ownerId: userId, spaceId, threadId, botId },
            chat: { id: threadId, spaceId, memberUserId: userId, memberBotId: botId },
            generation,
            scope: { goal: read, member: read, connection: read, tool: read },
            capabilities: { model: false, writeTools: false },
          },
        }),
        async settle(_, result) {
          results.push(result);
        },
      };
      const run = await target.readback.run.findUniqueOrThrow({ where: { id: runId } });
      const held = {
        run,
        runId,
        workerId,
        attempt: { id: attemptId },
        lease: { valid: true },
        fence,
        deps: { prisma: api.prisma, readOnlyGoal },
      } as unknown as Parameters<typeof assembleRunTurn>[1];
      await target.db.goalJournal.create({
        data: {
          goalId,
          commandKey: `activate:${goalId}`,
          revision: 1n,
          inputHash: "synthetic",
          actorKind: "member",
          disposition: "applied",
          subjectRef: "trial-read",
          reason: new Date().toISOString(),
        },
      });
      for (const reader of [undefined, { ...readOnlyGoal, spaceId: randomUUID() }]) {
        const noReader = { ...held, deps: { ...held.deps, readOnlyGoal: reader } };
        expect(
          await assembleRunTurn({} as Parameters<typeof assembleRunTurn>[0], noReader),
        ).toBeUndefined();
        expect(results).toEqual([]);
        expect(await target.readback.goalCheckpoint.count({ where: { goalId } })).toBe(0);
        expect(await target.readback.run.findUniqueOrThrow({ where: { id: runId } })).toMatchObject(
          {
            status: "running",
            leaseOwner: workerId,
            leaseFence: fence,
          },
        );
      }
      expect(
        await assembleRunTurn({} as Parameters<typeof assembleRunTurn>[0], held),
      ).toBeUndefined();
      expect(results).toMatchObject([
        { kind: "draft", usage: { modelCalls: 0, outboundSends: 0 } },
      ]);
      expect(await target.readback.goalPrivateDraft.count({ where: { goalId } })).toBe(1);
      expect(await target.readback.goalCheckpoint.count({ where: { goalId, batchId } })).toBe(1);
    });

    it("seals the first quote through the real receiver and confines authorized reads to one current attempt", async () => {
      const target = await fixture();
      const port = receiver(api, target);
      const body = quoteBody("900719925474099");
      const delivery = { ...target.delivery, body };
      const [one, two] = await Promise.all([port.receive(delivery), port.receive(delivery)]);
      expect(one).toEqual(two);
      expect(await target.state()).toEqual({ inbox: 1, batches: 1 });
      const row = await target.readback.goalInbox.findFirstOrThrow({
        where: { goalId: target.goalId },
      });
      const snapshot = await target.readback.goalInboxQuoteSnapshot.findUniqueOrThrow({
        where: { goalId_seq: { goalId: row.goalId, seq: row.seq } },
      });
      expect(snapshot.quoteSnapshotCiphertext).toMatch(/^rkz1:/);
      expect(snapshot.quoteSnapshotCiphertext).not.toContain("9007199254740990000");
      await port.receive(delivery);
      expect(
        await target.readback.goalInboxQuoteSnapshot.findUniqueOrThrow({
          where: { goalId_seq: { goalId: row.goalId, seq: row.seq } },
        }),
      ).toEqual(snapshot);
      const batch = await target.readback.goalBatch.findFirstOrThrow({
        where: { goalId: target.goalId },
      });
      if (!batch.runId) throw new Error("Quote was not attached to a run");
      const runId = batch.runId;
      const workerId = "quote-test-worker";
      const execution = await claimQuoteRun(
        target,
        runId,
        batch.batchId,
        batch.generation,
        workerId,
      );
      const { userId, spaceId } = delivery;
      const other = await fixture();
      expect(
        await runAsTenant(other.delivery, () =>
          inspector.prisma.goalInbox.findMany({ where: { goalId: target.goalId } }),
        ),
      ).toEqual([]);
      expect(
        await runAsTenant({ userId, spaceId }, () =>
          inspector.prisma.goalInboxQuoteSnapshot.findMany({ where: { goalId: target.goalId } }),
        ),
      ).toEqual([]);
      expect(
        await runAsTenant({ userId, spaceId }, () =>
          inspector.prisma.goalInboxQuoteSnapshot.updateMany({
            where: { goalId: target.goalId },
            data: { quoteSnapshotCiphertext: "tenant write" },
          }),
        ),
      ).toEqual({ count: 0 });
      const claim = {
        goalId: target.goalId,
        batchId: batch.batchId,
        runId,
        generation: batch.generation,
        seq: row.seq,
        workerId,
        ...execution,
        userId,
        spaceId,
      };
      const read = (override = {}) =>
        runAsTenant({ userId, spaceId }, async () => {
          const keys = await prepareQuoteSnapshotKeys(inspector.prisma, spaceId, "read");
          return inspector.prisma.$transaction((tx) =>
            readQuoteSnapshotIn(keys, tx, { ...claim, ...override }),
          );
        });
      expect(await read()).toMatchObject({
        kind: "quote",
        quoteMicros: "9007199254740990000",
        quoteVersion: "2",
        currency: "USD",
      });
      expect(await read({ attemptId: randomUUID() })).toEqual({ kind: "wait" });
      await expect(port.receive({ ...delivery, body: quoteBody("777") })).rejects.toThrow();
      expect(
        await target.readback.goalInboxQuoteSnapshot.findUnique({
          where: { goalId_seq: { goalId: row.goalId, seq: row.seq } },
        }),
      ).toEqual(snapshot);
      expect(await read()).toMatchObject({
        kind: "quote",
        quoteVersion: "2",
        quoteMicros: "9007199254740990000",
      });
      expect(await read({ fence: execution.fence + 1 })).toEqual({ kind: "wait" });
      expect(await read({ userId: randomUUID() })).toEqual({ kind: "wait" });
      const wrong = await target.db.connection.create({
        data: {
          spaceId,
          userId,
          connectorId: "mail",
          provider: "imap",
          displayName: "Other",
          status: "connected",
        },
      });
      await target.db.goalSource.updateMany({
        where: { goalId: target.goalId },
        data: { bindingRef: wrong.id },
      });
      expect(await read()).toEqual({ kind: "wait" });
      await target.db.goalSource.updateMany({
        where: { goalId: target.goalId },
        data: { bindingRef: target.connection },
      });

      await target.db.connection.update({
        where: { id: target.connection },
        data: { status: "disconnected" },
      });
      expect(await read()).toEqual({ kind: "wait" });
    });

    it("leaves old hash receipts empty after replays with quote support enabled", async () => {
      const target = await fixture();
      const delivery = {
        ...target.delivery,
        body: quoteBody(),
      };
      const old = await receiver().receive(delivery);
      expect(await receiver(api, target).receive(delivery)).toEqual(old);
      const row = await target.readback.goalInbox.findFirstOrThrow({
        where: { goalId: target.goalId },
      });
      expect(row.inputRef).toMatch(/^sha256:/);
      expect(
        await target.readback.goalInboxQuoteSnapshot.count({ where: { goalId: row.goalId } }),
      ).toBe(0);
      const batch = await target.readback.goalBatch.findFirstOrThrow({
        where: { goalId: target.goalId },
      });
      if (!batch.runId) throw new Error("Legacy quote was not attached to a run");
      const runId = batch.runId;
      const workerId = "old-quote-test";
      const execution = await claimQuoteRun(
        target,
        runId,
        batch.batchId,
        batch.generation,
        workerId,
      );
      const { userId, spaceId } = delivery;
      const result = await runAsTenant({ userId, spaceId }, async () => {
        const keys = await prepareQuoteSnapshotKeys(inspector.prisma, spaceId, "read");
        return inspector.prisma.$transaction((tx) =>
          readQuoteSnapshotIn(keys, tx, {
            goalId: target.goalId,
            batchId: batch.batchId,
            runId,
            generation: batch.generation,
            seq: row.seq,
            workerId,
            ...execution,
            userId,
            spaceId,
          }),
        );
      });
      expect(result).toEqual({ kind: "wait" });
    });

    it("rejects protocol and unit changes and overflows before writing", async () => {
      const target = await fixture();
      const port = receiver(api, target);
      const delivery = { ...target.delivery, body: quoteBody() };
      for (const body of [
        quoteBody("2450", "JPY"),
        quoteBody("2450", "USD", "unknown-v2"),
        quoteBody("922337203685478"),
        quoteBody("1.25"),
        quoteBody("-1"),
      ]) {
        await expect(port.receive({ ...delivery, body })).rejects.toMatchObject({
          kind: "BAD_REQUEST",
        });
      }
      expect(await target.state()).toEqual({ inbox: 0, batches: 0 });
      expect(port.started).toEqual([]);
      await expect(port.receive({ ...delivery, userId: randomUUID() })).rejects.toBeInstanceOf(
        IsolationError,
      );
      expect(await target.state()).toEqual({ inbox: 0, batches: 0 });
      await receiver().receive(delivery);
      const row = await target.readback.goalInbox.findFirstOrThrow({
        where: { goalId: target.goalId },
      });
      expect(
        await target.readback.goalInboxQuoteSnapshot.count({ where: { goalId: row.goalId } }),
      ).toBe(0);
    });

    it("does not store the quote or start a batch for an ended subscription", async () => {
      const f = await fixture();
      const port = receiver(api, f);
      await f.db.goal.update({ where: { id: f.goalId }, data: { endsAt: new Date(0) } });
      await expect(port.receive({ ...f.delivery, body: quoteBody() })).rejects.toBeInstanceOf(
        IsolationError,
      );
      expect(await f.state()).toEqual({ inbox: 0, batches: 0 });
      expect(await f.readback.goalInboxQuoteSnapshot.count({ where: { goalId: f.goalId } })).toBe(
        0,
      );
      expect(port.started).toHaveLength(0);
    });

    it("rechecks the configured subscription under lock before accepting a quote", async () => {
      const target = await fixture();
      let checks = 0;
      const port = receiver(api, target, () => ++checks === 1);
      await expect(port.receive({ ...target.delivery, body: quoteBody() })).rejects.toBeInstanceOf(
        IsolationError,
      );
      expect(checks).toBe(2);
      expect(await target.state()).toEqual({ inbox: 0, batches: 0 });
      expect(
        await target.readback.goalInboxQuoteSnapshot.count({ where: { goalId: target.goalId } }),
      ).toBe(0);
      expect(port.started).toEqual([]);
    });

    it("rolls back quote ciphertext, receipt and backup if enqueue fails after the real write", async () => {
      const target = await fixture();
      let key: string | undefined;
      const port = receiver(api, target, undefined, async (job) => {
        key = job.replaceKey;
        throw new Error("injected backup failure");
      });
      const delivery = { ...target.delivery, body: quoteBody() };
      await expect(port.receive(delivery)).rejects.toThrow("injected backup failure");
      expect(key).toBeTruthy();
      expect(await target.state()).toEqual({ inbox: 0, batches: 0 });
      expect(
        await target.readback.goalInboxQuoteSnapshot.count({ where: { goalId: target.goalId } }),
      ).toBe(0);
      expect(
        (await pool.query("select key from graphile_worker.jobs where key = $1", [key])).rowCount,
      ).toBe(0);
      expect(port.started).toEqual([]);
      await expect(receiver(api, target).receive(delivery)).resolves.toEqual({
        receipt: expect.any(String),
      });
    });

    it("rolls back the first receipt and its protection when sealing is disabled", async () => {
      const target = await fixture();
      const disabled = createDb(url!, { encryptContent: false });
      try {
        const port = receiver(disabled, target);
        const delivery = {
          ...target.delivery,
          body: quoteBody(),
        };
        await expect(port.receive(delivery)).rejects.toBeInstanceOf(IsolationError);
        expect(await target.state()).toEqual({ inbox: 0, batches: 0 });
        expect(port.started).toEqual([]);
        expect(await receiver(api, target).receive(delivery)).toEqual({
          receipt: expect.any(String),
        });
        expect(await target.state()).toEqual({ inbox: 1, batches: 1 });
      } finally {
        await disabled.prisma.$disconnect();
        await disabled.pool.end();
      }
    });
  },
);
