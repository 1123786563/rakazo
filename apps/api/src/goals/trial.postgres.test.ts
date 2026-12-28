import { createHmac, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { goalJobKey } from "@rakazo/adapter-kit";
import { asSystem, createDb } from "@rakazo/db";
import { expect, it, vi } from "vitest";
import { createApp } from "../app.js";

const databaseUrl = process.env.VERIFY_DATABASE === "1" ? process.env.DATABASE_URL : undefined;
const origin = "http://127.0.0.1:5173";

it.skipIf(!databaseUrl)(
  "activates an authorized trial and accepts its signed webhook through the app",
  async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "rakazo-goal-trial-"));
    const config = {
      databaseUrl: databaseUrl!,
      dataDir,
      sandboxProvider: "fake",
      agentRuntime: "scripted",
      wakeupDriver: "graphile",
      signupsEnabled: "true",
      signupAllowlist: "",
      webOrigin: origin,
      authUrl: origin,
      contentEncryption: true,
    } as const;
    let handles = await createApp(config);
    const other = createDb(databaseUrl!);
    const lookupReceipt = vi.fn(async () => undefined);
    try {
      const signup = await handles.app.request("/api/auth/sign-up/email", {
        method: "POST",
        headers: { "content-type": "application/json", origin },
        body: JSON.stringify({
          email: `${randomUUID()}@example.test`,
          password: "example-password-123",
          name: "Trial member",
        }),
      });
      expect(signup.status).toBeLessThan(400);
      const cookie = signup.headers
        .getSetCookie()
        .map((s) => s.split(";")[0])
        .join("; ");
      const rpc = async (procedure: string, json: unknown) => {
        const response = await handles.app.request(`/rpc/${procedure}`, {
          method: "POST",
          headers: { cookie, origin, "content-type": "application/json" },
          body: JSON.stringify({ json }),
        });
        const answer = await response.json();
        expect(response.status, procedure).toBe(200);
        return answer.json;
      };
      const { id: botId } = await rpc("bots/create", {
        name: "Quotes",
        title: "Quotes",
        description: "",
        instructions: "",
        notifyOnFinish: false,
      });
      const { secret, path } = await rpc("bots/rotateWebhookSecret", { botId });
      const db = asSystem(handles.prisma);
      const { spaceId, userId, thread } = await db.bot.findUniqueOrThrow({
        where: { id: botId },
        select: { spaceId: true, userId: true, thread: { select: { id: true } } },
      });
      const chat =
        (await db.thread.findFirst({
          where: { memberUserId: userId, memberBotId: botId, spaceId },
        })) ??
        (await db.thread.create({
          data: { spaceId, userId, memberUserId: userId, memberBotId: botId },
        }));
      const sourceSelections: string[] = [];
      for (const displayName of ["Quotes", "Suppliers", "Availability"]) {
        const source = await db.connection.create({
          data: {
            spaceId,
            userId,
            connectorId: "mail",
            provider: "imap",
            displayName,
            status: "connected",
          },
        });
        sourceSelections.push(source.id);
      }
      const routine = await db.routine.create({
        data: {
          spaceId,
          userId,
          botId,
          threadId: thread!.id,
          name: "Inbox",
          prompt: "Read",
          crons: [],
          active: true,
          webhookEnabled: true,
        },
      });
      await handles.stop();
      const current = { supported: [1] };
      const firstAt = new Date(Date.now() + 20_000);
      handles = await createApp({
        ...config,
        goalTrial: {
          spaceId,
          required: 1,
          producers: [current],
          receiptLookup: lookupReceipt,
          consumers: { api: [current], worker: [current] },
          activation: {
            authorize: async (scope) =>
              scope.spaceId === spaceId && scope.userId === userId
                ? { firstAt, grantRef: "trial-read" }
                : null,
          },
        },
      });
      const commandId = randomUUID();
      const goal = await rpc("goals/create", {
        commandId,
        botId,
        threadId: chat.id,
        instruction: "Review quotes",
        sourceSelections,
        policySelection: { mode: "read" },
        budgetSelection: { capMicros: "0", currency: "USD" },
        schedule: { zone: "UTC", at: "09:00" },
      });
      const stored = asSystem(handles.prisma);
      const goalId = goal.id;
      expect(
        await stored.goalJournal.findUniqueOrThrow({
          where: { goalId_commandKey: { goalId, commandKey: `activate:${commandId}` } },
        }),
      ).toMatchObject({ disposition: "applied", subjectRef: "trial-read" });
      const timer = await stored.goalTimer.findFirstOrThrow({ where: { goalId } });
      expect(timer.dueAt).toEqual(firstAt);
      expect(await stored.goalSource.count({ where: { goalId } })).toBe(3);
      expect(await stored.goalBatch.count({ where: { goalId } })).toBe(0);
      const source = await stored.goalSource.findFirstOrThrow({
        where: { goalId, sourceId: { not: timer.timerId } },
      });
      await stored.goalSource.update({
        where: { goalId_sourceId: { goalId, sourceId: source.sourceId } },
        data: { routineId: routine.id },
      });
      const body = '{"event":"update","amountMinor":"2450"}';
      const timestamp = String(Math.floor(Date.now() / 1000));
      const deliver = async (eventId = "k7") => {
        const signature = createHmac("sha256", secret)
          .update(`${eventId}.${timestamp}.${body}`)
          .digest("base64");
        const response = await handles.app.request(path, {
          method: "POST",
          body,
          headers: {
            "content-type": "application/json",
            "webhook-id": eventId,
            "webhook-timestamp": timestamp,
            "webhook-signature": `v1,${signature}`,
          },
        });
        expect(response.status).toBe(200);
        return response.json();
      };
      const receipt = await deliver();
      expect(receipt).toEqual({ ok: true, receipt: expect.any(String) });
      expect(await deliver()).toEqual(receipt);
      expect(await stored.goalInbox.count({ where: { goalId } })).toBe(1);
      expect(await stored.goalBatch.count({ where: { goalId } })).toBe(1);

      const inspect = asSystem(other.prisma);
      const read = async () => ({
        sources: await inspect.goalSource.findMany({
          where: { goalId },
          orderBy: { sourceId: "asc" },
        }),
        events: await inspect.goalInbox.findMany({ where: { goalId } }),
        batches: await inspect.goalBatch.findMany({ where: { goalId } }),
        timers: await inspect.goalTimer.findMany({ where: { goalId } }),
      });
      const snapshot = await read();
      const { key } = goalJobKey({
        stage: "timer",
        workId: `${goalId}/${timer.timerId}`,
        generation: String(timer.version),
      });
      const queued = async () =>
        (
          await other.pool.query<{
            id: string;
            payload: unknown;
            due: Date;
            attempts: number;
            locked: Date | null;
            error: string | null;
          }>(
            "SELECT id,payload,run_at AS due,attempts,locked_at AS locked,last_error AS error FROM graphile_worker._private_jobs WHERE key=$1",
            [key],
          )
        ).rows;
      const [before] = await queued();
      if (!before) throw new Error("Missing committed timer");
      expect(before.due.getTime()).toBe(firstAt.getTime() + 30000);
      await handles.stop();
      handles = await createApp({
        ...config,
        goalTrial: {
          spaceId,
          required: 1,
          producers: [],
          consumers: { api: [current], worker: [current] },
          receiptLookup: lookupReceipt,
        },
      });
      expect(Date.now()).toBeLessThan(firstAt.getTime());
      expect(await deliver("later")).toMatchObject({ ok: true, messageId: expect.any(String) });
      expect(await read()).toEqual(snapshot);
      // A receipt query must not register a competing consumer for the shared queue.
      await expect
        .poll(
          async () => {
            const clock = await other.pool.query<{ due: boolean }>(
              "SELECT clock_timestamp() > $1::timestamptz + interval '1 second' AS due",
              [before.due],
            );
            return clock.rows[0]?.due;
          },
          { timeout: 75000, interval: 500 },
        )
        .toBe(true);
      expect(await queued()).toEqual([before]);
      expect(lookupReceipt).not.toHaveBeenCalled();
      expect(await read()).toEqual(snapshot);
    } finally {
      await handles.stop();
      await other.prisma.$disconnect();
      await other.pool.end();
      await rm(dataDir, { recursive: true, force: true });
    }
  },
  120000,
);
