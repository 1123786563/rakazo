import { randomUUID } from "node:crypto";
import type { JobPublisher } from "@rakazo/adapter-kit";
import { goalJobKey } from "@rakazo/adapter-kit";
import { createGoalWebhookReceiver } from "@rakazo/adapters/goal-webhook";
import { asSystem, createDb, provisionMessagingIdentity, runAsSystem } from "@rakazo/db";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { GraphileJobPublisher } from "../runs/wakeups/wakeup.js";

const url = process.env.DATABASE_URL;
describe.runIf(process.env.VERIFY_DATABASE === "1" && url)(
  "a webhook receipt stays within the verified subscription (PostgreSQL)",
  () => {
    let api: ReturnType<typeof createDb>;
    let inspector: typeof api;
    let pool: Pool;
    let jobs: GraphileJobPublisher;
    const spaces: string[] = [],
      users: string[] = [],
      addresses: string[] = [];
    beforeAll(() => {
      api = createDb(url!);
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

    async function fixture(sourceId = randomUUID()) {
      const db = asSystem(api.prisma);
      const address = randomUUID() + "@example.test";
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

    function receiver(fail = false) {
      const started: string[] = [];
      const publisher: Pick<JobPublisher, "enqueue" | "enqueueIn" | "cancelIn"> = {
        async enqueue(job) {
          if (job.name === "run.continue") started.push(job.payload.runId);
        },
        async enqueueIn(tx, job) {
          await jobs.enqueueIn(tx, job);
          if (fail) throw new Error("Backup unavailable");
        },
        cancelIn: (tx, key) => jobs.cancelIn(tx, key),
      };
      return { started, ...createGoalWebhookReceiver(api.prisma, publisher) };
    }
    it("returns one stable opaque receipt and wakes only the bound run, even for a shared source id", async () => {
      const target = await fixture(),
        other = await fixture(target.sourceId);
      const port = receiver();
      const [one, two] = await Promise.all([
        port.receive(target.delivery),
        port.receive(target.delivery),
      ]);
      expect(one).toEqual({ receipt: expect.any(String) });
      expect(two).toEqual(one);
      expect(JSON.stringify(one)).not.toContain(target.goalId);
      expect(JSON.stringify(one)).not.toContain(target.delivery.body);
      expect(await target.state()).toEqual({ inbox: 1, batches: 1 });
      expect(await other.state()).toEqual({ inbox: 0, batches: 0 });
      const batch = await target.readback.goalBatch.findFirstOrThrow({
        where: { goalId: target.goalId },
      });
      expect(port.started).toEqual([batch.runId]);
      const { key } = goalJobKey({
        stage: "attempt",
        workId: batch.runId,
        generation: String(batch.generation),
      });
      expect(
        (await pool.query("SELECT 1 FROM graphile_worker._private_jobs WHERE key=$1", [key]))
          .rowCount,
      ).toBe(1);
      await expect(port.receive({ ...target.delivery, body: "other" })).rejects.toThrow();
      expect(port.started).toHaveLength(1);
    });
    it("hands back an unbound legacy routine but refuses a mismatched or disabled subscription", async () => {
      const target = await fixture();
      const { delivery } = target;
      const port = receiver();
      expect(await port.receive({ ...delivery, routineIds: [randomUUID()] })).toBeNull();
      for (const key of ["botId", "spaceId", "userId", "secretId"]) {
        await expect(port.receive({ ...delivery, [key]: randomUUID() })).rejects.toThrow();
      }
      await expect(port.receive({ ...delivery, eventId: undefined })).rejects.toThrow();
      await target.db.goalSource.update({
        where: { routineId: target.routine },
        data: { enabled: false },
      });
      await expect(port.receive(delivery)).rejects.toThrow();
      expect(await target.state()).toEqual({ inbox: 0, batches: 0 });
      expect(port.started).toEqual([]);
    });
    it("rejects an earlier subscription when a rebind commits while the webhook waits", async () => {
      const target = await fixture();
      const port = receiver();
      const holder = await runAsSystem("hold the webhook space while rebinding", () =>
        inspector.pool.connect(),
      );
      try {
        await holder.query("BEGIN");
        await holder.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [
          target.delivery.spaceId,
        ]);
        const pid = (await holder.query("SELECT pg_backend_pid() AS pid")).rows[0].pid;
        const pending = port.receive(target.delivery).then(
          () => "received",
          (error: unknown) => error,
        );
        await vi.waitFor(
          async () => {
            const blocked = await pool.query(
              "SELECT 1 FROM pg_stat_activity WHERE pg_blocking_pids(pid) @> ARRAY[$1::int]",
              [pid],
            );
            expect(blocked.rowCount).toBeGreaterThan(0);
          },
          { interval: 50, timeout: 5000 },
        );
        const change = await holder.query(
          'UPDATE "goal_sources" SET "epoch"="epoch"+1 WHERE "goalId"=$1',
          [target.goalId],
        );
        expect(change.rowCount).toBe(1);
        await holder.query("COMMIT");
        expect(await pending).toBeInstanceOf(Error);
        expect(await target.state()).toEqual({ inbox: 0, batches: 0 });
        expect(port.started).toEqual([]);
        expect(await port.receive(target.delivery)).toEqual({ receipt: expect.any(String) });
        expect(port.started).toHaveLength(1);
      } finally {
        await holder.query("ROLLBACK");
        holder.release();
      }
    });
    it("refuses a revoked source and leaves no successful receipt or wake on rollback", async () => {
      const target = await fixture();
      const failing = receiver(true);
      await expect(failing.receive(target.delivery)).rejects.toThrow("Backup unavailable");
      expect(await target.state()).toEqual({ inbox: 0, batches: 0 });
      expect(failing.started).toEqual([]);
      await target.db.connection.update({
        where: { id: target.connection },
        data: { status: "disconnected" },
      });
      const port = receiver();
      await expect(port.receive(target.delivery)).rejects.toThrow();
      expect(await target.state()).toEqual({ inbox: 0, batches: 0 });
      expect(port.started).toEqual([]);
    });
  },
);
