import { randomUUID } from "node:crypto";
import { deferred } from "@rakazo/core/test-async";
import {
  asSystem,
  createDb,
  provisionMessagingIdentity,
  runAsSystem,
  runAsTenant,
} from "@rakazo/db";
import { prepareQuoteSnapshotKeys, storeQuoteSnapshotIn } from "@rakazo/db/goal-quote-snapshot";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createGoalBudgetService } from "./budget-service.js";
import { lockGoalForWork, openBatchIn } from "./open-batch.js";
import { receiveIn } from "./receive.js";

const QUOTE = { quoteMicros: "24500000", currency: "USD", quoteVersion: "7" };

const databaseUrl = process.env.DATABASE_URL;
describe.runIf(process.env.VERIFY_DATABASE === "1" && databaseUrl)(
  "held lease budget (PostgreSQL)",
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
        await db.usageRecord.deleteMany({ where: { spaceId: { in: spaces } } });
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
        membershipId,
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

    async function funded() {
      const target = await fixture();
      const writeKeys = await runAsSystem("prepare held quote", () =>
        prepareQuoteSnapshotKeys(writer.prisma, target.spaceId, "write"),
      );
      const opened = await runAsSystem("open held quote batch", () =>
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
      const run = await db.run.update({
        where: { id: opened.runId },
        data: {
          status: "running",
          leaseOwner: "budget-worker",
          leaseFence: 4,
          leaseExpiresAt: new Date(Date.now() + 60_000),
        },
      });
      const attempt = await db.attempt.create({
        data: { runId: run.id, fence: 4, status: "running" },
      });
      const hold = {
        ...target,
        memberId: target.membershipId,
        batchId: opened.batchId,
        runId: run.id,
        attemptId: attempt.id,
        generation: opened.generation,
        grantEpoch: 1n,
        seq: 1n,
        stepKey: JSON.stringify([target.sourceId, "1", "1"]),
        workerId: "budget-worker",
        fence: 4,
      };
      const input = {
        callId: randomUUID(),
        runId: run.id,
        goalId: target.goalId,
        userId: target.userId,
        spaceId: target.spaceId,
        payerRef: "budget-payer",
        priceVersion: "budget-price",
        upperMicros: 4n,
        provider: "fixture",
        model: "fixture",
        fundingSource: "operator" as const,
        window: {
          startsAt: new Date(Date.now() - 86_400_000),
          endsAt: new Date(Date.now() + 86_400_000),
          capMicros: 10n,
          currency: "USD",
        },
      };
      const service = createGoalBudgetService(writer.prisma);
      const meter = <T>(work: () => Promise<T>) => runAsTenant(target, work);
      const snapshot = () =>
        Promise.all([
          db.goalBudgetWindow.findMany({ where: { goalId: target.goalId } }),
          db.goalReservation.findMany({ where: { goalId: target.goalId } }),
          db.usageRecord.findMany({ where: { callId: input.callId } }),
        ]);
      return { target, run, hold, input, service, meter, snapshot, db };
    }

    it("holds and consumes one original metered call, without consuming again on replay", async () => {
      const { input, hold, service, meter, snapshot } = await funded();
      expect(await meter(() => service.reserve(input, hold))).toMatchObject({ replayed: false });
      expect(await meter(() => service.reserve(input, hold))).toMatchObject({ replayed: true });
      expect(await meter(() => service.consume(input, hold))).toBe(true);
      const committed = await snapshot();
      expect(committed[0]).toMatchObject([{ heldMicros: 4n, spentMicros: 0n }]);
      expect(committed[1]).toMatchObject([{ state: "unknown", priceVersion: input.priceVersion }]);
      expect(committed[2]).toMatchObject([{ runId: input.runId }]);
      expect(await meter(() => service.consume(input, hold))).toBe(false);
      expect(await snapshot()).toEqual(committed);
    });

    it.each(["held", "consumed", "taken"] as const)(
      "releases only the original unspent hold once (%s)",
      async (mode) => {
        const { input, hold, service, meter, snapshot, db } = await funded();
        const initial = await meter(() => service.reserve(input, hold));
        if (initial.code !== "held" || initial.replayed || !initial.releaseUnconsumed)
          throw new Error("missing original hold");
        const release = initial.releaseUnconsumed;
        expect(await meter(() => service.reserve(input, hold))).not.toHaveProperty(
          "releaseUnconsumed",
        );
        if (mode === "consumed") expect(await meter(() => service.consume(input, hold))).toBe(true);
        if (mode === "taken")
          await db.run.update({ where: { id: input.runId }, data: { leaseFence: hold.fence + 1 } });
        hold.fence++;
        input.upperMicros = 9n;
        expect(await meter(release)).toBe(mode === "held");
        expect(await meter(release)).toBe(false);
        const [windows, reservations, usage] = await snapshot();
        expect(windows).toMatchObject([{ spentMicros: 0n, heldMicros: mode === "held" ? 0n : 4n }]);
        expect(reservations).toMatchObject([
          {
            state: mode === "held" ? "released" : mode === "consumed" ? "unknown" : "held",
            actualMicros: null,
          },
        ]);
        expect(usage).toMatchObject([{ callId: input.callId, costUsd: null }]);
      },
    );

    it("rolls back an unauthorized reservation and leaves no window, hold or usage", async () => {
      const { input, hold, service, meter, snapshot } = await funded();
      await expect(
        meter(() => service.reserve(input, { ...hold, grantEpoch: 2n })),
      ).rejects.toMatchObject({
        code: "stale",
      });
      expect(await snapshot()).toEqual([[], [], []]);
    });

    it.each(["fence", "source", "quote"] as const)(
      "refuses changed %s without altering the books",
      async (change) => {
        const { target, run, hold, input, service, meter, snapshot, db } = await funded();
        await meter(() => service.reserve(input, hold));
        const original = await snapshot();
        if (change === "fence")
          await db.run.update({ where: { id: run.id }, data: { leaseFence: 5 } });
        if (change === "source")
          await db.connection.update({
            where: { id: target.bindingRef },
            data: { status: "disconnected" },
          });
        if (change === "quote")
          await db.goalInboxQuoteSnapshot.delete({
            where: { goalId_seq: { goalId: input.goalId, seq: 1n } },
          });
        await expect(meter(() => service.consume(input, hold))).rejects.toMatchObject({
          code: "stale",
        });
        expect(await snapshot()).toEqual(original);
      },
    );

    it.each(["lease", "host"] as const)(
      "rejects withdrawn %s authority while the consumer waits on the reservation row",
      async (mode) => {
        const { run, hold, input, service, meter, snapshot, db } = await funded();
        const reservation = await meter(() => service.reserve(input, hold));
        if (reservation.code !== "held" || reservation.replayed || !reservation.releaseUnconsumed)
          throw new Error("missing hold");
        const controller = new AbortController();
        const original = await snapshot();
        const locked = deferred<number>();
        const release = deferred<boolean>();
        const holder = db.$transaction(
          async (tx) => {
            await tx.$queryRaw`SELECT "callId" FROM goal_reservations WHERE "callId" = ${input.callId} FOR UPDATE`;
            const [{ pid }] = await tx.$queryRaw<[{ pid: number }]>`SELECT pg_backend_pid() AS pid`;
            locked.resolve(pid);
            if (await release.promise)
              await tx.$executeRaw`
            UPDATE runs SET "leaseExpiresAt" = (clock_timestamp() AT TIME ZONE 'UTC') - interval '1 second'
            WHERE id = ${run.id}
          `;
          },
          { timeout: 12_000 },
        );
        const pid = await Promise.race([
          locked.promise,
          holder.then(() => {
            throw new Error("Reservation lock not held");
          }),
        ]);
        const pending = meter(() =>
          service.consume(input, hold, () => controller.signal.throwIfAborted()),
        ).then(
          (value) => ({ value }),
          (error: unknown) => ({ error }),
        );
        try {
          await vi.waitFor(
            async () => {
              const [waiter] = await db.$queryRaw<[{ blocked: boolean }]>`
            SELECT EXISTS (SELECT 1 FROM pg_stat_activity
                           WHERE ${pid}::int = ANY(pg_blocking_pids(pid))) AS blocked
          `;
              expect(waiter.blocked).toBe(true);
            },
            { timeout: 5_000 },
          );
          if (mode === "host") controller.abort(new Error("host cancelled"));
          release.resolve(mode === "lease");
          expect(await pending).toMatchObject({
            error: mode === "lease" ? { code: "stale" } : { message: "host cancelled" },
          });
        } finally {
          release.resolve(false);
          await holder;
          await pending;
        }
        expect(await snapshot()).toEqual(original);
        if (mode === "host") {
          expect(await meter(reservation.releaseUnconsumed)).toBe(true);
          expect((await snapshot())[0]).toMatchObject([{ heldMicros: 0n, spentMicros: 0n }]);
        }
      },
    );
  },
);
