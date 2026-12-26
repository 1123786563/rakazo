import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "../database/client.js";
import { createDb } from "../database/client.js";
import {
  isForeignKeyViolation,
  isRecordNotFound,
  isUniqueViolation,
} from "../database/prisma-errors.js";
import {
  asSystem,
  drainUnscopedDatabaseAccess,
  ROW_SECURITY_MODELS,
  runAsSystem,
  runAsTenant,
} from "../database/row-security.js";

// Needs DATABASE_URL as the runtime login and DATABASE_MIGRATION_URL as the table owner,
// as `pnpm test:integration` provides after `pnpm db:migrate`.
const runtimeUrl = process.env.DATABASE_URL;
const migrationUrl = process.env.DATABASE_MIGRATION_URL;
const describePostgres =
  process.env.VERIFY_DATABASE && runtimeUrl && migrationUrl && runtimeUrl !== migrationUrl
    ? describe
    : describe.skip;

type Chat = { spaceId: string; botId: string; threadId: string; userId: string };
type Member = { userId: string; membershipId: string; threadId: string };
type Batch = {
  goalId: string;
  batchId: string;
  runId: string | null;
  generation: bigint;
  state: string;
};

/** Every column of the table: a batch is a named state of one goal's step, nothing more. */
const COLUMNS = ["batchId", "generation", "goalId", "runId", "state"];

