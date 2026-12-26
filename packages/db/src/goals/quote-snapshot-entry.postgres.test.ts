import { randomUUID } from "node:crypto";
import {
  asSystem,
  createDb,
  provisionMessagingIdentity,
  runAsSystem,
  runAsTenant,
} from "@rakazo/db";
import {
  prepareQuoteSnapshotKeys,
  readQuoteSnapshotIn,
  storeQuoteSnapshotIn,
} from "@rakazo/db/goal-quote-snapshot";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { lockGoalForWork, openBatchIn } from "./open-batch.js";
import { receiveIn } from "./receive.js";

const QUOTE = { quoteMicros: "24500000", currency: "USD", quoteVersion: "7" };

const databaseUrl = process.env.DATABASE_URL;
describe.runIf(process.env.VERIFY_DATABASE === "1" && databaseUrl)(
  "private quote snapshot writer",
  () => {
    let writer: ReturnType<typeof createDb>;
    let observer: typeof writer;
    const spaces: string[] = [];
    const users: string[] = [];
    const addresses: string[] = [];

    beforeAll(() => {
      writer = createDb(databaseUrl!, { encryptContent: true });
      observer = createDb(databaseUrl!);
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
        bindingRef: connection.id,
        payloadHash,
        eventKey: "quote-event",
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

    it("uses the first receipt's identity, gives replay the original ciphertext and denies direct tenant reads", async () => {
      const target = await fixture();
      const keys = await runAsSystem("prepare quote write keys", () =>
        prepareQuoteSnapshotKeys(writer.prisma, target.spaceId, "write"),
      );
      const deliver = (quoteMicros: string) =>
        runAsSystem("receive a verified test quote", () =>
          writer.prisma.$transaction(async (tx) => {
            const receipt = await receiveIn(tx, target.binding, target.envelope);
            if (receipt.code === "accepted")
              await storeQuoteSnapshotIn(
                keys,
                tx,
                { ...target, epoch: 1n, seq: receipt.seq },
                { ...QUOTE, quoteMicros },
              );
            return receipt;
          }),
        );
      expect(await deliver("24500000")).toMatchObject({ code: "accepted", seq: 1n });
      const read = () =>
        asSystem(observer.prisma).goalInboxQuoteSnapshot.findFirstOrThrow({
          where: { goalId: target.goalId },
        });
      const original = await read();
      expect(original.quoteSnapshotCiphertext).toMatch(/^rkz1:/);
      expect(original.quoteSnapshotCiphertext).not.toContain("24500000");
      expect(await deliver("000")).toMatchObject({ code: "replayed", seq: 1n });
      expect(await read()).toEqual(original);
      expect(
        await runAsTenant(target, () =>
          observer.prisma.goalInboxQuoteSnapshot.findMany({
            where: { goalId: target.goalId },
          }),
        ),
      ).toEqual([]);
    });

    it("reads the exact source version for a live attempt and refuses old or rebound authority", async () => {
      const target = await fixture();
      const writeKeys = await runAsSystem("prepare quote write keys", () =>
        prepareQuoteSnapshotKeys(writer.prisma, target.spaceId, "write"),
      );
      const opened = await runAsSystem("receive and open a quote batch", () =>
        writer.prisma.$transaction(async (tx) => {
          await lockGoalForWork(tx, target.goalId);
          const receipt = await receiveIn(tx, target.binding, target.envelope);
          if (receipt.code !== "accepted") throw new Error("Quote was not received");
          await storeQuoteSnapshotIn(
            writeKeys,
            tx,
            { ...target, epoch: 1n, seq: receipt.seq },
            QUOTE,
          );
          return openBatchIn(tx, target.goalId, "1");
        }),
      );
      if (opened.code !== "batch") throw new Error("Quote batch did not open");
      const db = asSystem(observer.prisma);
      await db.goal.update({ where: { id: target.goalId }, data: { phase: "running" } });
      await db.run.update({
        where: { id: opened.runId },
        data: {
          status: "running",
          leaseOwner: "quote-worker",
          leaseFence: 3,
          leaseExpiresAt: new Date(Date.now() + 60_000),
        },
      });
      const attempt = await db.attempt.create({
        data: { runId: opened.runId, fence: 3, status: "running" },
      });
      const claim = {
        ...target,
        batchId: opened.batchId,
        runId: opened.runId,
        attemptId: attempt.id,
        generation: opened.generation,
        grantEpoch: 1n,
        seq: 1n,
        workerId: "quote-worker",
        fence: 3,
      };
      const read = (override: Partial<typeof claim> = {}, tenant = target) =>
        runAsTenant(tenant, async () => {
          const keys = await prepareQuoteSnapshotKeys(writer.prisma, tenant.spaceId, "read");
          return observer.prisma.$transaction((tx) =>
            readQuoteSnapshotIn(keys, tx, { ...claim, ...override }),
          );
        });
      expect(await read()).toMatchObject({
        kind: "quote",
        ...QUOTE,
        sourceId: target.sourceId,
        seq: 1n,
        epoch: 1n,
        bindingRef: target.bindingRef,
      });
      for (const override of [
        { attemptId: "old-attempt" },
        { fence: 2 },
        { grantEpoch: 2n },
        { seq: 2n },
      ]) {
        expect(await read(override)).toEqual({ kind: "wait" });
      }
      expect(await read({}, { ...target, userId: "other-member" })).toEqual({ kind: "wait" });
      const other = await db.connection.create({
        data: {
          spaceId: target.spaceId,
          userId: target.userId,
          connectorId: "mail",
          provider: "imap",
          displayName: "Rebound feed",
          status: "connected",
        },
      });
      await db.goalSource.update({
        where: { goalId_sourceId: { goalId: target.goalId, sourceId: target.sourceId } },
        data: { bindingRef: other.id },
      });
      expect(await read()).toEqual({ kind: "wait" });
      await db.goalSource.update({
        where: { goalId_sourceId: { goalId: target.goalId, sourceId: target.sourceId } },
        data: { bindingRef: target.bindingRef, enabled: false },
      });
      expect(await read()).toEqual({ kind: "wait" });
    });

    it("rolls back new receipt data if its snapshot does not have the stored digest", async () => {
      const target = await fixture();
      const keys = await runAsSystem("prepare quote write keys", () =>
        prepareQuoteSnapshotKeys(writer.prisma, target.spaceId, "write"),
      );
      await expect(
        runAsSystem("receive a mismatched quote fixture", () =>
          writer.prisma.$transaction(async (tx) => {
            const receipt = await receiveIn(tx, target.binding, target.envelope);
            if (receipt.code !== "accepted") throw new Error("Quote was not received");
            await storeQuoteSnapshotIn(
              keys,
              tx,
              {
                ...target,
                epoch: 1n,
                seq: receipt.seq,
                payloadHash: "wrong",
              },
              QUOTE,
            );
          }),
        ),
      ).rejects.toMatchObject({ name: "IsolationError" });
      const db = asSystem(observer.prisma);
      expect(await db.goalInbox.count({ where: { goalId: target.goalId } })).toBe(0);
      expect(await db.goalInboxQuoteSnapshot.count({ where: { goalId: target.goalId } })).toBe(0);
    });
  },
);
