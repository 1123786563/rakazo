import { randomUUID } from "node:crypto";
import { createRouterClient } from "@orpc/server";
import type { Prisma } from "@rakazo/db";
import { asSystem, createDb, goalChangesTopic, IsolationError } from "@rakazo/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { RouterDeps } from "../router.js";
import { createRouter } from "../router.js";

const url = process.env.DATABASE_URL;
describe.runIf(process.env.VERIFY_DATABASE === "1" && url)("goal markRead router", () => {
  const organizationId = randomUUID();
  const spaceId = randomUUID();
  const otherSpace = randomUUID();
  const userId = randomUUID();
  const otherUser = randomUUID();
  const memberId = randomUUID();
  const actor = { userId, spaceId, email: `${userId}@example.test`, isDeploymentOwner: false };
  const signals: { topic: string; payload: string }[] = [];
  let writer: ReturnType<typeof createDb>;
  let reader: typeof writer;
  let system: typeof writer.prisma;
  let observer: typeof writer.prisma;
  const connectListener = () => reader.pool.connect();
  let listener: Awaited<ReturnType<typeof connectListener>>;
  let botId: string;
  let threadId: string;

  beforeAll(async () => {
    writer = createDb(url!, { encryptContent: true });
    reader = createDb(url!, { encryptContent: true });
    system = asSystem(writer.prisma);
    observer = asSystem(reader.prisma);
    const createdAt = new Date();
    await system.organization.create({
      data: { id: organizationId, name: "Studio", slug: organizationId, createdAt },
    });
    for (const id of [spaceId, otherSpace]) {
      await system.space.create({ data: { id, organizationId, name: "Goals" } });
    }
    for (const id of [userId, otherUser]) {
      await system.user.create({
        data: { id, name: "Planner", email: `${id}@example.test`, emailVerified: false },
      });
      const member = { organizationId, userId: id, role: "owner", createdAt };
      await system.member.create({ data: { id: randomUUID(), ...member } });
      await system.spaceMember.create({
        data: { id: id === userId ? memberId : randomUUID(), spaceId, ...member },
      });
      if (id === userId) {
        await system.spaceMember.create({
          data: { id: randomUUID(), spaceId: otherSpace, ...member },
        });
      }
    }
    const bot = await system.bot.create({
      data: { spaceId, userId, name: "Helper", color: "blue", conversationMode: "private" },
    });
    botId = bot.id;
    const thread = await system.thread.create({
      data: { spaceId, userId, memberBotId: botId, memberUserId: userId },
    });
    threadId = thread.id;
    listener = await connectListener();
    listener.on("notification", ({ payload }) => {
      if (payload) {
        const envelope: (typeof signals)[number] = JSON.parse(payload);
        if (envelope.topic.startsWith("goal-changes:")) signals.push(envelope);
      }
    });
    await listener.query("LISTEN rakazo_events");
  });

  afterAll(async () => {
    listener?.release(true);
    try {
      await system.goal.deleteMany({ where: { spaceId } });
      await system.organization.deleteMany({ where: { id: organizationId } });
      await system.user.deleteMany({ where: { id: { in: [userId, otherUser] } } });
    } finally {
      for (const db of [reader, writer]) {
        await db.prisma.$disconnect();
        await db.pool.end();
      }
    }
  });

  function rpc(prisma = writer.prisma, who = actor) {
    const router = createRouter({
      prisma,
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
    return { router, client: createRouterClient(router, { context: { actor: who } }) };
  }

  async function publishedGoal(phase = "idle") {
    const id = randomUUID();
    await system.goal.create({
      data: {
        id,
        spaceId,
        ownerId: userId,
        membershipId: memberId,
        threadId,
        botId,
        phase,
        creationKey: id,
        creationHash: "fixture-hash",
        instructionRef: "instruction",
        policyRef: "policy",
      },
    });
    for (const version of [1n, 2n]) {
      await system.goal.update({ where: { id }, data: { resultVersion: version } });
    }
    // Creation and both published versions each commit before markRead starts.
    await expectSignals(3);
    return { goalId: id, commandId: randomUUID(), resultVersion: "2" };
  }

  async function stored(goalId: string) {
    const { readVersion } = await observer.goal.findUniqueOrThrow({
      where: { id: goalId },
      select: { readVersion: true },
    });
    const receipts = await observer.goalJournal.findMany({
      where: { goalId, disposition: "read" },
      select: { commandKey: true, disposition: true },
      orderBy: { commandKey: "asc" },
    });
    return { readVersion, receipts };
  }

  const receipt = (version: string) => ({
    commandKey: `read:${version.padStart(19, "0")}`,
    disposition: "read",
  });

  async function expectSignals(count: number) {
    await listener.query("SELECT 1");
    expect(signals.splice(0)).toEqual(
      Array.from({ length: count }, () => ({
        topic: goalChangesTopic({ spaceId, memberId }),
        payload: JSON.stringify({ type: "goals" }),
      })),
    );
  }

  it("advances once, signals only the owner and returns the same position to another client", async () => {
    const input = await publishedGoal();
    const first = rpc().client;
    const second = rpc(reader.prisma).client;
    expect(await first.goals.markRead(input)).toEqual({ resultVersion: "2" });
    expect(await stored(input.goalId)).toEqual({ readVersion: 2n, receipts: [receipt("2")] });
    await expectSignals(1);
    expect(await second.goals.markRead(input)).toEqual({ resultVersion: "2" });
    expect(await stored(input.goalId)).toEqual({ readVersion: 2n, receipts: [receipt("2")] });
    await expectSignals(0);
  });

  it("signals each advance once and keeps an older request from changing the position", async () => {
    const input = await publishedGoal();
    const { client } = rpc();
    expect(
      await client.goals.markRead({ ...input, commandId: randomUUID(), resultVersion: "1" }),
    ).toEqual({ resultVersion: "1" });
    await expectSignals(1);
    expect(await client.goals.markRead(input)).toEqual({ resultVersion: "2" });
    await expectSignals(1);
    expect(
      await client.goals.markRead({ ...input, commandId: randomUUID(), resultVersion: "1" }),
    ).toEqual({ resultVersion: "2" });
    await expectSignals(0);
    expect(await stored(input.goalId)).toEqual({
      readVersion: 2n,
      receipts: [receipt("1"), receipt("2")],
    });
  });

  it("returns the first receipt after another client reads a newer result", async () => {
    const latest = await publishedGoal();
    const first = { ...latest, commandId: randomUUID(), resultVersion: "1" };
    expect(await rpc().client.goals.markRead(first)).toEqual({ resultVersion: "1" });
    await expectSignals(1);
    const other = rpc(reader.prisma).client;
    expect(await other.goals.markRead(latest)).toEqual({ resultVersion: "2" });
    await expectSignals(1);
    const replay = await other.goals.markRead(first);
    const after = await stored(first.goalId);
    await expectSignals(0);
    expect(after).toEqual({ readVersion: 2n, receipts: [receipt("1"), receipt("2")] });
    expect(replay).toEqual({ resultVersion: "1" });
  });

  it("replays a first response that did not advance the read position", async () => {
    const latest = await publishedGoal();
    const older = { ...latest, commandId: randomUUID(), resultVersion: "1" };
    const { client } = rpc();
    await client.goals.markRead(latest);
    expect(await client.goals.markRead(older)).toEqual({ resultVersion: "2" });
    await expectSignals(1);
    await system.goal.update({ where: { id: latest.goalId }, data: { resultVersion: 3n } });
    await expectSignals(1);
    await client.goals.markRead({ ...latest, commandId: randomUUID(), resultVersion: "3" });
    expect(await client.goals.markRead(older)).toEqual({ resultVersion: "2" });
    expect(
      await observer.goalJournal.findUnique({
        where: {
          goalId_commandKey: {
            goalId: older.goalId,
            commandKey: `read-command:${older.commandId}`,
          },
        },
        select: { disposition: true },
      }),
    ).toEqual({ disposition: "read-command" });
    const journal = await client.goals.history({ goalId: latest.goalId, limit: 20 });
    expect(journal.items.filter(({ step }) => step === "read")).toHaveLength(2);
    expect(journal.items.map(({ step }) => step)).not.toContain("read-command");
    await expectSignals(1);
  });

  it("returns one receipt and one change for concurrent identical commands", async () => {
    const input = await publishedGoal();
    const results = await Promise.all([
      rpc().client.goals.markRead(input),
      rpc().client.goals.markRead(input),
    ]);
    expect(results).toEqual([{ resultVersion: "2" }, { resultVersion: "2" }]);
    await expectSignals(1);
  });

  it("refuses to reuse a command id to read a different result", async () => {
    const latest = await publishedGoal();
    const first = { ...latest, resultVersion: "1" };
    expect(await rpc().client.goals.markRead(first)).toEqual({ resultVersion: "1" });
    await expectSignals(1);
    const result = await rpc(reader.prisma)
      .client.goals.markRead(latest)
      .then(
        (receipt) => ({ receipt }),
        (error: unknown) => ({ error }),
      );
    const after = await stored(first.goalId);
    await listener.query("SELECT 1");
    const emitted = signals.splice(0);
    expect(result).toMatchObject({
      error: { kind: "CONFLICT", code: "idempotency_conflict" },
    });
    expect(after).toEqual({ readVersion: 1n, receipts: [receipt("1")] });
    expect(emitted).toEqual([]);
  });

  it("rejects missing, nonpositive, fractional and unpublished versions without effects", async () => {
    const { goalId, commandId } = await publishedGoal();
    const { client } = rpc();
    // @ts-expect-error An old client can send a payload that omits the version.
    await expect(client.goals.markRead({ goalId, commandId })).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
    for (const resultVersion of ["0", "-1", "1.5"]) {
      await expect(
        client.goals.markRead({ goalId, commandId, resultVersion }),
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    }
    await expect(
      client.goals.markRead({ goalId, commandId, resultVersion: "3" }),
    ).rejects.toMatchObject({ kind: "CONFLICT", code: "future_result" });
    expect(await stored(goalId)).toEqual({ readVersion: null, receipts: [] });
    await expectSignals(0);
  });

  it("refuses another member and the same user in another Space", async () => {
    const input = await publishedGoal();
    for (const who of [
      { ...actor, userId: otherUser, email: `${otherUser}@example.test` },
      { ...actor, spaceId: otherSpace },
    ]) {
      await expect(rpc(reader.prisma, who).client.goals.markRead(input)).rejects.toBeInstanceOf(
        IsolationError,
      );
    }
    expect(await stored(input.goalId)).toEqual({ readVersion: null, receipts: [] });
    await expectSignals(0);
  });

  // Wrap the real transaction to observe the pre-write lock or inject a failure before commit.
  function withTransaction(
    wrap: (tx: Prisma.TransactionClient) => Prisma.TransactionClient,
    after: () => void = () => {},
  ) {
    return new Proxy(writer.prisma, {
      get(target, key, receiver) {
        if (key !== "$transaction") return Reflect.get(target, key, receiver);
        return <T>(
          run: (tx: Prisma.TransactionClient) => Promise<T>,
          options: { timeout: number },
        ) =>
          target.$transaction(async (tx) => {
            const result = await run(wrap(tx));
            after();
            return result;
          }, options);
      },
    });
  }

  it("holds the Space lock before reading the previous position", async () => {
    const input = await publishedGoal();
    const observedLocks: boolean[] = [];
    const prisma = withTransaction(
      (tx) =>
        new Proxy(tx, {
          get(target, key, receiver) {
            if (key !== "$queryRaw") return Reflect.get(target, key, receiver);
            return async (query: TemplateStringsArray | Prisma.Sql, ...args: unknown[]) => {
              const sql = "sql" in query ? query.sql : query.join("");
              if (sql.includes('"readVersion"') && sql.includes("FOR UPDATE")) {
                const {
                  rows: [row],
                } = await listener.query<{ acquired: boolean }>(
                  "SELECT pg_try_advisory_xact_lock(hashtextextended($1, 0)) AS acquired",
                  [spaceId],
                );
                observedLocks.push(row!.acquired);
              }
              return target.$queryRaw(query, ...args);
            };
          },
        }),
    );
    expect(await rpc(prisma).client.goals.markRead(input)).toEqual({ resultVersion: "2" });
    expect(observedLocks).toEqual([false]);
    await expectSignals(1);
  });

  it("rolls back the position, receipt and signal when the completed handler fails before commit", async () => {
    const input = await publishedGoal();
    const failure = new Error("fixture failure before commit");
    const prisma = withTransaction(
      (tx) => tx,
      () => {
        throw failure;
      },
    );
    await expect(rpc(prisma).client.goals.markRead(input)).rejects.toBe(failure);
    expect(await stored(input.goalId)).toEqual({ readVersion: null, receipts: [] });
    await expectSignals(0);
    expect(
      await observer.goalJournal.count({
        where: { goalId: input.goalId, disposition: "read-command" },
      }),
    ).toBe(0);
    expect(await rpc().client.goals.markRead(input)).toEqual({ resultVersion: "2" });
    await expectSignals(1);
  });

  it("keeps a pending approval unchanged when opened and when marking its goal read", async () => {
    const input = await publishedGoal("review");
    const { goalId } = input;
    const batchId = "batch";
    const actionId = "approval";
    await system.goalBatch.create({ data: { goalId, batchId, generation: 1n, state: "open" } });
    const message = await system.message.create({
      data: {
        threadId,
        seq: 1,
        role: "bot",
        botId,
        blocks: [{ type: "text", text: "Review the pending approval" }],
      },
    });
    const action = await system.goalAction.create({
      data: {
        goalId,
        actionId,
        batchId,
        requestHash: "fixture-hash",
        intentRef: "preview",
        grantEpoch: 1n,
        connectionVersion: 1n,
        expiresAt: new Date("2099-01-01"),
        waitMessageId: message.id,
        state: "pending",
      },
    });
    await expectSignals(1);
    const { client } = rpc();
    const page = await client.threads.messages({ botId, around: { messageId: message.id } });
    expect(page.messages).toContainEqual(expect.objectContaining({ id: message.id }));
    expect(await stored(goalId)).toEqual({ readVersion: null, receipts: [] });
    await expectSignals(0);
    await client.goals.markRead(input);
    expect(await stored(goalId)).toEqual({ readVersion: 2n, receipts: [receipt("2")] });
    expect(
      await observer.goalAction.findUniqueOrThrow({
        where: { goalId_actionId: { goalId, actionId } },
      }),
    ).toEqual(action);
    await expectSignals(1);
  });
});
