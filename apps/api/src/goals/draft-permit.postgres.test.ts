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

  const memberId = randomUUID();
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
    await setup.spaceMember.create({ data: { id: memberId, spaceId, ...member } });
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
  const trial = {
    spaceId,
    required: 1,
    producers: [current],
    consumers: { api: [current], worker: [current] },
  };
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

  it("creates one private draft when two clients confirm the same command concurrently", async () => {
    const setup = asSystem(writer.prisma);
    const bot = await setup.bot.create({
      data: { spaceId, userId, name: "Planner", color: "blue", conversationMode: "private" },
    });
    const thread = await setup.thread.create({
      data: { spaceId, userId, memberBotId: bot.id, memberUserId: userId },
    });
    const admin = createDb(process.env.DATABASE_MIGRATION_URL!);
    try {
      const selection = { botId: bot.id, threadId: thread.id };
      const draft = { ...createInput(), ...selection };
      const request = { draft, draftPermitVersion: "1" };
      const owner = client(writer, trial).goals;
      expect(await owner.draftPermit(selection)).toBeNull();
      await expect(owner.createPermittedDraft(request)).rejects.toMatchObject({
        code: "NOT_FOUND",
      });
      await admin.prisma.$executeRaw`INSERT INTO goal_draft_permits VALUES (
        ${spaceId},${memberId},${thread.id},${bot.id},ARRAY[]::text[],'USD',0,clock_timestamp()+interval '1 hour',1,NULL)`;
      const outsider = client(reader, trial, { ...actor, userId: randomUUID() }).goals;
      expect(await outsider.draftPermit(selection)).toBeNull();
      await expect(outsider.createPermittedDraft(request)).rejects.toMatchObject({
        code: "NOT_FOUND",
      });
      const mismatched = client(reader, {
        ...trial,
        consumers: { ...trial.consumers, worker: [{ supported: [2] }] },
      }).goals;
      expect(await mismatched.draftPermit(selection)).toBeNull();
      await expect(mismatched.createPermittedDraft(request)).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
      expect(await asSystem(reader.prisma).goal.count({ where: { threadId: thread.id } })).toBe(0);
      const [first, second] = await Promise.all(
        [writer, reader].map((db) => client(db, trial).goals.createPermittedDraft(request)),
      );
      expect(first).toMatchObject({ phase: "idle" });
      expect(second).toEqual(first);
      expect(
        await asSystem(reader.prisma).goal.count({
          where: { spaceId, creationKey: draft.commandId },
        }),
      ).toBe(1);

      const approvedDraft = {
        ...draft,
        commandId: randomUUID(),
        budgetSelection: { capMicros: "10", currency: "USD" },
      };
      const approveRequest = { draft: approvedDraft, draftPermitVersion: "2" };
      expect(await owner.draftPermit(selection)).toMatchObject({ capMicros: "0", version: "1" });
      await expect(
        owner.createPermittedDraft({ ...approveRequest, draftPermitVersion: "1" }),
      ).rejects.toMatchObject({ code: "NOT_FOUND" });

      await admin.prisma.$executeRaw`
        UPDATE goal_draft_permits SET trial_cap_micros = 10, version = 2
        WHERE space_id = ${spaceId} AND member_id = ${memberId} AND thread_id = ${thread.id}
      `;
      expect(await owner.draftPermit(selection)).toMatchObject({ capMicros: "10", version: "2" });
      await expect(
        owner.createPermittedDraft({ ...approveRequest, draftPermitVersion: "1" }),
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
      await expect(outsider.createPermittedDraft(approveRequest)).rejects.toMatchObject({
        code: "NOT_FOUND",
      });

      const changed = {
        ...approveRequest,
        draft: { ...approvedDraft, budgetSelection: { capMicros: "11", currency: "USD" } },
      };
      const other = client(reader, trial).goals;
      await expect(other.createPermittedDraft(changed)).rejects.toMatchObject({
        code: "NOT_FOUND",
      });
      const [approved, replayed] = await Promise.all([
        owner.createPermittedDraft(approveRequest),
        other.createPermittedDraft(approveRequest),
      ]);
      expect(approved).toMatchObject({ phase: "idle", budget: { unit: "USD", cap: "10" } });
      expect(replayed).toEqual(approved);
      const page = await other.list({ limit: 10 });
      expect(page.items.find((item) => item.id === approved.id)?.budget).toEqual(approved.budget);
      await expect(other.createPermittedDraft(changed)).rejects.toMatchObject({
        code: "idempotency_conflict",
      });
      const observed = asSystem(reader.prisma);
      expect(
        await Promise.all([
          observed.goal.count({ where: { spaceId, creationKey: approvedDraft.commandId } }),
          observed.run.count({ where: { spaceId } }),
          observed.goalTimer.count({ where: { goalId: approved.id } }),
          observed.goalOutbox.count({ where: { goalId: approved.id } }),
          observed.payment.count({ where: { spaceId } }),
        ]),
      ).toEqual([1, 0, 0, 0, 0]);
    } finally {
      await admin.prisma.$disconnect();
      await admin.pool.end();
    }
  });

  it("rejects a permit revoked after display even when the caller guesses its new version", async () => {
    const admin = createDb(process.env.DATABASE_MIGRATION_URL!);
    const selection = { botId, threadId };
    const owner = client(writer, trial).goals;
    try {
      await admin.prisma.$executeRaw`INSERT INTO goal_draft_permits VALUES (
        ${spaceId},${memberId},${threadId},${botId},ARRAY[]::text[],'USD',0,clock_timestamp()+interval '1 hour',1,NULL)`;
      expect(await owner.draftPermit(selection)).toMatchObject({ version: "1" });
      await admin.prisma
        .$executeRaw`UPDATE goal_draft_permits SET version=2, revoked_at=clock_timestamp() WHERE space_id=${spaceId} AND member_id=${memberId} AND thread_id=${threadId}`;
      expect(await client(reader, trial).goals.draftPermit(selection)).toBeNull();
      const draft = createInput();
      for (const draftPermitVersion of ["1", "2"]) {
        await expect(
          owner.createPermittedDraft({ draft, draftPermitVersion }),
        ).rejects.toMatchObject({ code: "NOT_FOUND" });
      }
      await expect(owner.create(draft)).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(await asSystem(reader.prisma).goal.count({ where: { spaceId, threadId } })).toBe(0);
    } finally {
      await admin.prisma.$disconnect();
      await admin.pool.end();
    }
  });
});
