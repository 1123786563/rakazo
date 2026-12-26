import { createHmac, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { asSystem } from "@rakazo/db";
import { expect, it } from "vitest";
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
      const firstAt = new Date(Date.now() + 3600000);
      handles = await createApp({
        ...config,
        goalTrial: {
          spaceId,
          required: 1,
          producers: [current],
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
      const signature = createHmac("sha256", secret)
        .update(`k7.${timestamp}.${body}`)
        .digest("base64");
      const deliver = async () => {
        const response = await handles.app.request(path, {
          method: "POST",
          body,
          headers: {
            "content-type": "application/json",
            "webhook-id": "k7",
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
    } finally {
      await handles.stop();
      await rm(dataDir, { recursive: true, force: true });
    }
  },
  60000,
);
