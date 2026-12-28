import { randomUUID } from "node:crypto";
import { createRouterClient } from "@orpc/server";
import { GraphileJobPublisher } from "@rakazo/adapters";
import { appContract } from "@rakazo/contracts";
import { asSystem, createDb, createGoalDb } from "@rakazo/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { RouterDeps } from "../router.js";
import { createRouter } from "../router.js";

const url = process.env.DATABASE_URL;
describe.runIf(process.env.VERIFY_DATABASE === "1" && url)("trial goal router", () => {
  let writer: ReturnType<typeof createDb>;
  let reader: ReturnType<typeof createDb>;

  const userId = randomUUID();
  const spaceId = randomUUID();
  const organizationId = randomUUID();
  const memberId = randomUUID();
  const actor = { userId, spaceId, email: userId + "@example.test", isDeploymentOwner: false };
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
      data: { id: userId, name: "Planner", email: userId + "@example.test", emailVerified: false },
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
    const admin = createDb(process.env.DATABASE_MIGRATION_URL!);
    try {
      await admin.prisma.$executeRaw`
        INSERT INTO goal_draft_permits VALUES (
          ${spaceId}, ${memberId}, ${threadId}, ${botId}, ARRAY[]::text[],
          'USD', 0, clock_timestamp() + interval '1 hour', 1, NULL
        )
      `;
    } finally {
      await admin.prisma.$disconnect();
      await admin.pool.end();
    }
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
      jobs: goalTrial?.replay || goalTrial?.activation ? new GraphileJobPublisher(db.pool) : {},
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

  async function createDraft(goals: ReturnType<typeof client>["goals"], draft = createInput()) {
    const permit = await goals.draftPermit({ botId, threadId });
    if (!permit) throw new Error("Expected the fixture draft permit");
    return goals.createPermittedDraft({ draft, draftPermitVersion: permit.version });
  }

  it("refuses an approval without a compatible runtime even in the trial Space", async () => {
    const goals = client(writer, trial).goals;
    const goal = await createDraft(goals);
    expect(goal.allowedCommands).not.toContain("answer");
    await expect(
      goals.answer({
        goalId: goal.id,
        commandId: randomUUID(),
        runId: randomUUID(),
        messageId: randomUUID(),
        actionId: "private-approval",
        approvalVersion: "1",
        previewDigest: "ap1:stale",
        decision: "approve",
      }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("binds a zero-cost private draft to the permit confirmed by its owner", async () => {
    const admin = createDb(process.env.DATABASE_MIGRATION_URL!);
    const owner = client(writer, trial).goals;
    const selection = { botId, threadId };
    const draft = { ...createInput(), budgetSelection: { capMicros: "0", currency: "USD" } };
    const request = { draft, draftPermitVersion: "1" };
    try {
      await admin.prisma.$executeRaw`
        UPDATE goal_draft_permits SET version = 2
        WHERE space_id = ${spaceId} AND thread_id = ${threadId}
      `;
      expect((await client(reader).goals.list({ limit: 10 })).canCreateDraft).toBe(false);
      expect((await owner.list({ limit: 10 })).canCreateDraft).toBe(true);
      expect(await client(reader).goals.draftPermit(selection)).toBeNull();
      expect(await owner.draftPermit({ ...selection, threadId: randomUUID() })).toBeNull();
      expect(await owner.draftPermit(selection)).toEqual({
        version: "2",
        sources: [],
        capMicros: "0",
        currency: "USD",
        endsAt: expect.any(String),
      });
      await expect(owner.createPermittedDraft(request)).rejects.toMatchObject({
        code: "NOT_FOUND",
      });
      const confirmed = { draft, draftPermitVersion: "2" };
      await expect(client(reader).goals.createPermittedDraft(confirmed)).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
      const activating = client(reader, {
        ...trial,
        activation: { authorize: async () => null, register: () => {} },
      }).goals;
      expect(await activating.draftPermit(selection)).toBeNull();
      await expect(activating.createPermittedDraft(confirmed)).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
      await expect(owner.create(draft)).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(activating.create(draft)).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(
        await asSystem(reader.prisma).goal.count({
          where: { spaceId, creationKey: draft.commandId },
        }),
      ).toBe(0);
      const goal = await owner.createPermittedDraft(confirmed);
      expect(goal.phase).toBe("idle");
      expect(await client(reader, trial).goals.createPermittedDraft(confirmed)).toEqual(goal);
    } finally {
      await admin.prisma.$disconnect();
      await admin.pool.end();
    }
  });

  it("reads only the active budget on another client even for a matching control revision", async () => {
    const owner = client(reader, trial);
    const { id: goalId, revision } = await createDraft(client(writer, trial).goals);
    const db = asSystem(writer.prisma);
    const startsAt = new Date(0);
    await db.goalBudgetWindow.createMany({
      data: [
        { goalId, startsAt: new Date(-10000), endsAt: startsAt, currency: "USD", capMicros: 21n },
        {
          goalId,
          startsAt,
          endsAt: new Date("2099-01-01T00:00:00Z"),
          currency: "USD",
          capMicros: 87350000000000001n,
          heldMicros: 19n,
          spentMicros: 97n,
        },
      ],
    });
    await db.goalReservation.create({
      data: {
        goalId,
        callId: randomUUID(),
        startsAt,
        payerRef: "private-payer",
        priceVersion: "v1",
        state: "unknown",
        upperMicros: 19n,
      },
    });
    const budget = {
      unit: "USD",
      cap: "87350000000000001",
      held: "19",
      spent: "97",
      unknownCalls: 1,
    };
    const view = await owner.goals.get({ goalId, revision });
    expect(view).toMatchObject({ budget });
    const page = await owner.goals.list({ limit: 20 });
    expect(page.items.find((item) => item.id === goalId)?.budget).toEqual(budget);
    expect(JSON.stringify([view, page])).not.toContain("private-payer");
  });

  it("returns the registered appointment on create and command replay", async () => {
    const firstAt = new Date(Date.now() + 3_600_000);
    const { id: source } = await asSystem(writer.prisma).connection.create({
      data: {
        spaceId,
        userId,
        provider: "imap",
        connectorId: "mail",
        displayName: "Read source",
        status: "connected",
      },
    });
    const goals = client(writer, {
      ...trial,
      activation: {
        authorize: async () => ({ firstAt, grantRef: "trial-read" }),
        register: () => {},
      },
    }).goals;
    const input = {
      ...createInput(),
      sourceSelections: [source],
      budgetSelection: { capMicros: "0", currency: "USD" },
    };
    const created = await goals.create(input);
    const goalId = created.id;
    try {
      const saved = await client(reader, trial).goals.get({ goalId });
      expect(saved).toMatchObject({ upcoming: { at: firstAt.toISOString(), timezone: "UTC" } });
      expect(created).toEqual(saved);
      expect(await goals.create(input)).toEqual(saved);
      expect((await goals.list({ limit: 50 })).items).toContainEqual(saved);
    } finally {
      await goals.command({
        goalId,
        commandId: randomUUID(),
        op: "stop",
        expectedRevision: created.revision,
      });
    }
  });

  it("mounts the trial operations and converges across two authenticated clients", async () => {
    const input = createInput();
    const web = client(writer, trial);
    const desktop = client(reader, trial);
    expect(Object.keys(appContract.goals)).toEqual(
      expect.arrayContaining(["command", "create", "get", "history", "list", "revise"]),
    );
    const [a, b] = await Promise.all([
      createDraft(web.goals, input),
      createDraft(desktop.goals, input),
    ]);
    expect(b).toEqual(a);
    expect(a).toMatchObject({ revision: "1", phase: "idle" });
    expect(JSON.stringify(a)).not.toContain(input.instruction);
    expect(
      await asSystem(reader.prisma).goal.count({
        where: { spaceId, creationKey: input.commandId },
      }),
    ).toBe(1);
    const goalId = a.id;
    expect(await desktop.goals.get({ goalId })).toEqual(a);
    expect(await web.goals.get({ goalId, revision: "1" })).toEqual({ unchanged: true });
    expect((await desktop.goals.list({ limit: 10 })).items).toContainEqual(a);
    const pause = { goalId, op: "pause" as const, commandId: randomUUID(), expectedRevision: "1" };
    expect(await web.goals.command(pause)).toMatchObject({ phase: "paused", revision: "2" });
    expect(
      await desktop.goals.revise({
        goalId,
        op: "revise",
        commandId: randomUUID(),
        expectedRevision: "2",
        schedule: null,
      }),
    ).toMatchObject({ id: goalId, revision: "3" });
    expect(await desktop.goals.command(pause)).toEqual({
      code: "replayed",
      phase: "paused",
      revision: "2",
    });
    const first = await web.goals.history({ goalId, limit: 1 });
    expect(first.items.map((i) => i.step)).toEqual(["idle"]);
    expect(first.nextCursor).toBeTruthy();
    const next = await desktop.goals.history({ goalId, limit: 2, after: first.nextCursor! });
    expect(next.items.map((i) => i.step)).toEqual(["paused", "revise"]);
    expect(next.nextCursor).toBeNull();
    expect(JSON.stringify(next)).not.toContain("changedSources");
    await expect(web.goals.history({ goalId, limit: 2, after: "bad" })).rejects.toMatchObject({
      kind: "BAD_REQUEST",
    });
  });

  it("reads the new revision with its authorized sealed title across connections", async () => {
    const input = createInput();
    const { id: goalId } = await createDraft(client(writer, trial).goals, input);
    const scope = { userId, spaceId };
    const title = "Approved display title";
    const system = asSystem(reader.prisma);
    await createGoalDb(writer.prisma).goals.revise(scope, {
      goalId,
      commandId: randomUUID(),
      expectedRevision: 1n,
      patch: { display: { title } },
    });
    const row = await system.goal.findUniqueOrThrow({
      where: { id: goalId },
      select: { displayTitleCiphertext: true, instructionRef: true },
    });
    expect(row.displayTitleCiphertext).toMatch(/^rkz1:/);
    expect(row.displayTitleCiphertext).not.toContain(title);
    expect(row.instructionRef).toMatch(/^rkz1:/);
    expect(row.instructionRef).not.toContain(input.instruction);
    expect(await createGoalDb(reader.prisma).goals.get(scope, { goalId })).toMatchObject({
      unchanged: false,
      snapshot: { revision: 2n, displayTitle: title },
    });
    const desktop = client(reader);
    expect(await desktop.goals.get({ goalId, revision: "1" })).toMatchObject({
      revision: "2",
      title,
    });
    expect(await desktop.goals.get({ goalId, revision: "2" })).toEqual({ unchanged: true });
    expect((await desktop.goals.list({ limit: 10 })).items).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: goalId, title })]),
    );
    await expect(
      client(reader, trial, { ...actor, userId: randomUUID() }).goals.get({ goalId }),
    ).rejects.toMatchObject({ kind: "NOT_FOUND" });
  });

  it("keeps existing reads, safe stop and chat available when new work closes", async () => {
    const { id: goalId } = await createDraft(client(writer, trial).goals);
    const off = client(reader);
    const blocked = createInput();
    await expect(
      client(writer, { ...trial, consumers: { api: [current, current], worker: [] } }).goals.create(
        blocked,
      ),
    ).rejects.toMatchObject({ kind: "FORBIDDEN" });
    await expect(off.goals.create(blocked)).rejects.toMatchObject({ kind: "FORBIDDEN" });
    await expect(
      client(writer, { ...trial, spaceId: randomUUID() }).goals.create(blocked),
    ).rejects.toMatchObject({ kind: "FORBIDDEN" });
    await expect(
      client(writer, {
        ...trial,
        consumers: { api: [current], worker: [{ supported: [2] }] },
      }).goals.create(blocked),
    ).rejects.toMatchObject({ kind: "FORBIDDEN" });
    expect(
      await asSystem(reader.prisma).goal.count({ where: { creationKey: blocked.commandId } }),
    ).toBe(0);
    const header = { goalId, commandId: randomUUID(), expectedRevision: "1" };
    await expect(off.goals.command({ ...header, op: "pause" })).rejects.toMatchObject({
      kind: "FORBIDDEN",
    });
    await expect(
      off.goals.revise({ ...header, op: "revise", schedule: null }),
    ).rejects.toMatchObject({ kind: "FORBIDDEN" });
    expect(await off.goals.command({ ...header, op: "stop" })).toMatchObject({
      phase: "stopped",
      revision: "2",
    });
    expect(await off.goals.get({ goalId })).toMatchObject({
      id: goalId,
      phase: "stopped",
      allowedCommands: [],
    });
    expect(await off.threads.head({ botId })).toMatchObject({ threadId });
    expect(await off.threads.markRead({ botId })).toMatchObject({ ok: true });
  });

  it("checks the session and membership even on a known revision", async () => {
    const { id: goalId } = await createDraft(client(writer, trial).goals);
    await expect(client(reader, trial, null).goals.get({ goalId })).rejects.toMatchObject({
      code: "UNAUTHORIZED",
    });
    const other = client(reader, trial, { ...actor, userId: randomUUID() });
    await expect(other.goals.get({ goalId, revision: "1" })).rejects.toMatchObject({
      kind: "NOT_FOUND",
    });
    await expect(
      other.goals.command({ goalId, op: "stop", expectedRevision: "1", commandId: randomUUID() }),
    ).rejects.toMatchObject({ kind: "NOT_FOUND" });
    expect(await client(writer).goals.get({ goalId })).toMatchObject({
      phase: "idle",
      revision: "1",
    });
  });
  async function replaySource(cursorVersion: bigint, replayUntil: Date | null) {
    const db = asSystem(writer.prisma);
    const { id: goalId } = await createDraft(client(writer, trial).goals);
    const { id: bindingRef } = await db.connection.create({
      data: {
        spaceId,
        userId,
        connectorId: "mail",
        provider: "imap",
        displayName: "Replay",
        status: "connected",
      },
    });
    const sourceId = randomUUID();
    await db.goalSource.create({
      data: { goalId, sourceId, bindingRef, mode: "delta", epoch: 2n, cursorVersion, replayUntil },
    });
    const source = () =>
      db.goalSource.findUniqueOrThrow({ where: { goalId_sourceId: { goalId, sourceId } } });
    return { db, goalId, sourceId, bindingRef, source };
  }

  it("marks the next position once on expired resume without fetching or scheduling work", async () => {
    const { db, goalId, sourceId, source } = await replaySource(8n, new Date(0));
    const api = client(writer, {
      ...trial,
      replay: async () => {
        throw new Error("expired source must not be fetched");
      },
    });
    await api.goals.command({
      goalId,
      op: "pause",
      expectedRevision: "1",
      commandId: randomUUID(),
    });
    const resume = {
      goalId,
      op: "resume" as const,
      expectedRevision: "2",
      commandId: randomUUID(),
    };
    expect((await source()).replayThrough).toBeNull();
    await api.goals.command(resume);
    expect(await source()).toMatchObject({ cursorVersion: 8n, replayThrough: 9n });
    await api.goals.command(resume);
    expect(await source()).toMatchObject({ cursorVersion: 8n, replayThrough: 9n });
    await db.goalSource.update({
      where: { goalId_sourceId: { goalId, sourceId } },
      data: { replayThrough: 12n },
    });
    await api.goals.command(resume);
    expect(await source()).toMatchObject({ cursorVersion: 8n, replayThrough: 12n });
    expect(await db.goalInbox.count({ where: { goalId } })).toBe(0);
    expect(await db.goalBatch.count({ where: { goalId } })).toBe(0);
  });

  it("retries a failed resume fetch and closes a stored gap without opening two batches", async () => {
    const { db, goalId, sourceId, bindingRef, source } = await replaySource(7n, null);
    let attempts = 0;
    const api = client(writer, {
      ...trial,
      replay: async (binding) => {
        expect(binding).toMatchObject({ spaceId, userId, goalId, sourceId, bindingRef, epoch: 2n });
        expect((await db.goal.findUniqueOrThrow({ where: { id: goalId } })).phase).not.toBe(
          "paused",
        );
        if (++attempts === 1) throw new Error("feed unavailable");
        if (binding.cursorVersion === 9n) return null;
        const version = attempts === 2 ? "9" : "8";
        return {
          until: "9",
          page: {
            sourceId,
            events: [
              {
                eventKey: `v${version}`,
                kind: "change",
                receivedAt: "2026-01-15T09:00:00.000Z",
                payloadRef: `sha256:h${version}`,
                payloadHash: `h${version}`,
                stream: { mode: "delta", sourceVersion: version },
              },
            ],
          },
        };
      },
    });
    await api.goals.command({
      goalId,
      op: "pause",
      expectedRevision: "1",
      commandId: randomUUID(),
    });
    const resume = {
      goalId,
      op: "resume" as const,
      expectedRevision: "2",
      commandId: randomUUID(),
    };
    await expect(api.goals.command(resume)).rejects.toThrow();
    await api.goals.command(resume);
    expect(await source()).toMatchObject({ cursorVersion: 7n, replayThrough: 9n });
    await api.goals.command(resume);
    await api.goals.command(resume);
    expect(await source()).toMatchObject({ cursorVersion: 9n, replayThrough: null });
    expect(await db.goalInbox.count({ where: { goalId } })).toBe(2);
    expect(await db.goalBatch.count({ where: { goalId } })).toBe(1);
  });
});
