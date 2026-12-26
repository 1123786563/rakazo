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
type Inbox = {
  goalId: string;
  seq: bigint;
  sourceId: string;
  epoch: bigint;
  generation: bigint;
  eventKey: string;
  kind: string;
  inputRef: string | null;
  payloadHash: string;
  sourceVersion: bigint | null;
  receivedAt?: Date;
  state: string;
  batchId: string | null;
};
/** Every column of the table, sorted. */
const COLUMNS = [
  "batchId",
  "epoch",
  "eventKey",
  "generation",
  "goalId",
  "inputRef",
  "kind",
  "payloadHash",
  "receivedAt",
  "seq",
  "sourceId",
  "sourceVersion",
  "state",
];
/** The seven states the table holds. */
const STATES = ["gap", "ready", "attached", "applied", "obsolete", "held", "quarantined"];

/** What a row reads back as on the owner's connection: every column but the arrival time. */
type Seen = Omit<Inbox, "receivedAt">;
const seen = (event: Inbox): Seen => ({
  goalId: event.goalId,
  seq: event.seq,
  sourceId: event.sourceId,
  epoch: event.epoch,
  generation: event.generation,
  eventKey: event.eventKey,
  kind: event.kind,
  inputRef: event.inputRef,
  payloadHash: event.payloadHash,
  sourceVersion: event.sourceVersion,
  state: event.state,
  batchId: event.batchId,
});

// The objects a refusal names: each is declared in the migration and written once here.
const PRIMARY_KEY = "goal_inbox_pkey";
const EVENT_KEY_UNIQUE = "goal_inbox_goalId_sourceId_epoch_eventKey_key";
const VERSION_INDEX = "goal_inbox_version_event_idx";
const BATCH_FOREIGN_KEY = "goal_inbox_goalId_batchId_fkey";
const ATTACHED_CHECK = "goal_inbox_attached_check";

