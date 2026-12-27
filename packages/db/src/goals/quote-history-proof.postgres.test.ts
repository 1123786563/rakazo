import { createHash, randomUUID } from "node:crypto";
import {
  asSystem,
  createDb,
  createGoalDb,
  provisionMessagingIdentity,
  runAsSystem,
  runAsTenant,
} from "@rakazo/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { checkpointIn } from "./checkpoint.js";
import { openBatchIn } from "./open-batch.js";
import { persistPrivateGoalDraftIn, preparePrivateGoalDraftKeys } from "./private-draft.js";
import {
  prepareQuoteSnapshotKeys,
  provePreviousQuoteIn,
  readQuoteSnapshotIn,
  storeQuoteSnapshotIn,
} from "./quote-snapshot-entry.js";
import { receiveIn } from "./receive.js";

const databaseUrl = process.env.DATABASE_URL;
describe.runIf(process.env.VERIFY_DATABASE === "1" && databaseUrl)(
  "authorized previous quote proof",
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
    const workerId = "quote-history-worker";
    async function open(target: Target, quote: string, seq: bigint, currency = "USD") {
      const keys = await runAsSystem("prepare test quote write keys", () =>
        prepareQuoteSnapshotKeys(writer.prisma, target.spaceId, "write"),
      );
      const batch = await runAsSystem("receive a verified history fixture", () =>
        writer.prisma.$transaction(async (tx) => {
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
            { ...target, payloadHash, eventKey, epoch: BigInt(target.binding.epoch), seq },
            { quoteMicros: quote, currency, quoteVersion: "1" },
          );
          const { generation } = await tx.goal.findUniqueOrThrow({
            where: { id: target.goalId },
            select: { generation: true },
          });
          return openBatchIn(tx, target.goalId, String(generation));
        }),
      );
      if (batch.code !== "batch") throw new Error("Expected a quote batch");
      const db = asSystem(writer.prisma);
      const { grantEpoch } = await db.goal.update({
        where: { id: target.goalId },
        data: { phase: "running" },
        select: { grantEpoch: true },
      });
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
        seq,
        generation: batch.generation,
        grantEpoch,
        attemptId: attempt.id,
        workerId,
        fence,
      };
    }

    type Held = Awaited<ReturnType<typeof open>>;
    async function finish(held: Held, anchorQuote?: string) {
      const { goalId, batchId, seq, spaceId, userId } = held;
      let saved: Awaited<ReturnType<typeof persistPrivateGoalDraftIn>> | undefined;
      if (anchorQuote !== undefined) {
        const stepKey = JSON.stringify(["synthetic-source", "1", String(seq)]);
        const content = JSON.stringify([goalId, stepKey, anchorQuote]);
        const draftDigest = createHash("sha256").update(content).digest("hex");
        saved = await runAsTenant({ userId, spaceId }, async () => {
          const keys = await preparePrivateGoalDraftKeys(writer.contentKeys, spaceId);
          return writer.prisma.$transaction((tx) =>
            persistPrivateGoalDraftIn(
              tx,
              { ...held, holder: held.workerId },
              0n,
              { stepKey, draftDigest, content },
              keys,
            ),
          );
        });
      }
      // C19 owns production completion. These fixtures describe persisted historical states.
      const db = asSystem(writer.prisma);
      await db.$transaction(async (tx) => {
        await tx.goalInbox.update({
          where: { goalId_seq: { goalId, seq } },
          data: { state: "applied" },
        });
        await tx.goalBatch.update({
          where: { goalId_batchId: { goalId, batchId } },
          data: { state: "closed" },
        });
        await tx.attempt.update({ where: { id: held.attemptId }, data: { status: "completed" } });
        await tx.goal.update({ where: { id: goalId }, data: { phase: "idle" } });
      });
      return saved && { seq, batchId, version: saved.version, ...saved.receipt };
    }

    function prove(held: Held, override: Partial<Held> = {}) {
      const { userId, spaceId } = held;
      return runAsTenant({ userId, spaceId }, async () => {
        const keys = await prepareQuoteSnapshotKeys(observer.prisma, spaceId, "read");
        return observer.prisma.$transaction((tx) =>
          provePreviousQuoteIn(keys, tx, {
            ...held,
            ...override,
          }),
        );
      });
    }

    it("uses the original C10 anchor across two equal receipt-less closes and discloses no quotes", async () => {
      const target = await fixture();
      const first = await open(target, "150", 1n);
      expect(await prove(first)).toEqual({ kind: "first" });
      const anchor = await finish(first, "150");
      for (const seq of [2n, 3n]) {
        const held = await open(target, "150", seq);
        expect(await prove(held)).toEqual({ kind: "proved", precedingSeq: seq - 1n, anchor });
        await finish(held);
      }
      const held = await open(target, "160", 4n);
      expect(await prove(held)).toEqual({ kind: "proved", precedingSeq: 3n, anchor });
      const { userId, spaceId } = held;
      expect(
        await runAsTenant({ userId, spaceId }, async () => {
          const keys = await prepareQuoteSnapshotKeys(observer.prisma, spaceId, "read");
          return observer.prisma.$transaction((tx) =>
            readQuoteSnapshotIn(keys, tx, {
              ...held,
              seq: 3n,
            }),
          );
        }),
      ).toEqual({ kind: "wait" });
      expect(
        await asSystem(observer.prisma).goalCheckpoint.count({
          where: { goalId: target.goalId },
        }),
      ).toBe(1);
    });

    it("waits when a historical checkpoint has no sealed draft", async () => {
      const target = await fixture();
      const first = await open(target, "150", 1n);
      const stepKey = JSON.stringify([target.sourceId, target.binding.epoch, String(first.seq)]);
      const content = JSON.stringify([target.goalId, stepKey, "150"]);
      await runAsSystem("record a checkpoint without its private draft", () =>
        writer.prisma.$transaction((tx) =>
          checkpointIn(
            tx,
            { goalId: first.goalId, batchId: first.batchId, holder: first.workerId },
            first.fence,
            0n,
            {
              stepKey,
              digest: createHash("sha256").update(content).digest("hex"),
              artifactRef: `goal-draft:${randomUUID()}`,
            },
          ),
        ),
      );
      await finish(first);
      expect(await prove(await open(target, "150", 2n))).toEqual({ kind: "wait" });
    });

    it.each(["closed", "aborted"] as const)(
      "starts a new quote history after a %s generation without borrowing its evidence",
      async (state) => {
        const target = await fixture();
        const { goalId, userId, spaceId } = target;
        const old = await open(target, "150", 1n);
        if (state === "closed") await finish(old, "150");
        const db = asSystem(writer.prisma);
        const { goals } = createGoalDb(writer.prisma);
        for (const op of ["pause", "resume"] as const) {
          const { revision } = await db.goal.findUniqueOrThrow({ where: { id: goalId } });
          await goals.command(
            { userId, spaceId },
            { goalId, commandId: randomUUID(), op, expectedRevision: revision },
          );
        }
        const next = await open(target, "150", 2n);
        expect(next.generation).toBe(old.generation + 2n);
        expect(await prove(next)).toEqual({ kind: "first" });
        const where = { goalId_seq: { goalId, seq: 1n } };
        await db.goalInbox.update({
          where,
          data: { state: state === "closed" ? "held" : "applied" },
        });
        expect(await prove(next)).toEqual({ kind: "wait" });
        await db.goalInbox.delete({ where });
        expect(await prove(next)).toEqual({ kind: "wait" });
      },
    );

    it("waits for proof when the same source starts a new epoch", async () => {
      const target = await fixture();
      await finish(await open(target, "150", 1n), "150");
      const { goalId, sourceId, spaceId, userId } = target;
      await asSystem(writer.prisma).goalSource.update({
        where: { goalId_sourceId: { goalId, sourceId } },
        data: { epoch: 2n },
      });
      const held = await open(
        {
          ...target,
          binding: { ...target.binding, epoch: "2" },
          envelope: { ...target.envelope, sourceEpoch: "2" },
        },
        "160",
        2n,
      );
      const current = await runAsTenant({ userId, spaceId }, async () => {
        const keys = await prepareQuoteSnapshotKeys(observer.prisma, spaceId, "read");
        return observer.prisma.$transaction((tx) => readQuoteSnapshotIn(keys, tx, held));
      });
      expect(current).toMatchObject({ kind: "quote", sourceId, epoch: 2n, seq: 2n });
      expect(await prove(held)).toEqual({ kind: "wait" });
    });

    it("proves a source's first quote from a complete prefix of other sources", async () => {
      const target = await fixture();
      await finish(await open(target, "150", 1n));
      const sourceId = "another-synthetic-source";
      const db = asSystem(writer.prisma);
      await db.goalSource.create({
        data: { goalId: target.goalId, sourceId, bindingRef: target.bindingRef, mode: "append" },
      });
      const held = await open(
        {
          ...target,
          sourceId,
          binding: { ...target.binding, sourceId },
          envelope: { ...target.envelope, sourceId },
        },
        "160",
        2n,
      );
      expect(await prove(held)).toEqual({ kind: "first" });
      await db.goalInbox.delete({ where: { goalId_seq: { goalId: target.goalId, seq: 1n } } });
      expect(await prove(held)).toEqual({ kind: "wait" });
    });

    it.each([
      "changed",
      "different currency",
      "missing row",
      "missing snapshot",
      "wrong ciphertext",
      "cross generation",
      "not applied",
      "not closed",
      "old fence",
      "wrong attempt",
      "revoked",
      "rebound",
      "budget",
    ])("waits on %s evidence", async (fault) => {
      const target = await fixture();
      const first = await open(target, "150", 1n);
      await finish(first, "150");
      const last = fault === "budget" ? 18n : 3n;
      for (let seq = 2n; seq < last; seq++) {
        await finish(
          await open(
            target,
            fault === "changed" ? "151" : "150",
            seq,
            fault === "different currency" ? "EUR" : "USD",
          ),
        );
      }
      const held = await open(target, "160", last);
      const db = asSystem(writer.prisma);
      const where = { goalId_seq: { goalId: target.goalId, seq: 2n } };
      const previous = await db.goalInbox.findUniqueOrThrow({ where });
      if (fault === "missing row") await db.goalInbox.delete({ where });
      if (fault === "missing snapshot") await db.goalInboxQuoteSnapshot.delete({ where });
      if (fault === "wrong ciphertext") {
        const original = await db.goalInboxQuoteSnapshot.findUniqueOrThrow({
          where: { goalId_seq: { goalId: target.goalId, seq: 1n } },
        });
        await db.goalInboxQuoteSnapshot.update({
          where,
          data: { quoteSnapshotCiphertext: original.quoteSnapshotCiphertext },
        });
      }
      if (fault === "cross generation") {
        await db.goalInbox.update({ where, data: { generation: 2n } });
      }
      if (fault === "not applied") {
        await db.goalInbox.update({ where, data: { state: "attached" } });
      }
      if (fault === "not closed" && previous.batchId) {
        await db.goalBatch.update({
          where: { goalId_batchId: { goalId: target.goalId, batchId: previous.batchId } },
          data: { state: "aborted" },
        });
      }
      if (fault === "revoked") {
        await db.goal.update({ where: { id: target.goalId }, data: { grantEpoch: 2n } });
      }
      if (fault === "rebound") {
        const rebinding = await db.connection.create({
          data: {
            spaceId: target.spaceId,
            userId: target.userId,
            connectorId: "mail",
            provider: "imap",
            displayName: "Different connection",
            status: "connected",
          },
        });
        await db.goalSource.updateMany({
          where: { goalId: target.goalId },
          data: { bindingRef: rebinding.id },
        });
      }
      const override =
        fault === "old fence"
          ? { fence: 0 }
          : fault === "wrong attempt"
            ? { attemptId: first.attemptId }
            : {};
      expect(await prove(held, override)).toEqual({ kind: "wait" });
    });
  },
);
