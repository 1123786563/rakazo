import { createHash, randomUUID } from "node:crypto";
import {
  asSystem,
  contentEncryptionOf,
  createDb,
  finalizeRun,
  openBatchIn,
  provisionMessagingIdentity,
  receiveIn,
  runAsSystem,
} from "@rakazo/db";
import {
  persistPrivateGoalDraftIn,
  preparePrivateGoalDraftKeys,
} from "@rakazo/db/goal-private-draft";
import { prepareQuoteSnapshotKeys, storeQuoteSnapshotIn } from "@rakazo/db/goal-quote-snapshot";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { GoalTrialDeps, RunHold } from "../lifecycle/run-attempt.js";
import { GraphileJobPublisher } from "../wakeups/wakeup.js";
import { assembleRunTurn } from "./run-assembly.js";

const databaseUrl = process.env.DATABASE_URL;
describe.runIf(process.env.VERIFY_DATABASE === "1" && databaseUrl)(
  "held executor resumes an open quote batch",
  () => {
    let writer: ReturnType<typeof createDb>;
    let observer: typeof writer;
    const spaces: string[] = [];
    const users: string[] = [];
    const addresses: string[] = [];

    beforeAll(() => {
      writer = createDb(databaseUrl!, { encryptContent: true });
      observer = createDb(databaseUrl!, { encryptContent: true });
    });

    afterAll(async () => {
      try {
        const db = asSystem(writer.prisma);
        await db.goal.deleteMany({ where: { spaceId: { in: spaces } } });
        await db.messagingIdentity.deleteMany({ where: { address: { in: addresses } } });
        await db.organization.deleteMany({ where: { id: { in: spaces } } });
        await db.user.deleteMany({ where: { id: { in: users } } });
      } finally {
        for (const db of [writer, observer]) {
          await db.prisma.$disconnect();
          await db.pool.end();
        }
      }
    });

    async function fixture() {
      const address = `${randomUUID()}@example.test`;
      const { spaceId, userId, botId } = await runAsSystem("fixture quote identity", () =>
        provisionMessagingIdentity(writer.prisma, { provider: "email", address }),
      );
      spaces.push(spaceId);
      users.push(userId);
      addresses.push(address);
      const db = asSystem(writer.prisma);
      const { id: membershipId } = await db.spaceMember.findFirstOrThrow({
        where: { spaceId, userId },
      });
      const thread = await db.thread.create({
        data: { spaceId, userId, memberUserId: userId, memberBotId: botId },
      });
      const goalId = randomUUID();
      await db.goal.create({
        data: {
          id: goalId,
          spaceId,
          ownerId: userId,
          botId,
          membershipId,
          threadId: thread.id,
          creationKey: goalId,
          creationHash: "synthetic",
          instructionRef: "private",
          policyRef: "read",
        },
      });
      const connection = await db.connection.create({
        data: {
          spaceId,
          userId,
          connectorId: "mail",
          provider: "imap",
          displayName: "Synthetic feed",
          status: "connected",
        },
      });
      const sourceId = "synthetic-source";
      await db.goalSource.create({
        data: { goalId, sourceId, bindingRef: connection.id, mode: "append" },
      });
      const payloadHash = "synthetic-payload";
      return {
        goalId,
        sourceId,
        spaceId,
        userId,
        botId,
        threadId: thread.id,
        membershipId,
        bindingRef: connection.id,
        payloadHash,
        binding: { goalId, sourceId, epoch: "1" },
        envelope: {
          goalId,
          sourceId,
          sourceEpoch: "1",
          stream: { mode: "append" } as const,
          eventKey: "quote-event",
          kind: "change",
          receivedAt: new Date().toISOString(),
          payloadHash,
          payloadRef: `sha256:${payloadHash}`,
        },
      };
    }

    type Target = Awaited<ReturnType<typeof fixture>>;
    const workerId = "quote-worker";
    async function open(target: Target) {
      const keys = await runAsSystem("prepare test quote write keys", () =>
        prepareQuoteSnapshotKeys(writer.prisma, target.spaceId, "write"),
      );
      const batch = await runAsSystem("receive a verified history fixture", () =>
        writer.prisma.$transaction(async (tx) => {
          for (const seq of [1n, 2n, 3n]) {
            const quote = String(seq * 100n);
            const payloadHash = createHash("sha256").update(`${seq}:${quote}`).digest("hex");
            const eventKey = `quote-${seq}`;
            const received = await receiveIn(tx, target.binding, {
              ...target.envelope,
              eventKey,
              payloadHash,
              payloadRef: `sha256:${payloadHash}`,
            });
            if (received.code !== "accepted" || received.seq !== seq)
              throw new Error("Expected a new quote receipt");
            await storeQuoteSnapshotIn(
              keys,
              tx,
              { ...target, payloadHash, eventKey, epoch: 1n, seq },
              { quoteMicros: quote, currency: "USD", quoteVersion: "1" },
            );
          }
          return openBatchIn(tx, target.goalId, "1");
        }),
      );
      if (batch.code !== "batch") throw new Error("Expected a quote batch");
      const db = asSystem(writer.prisma);
      await db.goal.update({ where: { id: target.goalId }, data: { phase: "running" } });
      const fence = 1;
      await db.run.update({
        where: { id: batch.runId },
        data: {
          status: "running",
          leaseOwner: workerId,
          leaseFence: fence,
          leaseExpiresAt: new Date(Date.now() + 120_000),
        },
      });
      const attempt = await db.attempt.create({
        data: { runId: batch.runId, fence, status: "running" },
      });
      return {
        goalId: target.goalId,
        spaceId: target.spaceId,
        userId: target.userId,
        botId: target.botId,
        threadId: target.threadId,
        memberId: target.membershipId,
        batchId: batch.batchId,
        runId: batch.runId,
        seq: 1n,
        generation: batch.generation,
        grantEpoch: 1n,
        attemptId: attempt.id,
        workerId,
        fence,
      };
    }

    type Held = Awaited<ReturnType<typeof open>>;

    async function saveQuote(
      held: Held,
      options?: { rollback?: Error; digest?: string; checkpointVersion?: bigint },
    ) {
      const stepKey = JSON.stringify(["synthetic-source", "1", String(held.seq)]);
      const content = JSON.stringify([held.goalId, stepKey, String(held.seq * 100n)]);
      const draftDigest = options?.digest ?? createHash("sha256").update(content).digest("hex");
      const ring = contentEncryptionOf(writer.prisma)?.ring;
      if (!ring) throw new Error("Expected a draft encryption ring");
      return runAsSystem("commit a private quote draft", async () => {
        const keys = await preparePrivateGoalDraftKeys(ring, held.spaceId);
        return writer.prisma.$transaction(async (tx) => {
          const saved = await persistPrivateGoalDraftIn(
            tx,
            { ...held, holder: held.workerId },
            options?.checkpointVersion ?? 0n,
            { stepKey, content, draftDigest },
            keys,
          );
          if (options?.rollback) throw options.rollback;
          return saved;
        });
      });
    }

    it.each([
      ["finishes the batch without opening p1 again", false],
      ["stops before p3 when p2 cannot be opened", true],
    ])("%s", async (_, refuseSecond) => {
      const held = await open(await fixture());
      const first = await saveQuote(held);
      const db = asSystem(writer.prisma);
      const reader = asSystem(observer.prisma);
      const workerId = "takeover";
      const fence = held.fence + 1;
      const run = await db.$transaction(async (tx) => {
        await tx.goalInboxQuoteSnapshot.update({
          where: { goalId_seq: { goalId: held.goalId, seq: 1n } },
          data: { quoteSnapshotCiphertext: "deliberately unreadable" },
        });
        if (refuseSecond) {
          await tx.goalInboxQuoteSnapshot.update({
            where: { goalId_seq: { goalId: held.goalId, seq: 2n } },
            data: { quoteSnapshotCiphertext: "deliberately unreadable" },
          });
        }
        await tx.attempt.update({ where: { id: held.attemptId }, data: { status: "failed" } });
        return tx.run.update({
          where: { id: held.runId },
          data: { leaseOwner: workerId, leaseFence: fence },
        });
      });
      const attempt = await db.attempt.create({
        data: { runId: run.id, fence, status: "running" },
      });
      const quoteKeys = contentEncryptionOf(writer.prisma)!.ring;
      const legacyReads: unknown[] = [];
      const deps = {
        prisma: writer.prisma,
        jobs: new GraphileJobPublisher(writer.pool),
        events: {
          finalizeRun: (input: Parameters<typeof finalizeRun>[1]) => finalizeRun(db, input),
        },
        goalTrial: {
          spaceId: held.spaceId,
          allowedTools: ["read"],
          quoteKeys,
          read: async (request: unknown) => {
            legacyReads.push(request);
            throw new Error("The quote batch must use sealed snapshots");
          },
        },
      } as unknown as GoalTrialDeps;
      const hold = {
        run,
        runId: run.id,
        workerId,
        fence,
        attempt,
        deps,
        lease: { valid: true },
        abort: {},
        stopHeartbeatAfterCompletion() {},
      } as unknown as RunHold;
      await expect(saveQuote(held)).rejects.toThrow();
      await assembleRunTurn({ executorDeps: deps } as Parameters<typeof assembleRunTurn>[0], hold);
      expect(legacyReads).toEqual([]);
      const checkpoints = await reader.goalCheckpoint.findMany({
        where: { goalId: held.goalId },
        orderBy: { version: "asc" },
      });
      expect(
        checkpoints.filter((row) => row.stepKey.startsWith("[")).map((row) => row.stepKey),
      ).toEqual(
        (refuseSecond ? [1] : [1, 2, 3]).map((seq) =>
          JSON.stringify(["synthetic-source", "1", String(seq)]),
        ),
      );
      const { artifactRef, digest } = first.receipt;
      expect(checkpoints[0]).toMatchObject({
        version: first.version,
        progress: { artifactRef, digest },
      });
      expect(await reader.goalPrivateDraft.count({ where: { goalId: held.goalId } })).toBe(
        refuseSecond ? 1 : 3,
      );
      expect(await reader.goalBatch.findMany({ where: { goalId: held.goalId } })).toMatchObject([
        { batchId: held.batchId, state: refuseSecond ? "open" : "closed" },
      ]);
      expect(await reader.goal.findUnique({ where: { id: held.goalId } })).toMatchObject({
        resultVersion: refuseSecond ? 0n : 1n,
      });
    });
  },
);
