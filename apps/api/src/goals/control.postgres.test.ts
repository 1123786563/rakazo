import { randomUUID } from "node:crypto";
import { normalizeCreateGoal } from "@rakazo/contracts";
import { asSystem, createDb, createGoalDb } from "@rakazo/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createGoalControls } from "./control.js";

const url = process.env.DATABASE_URL;
describe.runIf(process.env.VERIFY_DATABASE === "1" && url)("signed-in goal control", () => {
  let writer: ReturnType<typeof createDb>;
  let reader: ReturnType<typeof createDb>;
  let controls: ReturnType<typeof createGoalControls>;
  const userId = randomUUID();
  const spaceId = randomUUID();
  const organizationId = randomUUID();
  const session = { userId, spaceId };
  let botId: string;
  let threadId: string;

  beforeAll(async () => {
    writer = createDb(url!, { encryptContent: true });
    reader = createDb(url!);
    controls = createGoalControls(createGoalDb(writer.prisma).goals);
    const setup = asSystem(writer.prisma);
    const createdAt = new Date();
    await setup.organization.create({
      data: { id: organizationId, slug: organizationId, name: "Studio", createdAt },
    });
    await setup.user.create({
      data: { id: userId, name: "Planner", email: userId + "@example.test", emailVerified: false },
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

  async function fixture() {
    const intent = normalizeCreateGoal(
      {
        commandId: randomUUID(),
        botId,
        threadId,
        instruction: "Track the studio quotes",
        sourceSelections: [],
        policySelection: { mode: "read" },
        budgetSelection: { capMicros: "10", currency: "USD" },
        schedule: { zone: "UTC", at: "09:00" },
      },
      [],
    );
    const { id: goalId } = await createGoalDb(writer.prisma).goals.create(session, intent);
    const state = () =>
      asSystem(reader.prisma).goal.findUniqueOrThrow({
        where: { id: goalId },
        select: {
          revision: true,
          phase: true,
          generation: true,
          _count: { select: { journals: true, batches: true } },
        },
      });
    const pause = { op: "pause", goalId, commandId: randomUUID(), expectedRevision: "1" };
    return { goalId, state, pause };
  }

  it("returns the first pause decision after resume without rewinding the goal", async () => {
    const { goalId, state, pause } = await fixture();
    expect(await controls.command(session, pause)).toEqual({
      code: "applied",
      phase: "paused",
      revision: "2",
    });
    const resume = { op: "resume", goalId, commandId: randomUUID(), expectedRevision: "2" };
    expect(await controls.command(session, resume)).toEqual({
      code: "applied",
      phase: "idle",
      revision: "3",
    });
    const latest = await state();
    expect(latest).toMatchObject({
      revision: 3n,
      phase: "idle",
      _count: { journals: 3, batches: 0 },
    });
    expect(await controls.command(session, pause)).toEqual({
      code: "replayed",
      phase: "paused",
      revision: "2",
    });
    await expect(
      controls.command(session, { ...pause, commandId: randomUUID() }),
    ).rejects.toMatchObject({ kind: "CONFLICT", code: "stale" });
    await expect(controls.command(session, { ...pause, op: "stop" })).rejects.toMatchObject({
      kind: "CONFLICT",
      code: "idempotency_conflict",
    });
    expect(await state()).toEqual(latest);
  });

  it("keeps a stopped goal closed even with a fresh revision", async () => {
    const { state, pause } = await fixture();
    expect(await controls.command(session, { ...pause, op: "stop" })).toMatchObject({
      phase: "stopped",
      revision: "2",
    });
    const stopped = await state();
    await expect(
      controls.command(session, {
        ...pause,
        op: "resume",
        commandId: randomUUID(),
        expectedRevision: "2",
      }),
    ).rejects.toMatchObject({ kind: "CONFLICT", code: "invalid_transition" });
    expect(await state()).toEqual(stopped);
  });

  it("routes a clearing patch without treating a later read as its receipt", async () => {
    const { state, pause } = await fixture();
    const clear = { ...pause, op: "revise", schedule: null };
    expect(await controls.revise(session, clear)).toEqual({ revision: "2", changedSources: [] });
    await controls.command(session, { ...pause, commandId: randomUUID(), expectedRevision: "2" });
    expect(await controls.revise(session, clear)).toEqual({ revision: "2", changedSources: [] });
    await expect(
      controls.revise(session, { ...clear, commandId: randomUUID() }),
    ).rejects.toMatchObject({ code: "stale" });
    expect(await state()).toMatchObject({ phase: "paused", revision: 3n, _count: { journals: 3 } });
  });

  it("does not turn an unsupported or misrouted patch into a partial write", async () => {
    const { state, pause } = await fixture();
    const before = await state();
    const revise = { ...pause, op: "revise", schedule: null };
    await expect(
      controls.revise(session, { ...revise, instruction: "Change scope" }),
    ).rejects.toMatchObject({ kind: "BAD_REQUEST" });
    await expect(controls.command(session, revise)).rejects.toMatchObject({ kind: "BAD_REQUEST" });
    await expect(controls.revise(session, pause)).rejects.toMatchObject({ kind: "BAD_REQUEST" });
    await expect(controls.command(session, { ...pause, spaceId })).rejects.toMatchObject({
      kind: "BAD_REQUEST",
    });
    await expect(controls.command(null, pause)).rejects.toMatchObject({ kind: "UNAUTHORIZED" });
    await expect(
      controls.command({ ...session, userId: randomUUID() }, pause),
    ).rejects.toMatchObject({ kind: "NOT_FOUND" });
    expect(await state()).toEqual(before);
  });
});
