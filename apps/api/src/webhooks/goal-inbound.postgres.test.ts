import { createHash, createHmac, randomUUID } from "node:crypto";
import type { JobPublisher, SecretStore } from "@rakazo/adapter-kit";
import { goalJobKey } from "@rakazo/adapter-kit";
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
import { goalWebhookForTrial, mountWebhookHttpRoutes } from "./webhook.js";

const token = "webhook-synthetic-signing-key-test-only";
const url = process.env.DATABASE_URL;
const signedBody =
  '{ "event":"update", "amountMinor":"2450", "goalId":"untrusted", "id":"resource" }\n';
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
      api = createDb(url!, { encryptContent: true });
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

    async function fixture(bound = true, quote = false) {
      const wireBody = quote
        ? '{"protocol":"synthetic-quote-v1","version":"2","amountMinor":"2450","currency":"USD"}'
        : signedBody;
      const sourceId = randomUUID();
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

      const starts: string[] = [];
      const committed: string[] = [];
      const backupKeys: string[] = [];
      const storedBackupKeys = async () => {
        const { rows } = await inspector.pool.query<{ key: string }>(
          "SELECT key FROM graphile_worker._private_jobs WHERE key = ANY($1::text[]) ORDER BY key",
          [backupKeys],
        );
        return rows.map(({ key }) => key);
      };
      let ordinary = 0;
      const events = createThreadEvents(api.prisma);
      function mount(enabled = true, fail = false, trialSpace = spaceId) {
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
            if (job.name === "goal.recover" && job.replaceKey) backupKeys.push(job.replaceKey);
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
          goalWebhook:
            quote && enabled && trialSpace === spaceId
              ? createGoalWebhookReceiver(api.prisma, publisher, (binding) =>
                  binding.spaceId === spaceId &&
                  binding.goalId === goalId &&
                  binding.bindingRef === connection.id &&
                  binding.sourceId === sourceId
                    ? { protocol: "synthetic-quote-v1", currency: "USD", minorDigits: 2 }
                    : undefined,
                )
              : goalWebhookForTrial(
                  enabled
                    ? {
                        spaceId: trialSpace,
                        required: 1,
                        producers: [{ supported: [1] }],
                        consumers: { api: [{ supported: [1] }], worker: [{ supported: [1] }] },
                      }
                    : undefined,
                  api.prisma,
                  publisher,
                ),
        });
        const timestamp = String(Math.floor(Date.now() / 1000));
        return (key = token, alias = "request-a", body = wireBody) => {
          const signature = createHmac("sha256", key)
            .update(`k7.${timestamp}.${wireBody}`)
            .digest("base64");
          return app.request(`/api/v1/bots/${botId}/webhook`, {
            method: "POST",
            body,
            headers: {
              "content-type": "application/json",
              "webhook-id": "k7",
              "webhook-timestamp": timestamp,
              "webhook-signature": `v1,${signature}`,
              "idempotency-key": alias,
            },
          });
        };
      }
      return {
        state,
        backupKeys,
        storedBackupKeys,
        starts,
        committed,
        ordinary: () => ordinary,
        mount,
        readback,
        goalId,
      };
    }
    it("authenticates before selection and confirms one committed goal run on signed redelivery", async () => {
      const f = await fixture();
      const send = f.mount();
      expect((await send("wrong-test-key")).status).toBe(401);
      for (const changed of [
        signedBody.replace("2450", "2451"),
        JSON.stringify(JSON.parse(signedBody)),
      ]) {
        const refused = await send(token, "request-a", changed);
        expect(refused.status).toBe(401);
        expect(await refused.json()).toEqual({ error: "Unauthorized" });
      }
      expect(f.backupKeys).toEqual([]);
      expect(await f.storedBackupKeys()).toEqual([]);
      expect(await f.state()).toEqual({ inbox: 0, batches: 0 });
      expect(f.ordinary()).toBe(0);
      expect(f.starts).toEqual([]);
      const first = await send();
      expect(first.status).toBe(200);
      const answer = await first.json();
      expect(answer).toEqual({ ok: true, receipt: expect.any(String) });
      expect(f.committed).toHaveLength(1);
      const backups = await f.storedBackupKeys();
      const again = await send(token, "request-b");
      expect(again.status).toBe(200);
      expect(await again.json()).toEqual(answer);
      expect(await f.state()).toEqual({ inbox: 1, batches: 1 });
      const run = await f.readback.goalBatch.findFirstOrThrow({ where: { goalId: f.goalId } });
      expect(f.starts).toEqual([run.runId]);
      if (!run.runId) throw new Error("The accepted batch must have a run");
      const attempt = goalJobKey({
        stage: "attempt",
        workId: run.runId,
        generation: String(run.generation),
      });
      expect(backups).toContain(attempt.key);
      expect(await f.storedBackupKeys()).toEqual(backups);
      const receipt = await f.readback.goalInbox.findFirstOrThrow({ where: { goalId: f.goalId } });
      const digest = createHash("sha256").update(signedBody).digest("hex");
      expect(receipt).toMatchObject({ payloadHash: digest, inputRef: `sha256:${digest}` });
      expect(f.ordinary()).toBe(0);
    });
    it("seals a signed quote only once through the mounted HTTP receiver", async () => {
      const f = await fixture(true, true);
      const send = f.mount();
      expect((await send("wrong-test-key")).status).toBe(401);
      expect((await send(token, "request-a", signedBody)).status).toBe(401);
      expect(await f.readback.goalInboxQuoteSnapshot.count({ where: { goalId: f.goalId } })).toBe(
        0,
      );
      const first = await send();
      expect(first.status).toBe(200);
      const receipt = await first.json();
      const stored = await f.readback.goalInboxQuoteSnapshot.findFirstOrThrow({
        where: { goalId: f.goalId },
      });
      expect(stored.quoteSnapshotCiphertext).toMatch(/^rkz1:/);
      const replay = await send(token, "request-b");
      expect(replay.status).toBe(200);
      expect(await replay.json()).toEqual(receipt);
      expect(
        await f.readback.goalInboxQuoteSnapshot.findMany({ where: { goalId: f.goalId } }),
      ).toEqual([stored]);
      expect(await f.state()).toEqual({ inbox: 1, batches: 1 });
      expect(f.ordinary()).toBe(0);
    });
    it("does not acknowledge a rolled-back receipt or send it down the legacy path", async () => {
      const f = await fixture();
      const failed = await f.mount(true, true)();
      expect(failed.status).toBeGreaterThanOrEqual(400);
      expect(await f.state()).toEqual({ inbox: 0, batches: 0 });
      expect(await f.storedBackupKeys()).toEqual([]);
      expect(f.starts).toEqual([]);
      expect(f.ordinary()).toBe(0);
      const response = await f.mount()();
      expect(await response.json()).toEqual({ ok: true, receipt: expect.any(String) });
      expect(f.committed).toHaveLength(1);
    });
    it("does not open a bound webhook for another trial Space", async () => {
      const f = await fixture();
      const response = await f.mount(true, false, "other-space")();
      expect(await response.json()).toMatchObject({ ok: true, messageId: expect.any(String) });
      expect(f.ordinary()).toBe(1);
      expect(await f.state()).toEqual({ inbox: 0, batches: 0 });
    });
    it("keeps unbound routines and disabled goal reception on the ordinary path", async () => {
      for (const enabled of [false, true]) {
        const f = await fixture(!enabled);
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
