import { createHmac, randomUUID } from "node:crypto";
import type { JobPublisher, SecretStore } from "@rakazo/adapter-kit";
import { GraphileJobPublisher } from "@rakazo/adapters";
import { createGoalWebhookReceiver } from "@rakazo/adapters/goal-webhook";
import {
  asSystem,
  createDb,
  createThreadEvents,
  provisionMessagingIdentity,
  runAsSystem,
} from "@rakazo/db";
import { Hono } from "hono";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mountWebhookHttpRoutes } from "./webhook.js";

const token = "webhook-synthetic-signing-key-test-only";
const url = process.env.DATABASE_URL;
describe.runIf(process.env.VERIFY_DATABASE === "1" && url)(
  "goal-bound webhook HTTP delivery (PostgreSQL)",
  () => {
    let api: ReturnType<typeof createDb>;
    let inspector: typeof api;
    let jobs: GraphileJobPublisher;
    const spaces: string[] = [],
      users: string[] = [],
      addresses: string[] = [];
    beforeAll(() => {
      api = createDb(url!);
      inspector = createDb(url!);
      jobs = new GraphileJobPublisher(api.pool);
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
        for (const db of [api, inspector]) {
          await db.prisma.$disconnect();
          await db.pool.end();
        }
      }
    });

    async function fixture(bound = true) {
      const sourceId = randomUUID();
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

      const starts: string[] = [];
      const committed: string[] = [];
      let ordinary = 0;
      const events = createThreadEvents(api.prisma);
      function mount(enabled = true, fail = false) {
        const app = new Hono();
        app.use("/api/v1/bots/*", (_c, next) => runAsSystem("bot webhook", next));
        app.onError((_error, c) => c.json({ ok: false }, 500));
        const publisher: Pick<JobPublisher, "enqueue" | "enqueueIn" | "cancelIn"> = {
          async enqueue(job) {
            if (job.name !== "run.continue") return;
            starts.push(job.payload.runId);
            const row = await readback.goalBatch.findFirst({
              where: { goalId, runId: job.payload.runId, state: "open" },
            });
            if (row) committed.push(job.payload.runId);
          },
          async enqueueIn(tx, job) {
            await jobs.enqueueIn(tx, job);
            if (fail) throw new Error("Backup unavailable");
          },
          cancelIn: (tx, key) => jobs.cancelIn(tx, key),
        };
        mountWebhookHttpRoutes(app, {
          prisma: api.prisma,
          secrets: { load: async () => token } as unknown as SecretStore,
          events: {
            async sendUserMessage(input) {
              ordinary++;
              return events.sendUserMessage(input);
            },
          },
          jobs: publisher,
          ...(enabled ? { goalWebhook: createGoalWebhookReceiver(api.prisma, publisher) } : {}),
        });
        return (key = token, alias = "request-a") => {
          const timestamp = String(Math.floor(Date.now() / 1000));
          const body = JSON.stringify({
            event: "update",
            goalId: "from-untrusted-body",
            userId: "external",
            id: "not-the-delivery-id",
          });
          const signature = createHmac("sha256", key)
            .update("k7." + timestamp + "." + body)
            .digest("base64");
          return app.request("/api/v1/bots/" + botId + "/webhook", {
            method: "POST",
            body,
            headers: {
              "content-type": "application/json",
              "webhook-id": "k7",
              "webhook-timestamp": timestamp,
              "webhook-signature": "v1," + signature,
              "idempotency-key": alias,
            },
          });
        };
      }
      return { state, starts, committed, ordinary: () => ordinary, mount, readback, goalId };
    }
    it("authenticates before selection and confirms one committed goal run on signed redelivery", async () => {
      const f = await fixture();
      const send = f.mount();
      expect((await send("wrong-test-key")).status).toBe(401);
      expect(await f.state()).toEqual({ inbox: 0, batches: 0 });
      expect(f.ordinary()).toBe(0);
      expect(f.starts).toEqual([]);
      const first = await send();
      expect(first.status).toBe(200);
      const answer = await first.json();
      expect(answer).toEqual({ ok: true, receipt: expect.any(String) });
      expect(f.committed).toHaveLength(1);
      const again = await send(token, "request-b");
      expect(again.status).toBe(200);
      expect(await again.json()).toEqual(answer);
      expect(await f.state()).toEqual({ inbox: 1, batches: 1 });
      const run = await f.readback.goalBatch.findFirstOrThrow({ where: { goalId: f.goalId } });
      expect(f.starts).toEqual([run.runId]);
      expect(f.ordinary()).toBe(0);
    });
    it("does not acknowledge a rolled-back receipt or send it down the legacy path", async () => {
      const f = await fixture();
      const failed = await f.mount(true, true)();
      expect(failed.status).toBeGreaterThanOrEqual(400);
      expect(await f.state()).toEqual({ inbox: 0, batches: 0 });
      expect(f.starts).toEqual([]);
      expect(f.ordinary()).toBe(0);
      const response = await f.mount()();
      expect(await response.json()).toEqual({ ok: true, receipt: expect.any(String) });
      expect(f.committed).toHaveLength(1);
    });
    it("keeps unbound routines on the ordinary path with either setting", async () => {
      for (const enabled of [false, true]) {
        const f = await fixture(false);
        const response = await f.mount(enabled)();
        expect(response.status).toBe(200);
        expect(await response.json()).toMatchObject({ ok: true, messageId: expect.any(String) });
        expect(f.ordinary()).toBe(1);
        expect(f.starts).toHaveLength(1);
        expect(await f.state()).toEqual({ inbox: 0, batches: 0 });
      }
    });
  },
);