describePostgres("goal batches (PostgreSQL)", () => {
  const suffix = randomUUID();
  const organization = `goal-batch-org-${suffix}`;
  const space = `goal-batch-space-${suffix}`;
  const otherSpace = `goal-batch-other-${suffix}`;
  const reason = "goal batch test";
  let runtime: ReturnType<typeof createDb>;
  let owner: ReturnType<typeof createDb>;
  let prisma: PrismaClient;
  let system: PrismaClient;
  let ada: Member;
  let bea: Member;
  let awayMember: Member;
  let homeBotId = "";
  let awayBotId = "";
  let home: Chat;
  let beaChat: Chat;
  let away: Chat;
  const userIds: string[] = [];
  const tasks = new Map<string, string>();
  const goal = (name: string) => `goal-batch-${name}-${suffix}`;
  const run = (name: string) => `goal-batch-run-${name}-${suffix}`;

  const batch = (goalId: string, batchId: string, extra: Partial<Batch> = {}): Batch => ({
    goalId,
    batchId,
    runId: null,
    generation: 1n,
    state: "open",
    ...extra,
  });
  const key = (goalId: string, batchId: string) => ({ goalId_batchId: { goalId, batchId } });
  const as = (member: Member) => ({ spaceId: space, userId: member.userId });
  const goalFor = (member: Member, id: string, chat: Chat) => ({
    id,
    spaceId: chat.spaceId,
    ownerId: member.userId,
    membershipId: member.membershipId,
    botId: chat.botId,
    threadId: chat.threadId,
    creationKey: `k-${id}`,
    creationHash: `hash-${id}`,
    instructionRef: `instruction-${id}`,
    policyRef: `policy-${id}`,
  });
  const addMember = async (name: string): Promise<{ userId: string }> => {
    const userId = `goal-batch-${name}-${suffix}`;
    userIds.push(userId);
    await system.user.create({
      data: { id: userId, name, email: `${userId}@example.test`, emailVerified: false },
    });
    await system.member.create({
      data: {
        id: randomUUID(),
        organizationId: organization,
        userId,
        role: "owner",
        createdAt: new Date(),
      },
    });
    return { userId };
  };
  const addMembership = async (
    user: { userId: string },
    chat: { spaceId: string; botId: string },
  ): Promise<Member> => {
    const membership = await system.spaceMember.create({
      data: {
        id: randomUUID(),
        organizationId: organization,
        spaceId: chat.spaceId,
        userId: user.userId,
        role: "owner",
        createdAt: new Date(),
      },
    });
    const thread = await system.thread.create({
      data: {
        spaceId: chat.spaceId,
        userId: user.userId,
        memberBotId: chat.botId,
        memberUserId: user.userId,
      },
    });
    return { userId: user.userId, membershipId: membership.id, threadId: thread.id };
  };
  const addThread = async (spaceId: string, botId: string, userId: string) =>
    (
      await system.thread.create({
        data: { spaceId, userId, memberBotId: botId, memberUserId: userId },
        select: { id: true },
      })
    ).id;
  const addBot = async (spaceId: string, userId: string, name: string) =>
    (
      await system.bot.create({
        data: { spaceId, userId, name, color: "blue" },
        select: { id: true },
      })
    ).id;
  const addGoal = async (name: string, chat: Chat = home, member: Member = ada) => {
    const id = goal(name);
    await system.goal.create({ data: goalFor(member, id, chat) });
    return id;
  };
  // One task per thread, shared by the runs of that thread.
  const taskOf = async (chat: Chat) => {
    let taskId = tasks.get(chat.threadId);
    if (!taskId) {
      taskId = (
        await system.task.create({
          data: {
            spaceId: chat.spaceId,
            botId: chat.botId,
            threadId: chat.threadId,
            userId: chat.userId,
            prompt: `Task in ${chat.threadId}`,
            status: "queued",
          },
          select: { id: true },
        })
      ).id;
      tasks.set(chat.threadId, taskId);
    }
    return taskId;
  };
  const addRun = async (name: string, chat: Chat = home, id = run(name)) => {
    await system.run.create({
      data: {
        id,
        spaceId: chat.spaceId,
        botId: chat.botId,
        threadId: chat.threadId,
        taskId: await taskOf(chat),
        userId: chat.userId,
        status: "queued",
        trigger: "user",
      },
    });
    return id;
  };

  // The stored rows, read from the table owner's connection on a second pool.
  const stored = (goalId: string) =>
    runAsSystem(reason, () =>
      owner.prisma.goalBatch.findMany({
        where: { goalId },
        orderBy: { batchId: "asc" },
        select: { batchId: true, runId: true, generation: true, state: true },
      }),
    );
  const storedCount = (goalId: string) =>
    runAsSystem(reason, () => owner.prisma.goalBatch.count({ where: { goalId } }));
  const openCount = (goalId: string) =>
    runAsSystem(reason, () => owner.prisma.goalBatch.count({ where: { goalId, state: "open" } }));

  // A raw statement reports its refusal as a SQLSTATE under the driver error, with its words.
  const databaseCause = (error: unknown) => {
    const raw = error as {
      meta?: {
        driverAdapterError?: {
          cause?: {
            originalCode?: string;
            originalMessage?: string;
            constraint?: { index?: string };
          };
        };
      };
    };
    return raw.meta?.driverAdapterError?.cause;
  };
  const databaseWords = (error: unknown) =>
    `${(error as { message?: string }).message ?? ""} ${databaseCause(error)?.originalMessage ?? ""}`;
  const rawRefused = (code: string, pattern: RegExp) => (error: unknown) =>
    databaseCause(error)?.originalCode === code && pattern.test(databaseWords(error));
  const uniqueRefused = (index: string) => (error: unknown) =>
    databaseCause(error)?.originalCode === "23505" &&
    (databaseCause(error)?.constraint?.index === index || databaseWords(error).includes(index));
  // Two connections of the table owner, one transaction each, for the concurrent inserts.
  const barrierClient = () => runAsSystem(reason, () => owner.pool.connect());
  // Wait until PostgreSQL itself shows a session blocked on `holder`'s backend, and return the
  // blocked backend's pid: evidence of the interleaving from the server, not from elapsed time.
  const waitForBlockedOn = async (holder: number, what: string): Promise<number> => {
    const monitor = await barrierClient();
    try {
      return await vi.waitFor(
        async () => {
          const { rows } = await monitor.query<{ pid: number }>(
            `SELECT pid FROM pg_stat_activity
             WHERE datname = current_database() AND wait_event_type = 'Lock'
               AND pg_blocking_pids(pid) @> ARRAY[$1::int]`,
            [holder],
          );
          if (rows.length !== 1)
            throw new Error(`waiting for ${what} to block on backend ${holder}`);
          return rows[0]!.pid;
        },
        { interval: 50, timeout: 20_000 },
      );
    } finally {
      monitor.release();
    }
  };

  const insertOpen = `INSERT INTO "goal_batches" ("goalId", "batchId", "runId", "generation", "state")
    VALUES ($1, $2, $3, 1, 'open')`;

  // Two transactions insert an open batch for one goal at once, the second while the first is
  // still uncommitted. The second waits on the first at the open index; once the first commits,
  // the second ends well or ill. Both connections belong to the owner, so row policies do not
  // hide the rows from the race itself.
  const raceOpenBatch = async (
    goalId: string,
    isolation: "READ COMMITTED" | "REPEATABLE READ" | "SERIALIZABLE",
    first: { batchId: string; runId: string },
    second: { batchId: string; runId: string },
  ) => {
    const a = await barrierClient();
    const b = await barrierClient();
    let aOpen = false;
    let bBusy = false;
    try {
      const aPid = (await a.query<{ pid: number }>("SELECT pg_backend_pid() AS pid")).rows[0]!.pid;
      await a.query(`BEGIN ISOLATION LEVEL ${isolation}`);
      aOpen = true;
      await a.query(insertOpen, [goalId, first.batchId, first.runId]);
      const bPid = (await b.query<{ pid: number }>("SELECT pg_backend_pid() AS pid")).rows[0]!.pid;
      await b.query(`BEGIN ISOLATION LEVEL ${isolation}`);
      const started = b.query(insertOpen, [goalId, second.batchId, second.runId]);
      bBusy = true;
      // Its refusal is expected; keep it handled while the first transaction is still open.
      const settled = started.then(
        () => ({ ok: true as const }),
        (error: unknown) => ({ ok: false as const, error }),
      );
      const blockedPid = await waitForBlockedOn(aPid, `the second open batch (${bPid})`);
      expect(blockedPid).toBe(bPid);
      await a.query("COMMIT");
      aOpen = false;
      const result = await settled;
      bBusy = false;
      await b.query("ROLLBACK").catch(() => undefined);
      const error = result.ok
        ? undefined
        : (result.error as {
            code?: string;
            constraint?: string;
            meta?: {
              driverAdapterError?: {
                cause?: { originalCode?: string; constraint?: { index?: string } };
              };
            };
          });
      return {
        blockedPid,
        firstCommitted: true,
        secondCommitted: result.ok,
        code: error?.code ?? error?.meta?.driverAdapterError?.cause?.originalCode,
        constraint: error?.constraint ?? error?.meta?.driverAdapterError?.cause?.constraint?.index,
      };
    } finally {
      // A barrier that failed partway can leave a connection mid-transaction or mid-query: roll
      // the first back and close the second instead of handing either to a later test.
      if (aOpen) await a.query("ROLLBACK").catch(() => undefined);
      a.release();
      if (bBusy) b.release(true);
      else b.release();
    }
  };

  beforeAll(async () => {
    runtime = createDb(runtimeUrl!);
    owner = createDb(migrationUrl!);
    prisma = runtime.prisma;
    system = asSystem(prisma);
    await system.organization.create({
      data: { id: organization, name: "Goal batches", slug: organization, createdAt: new Date() },
    });
    await system.space.create({
      data: { id: space, organizationId: organization, name: "Goals" },
    });
    await system.space.create({
      data: { id: otherSpace, organizationId: organization, name: "Other" },
    });
    const adaUser = await addMember("ada");
    const beaUser = await addMember("bea");
    homeBotId = await addBot(space, adaUser.userId, "Planner");
    awayBotId = await addBot(otherSpace, adaUser.userId, "Planner away");
    ada = await addMembership(adaUser, { spaceId: space, botId: homeBotId });
    bea = await addMembership(beaUser, { spaceId: space, botId: homeBotId });
    awayMember = await addMembership(adaUser, { spaceId: otherSpace, botId: awayBotId });
    home = { spaceId: space, botId: homeBotId, threadId: ada.threadId, userId: ada.userId };
    beaChat = { spaceId: space, botId: homeBotId, threadId: bea.threadId, userId: bea.userId };
    away = {
      spaceId: otherSpace,
      botId: awayBotId,
      threadId: awayMember.threadId,
      userId: ada.userId,
    };
  });

  afterAll(async () => {
    if (!prisma) return;
    try {
      await system.goal.deleteMany({ where: { spaceId: { in: [space, otherSpace] } } });
      await system.organization.deleteMany({ where: { id: organization } });
      await system.user.deleteMany({ where: { id: { in: userIds } } });
    } finally {
      await runtime.prisma.$disconnect();
      await runtime.pool.end();
      await owner.prisma.$disconnect();
      await owner.pool.end();
    }
  });

  it("closes a batch and opens the next with a new run, keeping the closed batch and its run", async () => {
    const goalId = await addGoal("sequence");
    const first = await addRun("sequence-first");
    const next = await addRun("sequence-next");
    await system.goalBatch.create({
      data: batch(goalId, "first", { runId: first, generation: 1n }),
    });
    expect(await stored(goalId)).toEqual([
      { batchId: "first", runId: first, generation: 1n, state: "open" },
    ]);

    // Closing commits before the next batch is written in its own transaction.
    await system.goalBatch.update({ where: key(goalId, "first"), data: { state: "closed" } });
    await system.goalBatch.create({
      data: batch(goalId, "next", { runId: next, generation: 2n }),
    });
    expect(await stored(goalId)).toEqual([
      { batchId: "first", runId: first, generation: 1n, state: "closed" },
      { batchId: "next", runId: next, generation: 2n, state: "open" },
    ]);

    // The closed batch and both runs are still there to read.
    const runs = await runAsSystem(reason, () =>
      owner.prisma.run.findMany({
        where: { id: { in: [first, next] } },
        orderBy: { id: "asc" },
        select: { id: true },
      }),
    );
    expect(runs.map((row) => row.id)).toEqual([first, next].sort());
  });

  it("lets only one of two simultaneous open batches for one goal commit, refusing the other on the open index", async () => {
    const goalId = await addGoal("race");
    const first = await addRun("race-first");
    const second = await addRun("race-second");
    const race = await raceOpenBatch(
      goalId,
      "READ COMMITTED",
      { batchId: "alpha", runId: first },
      { batchId: "beta", runId: second },
    );
    // PostgreSQL showed the second insert waiting on the first backend; once the first committed
    // the second was refused on the open index.
    expect(race.firstCommitted).toBe(true);
    expect(race.secondCommitted).toBe(false);
    expect(race.code).toBe("23505");
    expect(race.constraint).toBe("goal_batches_one_open_idx");
    expect(await stored(goalId)).toEqual([
      { batchId: "alpha", runId: first, generation: 1n, state: "open" },
    ]);
    expect(await openCount(goalId)).toBe(1);
  });

  it("keeps one open batch when the same race runs at REPEATABLE READ and at SERIALIZABLE", async () => {
    for (const isolation of ["REPEATABLE READ", "SERIALIZABLE"] as const) {
      const slug = isolation.toLowerCase().replace(" ", "-");
      const goalId = await addGoal(`isolation-${slug}`);
      const first = await addRun(`isolation-first-${slug}`);
      const second = await addRun(`isolation-second-${slug}`);
      const race = await raceOpenBatch(
        goalId,
        isolation,
        { batchId: "alpha", runId: first },
        { batchId: "beta", runId: second },
      );
      // One commits and one stays open; the loser's refusal is recorded below as observed.
      expect(race.firstCommitted, isolation).toBe(true);
      expect(race.secondCommitted, isolation).toBe(false);
      expect(race.code, isolation).toBe("23505");
      expect(race.constraint, isolation).toBe("goal_batches_one_open_idx");
      expect(await stored(goalId), isolation).toEqual([
        { batchId: "alpha", runId: first, generation: 1n, state: "open" },
      ]);
      expect(await openCount(goalId), isolation).toBe(1);
    }
  });

  it("refuses a batch on a run another batch holds, and binds the run again after it is recreated", async () => {
    const held = await addGoal("held");
    const other = await addGoal("held-other");
    const first = await addRun("held-first");
    await system.goalBatch.create({ data: batch(held, "first", { runId: first }) });

    // Another goal, while the holding batch is open.
    await expect(
      system.goalBatch.create({ data: batch(other, "other", { runId: first }) }),
    ).rejects.toSatisfy(isUniqueViolation);
    // The same goal, a closed second batch: only the run can conflict.
    await expect(
      system.goalBatch.create({ data: batch(held, "closing", { runId: first, state: "closed" }) }),
    ).rejects.toSatisfy(isUniqueViolation);
    // The refusal is the unique index on runId, in its own words.
    await expect(
      system.$executeRaw`
        INSERT INTO "goal_batches" ("goalId", "batchId", "runId", "generation", "state")
        VALUES (${other}, 'raw', ${first}, 1, 'open')`,
    ).rejects.toSatisfy(uniqueRefused("goal_batches_runId_key"));
    expect(await stored(held)).toEqual([
      { batchId: "first", runId: first, generation: 1n, state: "open" },
    ]);
    expect(await stored(other)).toEqual([]);

    // A closed batch still holds its run, for another goal too.
    await system.goalBatch.update({ where: key(held, "first"), data: { state: "closed" } });
    await expect(
      system.goalBatch.create({ data: batch(other, "late", { runId: first }) }),
    ).rejects.toSatisfy(isUniqueViolation);
    expect(await stored(other)).toEqual([]);

    // Once the run goes the closed batch is left without it; a run created again under the same
    // id in the goal's chat binds to the closed batch.
    await system.run.delete({ where: { id: first } });
    expect(await stored(held)).toEqual([
      { batchId: "first", runId: null, generation: 1n, state: "closed" },
    ]);
    await addRun("held-first", home, first);
    await system.goalBatch.update({ where: key(held, "first"), data: { runId: first } });
    expect(await stored(held)).toEqual([
      { batchId: "first", runId: first, generation: 1n, state: "closed" },
    ]);
  });

  it("refuses a batch whose run or goal is not in the goal's own private chat, and writes nothing", async () => {
    const goalId = await addGoal("chat");
    const runHere = await addRun("chat-here");

    // A run of another thread: another member's chat with the same bot, another bot's chat of
    // the same Space, and a chat of another Space.
    const beaChatRun = await addRun("chat-bea", beaChat);
    const otherBotId = await addBot(space, ada.userId, "Other bot");
    const otherBotThread = await addThread(space, otherBotId, ada.userId);
    const otherBotChat: Chat = {
      spaceId: space,
      botId: otherBotId,
      threadId: otherBotThread,
      userId: ada.userId,
    };
    const otherBotRun = await addRun("chat-other-bot", otherBotChat);
    const awayRun = await addRun("chat-away", away);

    // A run of the goal's own thread, while the chat is not its owner's private chat: the thread
    // belongs to another member, or the goal's bot is not the chat's bot. And a goal with no chat.
    const strayBotId = await addBot(space, ada.userId, "Stray bot");
    const strayThread = await addThread(space, strayBotId, ada.userId);
    const strayChat: Chat = {
      spaceId: space,
      botId: strayBotId,
      threadId: strayThread,
      userId: ada.userId,
    };
    const strayGoal = await addGoal("stray", strayChat);
    const strayRun = await addRun("chat-stray", strayChat);
    await system.thread.update({
      where: { id: strayThread },
      data: { memberUserId: bea.userId },
    });
    const wrongBotGoalId = goal("wrong-bot");
    await system.goal.create({
      data: goalFor(ada, wrongBotGoalId, { ...home, botId: otherBotId }),
    });
    const threadlessGoal = await addGoal("threadless");
    await system.goal.update({ where: { id: threadlessGoal }, data: { threadId: null } });
    // A run recorded in another Space that still names the goal's chat: its Space must match too.
    const wrongSpaceRun = run("chat-wrong-space");
    await system.run.create({
      data: {
        id: wrongSpaceRun,
        spaceId: otherSpace,
        botId: home.botId,
        threadId: home.threadId,
        taskId: await taskOf(home),
        userId: home.userId,
        status: "queued",
        trigger: "user",
      },
    });

    const cases: Array<[string, string, string, RegExp]> = [
      [
        "another member's chat with the same bot",
        goalId,
        beaChatRun,
        /needs a run of its goal's private chat/,
      ],
      ["another bot's chat", goalId, otherBotRun, /needs a run of its goal's private chat/],
      ["another Space", goalId, awayRun, /needs a run of its goal's private chat/],
      [
        "a run recorded in another Space for this chat",
        goalId,
        wrongSpaceRun,
        /needs a run of its goal's private chat/,
      ],
      [
        "a goal whose chat belongs to another member",
        strayGoal,
        strayRun,
        /needs a goal in its own private chat/,
      ],
      [
        "a goal whose bot differs from the chat's",
        wrongBotGoalId,
        runHere,
        /needs a goal in its own private chat/,
      ],
      ["a goal without a thread", threadlessGoal, runHere, /needs a goal with a private chat/],
    ];
    for (const [index, [name, target, runId, words]] of cases.entries()) {
      await expect(
        system.goalBatch.create({ data: batch(target, `refused-${index}`, { runId }) }),
        name,
      ).rejects.toSatisfy(isForeignKeyViolation);
      await expect(
        system.$executeRaw`
          INSERT INTO "goal_batches" ("goalId", "batchId", "runId", "generation", "state")
          VALUES (${target}, ${`raw-${index}`}, ${runId}, 1, 'open')`,
        name,
      ).rejects.toSatisfy(rawRefused("23503", words));
      expect(await storedCount(target), name).toBe(0);
    }

    // A batch with no run passes, even on a goal without a thread.
    await system.goalBatch.create({ data: batch(threadlessGoal, "unbound") });
    expect(await stored(threadlessGoal)).toEqual([
      { batchId: "unbound", runId: null, generation: 1n, state: "open" },
    ]);

    // Moving a batch from no run to a foreign-chat run is refused and changes nothing.
    const loose = await addGoal("loose");
    const looseRun = await addRun("loose");
    await system.goalBatch.create({ data: batch(loose, "waiting") });
    await expect(
      system.goalBatch.update({ where: key(loose, "waiting"), data: { runId: beaChatRun } }),
    ).rejects.toSatisfy(isForeignKeyViolation);
    await expect(
      system.$executeRaw`
        UPDATE "goal_batches" SET "runId" = ${beaChatRun}
        WHERE "goalId" = ${loose} AND "batchId" = 'waiting'`,
    ).rejects.toSatisfy(rawRefused("23503", /needs a run of its goal's private chat/));
    expect(await stored(loose)).toEqual([
      { batchId: "waiting", runId: null, generation: 1n, state: "open" },
    ]);
    // The goal's own run binds through the same row.
    await system.goalBatch.update({ where: key(loose, "waiting"), data: { runId: looseRun } });
    expect(await stored(loose)).toEqual([
      { batchId: "waiting", runId: looseRun, generation: 1n, state: "open" },
    ]);

    // The trigger names goalId and runId only: a goal whose chat went away can still close its
    // batch, while a new run binding through the same row is refused.
    const emptied = await addGoal("emptied");
    const emptiedRun = await addRun("emptied");
    const otherRun = await addRun("emptied-other");
    await system.goalBatch.create({ data: batch(emptied, "first", { runId: emptiedRun }) });
    await system.goal.update({ where: { id: emptied }, data: { threadId: null } });
    await system.goalBatch.update({ where: key(emptied, "first"), data: { state: "closed" } });
    expect(await stored(emptied)).toEqual([
      { batchId: "first", runId: emptiedRun, generation: 1n, state: "closed" },
    ]);
    await expect(
      system.goalBatch.update({ where: key(emptied, "first"), data: { runId: otherRun } }),
    ).rejects.toSatisfy(isForeignKeyViolation);
    expect(await stored(emptied)).toEqual([
      { batchId: "first", runId: emptiedRun, generation: 1n, state: "closed" },
    ]);
    await expect(
      system.$executeRaw`
        UPDATE "goal_batches" SET "goalId" = ${strayGoal}
        WHERE "goalId" = ${emptied} AND "batchId" = 'first'`,
    ).rejects.toSatisfy(rawRefused("23503", /needs a goal in its own private chat/));
    expect(await stored(emptied)).toEqual([
      { batchId: "first", runId: emptiedRun, generation: 1n, state: "closed" },
    ]);
  });

  it("keeps the batch without its run when the run is deleted, lets several hold none, and binds a new run", async () => {
    const goalId = await addGoal("orphaned");
    const first = await addRun("orphaned-first");
    const second = await addRun("orphaned-second");
    const third = await addRun("orphaned-third");
    await system.goalBatch.create({ data: batch(goalId, "open", { runId: first }) });
    await system.goalBatch.create({
      data: batch(goalId, "closed", { runId: second, state: "closed" }),
    });

    await system.run.delete({ where: { id: first } });
    expect(await stored(goalId)).toEqual([
      { batchId: "closed", runId: second, generation: 1n, state: "closed" },
      { batchId: "open", runId: null, generation: 1n, state: "open" },
    ]);
    await system.run.delete({ where: { id: second } });
    // Several batches may hold no run at once.
    expect(await stored(goalId)).toEqual([
      { batchId: "closed", runId: null, generation: 1n, state: "closed" },
      { batchId: "open", runId: null, generation: 1n, state: "open" },
    ]);

    // A new run binds to the open batch left without one.
    await system.goalBatch.update({ where: key(goalId, "open"), data: { runId: third } });
    expect(await stored(goalId)).toEqual([
      { batchId: "closed", runId: null, generation: 1n, state: "closed" },
      { batchId: "open", runId: third, generation: 1n, state: "open" },
    ]);
    const runs = await runAsSystem(reason, () =>
      owner.prisma.run.findMany({
        where: { id: { in: [first, second, third] } },
        select: { id: true },
      }),
    );
    expect(runs).toEqual([{ id: third }]);
  });

  it("deletes a goal's batches with the goal and clears their runs when the thread is deleted", async () => {
    // Deleting the goal takes its batches; its run is left alone.
    const doomedGoal = await addGoal("doomed-goal");
    const doomedRun = await addRun("doomed-goal");
    await system.goalBatch.create({ data: batch(doomedGoal, "first", { runId: doomedRun }) });
    await system.goalBatch.create({ data: batch(doomedGoal, "second", { state: "closed" }) });
    await system.goal.delete({ where: { id: doomedGoal } });
    expect(await storedCount(doomedGoal)).toBe(0);
    expect(
      await runAsSystem(reason, () =>
        owner.prisma.run.findUnique({ where: { id: doomedRun }, select: { id: true } }),
      ),
    ).toEqual({ id: doomedRun });

    // Deleting the thread deletes its runs, which clears the batches' runId; the goal and its
    // batches stay, with nothing left dangling.
    const botId = await addBot(space, ada.userId, "Thread go bot");
    const threadId = await addThread(space, botId, ada.userId);
    const chat: Chat = { spaceId: space, botId, threadId, userId: ada.userId };
    const goalId = await addGoal("doomed-thread", chat);
    const runId = await addRun("doomed-thread", chat);
    await system.goalBatch.create({ data: batch(goalId, "first", { runId }) });
    await system.goalBatch.create({ data: batch(goalId, "second", { state: "closed" }) });

    await system.thread.delete({ where: { id: threadId } });
    expect(await runAsSystem(reason, () => owner.prisma.run.count({ where: { id: runId } }))).toBe(
      0,
    );
    expect(
      await runAsSystem(reason, () =>
        owner.prisma.goal.findUnique({ where: { id: goalId }, select: { threadId: true } }),
      ),
    ).toEqual({ threadId: null });
    expect(await stored(goalId)).toEqual([
      { batchId: "first", runId: null, generation: 1n, state: "open" },
      { batchId: "second", runId: null, generation: 1n, state: "closed" },
    ]);
  });

  it("holds the state to its three values, needs every NOT NULL column and keeps a 64-bit generation", async () => {
    const goalId = await addGoal("bounded");

    // The state check refuses anything else, with its SQLSTATE and constraint name.
    await expect(
      system.goalBatch.create({ data: batch(goalId, "paused", { state: "paused" }) }),
    ).rejects.toThrow(/check constraint/);
    await expect(
      system.$executeRaw`
        INSERT INTO "goal_batches" ("goalId", "batchId", "runId", "generation", "state")
        VALUES (${goalId}, 'paused-raw', NULL, 1, 'paused')`,
    ).rejects.toSatisfy(rawRefused("23514", /goal_batches_state_check/));
    for (const state of ["open", "closed", "aborted"]) {
      await expect(
        system.goalBatch.create({
          data: batch(goalId, `state-${state}`, { state, generation: 7n }),
        }),
      ).resolves.toMatchObject({ state, generation: 7n });
      await system.goalBatch.delete({ where: key(goalId, `state-${state}`) });
    }

    // Every NOT NULL column is required; runId may be left out.
    const insert = (row: Record<string, unknown>) => {
      const columns = Object.keys(row);
      return system.$executeRawUnsafe(
        `INSERT INTO "goal_batches" (${columns.map((column) => `"${column}"`).join(", ")})
         VALUES (${columns.map((_, index) => `$${index + 1}`).join(", ")})`,
        ...Object.values(row),
      );
    };
    const row = { goalId, batchId: "once", runId: null, generation: 1n, state: "closed" };
    for (const column of ["goalId", "batchId", "generation", "state"]) {
      const incomplete = Object.fromEntries(
        Object.entries(row).filter(([name]) => name !== column),
      );
      await expect(insert(incomplete), column).rejects.toSatisfy(
        rawRefused("23502", /null value in column/),
      );
    }
    await insert(Object.fromEntries(Object.entries(row).filter(([name]) => name !== "runId")));
    expect(await stored(goalId)).toEqual([
      { batchId: "once", runId: null, generation: 1n, state: "closed" },
    ]);

    // A 64-bit generation round-trips.
    const wide = 2n ** 63n - 1n;
    await system.goalBatch.update({ where: key(goalId, "once"), data: { generation: wide } });
    expect(await stored(goalId)).toEqual([
      { batchId: "once", runId: null, generation: wide, state: "closed" },
    ]);

    // The key is the goal and the batch together.
    await system.goalBatch.create({ data: batch(goalId, "key", { generation: 2n }) });
    await expect(
      system.goalBatch.create({ data: batch(goalId, "key", { generation: 2n, state: "closed" }) }),
    ).rejects.toSatisfy(isUniqueViolation);
    await expect(
      system.$executeRaw`
        INSERT INTO "goal_batches" ("goalId", "batchId", "runId", "generation", "state")
        VALUES (${goalId}, 'key', NULL, 2, 'closed')`,
    ).rejects.toSatisfy(rawRefused("23505", /goal_batches_pkey/));

    // Every column is needed and nothing has a default; only runId is nullable.
    const columns = await owner.prisma.$queryRaw<
      Array<{
        column_name: string;
        data_type: string;
        is_nullable: string;
        column_default: string | null;
      }>
    >`
      SELECT column_name, data_type, is_nullable, column_default
      FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'goal_batches'
      ORDER BY column_name`;
    expect(columns).toEqual([
      { column_name: "batchId", data_type: "text", is_nullable: "NO", column_default: null },
      { column_name: "generation", data_type: "bigint", is_nullable: "NO", column_default: null },
      { column_name: "goalId", data_type: "text", is_nullable: "NO", column_default: null },
      { column_name: "runId", data_type: "text", is_nullable: "YES", column_default: null },
      { column_name: "state", data_type: "text", is_nullable: "NO", column_default: null },
    ]);
    const [raw] = await owner.prisma.$queryRaw<Array<Record<string, unknown>>>`
      SELECT * FROM "goal_batches" WHERE "goalId" = ${goalId}`;
    expect(Object.keys(raw!).sort()).toEqual(COLUMNS);
  });

  it("recreates a run or a goal under its old id and checks the batch against the row that exists now", async () => {
    // A run deleted and recreated under its old id in another member's chat is refused; in the
    // goal's chat the same id binds.
    const goalId = await addGoal("recreate-run");
    const first = await addRun("recreate-first");
    await system.goalBatch.create({ data: batch(goalId, "bound", { runId: first }) });
    await system.run.delete({ where: { id: first } });
    expect(await stored(goalId)).toEqual([
      { batchId: "bound", runId: null, generation: 1n, state: "open" },
    ]);
    await addRun("recreate-first", beaChat, first);
    await expect(
      system.goalBatch.update({ where: key(goalId, "bound"), data: { runId: first } }),
    ).rejects.toSatisfy(isForeignKeyViolation);
    expect(await stored(goalId)).toEqual([
      { batchId: "bound", runId: null, generation: 1n, state: "open" },
    ]);
    await system.run.delete({ where: { id: first } });
    await addRun("recreate-first", home, first);
    await system.goalBatch.update({ where: key(goalId, "bound"), data: { runId: first } });
    expect(await stored(goalId)).toEqual([
      { batchId: "bound", runId: first, generation: 1n, state: "open" },
    ]);
    expect(
      await runAsSystem(reason, () =>
        owner.prisma.run.findUnique({ where: { id: first }, select: { threadId: true } }),
      ),
    ).toEqual({ threadId: home.threadId });

    // A goal deleted and recreated under its old id: the cascade took its batch, the same key
    // can be written again, and the trigger reads the new goal rather than the old one.
    const oldGoal = goal("recreate-goal");
    await system.goal.create({ data: goalFor(ada, oldGoal, home) });
    await system.goalBatch.create({ data: batch(oldGoal, "old", { state: "closed" }) });
    await system.goal.delete({ where: { id: oldGoal } });
    expect(await storedCount(oldGoal)).toBe(0);
    // The same id now names Bea's goal in Bea's chat; Ada's run is no longer of its chat.
    await system.goal.create({ data: goalFor(bea, oldGoal, beaChat) });
    await expect(
      system.goalBatch.create({ data: batch(oldGoal, "ada-run", { runId: first }) }),
    ).rejects.toSatisfy(isForeignKeyViolation);
    const beaRun = await addRun("recreate-bea", beaChat);
    await system.goalBatch.create({
      data: batch(oldGoal, "old", { runId: beaRun, state: "closed" }),
    });
    expect(await stored(oldGoal)).toEqual([
      { batchId: "old", runId: beaRun, generation: 1n, state: "closed" },
    ]);
  });

  it("keeps the old goal and its batch in a REPEATABLE READ snapshot after the goal is recreated under the same id", async () => {
    const goalId = await addGoal("repeatable");
    const oldRun = await addRun("repeatable-old");
    await system.goalBatch.create({ data: batch(goalId, "old", { runId: oldRun }) });

    const reader = await barrierClient();
    try {
      await reader.query("BEGIN ISOLATION LEVEL REPEATABLE READ");
      const oldGoal = await reader.query<{ threadId: string; ownerId: string }>(
        `SELECT "threadId", "ownerId" FROM "goals" WHERE "id" = $1`,
        [goalId],
      );
      expect(oldGoal.rows).toEqual([{ threadId: home.threadId, ownerId: ada.userId }]);

      // Another session deletes the goal and recreates the same id in Bea's chat with a new run.
      await system.goal.delete({ where: { id: goalId } });
      await system.goal.create({ data: goalFor(bea, goalId, beaChat) });
      const newRun = await addRun("repeatable-new", beaChat);
      await system.goalBatch.create({ data: batch(goalId, "new", { runId: newRun }) });

      // The snapshot still reads the old goal and its old batch; a fresh read sees the new ones.
      expect(
        await reader
          .query<{ threadId: string; ownerId: string }>(
            `SELECT "threadId", "ownerId" FROM "goals" WHERE "id" = $1`,
            [goalId],
          )
          .then((result) => result.rows),
      ).toEqual([{ threadId: home.threadId, ownerId: ada.userId }]);
      expect(
        await reader
          .query<{ batchId: string }>(
            `SELECT "batchId" FROM "goal_batches" WHERE "goalId" = $1 ORDER BY "batchId"`,
            [goalId],
          )
          .then((result) => result.rows),
      ).toEqual([{ batchId: "old" }]);
      expect(await stored(goalId)).toEqual([
        { batchId: "new", runId: newRun, generation: 1n, state: "open" },
      ]);

      // What a batch written straight from the snapshot ends as is PostgreSQL's isolated
      // behaviour, not a rule of this contract: the server refused it (SQLSTATE 40001, could not
      // serialize access due to concurrent update), so the stale goal carried no binding.
      await reader.query(insertOpen, [goalId, "stale", oldRun]).then(
        () => undefined,
        () => undefined,
      );
      expect(await stored(goalId)).toEqual([
        { batchId: "new", runId: newRun, generation: 1n, state: "open" },
      ]);
    } finally {
      await reader.query("ROLLBACK").catch(() => undefined);
      reader.release();
    }
  });

  it("lets a member read the batches of her own goals only, and writes none from the request role", async () => {
    const ownGoal = await addGoal("rls-own");
    const mateGoal = await addGoal("rls-mate", beaChat, bea);
    const awayGoal = await addGoal("rls-away", away, awayMember);
    const ownRun = await addRun("rls-own");
    const mateRun = await addRun("rls-mate", beaChat);
    await system.goalBatch.create({ data: batch(ownGoal, "first", { runId: ownRun }) });
    await system.goalBatch.create({ data: batch(mateGoal, "first", { runId: mateRun }) });
    await system.goalBatch.create({ data: batch(awayGoal, "first") });

    const visible = (tenant: { spaceId: string; userId: string }, goalId: string) =>
      runAsTenant(tenant, () =>
        prisma.goalBatch.findMany({
          where: { goalId },
          orderBy: { batchId: "asc" },
          select: { batchId: true, state: true, runId: true },
        }),
      );
    expect(await visible(as(ada), ownGoal)).toEqual([
      { batchId: "first", state: "open", runId: ownRun },
    ]);
    expect(await visible(as(bea), ownGoal)).toEqual([]);
    expect(await visible(as(bea), mateGoal)).toEqual([
      { batchId: "first", state: "open", runId: mateRun },
    ]);
    // The same member in another Space of hers is another tenant to these batches.
    const elsewhere = { spaceId: otherSpace, userId: ada.userId };
    expect(await visible(elsewhere, awayGoal)).toEqual([
      { batchId: "first", state: "open", runId: null },
    ]);
    expect(await visible(elsewhere, ownGoal)).toEqual([]);
    // A system context on the same login reads any goal's batches.
    expect(
      await runAsSystem(reason, () => prisma.goalBatch.count({ where: { goalId: ownGoal } })),
    ).toBe(1);

    const where = key(ownGoal, "first");
    await expect(
      runAsTenant(as(ada), () => prisma.goalBatch.update({ where, data: { state: "closed" } })),
    ).rejects.toSatisfy(isRecordNotFound);
    await expect(
      runAsTenant(as(ada), () => prisma.goalBatch.deleteMany({ where: { goalId: ownGoal } })),
    ).resolves.toEqual({ count: 0 });
    await expect(
      runAsTenant(as(ada), () =>
        prisma.goalBatch.create({ data: batch(ownGoal, "tenant", { state: "closed" }) }),
      ),
    ).rejects.toThrow(/violates row-level security/);
    // An upsert that finds the row still has no row it may update.
    await expect(
      runAsTenant(as(ada), () =>
        prisma.goalBatch.upsert({
          where,
          create: batch(ownGoal, "upsert", { state: "closed" }),
          update: { state: "closed" },
        }),
      ),
    ).rejects.toSatisfy(isRecordNotFound);
    // A plain INSERT has no RETURNING for the read policy to catch, so the policy must hold.
    await expect(
      runAsTenant(
        as(ada),
        () => prisma.$executeRaw`
        INSERT INTO "goal_batches" ("goalId", "batchId", "runId", "generation", "state")
        VALUES (${ownGoal}, 'raw-tenant', NULL, 1, 'closed')`,
      ),
    ).rejects.toThrow(/row-level security/);
    expect(
      await runAsTenant(
        as(ada),
        () => prisma.$executeRaw`UPDATE "goal_batches" SET "state" = 'closed'`,
      ),
    ).toBe(0);
    expect(await runAsTenant(as(ada), () => prisma.$executeRaw`DELETE FROM "goal_batches"`)).toBe(
      0,
    );
    expect(await stored(ownGoal)).toEqual([
      { batchId: "first", runId: ownRun, generation: 1n, state: "open" },
    ]);

    // The ordinary role holds the four row commands and nothing that skips row policies.
    const [privileges] = await prisma.$queryRaw<Record<string, boolean>[]>`
      SELECT has_table_privilege(current_user, 'goal_batches', 'SELECT') AS "select",
             has_table_privilege(current_user, 'goal_batches', 'INSERT') AS "insert",
             has_table_privilege(current_user, 'goal_batches', 'UPDATE') AS "update",
             has_table_privilege(current_user, 'goal_batches', 'DELETE') AS "delete",
             has_table_privilege(current_user, 'goal_batches', 'TRUNCATE') AS "truncate",
             has_table_privilege(current_user, 'goal_batches', 'REFERENCES') AS "references",
             has_table_privilege(current_user, 'goal_batches', 'TRIGGER') AS "trigger"`;
    expect(privileges).toEqual({
      select: true,
      insert: true,
      update: true,
      delete: true,
      truncate: false,
      references: false,
      trigger: false,
    });

    // Unscoped access reaches nothing and is logged.
    expect(await prisma.goalBatch.findMany({ where: { goalId: ownGoal } })).toEqual([]);
    expect(drainUnscopedDatabaseAccess()).toContainEqual(
      expect.stringMatching(/^GoalBatch\.findMany\n/),
    );
  });

  it("ignores a bypass that a tenant session turns on itself, without the key", async () => {
    // Another member's batch is in the table for the flag to uncover: Bea's goal has one.
    const beaGoal = await addGoal("bypass-bea", beaChat, bea);
    await system.goalBatch.create({ data: batch(beaGoal, "first") });
    const total = await runAsSystem(reason, () => owner.prisma.goalBatch.count());
    const tenantVisible = await runAsTenant(as(ada), () => prisma.goalBatch.count());
    expect(tenantVisible).toBeGreaterThan(0);
    expect(total).toBeGreaterThan(tenantVisible);

    const client = await runtime.pool.connect();
    try {
      // What SQL run for a member could do to its own session, with no key and with a guess.
      for (const keyGuess of ["", "guess"]) {
        await client.query(
          "SELECT set_config('app.space_id', $1, false), set_config('app.user_id', $2, false), set_config('app.rls_bypass', 'on', false), set_config('app.rls_bypass_key', $3, false)",
          [space, ada.userId, keyGuess],
        );
        // Straight from the table: a join to goals would hide behind that table's own policies.
        const visible = await client.query<{ count: number }>(
          `SELECT count(*)::int AS count FROM "goal_batches"`,
        );
        expect(visible.rows[0]!.count, keyGuess).toBe(tenantVisible);
        await expect(
          client.query(
            `INSERT INTO "goal_batches" ("goalId", "batchId", "runId", "generation", "state")
             VALUES ($1, 'bypass', NULL, 1, 'closed')`,
            [beaGoal],
          ),
          keyGuess,
        ).rejects.toThrow(/row-level security/);
      }
    } finally {
      client.release(true);
    }
  });

  it("indexes one open batch per goal and one batch per run, and holds two policies", async () => {
    const indexes = await owner.prisma.$queryRaw<Array<{ indexname: string; indexdef: string }>>`
      SELECT indexname, indexdef FROM pg_indexes
      WHERE schemaname = 'public' AND tablename = 'goal_batches' ORDER BY indexname`;
    expect(indexes.map((index) => index.indexname)).toEqual([
      "goal_batches_one_open_idx",
      "goal_batches_pkey",
      "goal_batches_runId_key",
    ]);
    const defs = Object.fromEntries(indexes.map((index) => [index.indexname, index.indexdef]));
    expect(defs.goal_batches_one_open_idx).toMatch(
      /^CREATE UNIQUE INDEX .* ON public\.goal_batches USING btree \("goalId"\) WHERE \(state = 'open'::text\)/,
    );
    expect(defs.goal_batches_runId_key).toMatch(
      /^CREATE UNIQUE INDEX .* ON public\.goal_batches USING btree \("runId"\)$/,
    );
    expect(defs.goal_batches_pkey).toMatch(
      /^CREATE UNIQUE INDEX .* ON public\.goal_batches USING btree \("goalId", "batchId"\)$/,
    );

    const policies = await owner.prisma.$queryRaw<
      Array<{ policyname: string; cmd: string; permissive: string }>
    >`
      SELECT policyname, cmd, permissive FROM pg_policies
      WHERE schemaname = 'public' AND tablename = 'goal_batches' ORDER BY policyname`;
    expect(policies).toEqual([
      { policyname: "goal_batches_read", cmd: "SELECT", permissive: "PERMISSIVE" },
      { policyname: "goal_batches_system", cmd: "ALL", permissive: "PERMISSIVE" },
    ]);
    const [rls] = await owner.prisma.$queryRaw<Array<{ relrowsecurity: boolean }>>`
      SELECT relrowsecurity FROM pg_class WHERE relname = 'goal_batches'`;
    expect(rls).toEqual({ relrowsecurity: true });
    expect(ROW_SECURITY_MODELS.has("GoalBatch")).toBe(true);
  });

  it("creates only goal_batches and its own objects in its migration", async () => {
    const sql = readFileSync(
      new URL("../../prisma/migrations/20270316000000_goal_batches/migration.sql", import.meta.url),
      "utf8",
    );
    // Comments may name other tables; only DDL counts.
    const code = sql.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/--[^\n]*/g, " ");
    const target = String.raw`(?:(?:"?public"?\.)?)"?([A-Za-z_][\w]*)"?`;
    const tablesAfter = (pattern: RegExp) =>
      [...code.matchAll(pattern)].map((match) => match[1] as string);

    // Every table the migration creates, alters, indexes, policies, triggers or grants is the
    // new one; no existing table (goals, runs, threads, tasks or another) gains anything.
    const created = tablesAfter(
      new RegExp(String.raw`\bCREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?${target}`, "gi"),
    );
    expect(created).toEqual(["goal_batches"]);
    const altered = tablesAfter(
      new RegExp(String.raw`\bALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:ONLY\s+)?${target}`, "gi"),
    );
    expect(altered.length).toBeGreaterThan(0);
    expect(new Set(altered)).toEqual(new Set(["goal_batches"]));
    const indexed = tablesAfter(
      new RegExp(
        String.raw`\bCREATE\s+(?:UNIQUE\s+)?INDEX\s+(?:CONCURRENTLY\s+)?(?:IF\s+NOT\s+EXISTS\s+)?\S+\s+ON\s+${target}`,
        "gi",
      ),
    );
    expect(indexed.length).toBeGreaterThan(0);
    expect(new Set(indexed)).toEqual(new Set(["goal_batches"]));
    const policied = tablesAfter(
      new RegExp(String.raw`\bCREATE\s+POLICY\s+\S+\s+ON\s+${target}`, "gi"),
    );
    expect(policied.length).toBeGreaterThan(0);
    expect(new Set(policied)).toEqual(new Set(["goal_batches"]));
    const triggered = tablesAfter(
      new RegExp(
        String.raw`\bCREATE\s+(?:OR\s+REPLACE\s+)?TRIGGER\s+\S+\s+[\s\S]*?\bON\s+${target}`,
        "gi",
      ),
    );
    expect(triggered).toEqual(["goal_batches"]);
    const granted = tablesAfter(
      new RegExp(String.raw`\bGRANT\s+[^;]*?\bON\s+(?:TABLE\s+)?${target}\s+TO\b`, "gi"),
    );
    expect(granted.length).toBeGreaterThan(0);
    expect(new Set(granted)).toEqual(new Set(["goal_batches"]));
    expect(
      tablesAfter(
        new RegExp(
          String.raw`\bALTER\s+(?:INDEX|FUNCTION|SEQUENCE|TYPE|VIEW|SCHEMA|ROLE)\s+${target}`,
          "gi",
        ),
      ),
    ).toEqual([]);

    // The only function created is the new trigger's own; no object is dropped or rewritten and
    // no existing row is touched.
    const functions = tablesAfter(
      new RegExp(String.raw`\bCREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+${target}`, "gi"),
    );
    expect(functions).toEqual(["goal_batch_run_in_goal_chat"]);
    expect(code).not.toMatch(
      /\bDROP\s+(?:TABLE|INDEX|COLUMN|CONSTRAINT|POLICY|TRIGGER|FUNCTION|VIEW|TYPE)\b/i,
    );
    expect(code).not.toMatch(
      /\bINSERT\s+INTO\b|\bDELETE\s+FROM\b|\bUPDATE\s+"?[A-Za-z_]\w*"?\s+SET\b/i,
    );
    expect(code).not.toMatch(/\b(?:ADD|ALTER|DROP)\s+COLUMN\b|\bRENAME\b/i);

    // The pinned objects of the new table are all there.
    for (const name of [
      "goal_batches",
      "goal_batches_runId_key",
      "goal_batches_one_open_idx",
      "goal_batches_goalId_fkey",
      "goal_batches_runId_fkey",
      "goal_batches_state_check",
      "goal_batches_system",
      "goal_batches_read",
      "goal_batch_run_in_goal_chat",
    ]) {
      expect(code, name).toMatch(new RegExp(String.raw`\b${name}\b`));
    }
  });
});
