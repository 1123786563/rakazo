import { randomUUID } from "node:crypto";
import { createRouterClient } from "@orpc/server";
import { asSystem, createDb } from "@rakazo/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { RouterDeps } from "../router.js";
import { createRouter } from "../router.js";

const url = process.env.DATABASE_URL;
describe.runIf(process.env.VERIFY_DATABASE === "1" && url)("draft permit router", () => {
  let writer: ReturnType<typeof createDb>;
  let reader: ReturnType<typeof createDb>;

  const userId = randomUUID();
  const spaceId = randomUUID();
  const organizationId = randomUUID();
  const actor = { userId, spaceId, email: `${userId}@example.test`, isDeploymentOwner: false };
  let botId: string;
  let threadId: string;

  beforeAll(async () => {
    writer = createDb(url!, { encryptContent: true });
    reader = createDb(url!, { encryptContent: true });

    const setup = asSystem(writer.prisma);
    const createdAt = new Date();
    await setup.organization.create({
      data: { id: organizationId, slug: organizationId, name: "Studio", createdAt },
    });
    await setup.user.create({
      data: { id: userId, name: "Planner", email: `${userId}@example.test`, emailVerified: false },
    });
    const member = { organizationId, userId, role: "owner", createdAt };
    await setup.member.create({ data: { id: randomUUID(), ...member } });
    await setup.space.create({ data: { id: spaceId, organizationId, name: "Quotes" } });
    await setup.spaceMember.create({ data: { id: randomUUID(), spaceId, ...member } });
    const bot = await setup.bot.create({
      data: { spaceId, userId, name: "Helper", color: "blue", conversationMode: "private" },
    });
    botId = bot.id;
    const thread = await setup.thread.create({
      data: { spaceId, userId, memberBotId: botId, memberUserId: userId },
    });
    threadId = thread.id;
  });

  afterAll(async () => {
    try {
      const setup = asSystem(writer.prisma);
      await setup.goal.deleteMany({ where: { spaceId } });
      await setup.organization.deleteMany({ where: { id: organizationId } });
      await setup.user.deleteMany({ where: { id: userId } });
    } finally {
      for (const db of [reader, writer]) {
        if (!db) continue;
        await db.prisma.$disconnect();
        await db.pool.end();
      }
    }
  });

  const current = { supported: [1] };
  const trial = { spaceId, required: 1, producers: [current], consumers: { api: [current], worker: [current] } };
  function client(
    db: typeof writer,
    goalTrial?: RouterDeps["goalTrial"],
    who: typeof actor | null = actor,
  ) {
    const router = createRouter({
      prisma: db.prisma,
      goalTrial,
      env: {
        defaultProvider: "fake",
        defaultModel: "example",
        webOrigin: "http://127.0.0.1:5173",
        sandboxProvider: "fake",
      },
      events: {},
      jobs: {},
      dataDir: "/tmp/rakazo-goal-test",
    } as unknown as RouterDeps);
    return createRouterClient(router, { context: { actor: who } });
  }
  const createInput = () => ({
    commandId: randomUUID(),
    botId,
    threadId,
    instruction: "Track the studio costs",
    sourceSelections: [],
    policySelection: { mode: "read" as const },
    budgetSelection: { capMicros: "0", currency: "USD" },
    schedule: { zone: "UTC", at: "09:00" },
  });

  it("keeps the projection closed without configured trust or a permit", async () => {
    const destination = { botId, threadId };
    await expect(client(reader).goals.draftPermit(destination)).resolves.toEqual({ permit: null });
    await expect(client(reader, trial).goals.draftPermit(destination)).resolves.toEqual({
      permit: null,
    });
    const outsider = client(reader, trial, { ...actor, userId: randomUUID() });
    await expect(outsider.goals.draftPermit(destination)).resolves.toEqual({ permit: null });
  });

  it("refuses both legacy and unpermitted creation with zero stored drafts", async () => {
    const router = client(writer, trial);
    const input = createInput();
    await expect(router.goals.create(input)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(router.goals.create({ ...input, draftPermitVersion: "1" })).rejects.toThrow();
    await expect(asSystem(reader.prisma).goal.count({ where: { spaceId } })).resolves.toBe(0);
  });
});
