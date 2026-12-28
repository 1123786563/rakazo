import { createHash, randomUUID } from "node:crypto";
import {
  asSystem,
  createDb,
  provisionMessagingIdentity,
  runAsSystem,
  runAsTenant,
} from "@rakazo/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { contentEncryptionOf } from "../encryption/content-encryption.js";
import { openBatchIn } from "./open-batch.js";
import { persistPrivateGoalDraftIn, preparePrivateGoalDraftKeys } from "./private-draft.js";
import {
  prepareQuoteSnapshotKeys,
  readOpenBatchQuoteIn,
  storeQuoteSnapshotIn,
} from "./quote-snapshot-entry.js";
import { receiveIn } from "./receive.js";

const databaseUrl = process.env.DATABASE_URL;
describe.runIf(process.env.VERIFY_DATABASE === "1" && databaseUrl)(
  "authorized open batch quote proof",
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

    function read(held: Held, overrides: Partial<Held> = {}) {
      const { userId, spaceId } = held;
      return runAsTenant({ userId, spaceId }, async () => {
        const keys = await prepareQuoteSnapshotKeys(observer.prisma, spaceId, "read");
        return observer.prisma.$transaction((tx) =>
          readOpenBatchQuoteIn(keys, tx, { ...held, ...overrides }),
        );
      });
    }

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

    it("reuses the original receipt after takeover, even when its quote cannot be opened", async () => {
      const held = await open(await fixture());
      expect(await read(held, { seq: 2n })).toEqual({ kind: "wait" });
      expect(await read(held)).toMatchObject({ kind: "quote", quoteMicros: "100", previous: null });
      const { receipt, version } = await saveQuote(held);
      const db = asSystem(writer.prisma);
      const recovered = await db.$transaction(async (tx) => {
        await tx.goalInboxQuoteSnapshot.update({
          where: { goalId_seq: { goalId: held.goalId, seq: 1n } },
          data: { quoteSnapshotCiphertext: "deliberately unreadable" },
        });
        await tx.attempt.update({ where: { id: held.attemptId }, data: { status: "failed" } });
        const workerId = "recovered-worker";
        const fence = held.fence + 1;
        await tx.run.update({
          where: { id: held.runId },
          data: {
            leaseOwner: workerId,
            leaseFence: fence,
            leaseExpiresAt: new Date(Date.now() + 120_000),
          },
        });
        const attempt = await tx.attempt.create({
          data: { runId: held.runId, fence, status: "running" },
        });
        return { ...held, workerId, fence, attemptId: attempt.id };
      });

      const saved = { ...receipt, seq: 1n, version };
      expect(await read(held)).toEqual({ kind: "wait" });
      expect(await read(recovered)).toEqual({ kind: "committed", receipt: saved, previous: null });
      expect(await read(recovered, { seq: 2n })).toMatchObject({
        kind: "quote",
        quoteMicros: "200",
        seq: 2n,
        stepKey: JSON.stringify(["synthetic-source", "1", "2"]),
        previous: saved,
        checkpointVersion: version,
      });
      expect(await read(recovered, { seq: 3n })).toEqual({ kind: "wait" });
      expect(
        await asSystem(observer.prisma).goalCheckpoint.count({ where: { goalId: held.goalId } }),
      ).toBe(1);

      const secondClaim = { ...recovered, seq: 2n };
      const second = await saveQuote(secondClaim, { checkpointVersion: version });
      expect(second.version).toBe(version + 1n);
      const secondReceipt = { ...second.receipt, seq: 2n, version: second.version };
      expect(await read(secondClaim)).toMatchObject({ kind: "committed", receipt: secondReceipt });
      const thirdClaim = { ...recovered, seq: 3n };
      expect(await read(thirdClaim)).toMatchObject({
        kind: "quote",
        quoteMicros: "300",
        previous: secondReceipt,
        checkpointVersion: second.version,
      });

      const third = await saveQuote(thirdClaim, { checkpointVersion: second.version });
      expect(third.version).toBe(second.version + 1n);
      expect(await read(thirdClaim)).toMatchObject({
        kind: "committed",
        receipt: { ...third.receipt, seq: 3n, version: third.version },
      });
      expect(await read(recovered)).toEqual({ kind: "committed", receipt: saved, previous: null });
      expect(
        await asSystem(observer.prisma).goalCheckpoint.count({ where: { goalId: held.goalId } }),
      ).toBe(3);
    });

    it("does not reuse a draft or unblock the next step after a rolled back checkpoint", async () => {
      const held = await open(await fixture());
      const rollback = new Error("rollback the quote draft");
      await expect(saveQuote(held, { rollback })).rejects.toBe(rollback);
      expect(await read(held)).toMatchObject({ kind: "quote", checkpointVersion: 0n });
      expect(await read(held, { seq: 2n })).toEqual({ kind: "wait" });
      const db = asSystem(observer.prisma);
      expect(await db.goalCheckpoint.count({ where: { goalId: held.goalId } })).toBe(0);
      expect(await db.goalPrivateDraft.count({ where: { goalId: held.goalId } })).toBe(0);
    });

    it("refuses mismatched claims and invalid prefix evidence", async () => {
      const target = await fixture();
      const held = await open(target);
      for (const override of [
        { batchId: randomUUID() },
        { attemptId: randomUUID() },
        { fence: held.fence + 1 },
        { generation: held.generation + 1n },
        { grantEpoch: held.grantEpoch + 1n },
        { userId: randomUUID() },
        { workerId: "different-worker" },
      ]) {
        expect(await read(held, override)).toEqual({ kind: "wait" });
      }
      await saveQuote(held, { digest: "0".repeat(64) });
      const db = asSystem(writer.prisma);
      expect(await read(held)).toEqual({ kind: "wait" });
      expect(await read(held, { seq: 2n })).toEqual({ kind: "wait" });
      await db.goalSource.update({
        where: { goalId_sourceId: { goalId: held.goalId, sourceId: target.sourceId } },
        data: { epoch: 2n },
      });
      expect(await read(held)).toEqual({ kind: "wait" });
    });
  },
);