describePostgres("goal inbox (PostgreSQL)", () => {
  const suffix = randomUUID();
  const organization = `goal-inbox-org-${suffix}`;
  const space = `goal-inbox-space-${suffix}`;
  const otherSpace = `goal-inbox-other-${suffix}`;
  const reason = "goal inbox test";
  let runtime: ReturnType<typeof createDb>;
  let owner: ReturnType<typeof createDb>;
  let prisma: PrismaClient;
  let system: PrismaClient;
  let ada: Member;
  let bea: Member;
  let awayMember: Member;
  let homeConnection = "";
  let awayConnection = "";
  let home: Chat;
  let beaChat: Chat;
  let away: Chat;
  const userIds: string[] = [];
  const goal = (name: string) => `goal-inbox-${name}-${suffix}`;

  const event = (goalId: string, seq: bigint, extra: Partial<Inbox> = {}): Inbox => ({
    goalId,
    seq,
    sourceId: "feed",
    epoch: 1n,
    generation: 1n,
    eventKey: `evt-${seq}`,
    kind: "message",
    inputRef: null,
    payloadHash: `hash-${seq}`,
    sourceVersion: null,
    state: "ready",
    batchId: null,
    ...extra,
  });
  const key = (goalId: string, seq: bigint) => ({ goalId_seq: { goalId, seq } });
  const batchKey = (goalId: string, batchId: string) => ({ goalId_batchId: { goalId, batchId } });
  const batch = (goalId: string, batchId: string) => ({
    goalId,
    batchId,
    runId: null,
    generation: 1n,
    state: "open",
  });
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
    const userId = `goal-inbox-${name}-${suffix}`;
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
  const addBot = async (spaceId: string, userId: string, name: string) =>
    (
      await system.bot.create({
        data: { spaceId, userId, name, color: "blue" },
        select: { id: true },
      })
    ).id;
  const addConnection = (inSpace: string, displayName: string) =>
    system.connection.create({
      data: {
        spaceId: inSpace,
        userId: ada.userId,
        connectorId: "mail",
        provider: "imap",
        displayName,
        status: "connected",
      },
      select: { id: true },
    });
  // A goal of the member in the chat given; Ada's in her home chat unless said otherwise.
  const addGoal = async (name: string, chat: Chat = home, member: Member = ada) => {
    const id = goal(name);
    await system.goal.create({ data: goalFor(member, id, chat) });
    return id;
  };
  // A source of the goal bound to a connection of the goal's Space, under the given binding epoch.
  const addSource = (goalId: string, sourceId: string, epoch = 1n, inSpace = space) =>
    system.goalSource.create({
      data: {
        goalId,
        sourceId,
        bindingRef: inSpace === space ? homeConnection : awayConnection,
        routineId: null,
        mode: "delta",
        epoch,
      },
    });
  const addBatch = (goalId: string, batchId: string) =>
    system.goalBatch.create({ data: batch(goalId, batchId) });

  // The stored rows, read from the table owner's connection on a second pool.
  const stored = (goalId: string) =>
    runAsSystem(reason, () =>
      owner.prisma.goalInbox.findMany({
        where: { goalId },
        orderBy: { seq: "asc" },
        select: {
          goalId: true,
          seq: true,
          sourceId: true,
          epoch: true,
          generation: true,
          eventKey: true,
          kind: true,
          inputRef: true,
          payloadHash: true,
          sourceVersion: true,
          state: true,
          batchId: true,
        },
      }),
    );
  // What a refusal must leave alone on a row: its sequence number, digest, state and batch.
  const kept = async (goalId: string) => {
    const rows = await stored(goalId);
    return rows.map(({ seq, payloadHash, state, batchId }) => ({
      seq,
      payloadHash,
      state,
      batchId,
    }));
  };
  const storedCount = (goalId: string) =>
    runAsSystem(reason, () => owner.prisma.goalInbox.count({ where: { goalId } }));
  // The rows that carry a source version, by version and then by arrival.
  const storedVersions = (goalId: string) =>
    runAsSystem(reason, () =>
      owner.prisma.goalInbox.findMany({
        where: { goalId, sourceVersion: { not: null } },
        orderBy: [{ sourceVersion: "asc" }, { seq: "asc" }],
        select: { seq: true, sourceId: true, epoch: true, sourceVersion: true, state: true },
      }),
    );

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
  // A raw insert of the given columns; column names are ours, values are bound.
  const insert = (row: Record<string, unknown>) => {
    const columns = Object.keys(row);
    return system.$executeRawUnsafe(
      `INSERT INTO "goal_inbox" (${columns.map((column) => `"${column}"`).join(", ")})
       VALUES (${columns.map((_, index) => `$${index + 1}`).join(", ")})`,
      ...Object.values(row),
    );
  };

  // Two connections of the table owner, one transaction each, for the concurrent deliveries.
  const barrierClient = () => runAsSystem(reason, () => owner.pool.connect());
  type Session = Awaited<ReturnType<typeof barrierClient>>;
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

  const insertKey = `INSERT INTO "goal_inbox"
    ("goalId", "seq", "sourceId", "epoch", "generation", "eventKey", "kind", "payloadHash", "sourceVersion", "state", "batchId")
    VALUES ($1, $2, 'feed', 1, 1, 'evt1', 'message', $3, NULL, 'gap', NULL)`;

  // Two transactions receive one key at once, the second while the first is still uncommitted.
  // The second waits on the first at the unique key; once the first ends, by commit or by
  // rollback, the second ends well or ill. Both connections belong to the owner, so row policies
  // do not hide the rows from the race itself.
  const raceSameKey = async (
    goalId: string,
    isolation: "READ COMMITTED" | "REPEATABLE READ" | "SERIALIZABLE",
    first: { seq: bigint; payloadHash: string },
    second: { seq: bigint; payloadHash: string },
    finish: "COMMIT" | "ROLLBACK",
  ) => {
    const a = await barrierClient();
    const b = await barrierClient();
    let aOpen = false;
    let bBusy = false;
    try {
      const aPid = (await a.query<{ pid: number }>("SELECT pg_backend_pid() AS pid")).rows[0]!.pid;
      await a.query(`BEGIN ISOLATION LEVEL ${isolation}`);
      aOpen = true;
      await a.query(insertKey, [goalId, first.seq.toString(), first.payloadHash]);
      const bPid = (await b.query<{ pid: number }>("SELECT pg_backend_pid() AS pid")).rows[0]!.pid;
      await b.query(`BEGIN ISOLATION LEVEL ${isolation}`);
      const started = b.query(insertKey, [goalId, second.seq.toString(), second.payloadHash]);
      bBusy = true;
      // Its refusal is expected; keep it handled while the first transaction is still open.
      const settled = started.then(
        () => ({ ok: true as const }),
        (error: unknown) => ({ ok: false as const, error }),
      );
      const blockedPid = await waitForBlockedOn(aPid, `the second delivery (${bPid})`);
      expect(blockedPid).toBe(bPid);
      await a.query(finish);
      aOpen = false;
      const result = await settled;
      bBusy = false;
      await b.query(result.ok ? "COMMIT" : "ROLLBACK").catch(() => undefined);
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
        firstCommitted: finish === "COMMIT",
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

  // The cascades that a delete of a goal starts from goal_sources and from goal_batches, in the
  // order PostgreSQL fires them: by trigger name, which carries the number each key was created
  // under. (Internal triggers are the ones a foreign key creates.)
  const cascadesFromGoals = async (session: Session) => {
    const { rows } = await session.query<{ referencing: string }>(
      `SELECT c.conrelid::regclass::text AS referencing
       FROM pg_trigger t JOIN pg_constraint c ON c.oid = t.tgconstraint
       WHERE t.tgrelid = 'public.goals'::regclass AND t.tgisinternal AND t.tgtype & 8 <> 0
         AND c.conrelid IN ('public.goal_sources'::regclass, 'public.goal_batches'::regclass)
       ORDER BY t.tgname`,
    );
    return rows.map((row) => row.referencing);
  };
  // The keys of goal_sources and of goal_batches that name a goal, with their definitions.
  const goalKeys = async (session: Session) => {
    const { rows } = await session.query<{ referencing: string; definition: string }>(
      `SELECT c.conrelid::regclass::text AS referencing, pg_get_constraintdef(c.oid) AS definition
       FROM pg_constraint c
       WHERE c.conrelid IN ('public.goal_sources'::regclass, 'public.goal_batches'::regclass)
         AND c.contype = 'f' AND c.confrelid = 'public.goals'::regclass
       ORDER BY 1`,
    );
    return rows;
  };
  // Runs `run` with the key of goal_sources recreated, as a later migration would, and then puts
  // both keys back as the migrations define them, created in their order, whatever happened inside.
  const withSourceKeyRecreated = async (session: Session, run: () => Promise<void>) => {
    const sourceKey = `CONSTRAINT "goal_sources_goalId_fkey" FOREIGN KEY ("goalId") REFERENCES "goals"("id") ON DELETE CASCADE ON UPDATE CASCADE`;
    const batchKeySql = `ALTER TABLE "goal_batches" ADD CONSTRAINT "goal_batches_goalId_fkey" FOREIGN KEY ("goalId") REFERENCES "goals"("id") ON DELETE CASCADE ON UPDATE CASCADE`;
    try {
      await session.query(`ALTER TABLE "goal_sources" DROP CONSTRAINT "goal_sources_goalId_fkey"`);
      await session.query(`ALTER TABLE "goal_sources" ADD ${sourceKey}`);
      await run();
    } finally {
      await session.query(
        `ALTER TABLE "goal_sources" DROP CONSTRAINT IF EXISTS "goal_sources_goalId_fkey"`,
      );
      await session.query(`ALTER TABLE "goal_sources" ADD ${sourceKey}`);
      await session.query(`ALTER TABLE "goal_batches" DROP CONSTRAINT "goal_batches_goalId_fkey"`);
      await session.query(batchKeySql);
    }
  };

  beforeAll(async () => {
    runtime = createDb(runtimeUrl!);
    owner = createDb(migrationUrl!);
    prisma = runtime.prisma;
    system = asSystem(prisma);
    await system.organization.create({
      data: { id: organization, name: "Goal inbox", slug: organization, createdAt: new Date() },
    });
    await system.space.create({
      data: { id: space, organizationId: organization, name: "Goals" },
    });
    await system.space.create({
      data: { id: otherSpace, organizationId: organization, name: "Other" },
    });
    const adaUser = await addMember("ada");
    const beaUser = await addMember("bea");
    const homeBotId = await addBot(space, adaUser.userId, "Planner");
    const awayBotId = await addBot(otherSpace, adaUser.userId, "Planner away");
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
    homeConnection = (await addConnection(space, "Inbox")).id;
    awayConnection = (await addConnection(otherSpace, "Elsewhere")).id;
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

  it("receives the same key as a new row once the source is bound again", async () => {
    const goalId = await addGoal("rebound");
    await addSource(goalId, "feed", 1n);
    const first = event(goalId, 1n, { epoch: 1n, eventKey: "evt-1", payloadHash: "h1" });
    await system.goalInbox.create({ data: first });

    // Binding the source again takes the next epoch.
    await system.goalSource.update({
      where: { goalId_sourceId: { goalId, sourceId: "feed" } },
      data: { epoch: 2n },
    });
    const second = event(goalId, 2n, { epoch: 2n, eventKey: "evt-1", payloadHash: "h2" });
    await system.goalInbox.create({ data: second });

    expect(await stored(goalId)).toEqual([seen(first), seen(second)]);
  });

  it("deletes a goal's inbox rows with the goal, also when some name a batch", async () => {
    const doomed = await addGoal("doomed");
    await addSource(doomed, "feed");
    await addBatch(doomed, "first");
    await system.goalInbox.create({
      data: event(doomed, 1n, { state: "gap", eventKey: "gap" }),
    });
    await system.goalInbox.create({
      data: event(doomed, 2n, { state: "attached", batchId: "first", eventKey: "attached" }),
    });
    const kept = await addGoal("kept");
    await addSource(kept, "feed");
    await addBatch(kept, "first");
    await system.goalInbox.create({
      data: event(kept, 1n, { state: "attached", batchId: "first", eventKey: "attached" }),
    });
    expect(await storedCount(doomed)).toBe(2);

    // The goal goes with its batches and sources; its inbox rows go with it, the batch's own
    // rows included, and another goal's rows are left alone.
    await system.goal.delete({ where: { id: doomed } });
    expect(await storedCount(doomed)).toBe(0);
    expect(await storedCount(kept)).toBe(1);
  });

  it("holds its columns, the seven states, a 64-bit generation and the event key's byte length", async () => {
    const goalId = await addGoal("bounded");
    await addSource(goalId, "feed");
    await addBatch(goalId, "first");

    // Every state of the seven is kept; an eighth is refused by the state check.
    const byState = STATES.map((state, index) =>
      event(goalId, BigInt(index + 1), {
        state,
        batchId: state === "attached" ? "first" : null,
        eventKey: `state-${state}`,
      }),
    );
    for (const row of byState) await system.goalInbox.create({ data: row });
    expect(
      (await stored(goalId)).map(({ seq, state, batchId }) => ({ seq, state, batchId })),
    ).toEqual(byState.map(({ seq, state, batchId }) => ({ seq, state, batchId })));
    await expect(
      system.goalInbox.create({ data: event(goalId, 8n, { state: "paused" }) }),
    ).rejects.toThrow(/check constraint/);
    await expect(insert(event(goalId, 8n, { state: "paused" }))).rejects.toSatisfy(
      rawRefused("23514", /goal_inbox_state_check/),
    );

    // Every NOT NULL column without a default is required; the nullable ones may be left out.
    const required = [
      "goalId",
      "seq",
      "sourceId",
      "epoch",
      "generation",
      "eventKey",
      "kind",
      "payloadHash",
      "state",
    ];
    const whole = {
      goalId,
      seq: 40n,
      sourceId: "feed",
      epoch: 1n,
      generation: 1n,
      eventKey: "evt-whole",
      kind: "message",
      payloadHash: "h-whole",
      state: "ready",
    };
    for (const column of required) {
      const incomplete = Object.fromEntries(
        Object.entries(whole).filter(([name]) => name !== column),
      );
      await expect(insert(incomplete), column).rejects.toSatisfy(
        rawRefused("23502", /null value in column/),
      );
    }
    // The arrival time may be left out and takes the database clock; the three nullable
    // columns may be left out or written as null. The sequence is the goal's own: the same
    // one twice on a goal is refused on the primary key, whatever the key of the second row.
    await insert(whole);
    await expect(
      insert({ ...whole, eventKey: "evt-again", payloadHash: "h-again" }),
    ).rejects.toSatisfy(uniqueRefused("goal_inbox_pkey"));

    // A 64-bit generation round-trips; a generation that is not positive is refused.
    const wide = 2n ** 63n - 1n;
    await system.goalInbox.update({
      where: { goalId_seq: { goalId, seq: 40n } },
      data: { generation: wide },
    });
    expect(await stored(goalId)).toContainEqual(
      expect.objectContaining({ seq: 40n, generation: wide, eventKey: "evt-whole" }),
    );
    await expect(
      insert({ ...whole, seq: 41n, eventKey: "evt-generation", generation: 0n }),
    ).rejects.toSatisfy(rawRefused("23514", /goal_inbox_generation_check/));

    // The event key runs from 1 to 192 octets: one byte, 192 bytes of ASCII and 192 bytes of
    // two-byte characters pass; nothing, 193 bytes and 194 bytes over 97 characters fail.
    const keyed = (seq: bigint, eventKey: string) => insert({ ...whole, seq, eventKey });
    await keyed(50n, "a");
    await keyed(51n, "a".repeat(192));
    await keyed(52n, "é".repeat(96));
    for (const [seq, eventKey] of [
      [53n, ""],
      [54n, "a".repeat(193)],
      [55n, "é".repeat(97)],
    ] as const) {
      await expect(keyed(seq, eventKey), `key of ${eventKey.length} chars`).rejects.toSatisfy(
        rawRefused("23514", /goal_inbox_eventKey_check/),
      );
    }

    // The arrival time keeps an instant it is given, to the millisecond; left out, it is the
    // transaction's own start time, the same instant on every row the transaction writes.
    const instant = new Date("2027-03-17T08:09:10.123Z");
    await insert({ ...whole, seq: 42n, eventKey: "evt-instant", receivedAt: instant });
    expect(
      await runAsSystem(reason, () =>
        owner.prisma.goalInbox.findUnique({
          where: { goalId_seq: { goalId, seq: 42n } },
          select: { receivedAt: true },
        }),
      ),
    ).toEqual({ receivedAt: instant });
    const clocked = await runAsSystem(reason, () =>
      owner.prisma.$transaction(async (tx) => {
        const [clock] = await tx.$queryRaw<Array<{ started: Date }>>`
          SELECT transaction_timestamp()::timestamptz(3) AS started`;
        await tx.$executeRawUnsafe(
          `INSERT INTO "goal_inbox" ("goalId", "seq", "sourceId", "epoch", "generation", "eventKey", "kind", "payloadHash", "state")
           VALUES ($1, $2, 'feed', 1, 1, 'evt-default', 'message', 'h', 'ready')`,
          goalId,
          43n,
        );
        const [row] = await tx.$queryRaw<Array<{ receivedAt: Date }>>`
          SELECT "receivedAt" FROM "goal_inbox" WHERE "goalId" = ${goalId} AND "seq" = 43`;
        return { started: clock!.started, receivedAt: row!.receivedAt };
      }),
    );
    expect(clocked.receivedAt).toEqual(clocked.started);

    // Every column is needed and nothing but the arrival time has a default; inputRef,
    // sourceVersion and batchId are nullable.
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
      WHERE table_schema = 'public' AND table_name = 'goal_inbox'
      ORDER BY column_name`;
    expect(columns).toEqual([
      { column_name: "batchId", data_type: "text", is_nullable: "YES", column_default: null },
      { column_name: "epoch", data_type: "bigint", is_nullable: "NO", column_default: null },
      { column_name: "eventKey", data_type: "text", is_nullable: "NO", column_default: null },
      { column_name: "generation", data_type: "bigint", is_nullable: "NO", column_default: null },
      { column_name: "goalId", data_type: "text", is_nullable: "NO", column_default: null },
      { column_name: "inputRef", data_type: "text", is_nullable: "YES", column_default: null },
      { column_name: "kind", data_type: "text", is_nullable: "NO", column_default: null },
      { column_name: "payloadHash", data_type: "text", is_nullable: "NO", column_default: null },
      {
        column_name: "receivedAt",
        data_type: "timestamp with time zone",
        is_nullable: "NO",
        column_default: "CURRENT_TIMESTAMP",
      },
      { column_name: "seq", data_type: "bigint", is_nullable: "NO", column_default: null },
      { column_name: "sourceId", data_type: "text", is_nullable: "NO", column_default: null },
      {
        column_name: "sourceVersion",
        data_type: "bigint",
        is_nullable: "YES",
        column_default: null,
      },
      { column_name: "state", data_type: "text", is_nullable: "NO", column_default: null },
    ]);
    const [precision] = await owner.prisma.$queryRaw<
      Array<{ data_type: string; datetime_precision: number }>
    >`
      SELECT data_type, datetime_precision FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'goal_inbox' AND column_name = 'receivedAt'`;
    expect(precision).toEqual({ data_type: "timestamp with time zone", datetime_precision: 3 });
    const [raw] = await owner.prisma.$queryRaw<Array<Record<string, unknown>>>`
      SELECT * FROM "goal_inbox" WHERE "goalId" = ${goalId} AND "seq" = 40`;
    expect(Object.keys(raw!).sort()).toEqual(COLUMNS);
  });

  it("indexes the ready events, the events of a batch and the live versions of a source", async () => {
    const indexes = await owner.prisma.$queryRaw<Array<{ indexname: string; indexdef: string }>>`
      SELECT indexname, indexdef FROM pg_indexes
      WHERE schemaname = 'public' AND tablename = 'goal_inbox' ORDER BY indexname`;
    expect(indexes.map((index) => index.indexname)).toEqual([
      "goal_inbox_batch_events_idx",
      "goal_inbox_goalId_sourceId_epoch_eventKey_key",
      "goal_inbox_pkey",
      "goal_inbox_unbound_idx",
      "goal_inbox_version_event_idx",
    ]);
    const defs = Object.fromEntries(indexes.map((index) => [index.indexname, index.indexdef]));
    expect(defs.goal_inbox_pkey).toMatch(
      /^CREATE UNIQUE INDEX .* ON public\.goal_inbox USING btree \("goalId", seq\)$/,
    );
    expect(defs.goal_inbox_goalId_sourceId_epoch_eventKey_key).toMatch(
      /^CREATE UNIQUE INDEX .* ON public\.goal_inbox USING btree \("goalId", "sourceId", epoch, "eventKey"\)$/,
    );
    expect(defs.goal_inbox_unbound_idx).toMatch(
      /^CREATE INDEX .* ON public\.goal_inbox USING btree \("goalId", seq\) WHERE \(state = 'ready'::text\)$/,
    );
    expect(defs.goal_inbox_batch_events_idx).toMatch(
      /^CREATE INDEX .* ON public\.goal_inbox USING btree \("goalId", "batchId"\) WHERE \("batchId" IS NOT NULL\)$/,
    );
    expect(defs.goal_inbox_version_event_idx).toMatch(
      /^CREATE UNIQUE INDEX .* ON public\.goal_inbox USING btree \("goalId", "sourceId", epoch, "sourceVersion"\) WHERE \(\("sourceVersion" IS NOT NULL\) AND \(state <> ALL \(ARRAY\['quarantined'::text, 'obsolete'::text\]\)\)\)$/,
    );
  });

  it("holds exactly two policies, row security on, and GoalInbox in the protected models", async () => {
    const policies = await owner.prisma.$queryRaw<
      Array<{ policyname: string; cmd: string; permissive: string }>
    >`
      SELECT policyname, cmd, permissive FROM pg_policies
      WHERE schemaname = 'public' AND tablename = 'goal_inbox' ORDER BY policyname`;
    expect(policies).toEqual([
      { policyname: "goal_inbox_read", cmd: "SELECT", permissive: "PERMISSIVE" },
      { policyname: "goal_inbox_system", cmd: "ALL", permissive: "PERMISSIVE" },
    ]);
    const [rls] = await owner.prisma.$queryRaw<Array<{ relrowsecurity: boolean }>>`
      SELECT relrowsecurity FROM pg_class WHERE relname = 'goal_inbox'`;
    expect(rls).toEqual({ relrowsecurity: true });
    expect(ROW_SECURITY_MODELS.has("GoalInbox")).toBe(true);
  });

  it("matches the Prisma model GoalInbox to the table column by column", async () => {
    const goalId = await addGoal("model");
    await addSource(goalId, "feed");
    const model = (
      prisma as unknown as {
        _runtimeDataModel?: {
          models: Record<
            string,
            {
              fields: Array<{
                name: string;
                kind: string;
                type: string;
                relationName?: string;
              }>;
              dbName?: string | null;
            }
          >;
        };
      }
    )._runtimeDataModel?.models.GoalInbox;
    expect(model, "GoalInbox in the generated client").toBeDefined();
    expect(model!.dbName).toBe("goal_inbox");
    const scalars = model!.fields.filter((field) => field.kind === "scalar");
    const relations = model!.fields.filter((field) => field.kind === "object");

    const columns = await owner.prisma.$queryRaw<
      Array<{ column_name: string; data_type: string; is_nullable: string }>
    >`
      SELECT column_name, data_type, is_nullable
      FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'goal_inbox'
      ORDER BY column_name`;
    const prismaType: Record<string, string> = {
      String: "text",
      BigInt: "bigint",
      DateTime: "timestamp with time zone",
    };
    // The model names every column of the table, and nothing else, under the type it stores.
    expect(
      scalars
        .map((field) => ({ name: field.name, type: prismaType[field.type] ?? field.type }))
        .sort((a, b) => a.name.localeCompare(b.name)),
    ).toEqual(columns.map((column) => ({ name: column.column_name, type: column.data_type })));
    expect(scalars.map((field) => field.name).sort()).toEqual(
      [...COLUMNS].sort((a, b) => a.localeCompare(b)),
    );
    expect(relations.map(({ name, type }) => ({ name, type }))).toEqual([
      { name: "goal", type: "Goal" },
      { name: "source", type: "GoalSource" },
      { name: "batch", type: "GoalBatch" },
    ]);

    // The generated client needs a NOT NULL column it is given as undefined and refuses a null
    // there; the nullable ones and the arrival time with its default may be left out.
    await expect(
      system.goalInbox.create({
        data: { ...event(goalId, 99n), state: undefined } as never,
      }),
    ).rejects.toThrow(/state/);
    await expect(
      system.goalInbox.create({
        data: { ...event(goalId, 99n), inputRef: undefined } as never,
      }),
    ).resolves.toMatchObject({ seq: 99n, inputRef: null });
  });

  it("creates only goal_inbox and its own objects in its migration", async () => {
    const sql = readFileSync(
      new URL("../../prisma/migrations/20270317000000_goal_inbox/migration.sql", import.meta.url),
      "utf8",
    );
    expect(sql.split("\n")[0]).toBe("-- Additive: older releases never read goal_inbox.");
    // Comments may name other tables; only DDL counts.
    const code = sql.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/--[^\n]*/g, " ");
    const target = String.raw`(?:(?:"?public"?\.)?)"?([A-Za-z_][\w]*)"?`;
    const tablesAfter = (pattern: RegExp) =>
      [...code.matchAll(pattern)].map((match) => match[1] as string);

    // Every table the migration creates, alters, indexes, policies or grants is the new one;
    // no existing table (goals, goal_sources, goal_batches or another) gains anything.
    const created = tablesAfter(
      new RegExp(String.raw`\bCREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?${target}`, "gi"),
    );
    expect(created).toEqual(["goal_inbox"]);
    const altered = tablesAfter(
      new RegExp(String.raw`\bALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:ONLY\s+)?${target}`, "gi"),
    );
    expect(altered.length).toBeGreaterThan(0);
    expect(new Set(altered)).toEqual(new Set(["goal_inbox"]));
    const indexed = tablesAfter(
      new RegExp(
        String.raw`\bCREATE\s+(?:UNIQUE\s+)?INDEX\s+(?:CONCURRENTLY\s+)?(?:IF\s+NOT\s+EXISTS\s+)?\S+\s+ON\s+${target}`,
        "gi",
      ),
    );
    expect(indexed.length).toBeGreaterThan(0);
    expect(new Set(indexed)).toEqual(new Set(["goal_inbox"]));
    const policied = tablesAfter(
      new RegExp(String.raw`\bCREATE\s+POLICY\s+\S+\s+ON\s+${target}`, "gi"),
    );
    expect(policied.length).toBeGreaterThan(0);
    expect(new Set(policied)).toEqual(new Set(["goal_inbox"]));
    const triggered = tablesAfter(
      new RegExp(
        String.raw`\bCREATE\s+(?:OR\s+REPLACE\s+)?TRIGGER\s+\S+\s+[\s\S]*?\bON\s+${target}`,
        "gi",
      ),
    );
    expect(triggered).toEqual([]);
    const granted = tablesAfter(
      new RegExp(String.raw`\bGRANT\s+[^;]*?\bON\s+(?:TABLE\s+)?${target}\s+TO\b`, "gi"),
    );
    expect(granted.length).toBeGreaterThan(0);
    expect(new Set(granted)).toEqual(new Set(["goal_inbox"]));

    // No function, trigger or other object is created, and no object is dropped or rewritten.
    const functions = tablesAfter(
      new RegExp(String.raw`\bCREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+${target}`, "gi"),
    );
    expect(functions).toEqual([]);
    expect(
      tablesAfter(
        new RegExp(
          String.raw`\bALTER\s+(?:INDEX|FUNCTION|SEQUENCE|TYPE|VIEW|SCHEMA|ROLE)\s+${target}`,
          "gi",
        ),
      ),
    ).toEqual([]);
    expect(code).not.toMatch(
      /\bDROP\s+(?:TABLE|INDEX|COLUMN|CONSTRAINT|POLICY|TRIGGER|FUNCTION|VIEW|TYPE)\b/i,
    );
    expect(code).not.toMatch(
      /\bINSERT\s+INTO\b|\bDELETE\s+FROM\b|\bUPDATE\s+"?[A-Za-z_]\w*"?\s+SET\b/i,
    );
    expect(code).not.toMatch(/\b(?:ADD|ALTER|DROP)\s+COLUMN\b|\bRENAME\b/i);

    // The pinned objects of the new table are all there.
    for (const name of [
      "goal_inbox",
      "goal_inbox_pkey",
      "goal_inbox_generation_check",
      "goal_inbox_eventKey_check",
      "goal_inbox_state_check",
      "goal_inbox_attached_check",
      "goal_inbox_goalId_sourceId_epoch_eventKey_key",
      "goal_inbox_unbound_idx",
      "goal_inbox_batch_events_idx",
      "goal_inbox_version_event_idx",
      "goal_inbox_goalId_fkey",
      "goal_inbox_goalId_sourceId_fkey",
      "goal_inbox_goalId_batchId_fkey",
      "goal_inbox_system",
      "goal_inbox_read",
    ]) {
      expect(code, name).toMatch(new RegExp(String.raw`\b${name}\b`));
    }
  });

  it("adds nothing when a key comes again under one binding, keeping the first row as it was", async () => {
    const goalId = await addGoal("again");
    await addSource(goalId, "feed");
    await system.goalInbox.create({
      data: event(goalId, 1n, { eventKey: "evt1", payloadHash: "h1", state: "gap" }),
    });

    // The key is what the event is, not its digest, state or sequence number: a second delivery
    // under another sequence number is refused, from the client and straight from SQL.
    const again = event(goalId, 2n, { eventKey: "evt1", payloadHash: "h2", state: "ready" });
    await expect(system.goalInbox.create({ data: again })).rejects.toSatisfy(isUniqueViolation);
    await expect(insert(again)).rejects.toSatisfy(uniqueRefused(EVENT_KEY_UNIQUE));

    // The key is scoped by the source, and by the goal further down: another source of the same
    // goal takes the same key as another row.
    await addSource(goalId, "archive");
    await system.goalInbox.create({
      data: event(goalId, 2n, { sourceId: "archive", eventKey: "evt1", state: "gap" }),
    });

    // The sequence number is the goal's own key: another event at a number already taken is
    // refused on the primary key, and another goal takes the same number, under the same key.
    await expect(
      insert(event(goalId, 1n, { eventKey: "evt2", payloadHash: "h2" })),
    ).rejects.toSatisfy(uniqueRefused(PRIMARY_KEY));
    const otherGoal = await addGoal("again-other");
    await addSource(otherGoal, "feed");
    await system.goalInbox.create({
      data: event(otherGoal, 1n, { eventKey: "evt1", payloadHash: "h2", state: "gap" }),
    });

    // Nothing was rewritten: the first row keeps its sequence number, digest and state.
    expect(await kept(goalId)).toEqual([
      { seq: 1n, payloadHash: "h1", state: "gap", batchId: null },
      { seq: 2n, payloadHash: "hash-2", state: "gap", batchId: null },
    ]);
    expect(await kept(otherGoal)).toEqual([
      { seq: 1n, payloadHash: "h2", state: "gap", batchId: null },
    ]);
  });

  it("refuses a batch of another goal for a row in any state, and leaves the row as it was", async () => {
    const here = await addGoal("attach-here");
    const there = await addGoal("attach-there");
    await addSource(here, "feed");
    await system.goalBatch.create({ data: batch(there, "legal") });
    await system.goalInbox.create({
      data: event(here, 1n, { state: "ready", payloadHash: "h1" }),
    });

    // A writer attaches a row by naming a batch and the attached state together.
    await expect(
      system.goalInbox.update({
        where: key(here, 1n),
        data: { state: "attached", batchId: "legal" },
      }),
    ).rejects.toSatisfy(isForeignKeyViolation);
    // From SQL the refusal names the composite foreign key.
    await expect(system.$executeRaw`
      UPDATE "goal_inbox" SET "state" = 'attached', "batchId" = 'legal'
      WHERE "goalId" = ${here} AND "seq" = 1`).rejects.toSatisfy(
      rawRefused("23503", new RegExp(BATCH_FOREIGN_KEY)),
    );
    // The batch is the goal's own in every state, not only when attached, and a new row cannot
    // name it either.
    await expect(
      system.goalInbox.update({ where: key(here, 1n), data: { batchId: "legal" } }),
    ).rejects.toSatisfy(isForeignKeyViolation);
    await expect(
      system.goalInbox.create({
        data: event(here, 2n, { state: "attached", batchId: "legal" }),
      }),
    ).rejects.toSatisfy(isForeignKeyViolation);
    expect(await kept(here)).toEqual([
      { seq: 1n, payloadHash: "h1", state: "ready", batchId: null },
    ]);
    expect(await kept(there)).toEqual([]);

    // A batch of that number in the goal's own table is the goal's batch: the same update lands.
    await system.goalBatch.create({ data: batch(here, "legal") });
    await expect(
      system.goalInbox.update({
        where: key(here, 1n),
        data: { state: "attached", batchId: "legal" },
      }),
    ).resolves.toMatchObject({ state: "attached", batchId: "legal" });
    expect(await kept(here)).toEqual([
      { seq: 1n, payloadHash: "h1", state: "attached", batchId: "legal" },
    ]);
  });

  it("rolls back a transaction that moves a gap row onto a batch of another goal, leaving state, digest and batch", async () => {
    // The card's case: g1 holds a gap row under key evt1 with digest h1; another goal holds a
    // legal batch.
    const g1 = await addGoal("contrast");
    const g2 = await addGoal("contrast-other");
    await addSource(g1, "s1");
    await system.goalBatch.create({ data: batch(g2, "b2") });
    await system.goalInbox.create({
      data: event(g1, 1n, { sourceId: "s1", eventKey: "evt1", payloadHash: "h1", state: "gap" }),
    });

    // In one transaction the application attaches the row to the batch of the other goal and
    // would write a new digest next: the update is refused and Prisma rolls the transaction back.
    await expect(
      system.$transaction(async (tx) => {
        await tx.goalInbox.update({
          where: key(g1, 1n),
          data: { state: "attached", batchId: "b2" },
        });
        await tx.goalInbox.update({ where: key(g1, 1n), data: { payloadHash: "h2" } });
      }),
    ).rejects.toSatisfy(isForeignKeyViolation);

    // The same transaction written out: the failed statement takes it down, so the next write
    // never runs; after the rollback nothing of either is left.
    const session = await barrierClient();
    try {
      await session.query("BEGIN");
      await expect(
        session.query(
          `UPDATE "goal_inbox" SET "state" = 'attached', "batchId" = 'b2'
           WHERE "goalId" = $1 AND "seq" = 1`,
          [g1],
        ),
      ).rejects.toMatchObject({ code: "23503", constraint: BATCH_FOREIGN_KEY });
      await expect(
        session.query(`UPDATE "goal_inbox" SET "payloadHash" = 'h2' WHERE "goalId" = $1`, [g1]),
      ).rejects.toMatchObject({ code: "25P02" });
      await session.query("ROLLBACK");
    } finally {
      session.release();
    }

    // Read back on the owner's pool: state, digest and batch number are all unchanged, and the
    // other goal's batch never gained a row.
    expect(await kept(g1)).toEqual([{ seq: 1n, payloadHash: "h1", state: "gap", batchId: null }]);
    expect(await kept(g2)).toEqual([]);
  });

  it("refuses an attached row that names no batch, and lets every other state hold none", async () => {
    const goalId = await addGoal("needs-batch");
    await addSource(goalId, "feed");

    await expect(
      system.goalInbox.create({ data: event(goalId, 1n, { state: "attached" }) }),
    ).rejects.toThrow(/check constraint/);
    await expect(insert(event(goalId, 1n, { state: "attached", batchId: null }))).rejects.toSatisfy(
      rawRefused("23514", new RegExp(ATTACHED_CHECK)),
    );
    expect(await kept(goalId)).toEqual([]);

    // On update too, whether the state changes alone or with the batch cleared.
    await system.goalInbox.create({ data: event(goalId, 1n, { state: "ready" }) });
    await expect(
      system.goalInbox.update({ where: key(goalId, 1n), data: { state: "attached" } }),
    ).rejects.toThrow(/check constraint/);
    await expect(
      system.$executeRaw`
        UPDATE "goal_inbox" SET "state" = 'attached', "batchId" = NULL
        WHERE "goalId" = ${goalId} AND "seq" = 1`,
    ).rejects.toSatisfy(rawRefused("23514", new RegExp(ATTACHED_CHECK)));
    expect(await kept(goalId)).toEqual([
      { seq: 1n, payloadHash: "hash-1", state: "ready", batchId: null },
    ]);

    // Every other state takes a row without a batch and a row naming one, and a row leaves
    // attached for a state that names none.
    await addBatch(goalId, "first");
    await system.goalInbox.create({
      data: event(goalId, 2n, { state: "attached", batchId: "first" }),
    });
    let seq = 2n;
    for (const state of ["gap", "ready", "applied", "obsolete", "held", "quarantined"]) {
      seq += 2n;
      await expect(
        system.goalInbox.create({ data: event(goalId, seq, { state }) }),
        state,
      ).resolves.toMatchObject({ state, batchId: null });
      await expect(
        system.goalInbox.create({ data: event(goalId, seq + 1n, { state, batchId: "first" }) }),
        state,
      ).resolves.toMatchObject({ state, batchId: "first" });
    }
    await expect(
      system.goalInbox.update({
        where: key(goalId, 2n),
        data: { state: "applied", batchId: null },
      }),
    ).resolves.toMatchObject({ state: "applied", batchId: null });
  });

  it("lets only one of two sessions that receive a key at once commit, refusing the other on the unique key", async () => {
    const goalId = await addGoal("race");
    await addSource(goalId, "feed");
    const race = await raceSameKey(
      goalId,
      "READ COMMITTED",
      { seq: 1n, payloadHash: "h1" },
      { seq: 2n, payloadHash: "h2" },
      "COMMIT",
    );
    // PostgreSQL showed the second insert waiting on the first backend; once the first committed
    // the second was refused on the unique key.
    expect(race.firstCommitted).toBe(true);
    expect(race.secondCommitted).toBe(false);
    expect(race.code).toBe("23505");
    expect(race.constraint).toBe(EVENT_KEY_UNIQUE);
    expect(await kept(goalId)).toEqual([
      { seq: 1n, payloadHash: "h1", state: "gap", batchId: null },
    ]);
  });

  it("keeps one row when the same race runs at REPEATABLE READ and at SERIALIZABLE", async () => {
    for (const isolation of ["REPEATABLE READ", "SERIALIZABLE"] as const) {
      const slug = isolation.toLowerCase().replace(" ", "-");
      const goalId = await addGoal(`race-${slug}`);
      await addSource(goalId, "feed");
      const race = await raceSameKey(
        goalId,
        isolation,
        { seq: 1n, payloadHash: "h1" },
        { seq: 2n, payloadHash: "h2" },
        "COMMIT",
      );
      expect(race.firstCommitted, isolation).toBe(true);
      expect(race.secondCommitted, isolation).toBe(false);
      expect(race.code, isolation).toBe("23505");
      expect(race.constraint, isolation).toBe(EVENT_KEY_UNIQUE);
      expect(await kept(goalId), isolation).toEqual([
        { seq: 1n, payloadHash: "h1", state: "gap", batchId: null },
      ]);
    }
  });

  it("writes the waiting delivery when the first transaction rolls back instead", async () => {
    for (const isolation of ["READ COMMITTED", "REPEATABLE READ", "SERIALIZABLE"] as const) {
      const slug = isolation.toLowerCase().replace(" ", "-");
      const goalId = await addGoal(`race-rollback-${slug}`);
      await addSource(goalId, "feed");
      const race = await raceSameKey(
        goalId,
        isolation,
        { seq: 1n, payloadHash: "h1" },
        { seq: 2n, payloadHash: "h2" },
        "ROLLBACK",
      );
      expect(race.firstCommitted, isolation).toBe(false);
      expect(race.secondCommitted, isolation).toBe(true);
      expect(await kept(goalId), isolation).toEqual([
        { seq: 2n, payloadHash: "h2", state: "gap", batchId: null },
      ]);
    }
  });

  it("lets a member read the inbox of her own goals only, and writes none from the request role", async () => {
    const ownGoal = await addGoal("rls-own");
    const mateGoal = await addGoal("rls-mate", beaChat, bea);
    const awayGoal = await addGoal("rls-away", away, awayMember);
    for (const [goalId, inSpace] of [
      [ownGoal, space],
      [mateGoal, space],
      [awayGoal, otherSpace],
    ] as const) {
      await addSource(goalId, "feed", 1n, inSpace);
      await system.goalBatch.create({ data: batch(goalId, "first") });
      await system.goalInbox.createMany({
        data: [
          event(goalId, 1n, { state: "gap", payloadHash: "h1" }),
          event(goalId, 2n, { state: "attached", batchId: "first", payloadHash: "h2" }),
        ],
      });
    }

    const visible = (tenant: { spaceId: string; userId: string }, goalId: string) =>
      runAsTenant(tenant, () =>
        prisma.goalInbox.findMany({
          where: { goalId },
          orderBy: { seq: "asc" },
          select: { seq: true, payloadHash: true, state: true, batchId: true },
        }),
      );
    const both = [
      { seq: 1n, payloadHash: "h1", state: "gap", batchId: null },
      { seq: 2n, payloadHash: "h2", state: "attached", batchId: "first" },
    ];
    expect(await visible(as(ada), ownGoal)).toEqual(both);
    expect(await visible(as(bea), ownGoal)).toEqual([]);
    expect(await visible(as(bea), mateGoal)).toEqual(both);
    // The same member in another Space of hers is another tenant to these rows.
    const elsewhere = { spaceId: otherSpace, userId: ada.userId };
    expect(await visible(elsewhere, awayGoal)).toEqual(both);
    expect(await visible(elsewhere, ownGoal)).toEqual([]);
    // A system context on the same login reads any goal's inbox.
    expect(
      await runAsSystem(reason, () => prisma.goalInbox.count({ where: { goalId: ownGoal } })),
    ).toBe(2);

    const where = key(ownGoal, 1n);
    await expect(
      runAsTenant(as(ada), () => prisma.goalInbox.update({ where, data: { state: "ready" } })),
    ).rejects.toSatisfy(isRecordNotFound);
    await expect(
      runAsTenant(as(ada), () => prisma.goalInbox.deleteMany({ where: { goalId: ownGoal } })),
    ).resolves.toEqual({ count: 0 });
    await expect(
      runAsTenant(as(ada), () =>
        prisma.goalInbox.create({ data: event(ownGoal, 9n, { state: "ready" }) }),
      ),
    ).rejects.toThrow(/violates row-level security/);
    // An upsert that finds the row still has no row it may update.
    await expect(
      runAsTenant(as(ada), () =>
        prisma.goalInbox.upsert({
          where,
          create: event(ownGoal, 9n, { state: "ready" }),
          update: { state: "ready" },
        }),
      ),
    ).rejects.toSatisfy(isRecordNotFound);
    // A plain INSERT has no RETURNING for the read policy to catch, so the policy must hold.
    await expect(
      runAsTenant(
        as(ada),
        () =>
          prisma.$executeRaw`
        INSERT INTO "goal_inbox" ("goalId", "seq", "sourceId", "epoch", "generation", "eventKey", "kind", "payloadHash", "state")
        VALUES (${ownGoal}, 9, 'feed', 1, 1, 'evt-raw', 'message', 'h9', 'gap')`,
      ),
    ).rejects.toThrow(/row-level security/);
    expect(
      await runAsTenant(
        as(ada),
        () => prisma.$executeRaw`UPDATE "goal_inbox" SET "state" = 'ready'`,
      ),
    ).toBe(0);
    expect(await runAsTenant(as(ada), () => prisma.$executeRaw`DELETE FROM "goal_inbox"`)).toBe(0);
    expect(await kept(ownGoal)).toEqual(both);

    // The ordinary role holds the four row commands and nothing that skips row policies.
    const [privileges] = await prisma.$queryRaw<Record<string, boolean>[]>`
      SELECT has_table_privilege(current_user, 'goal_inbox', 'SELECT') AS "select",
             has_table_privilege(current_user, 'goal_inbox', 'INSERT') AS "insert",
             has_table_privilege(current_user, 'goal_inbox', 'UPDATE') AS "update",
             has_table_privilege(current_user, 'goal_inbox', 'DELETE') AS "delete",
             has_table_privilege(current_user, 'goal_inbox', 'TRUNCATE') AS "truncate",
             has_table_privilege(current_user, 'goal_inbox', 'REFERENCES') AS "references",
             has_table_privilege(current_user, 'goal_inbox', 'TRIGGER') AS "trigger"`;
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
    expect(await prisma.goalInbox.findMany({ where: { goalId: ownGoal } })).toEqual([]);
    expect(drainUnscopedDatabaseAccess()).toContainEqual(
      expect.stringMatching(/^GoalInbox\.findMany\n/),
    );
  });

  it("ignores a bypass that a tenant session turns on itself, without the key", async () => {
    // Another member's row is in the table for the flag to uncover: Bea's goal has one.
    const beaGoal = await addGoal("bypass-bea", beaChat, bea);
    await addSource(beaGoal, "feed");
    await system.goalInbox.create({
      data: event(beaGoal, 1n, { payloadHash: "h1", state: "gap" }),
    });
    const total = await runAsSystem(reason, () => owner.prisma.goalInbox.count());
    const tenantVisible = await runAsTenant(as(ada), () => prisma.goalInbox.count());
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
          `SELECT count(*)::int AS count FROM "goal_inbox"`,
        );
        expect(visible.rows[0]!.count, keyGuess).toBe(tenantVisible);
        // A write under the flag reaches no row of another member either.
        const rewritten = await client.query(
          `UPDATE "goal_inbox" SET "state" = 'ready' WHERE "goalId" = $1`,
          [beaGoal],
        );
        expect(rewritten.rowCount, keyGuess).toBe(0);
        const removed = await client.query(`DELETE FROM "goal_inbox" WHERE "goalId" = $1`, [
          beaGoal,
        ]);
        expect(removed.rowCount, keyGuess).toBe(0);
        await expect(
          client.query(
            `INSERT INTO "goal_inbox" ("goalId", "seq", "sourceId", "epoch", "generation", "eventKey", "kind", "payloadHash", "state")
             VALUES ($1, 9, 'feed', 1, 1, 'evt-bypass', 'message', 'h9', 'gap')`,
            [beaGoal],
          ),
          keyGuess,
        ).rejects.toThrow(/row-level security/);
      }
    } finally {
      client.release(true);
    }
    // Bea's row is still as written.
    expect(await kept(beaGoal)).toEqual([
      { seq: 1n, payloadHash: "h1", state: "gap", batchId: null },
    ]);
  });

  it("holds a source version once among the live rows of a binding, and lets a quarantined or obsolete row go free", async () => {
    const goalId = await addGoal("version");
    await addSource(goalId, "feed");
    await addBatch(goalId, "first");
    let seq = 0n;
    let written = 0;
    const versioned = (extra: Partial<Inbox> = {}) => {
      seq += 1n;
      return event(goalId, seq, {
        eventKey: `v-${seq}`,
        state: "gap",
        sourceVersion: 5n,
        ...extra,
      });
    };
    const write = async (values: Inbox) => {
      await insert(values);
      written += 1;
    };
    const remove = async (values: Inbox) => {
      await system.goalInbox.delete({ where: key(goalId, values.seq) });
      written -= 1;
    };
    const live = ["gap", "ready", "attached", "applied", "held"];
    const exempt = ["quarantined", "obsolete"];

    // Any two live rows that carry one version: the second is refused on the version index,
    // whichever live states the two are in. Sequence number and event key differ every time, so
    // no other key can be the one that refuses.
    for (const held of live) {
      const holder = versioned({ state: held, batchId: held === "attached" ? "first" : null });
      await write(holder);
      for (const arriving of live) {
        const challenger = versioned({
          state: arriving,
          batchId: arriving === "attached" ? "first" : null,
        });
        await expect(insert(challenger), `${held} holds, ${arriving} arrives`).rejects.toSatisfy(
          uniqueRefused(VERSION_INDEX),
        );
      }
      await remove(holder);
    }

    // A quarantined or obsolete row holds no version, on either side, and several share one.
    for (const state of exempt) {
      const liveRow = versioned({ state: "ready" });
      await write(versioned({ state }));
      await write(liveRow);
      await write(versioned({ state }));
      await remove(liveRow);
    }

    // A live row that turns obsolete frees its version; a quarantined row that turns live while
    // another live row holds the version is refused and stays as it was.
    const free = versioned({ state: "ready", sourceVersion: 6n });
    await write(free);
    await system.goalInbox.update({ where: key(goalId, free.seq), data: { state: "obsolete" } });
    await write(versioned({ state: "gap", sourceVersion: 6n }));
    const sleeping = versioned({ state: "quarantined", sourceVersion: 7n });
    await write(sleeping);
    await write(versioned({ state: "gap", sourceVersion: 7n }));
    await expect(
      system.goalInbox.update({ where: key(goalId, sleeping.seq), data: { state: "ready" } }),
    ).rejects.toSatisfy(isUniqueViolation);

    // The version is held inside one goal, source and binding only; a row with no version holds
    // nothing, and another version is another key.
    await addSource(goalId, "archive");
    await write(versioned({ state: "ready", sourceVersion: 8n }));
    await write(versioned({ sourceId: "archive", sourceVersion: 8n }));
    await write(versioned({ epoch: 2n, sourceVersion: 8n }));
    const otherGoal = await addGoal("version-other");
    await addSource(otherGoal, "feed");
    await system.goalInbox.create({ data: event(otherGoal, 1n, { sourceVersion: 8n }) });
    await write(versioned({ sourceVersion: 9n }));
    await write(versioned({ sourceVersion: null }));
    await write(versioned({ sourceVersion: null }));

    // Every accepted row is there once, and none of the refused ones left a row behind.
    expect(await storedCount(goalId)).toBe(written);
    const versions = (await storedVersions(goalId)).map(
      (entry) => `${entry.sourceVersion} ${entry.sourceId} ${entry.epoch} ${entry.state}`,
    );
    expect(versions).toEqual([
      "5 feed 1 quarantined",
      "5 feed 1 quarantined",
      "5 feed 1 obsolete",
      "5 feed 1 obsolete",
      "6 feed 1 obsolete",
      "6 feed 1 gap",
      "7 feed 1 quarantined",
      "7 feed 1 gap",
      "8 feed 1 ready",
      "8 archive 1 gap",
      "8 feed 2 gap",
      "9 feed 1 gap",
    ]);
    expect(await storedCount(otherGoal)).toBe(1);
  });

  it("deletes a source's rows with the source, and keeps a batch that still has rows", async () => {
    const goalId = await addGoal("cascade");
    await addSource(goalId, "feed");
    await addSource(goalId, "archive");
    await system.goalBatch.create({ data: batch(goalId, "first") });
    await system.goalInbox.createMany({
      data: [
        event(goalId, 1n, { sourceId: "feed", state: "gap", payloadHash: "h1" }),
        event(goalId, 2n, {
          sourceId: "feed",
          state: "attached",
          batchId: "first",
          payloadHash: "h2",
          sourceVersion: 3n,
        }),
        event(goalId, 3n, { sourceId: "archive", state: "ready", payloadHash: "h3" }),
      ],
    });

    // Deleting a source takes its rows, whatever state and batch they named, and leaves the
    // rows of the goal's other sources.
    await system.goalSource.delete({ where: { goalId_sourceId: { goalId, sourceId: "feed" } } });
    expect(await kept(goalId)).toEqual([
      { seq: 3n, payloadHash: "h3", state: "ready", batchId: null },
    ]);
    expect(await storedCount(goalId)).toBe(1);

    // A batch that still has a row naming it is not deleted on its own: attached to it, or only
    // naming it in another state.
    await system.goalInbox.update({
      where: key(goalId, 3n),
      data: { state: "attached", batchId: "first" },
    });
    await expect(system.goalBatch.delete({ where: batchKey(goalId, "first") })).rejects.toSatisfy(
      isForeignKeyViolation,
    );
    await expect(system.$executeRaw`
      DELETE FROM "goal_batches" WHERE "goalId" = ${goalId} AND "batchId" = 'first'`).rejects.toSatisfy(
      rawRefused("23503", new RegExp(BATCH_FOREIGN_KEY)),
    );
    await system.goalInbox.update({
      where: key(goalId, 3n),
      data: { state: "ready", batchId: "first" },
    });
    await expect(system.goalBatch.delete({ where: batchKey(goalId, "first") })).rejects.toSatisfy(
      isForeignKeyViolation,
    );
    // The batch and the row are still there, as last written.
    expect(
      await runAsSystem(reason, () =>
        owner.prisma.goalBatch.findUnique({
          where: batchKey(goalId, "first"),
          select: { state: true },
        }),
      ),
    ).toEqual({ state: "open" });
    expect(await kept(goalId)).toEqual([
      { seq: 3n, payloadHash: "h3", state: "ready", batchId: "first" },
    ]);

    // Once no row names the batch, the batch goes and the row stays without one.
    await system.goalInbox.update({ where: key(goalId, 3n), data: { batchId: null } });
    await system.goalBatch.delete({ where: batchKey(goalId, "first") });
    expect(
      await runAsSystem(reason, () => owner.prisma.goalBatch.count({ where: { goalId } })),
    ).toBe(0);
    expect(await kept(goalId)).toEqual([
      { seq: 3n, payloadHash: "h3", state: "ready", batchId: null },
    ]);
  });

  it("takes an attached row with its goal after the key of goal_sources is recreated, and still refuses the batch on its own", async () => {
    const session = await barrierClient();
    try {
      // What the migrations leave: the cascade from goal_sources runs before the one from
      // goal_batches, because its key was created first.
      const migrated = {
        keys: await goalKeys(session),
        cascades: await cascadesFromGoals(session),
      };
      expect(migrated.cascades).toEqual(["goal_sources", "goal_batches"]);

      await withSourceKeyRecreated(session, async () => {
        // A later migration that recreates the key of goal_sources puts its cascade second, so
        // the check of the batch key of goal_inbox runs while the rows that name the batch stand.
        expect(await cascadesFromGoals(session)).toEqual(["goal_batches", "goal_sources"]);

        // A batch that still has its attached row is not deleted on its own, in this order as in
        // the migrated one.
        const goalId = await addGoal("recreated-key");
        await addSource(goalId, "feed");
        await addBatch(goalId, "first");
        await system.goalInbox.create({
          data: event(goalId, 1n, { state: "attached", batchId: "first", payloadHash: "h1" }),
        });
        await system.goalInbox.create({
          data: event(goalId, 2n, { state: "ready", batchId: "first", payloadHash: "h2" }),
        });
        await expect(
          system.goalBatch.delete({ where: batchKey(goalId, "first") }),
        ).rejects.toSatisfy(isForeignKeyViolation);

        // The goal goes with its rows, the two that name the batch included: its own key takes
        // them before the check of the batch key runs. Without that key this delete is refused
        // here.
        await system.goal.delete({ where: { id: goalId } });
        expect(await storedCount(goalId)).toBe(0);
        expect(
          await runAsSystem(reason, () => owner.prisma.goalBatch.count({ where: { goalId } })),
        ).toBe(0);
      });

      // Both keys are back as the migrations define them, created in their order, for whatever
      // runs after this.
      expect({
        keys: await goalKeys(session),
        cascades: await cascadesFromGoals(session),
      }).toEqual(migrated);
    } finally {
      session.release();
    }
  });

  // The three keys of goal_inbox follow the keys they name: an event stays with its source, its
  // batch and its goal when one of them takes another id.
  it("moves a source with its events to another goal, and follows a renamed batch and goal", async () => {
    const from = await addGoal("moved-from");
    const to = await addGoal("moved-to");
    await addSource(from, "feed");
    await system.goalInbox.create({ data: event(from, 1n, { state: "gap" }) });

    // A gap row follows its source to the next goal.
    await system.$executeRaw`
      UPDATE "goal_sources" SET "goalId" = ${to}
      WHERE "goalId" = ${from} AND "sourceId" = ${"feed"}`;
    expect(await stored(from)).toEqual([]);
    expect((await stored(to)).map(({ seq, state }) => ({ seq, state }))).toEqual([
      { seq: 1n, state: "gap" },
    ]);

    // An attached row follows its batch when the batch takes another id.
    await addSource(to, "second");
    await addBatch(to, "first");
    await system.goalInbox.create({
      data: event(to, 2n, { sourceId: "second", state: "attached", batchId: "first" }),
    });
    await system.$executeRaw`
      UPDATE "goal_batches" SET "batchId" = ${"renamed"}
      WHERE "goalId" = ${to} AND "batchId" = ${"first"}`;
    expect((await stored(to)).map(({ seq, state, batchId }) => ({ seq, state, batchId }))).toEqual([
      { seq: 1n, state: "gap", batchId: null },
      { seq: 2n, state: "attached", batchId: "renamed" },
    ]);

    // Both rows follow the goal when the goal takes another id.
    const renamed = goal("moved-renamed");
    await system.$executeRaw`UPDATE "goals" SET "id" = ${renamed} WHERE "id" = ${to}`;
    expect(await stored(to)).toEqual([]);
    expect((await stored(renamed)).map(({ seq }) => seq)).toEqual([1n, 2n]);
  });
});
