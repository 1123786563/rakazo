import { randomUUID } from "node:crypto";
import type { JobPublisher } from "@rakazo/adapter-kit";
import { goalJobKey } from "@rakazo/adapter-kit";
import { createGoalWebhookReceiver } from "@rakazo/adapters/goal-webhook";
import {
  asSystem,
  createDb,
  IsolationError,
  provisionMessagingIdentity,
  runAsSystem,
} from "@rakazo/db";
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

    function receiver(fail = false) {
      const started: string[] = [];
      const committedAtWake: number[] = [];
      const rolledBackKeys: string[] = [];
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
          if (fail) {
            if (job.replaceKey) rolledBackKeys.push(job.replaceKey);
            throw new Error("Backup unavailable");
          }
        },
        cancelIn: (tx, key) => jobs.cancelIn(tx, key),
      };
      return {
        started,
        committedAtWake,
        rolledBackKeys,
        ...createGoalWebhookReceiver(api.prisma, publisher),
      };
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
      expect(JSON.parse(JSON.stringify(one))).toEqual({
        receipt: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/),
      });
      expect(one?.receipt).not.toContain(target.goalId);
      expect(one?.receipt).not.toContain(target.delivery.body);
      expect(await target.state()).toEqual({ inbox: 1, batches: 1 });
      expect(await other.state()).toEqual({ inbox: 0, batches: 0 });
      const batch = await target.readback.goalBatch.findFirstOrThrow({
        where: { goalId: target.goalId },
      });
      expect(port.started).toEqual([batch.runId]);
      expect(port.committedAtWake).toEqual([1]);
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
    it("hands back an authenticated legacy routine without a delegation", async () => {
      const target = await fixture(undefined, false);
      const port = receiver();
      expect(await port.receive(target.delivery)).toBeNull();
      expect(await target.state()).toEqual({ inbox: 0, batches: 0 });
      expect(port.started).toEqual([]);
    });

    it("refuses multiple matched delegations before writing to either target", async () => {
      const target = await fixture();
      const other = await fixture(target.sourceId);
      const port = receiver();
      await expect(
        port.receive({ ...target.delivery, routineIds: [target.routine, other.routine] }),
      ).rejects.toBeInstanceOf(IsolationError);
      expect(await target.state()).toEqual({ inbox: 0, batches: 0 });
      expect(await other.state()).toEqual({ inbox: 0, batches: 0 });
      expect(port.started).toEqual([]);
    });

    it("refuses either of two matched delegations owned by the same verified subscriber", async () => {
      const target = await fixture();
      const { db, delivery } = target;
      const { spaceId, userId, botId } = delivery;
      const { membershipId, threadId } = await db.goal.findUniqueOrThrow({
        where: { id: target.goalId },
        select: { membershipId: true, threadId: true },
      });
      if (!threadId) throw new Error("Expected the fixture to have a private chat");
      const routine = await db.routine.create({
        data: {
          spaceId,
          userId,
          botId,
          threadId,
          name: "Second inbox",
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
          threadId,
          creationKey: goalId,
          creationHash: "synthetic",
          instructionRef: "private",
          policyRef: "read",
        },
      });
      await db.goalSource.create({
        data: {
          goalId,
          sourceId: target.sourceId,
          bindingRef: target.connection,
          mode: "append",
          routineId: routine.id,
        },
      });

      const port = receiver();
      await expect(
        port.receive({ ...delivery, routineIds: [target.routine, routine.id] }),
      ).rejects.toBeInstanceOf(IsolationError);
      const where = { goalId: { in: [target.goalId, goalId] } };
      expect(await target.readback.goalInbox.count({ where })).toBe(0);
      expect(await target.readback.goalBatch.count({ where })).toBe(0);
      expect(port.started).toEqual([]);
    });

    it.each(["pausedAt", "deletingAt"] as const)(
      "refuses delivery when the Space has %s set and no work lock is available",
      async (field) => {
        const target = await fixture();
        const where = { id: target.delivery.spaceId };
        const port = receiver();
        await target.db.space.update({ where, data: { [field]: new Date(0) } });
        try {
          await expect(port.receive(target.delivery)).rejects.toBeInstanceOf(IsolationError);
          expect(await target.state()).toEqual({ inbox: 0, batches: 0 });
          expect(port.started).toEqual([]);
        } finally {
          await target.db.space.update({ where, data: { [field]: null } });
        }
      },
    );

    it("refuses mismatched identity fields or a missing event id", async () => {
      const target = await fixture();
      const { delivery } = target;
      const port = receiver();
      for (const key of ["botId", "spaceId", "userId", "secretId"]) {
        await expect(port.receive({ ...delivery, [key]: randomUUID() })).rejects.toBeInstanceOf(
          IsolationError,
        );
      }
      await expect(port.receive({ ...delivery, eventId: undefined })).rejects.toThrow();
      expect(await target.state()).toEqual({ inbox: 0, batches: 0 });
      expect(port.started).toEqual([]);
    });

    type Target = Awaited<ReturnType<typeof fixture>>;

    it.each<[string, (target: Target) => Promise<unknown>]>([
      [
        "disabled source",
        ({ db, routine }) =>
          db.goalSource.update({ where: { routineId: routine }, data: { enabled: false } }),
      ],
      [
        "disabled webhook routine",
        ({ db, routine }) =>
          db.routine.update({ where: { id: routine }, data: { webhookEnabled: false } }),
      ],
      [
        "archived bot",
        ({ db, delivery }) =>
          db.bot.update({ where: { id: delivery.botId }, data: { archivedAt: new Date(0) } }),
      ],
      [
        "revoked webhook secret",
        ({ db, delivery }) =>
          db.bot.update({ where: { id: delivery.botId }, data: { webhookSecretId: null } }),
      ],
      [
        "disconnected connection",
        ({ db, connection }) =>
          db.connection.update({ where: { id: connection }, data: { status: "disconnected" } }),
      ],
    ])("refuses a %s before accepting delivery", async (_name, revoke) => {
      const target = await fixture();
      const port = receiver();
      await revoke(target);
      await expect(port.receive(target.delivery)).rejects.toBeInstanceOf(IsolationError);
      expect(await target.state()).toEqual({ inbox: 0, batches: 0 });
      expect(port.started).toEqual([]);
    });

    it("rejects an earlier subscription when a rebind commits while the webhook waits", async () => {
      const target = await fixture();
      const port = receiver();
      const replacement = await target.db.connection.create({
        data: {
          spaceId: target.delivery.spaceId,
          userId: target.delivery.userId,
          connectorId: "mail",
          provider: "imap",
          displayName: "Replacement inbox",
          status: "connected",
        },
      });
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
          'UPDATE "goal_sources" SET "epoch"="epoch"+1, "bindingRef"=$2 WHERE "goalId"=$1',
          [target.goalId, replacement.id],
        );
        expect(change.rowCount).toBe(1);
        await holder.query("COMMIT");
        expect(await pending).toBeInstanceOf(IsolationError);
        expect(await target.state()).toEqual({ inbox: 0, batches: 0 });
        expect(port.started).toEqual([]);
        expect(await port.receive(target.delivery)).toEqual({ receipt: expect.any(String) });
        expect(port.started).toHaveLength(1);
      } finally {
        await holder.query("ROLLBACK");
        holder.release();
      }
    });
    it("rolls back the inbox and batch when the transactional publisher fails without a receipt or wake", async () => {
      const target = await fixture();
      const failing = receiver(true);
      await expect(failing.receive(target.delivery)).rejects.toThrow("Backup unavailable");
      expect(await target.state()).toEqual({ inbox: 0, batches: 0 });
      expect(failing.started).toEqual([]);
      expect(failing.rolledBackKeys).toHaveLength(1);
      expect(
        (
          await pool.query(
            "SELECT 1 FROM graphile_worker._private_jobs WHERE key=$1",
            failing.rolledBackKeys,
          )
        ).rowCount,
      ).toBe(0);
      const port = receiver();
      expect(await port.receive(target.delivery)).toEqual({ receipt: expect.any(String) });
      expect(await target.state()).toEqual({ inbox: 1, batches: 1 });
      expect(port.started).toHaveLength(1);
    });
  },
);
