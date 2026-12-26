import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Prisma, PrismaClient } from "../database/client.js";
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
type Key = { goalId: string; deliveryKey: string; recipientKey: string; channel: string };
type Delivery = Key & {
  generation: bigint;
  grantEpoch: bigint;
  actionId: string | null;
  bodyRef: string | null;
  payloadHash: string;
  notBefore: Date;
  state: string;
  attempt: bigint;
  leaseUntil: Date | null;
  receiptRef: string | null;
};
// A row that names its destination, with any other column a test chooses to set.
type Draft = Key & Record<string, unknown>;
type Sql = Pick<PrismaClient, "$executeRawUnsafe">;

const EXPIRES = new Date("2026-01-15T12:00:00.000Z");
const DUE = new Date("2026-02-01T08:00:00.000Z");
const LEASE = new Date("2026-02-01T08:05:00.000Z");
const NOON = new Date("2026-02-01T12:00:00.000Z");
const LATER = new Date("2026-02-01T18:00:00.000Z");
// The owner's copy of a result, inside the product, and a send that leaves it to a chat.
const IN_APP = "private";
const EXTERNAL = "external";
const ROOM = "room-a";

describePostgres("goal outbox (PostgreSQL)", () => {
  const suffix = randomUUID();
  const organization = `goal-outbox-org-${suffix}`;
  const space = `goal-outbox-space-${suffix}`;
  const otherSpace = `goal-outbox-other-${suffix}`;
  const reason = "goal outbox test";
  let runtime: ReturnType<typeof createDb>;
  let owner: ReturnType<typeof createDb>;
  let prisma: PrismaClient;
  let system: PrismaClient;
  let ada: Member;
  let bea: Member;
  let dee: Member;
  let awayMember: Member;
  let homeBotId = "";
  let awayBotId = "";
  let home: Chat;
  let beaChat: Chat;
  let deeChat: Chat;
  let away: Chat;
  const userIds: string[] = [];
  const tasks = new Map<string, string>();
  const goal = (name: string) => `goal-outbox-${name}-${suffix}`;
  const run = (name: string) => `goal-outbox-run-${name}-${suffix}`;
  const effect = (name: string) => `goal-outbox-effect-${name}-${suffix}`;
  const card = (goalId: string, name: string) => `${goalId}-msg-${name}`;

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
  // One pending delivery of a result to a recipient on a channel, due at DUE.
  const delivery = (key: Key, extra: Partial<Delivery> = {}): Delivery => ({
    ...key,
    generation: 1n,
    grantEpoch: 1n,
    actionId: null,
    bodyRef: null,
    payloadHash: `hash-${key.deliveryKey}`,
    notBefore: DUE,
    state: "pending",
    attempt: 0n,
    leaseUntil: null,
    receiptRef: null,
    ...extra,
  });
  // A delivery of a result of a goal, to a recipient on a channel.
  const to = (goalId: string, deliveryKey: string, recipientKey: string, channel: string) => ({
    goalId,
    deliveryKey,
    recipientKey,
    channel,
  });

  const addMember = async (name: string): Promise<{ userId: string }> => {
    const userId = `goal-outbox-${name}-${suffix}`;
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
  // A private chat of the member's own, so removing it leaves every other goal anchored.
  const newChat = async (member: Member): Promise<Chat> => {
    const botId = await addBot(space, member.userId, "Planner to remove");
    const thread = await system.thread.create({
      data: {
        spaceId: space,
        userId: member.userId,
        memberBotId: botId,
        memberUserId: member.userId,
      },
    });
    return { spaceId: space, botId, threadId: thread.id, userId: member.userId };
  };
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
  const addRun = async (name: string, chat: Chat = home) => {
    const id = run(name);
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
  const addBatch = async (goalId: string, batchId: string, runId: string | null = null) => {
    await system.goalBatch.create({
      data: { goalId, batchId, runId, generation: 1n, state: "open" },
    });
    return batchId;
  };
  // A real recorded external effect of a run: the only kind an action may bind.
  const addEffect = async (name: string, runId: string) => {
    const id = effect(name);
    await system.externalEffect.create({
      data: {
        id,
        spaceId: space,
        runId,
        kind: "send",
        idempotencyKey: `idem-${name}-${suffix}`,
        status: "pending",
        request: { destination: ROOM },
      },
    });
    return id;
  };
  // A real action of a batch: written pending on its own card, then approved on it.
  const addAction = async (goalId: string, actionId: string, batchId: string, approve = true) => {
    await system.$executeRaw`INSERT INTO "goal_actions"
      ("goalId", "actionId", "batchId", "requestHash", "intentRef", "grantEpoch",
       "connectionVersion", "expiresAt", "waitMessageId", "state")
      VALUES (${goalId}, ${actionId}, ${batchId}, ${`hash-${actionId}`}, ${`preview-${actionId}`},
        1, 3, ${EXPIRES}, ${card(goalId, actionId)}, 'pending')`;
    if (approve) {
      await system.$executeRaw`UPDATE "goal_actions" SET "state" = 'approved'
        WHERE "goalId" = ${goalId} AND "actionId" = ${actionId}`;
    }
    return actionId;
  };

  const selected = `"goalId", "deliveryKey", "recipientKey", "channel", "generation", "grantEpoch",
    "actionId", "bodyRef", "payloadHash", "notBefore", "state", "attempt", "leaseUntil",
    "receiptRef"`;
  const order = (row: Key) => `${row.channel}\u0000${row.deliveryKey}\u0000${row.recipientKey}`;
  const byOrder = (a: Key, b: Key) => (order(a) < order(b) ? -1 : order(a) > order(b) ? 1 : 0);
  // Every delivery of a goal, read from the table owner's connection on a second pool, in the
  // order of its key after the goal.
  const stored = async (goalId: string) =>
    (
      await owner.prisma.$queryRawUnsafe<Delivery[]>(
        `SELECT ${selected} FROM "goal_outbox" WHERE "goalId" = $1`,
        goalId,
      )
    ).sort(byOrder);
  // One delivery by its whole key, read the same way.
  const byKey = (key: Key) =>
    owner.prisma.$queryRawUnsafe<Delivery[]>(
      `SELECT ${selected} FROM "goal_outbox"
       WHERE "goalId" = $1 AND "deliveryKey" = $2 AND "recipientKey" = $3 AND "channel" = $4`,
      key.goalId,
      key.deliveryKey,
      key.recipientKey,
      key.channel,
    );
  // What tells the deliveries of a goal apart.
  const destinations = (rows: Delivery[]) =>
    rows.map(({ deliveryKey, recipientKey, channel }) => ({
      deliveryKey,
      recipientKey,
      channel,
    }));
  // What a sender names when staging a delivery through the model; attempt, lease and receipt
  // start at zero and empty.
  const content = (row: Delivery): Prisma.GoalOutboxUncheckedCreateInput => ({
    goalId: row.goalId,
    deliveryKey: row.deliveryKey,
    recipientKey: row.recipientKey,
    channel: row.channel,
    generation: row.generation,
    grantEpoch: row.grantEpoch,
    actionId: row.actionId,
    bodyRef: row.bodyRef,
    payloadHash: row.payloadHash,
    notBefore: row.notBefore,
    state: row.state,
    leaseUntil: row.leaseUntil,
    receiptRef: row.receiptRef,
  });
  const whereKey = (key: Key) => ({
    goalId_deliveryKey_recipientKey_channel: {
      goalId: key.goalId,
      deliveryKey: key.deliveryKey,
      recipientKey: key.recipientKey,
      channel: key.channel,
    },
  });

  // The statement that inserts a row naming only the given columns, and its parameters: a test
  // can leave a defaulted column out, and run it on any connection.
  const insertion = (values: Draft): [string, unknown[]] => {
    const columns = Object.keys(values);
    return [
      `INSERT INTO "goal_outbox" (${columns.map((column) => `"${column}"`).join(", ")})
       VALUES (${columns.map((_, index) => `$${index + 1}`).join(", ")})`,
      Object.values(values).map((value) => (typeof value === "bigint" ? value.toString() : value)),
    ];
  };
  const asText = (value: unknown) => (typeof value === "bigint" ? value.toString() : value);
  const insertRow = (client: Sql, values: Draft) => {
    const [statement, params] = insertion(values);
    return client.$executeRawUnsafe(statement, ...params);
  };
  // One delivery's outcome moves, as a sender moves it: only the given columns are set.
  const move = (key: Key, set: Record<string, unknown>) => {
    const entries = Object.entries(set);
    return system.$executeRawUnsafe(
      `UPDATE "goal_outbox" SET ${entries.map(([column], index) => `"${column}" = $${index + 1}`).join(", ")}
       WHERE "goalId" = $${entries.length + 1} AND "deliveryKey" = $${entries.length + 2}
         AND "recipientKey" = $${entries.length + 3} AND "channel" = $${entries.length + 4}`,
      ...entries.map(([, value]) => asText(value)),
      key.goalId,
      key.deliveryKey,
      key.recipientKey,
      key.channel,
    );
  };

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
  // The same refusal from a statement run on a pooled connection, which reports it directly.
  const pooledRefused = (code: string, pattern: RegExp) => (error: unknown) => {
    const raw = error as { code?: string; message?: string };
    return raw.code === code && pattern.test(raw.message ?? "");
  };
  const migrationCode = () =>
    readFileSync(
      new URL("../../prisma/migrations/20270322000000_goal_outbox/migration.sql", import.meta.url),
      "utf8",
    )
      .replace(/\/\*[\s\S]*?\*\//g, " ")
      .replace(/--[^\n]*/g, " ");
  // Two connections of the table owner, in a system context, one transaction each, for the
  // concurrent inserts.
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

  beforeAll(async () => {
    runtime = createDb(runtimeUrl!);
    owner = createDb(migrationUrl!);
    prisma = runtime.prisma;
    system = asSystem(prisma);
    await system.organization.create({
      data: { id: organization, name: "Goal outbox", slug: organization, createdAt: new Date() },
    });
    await system.space.create({
      data: { id: space, organizationId: organization, name: "Goals" },
    });
    await system.space.create({
      data: { id: otherSpace, organizationId: organization, name: "Other" },
    });
    const adaUser = await addMember("ada");
    const beaUser = await addMember("bea");
    const deeUser = await addMember("dee");
    homeBotId = await addBot(space, adaUser.userId, "Planner");
    awayBotId = await addBot(otherSpace, adaUser.userId, "Planner away");
    ada = await addMembership(adaUser, { spaceId: space, botId: homeBotId });
    bea = await addMembership(beaUser, { spaceId: space, botId: homeBotId });
    dee = await addMembership(deeUser, { spaceId: space, botId: homeBotId });
    awayMember = await addMembership(adaUser, { spaceId: otherSpace, botId: awayBotId });
    home = { spaceId: space, botId: homeBotId, threadId: ada.threadId, userId: ada.userId };
    beaChat = { spaceId: space, botId: homeBotId, threadId: bea.threadId, userId: bea.userId };
    deeChat = { spaceId: space, botId: homeBotId, threadId: dee.threadId, userId: dee.userId };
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

  it("creates only goal_outbox and its own objects in its migration", () => {
    const code = migrationCode();
    const target = String.raw`(?:(?:"?public"?\.)?)"?([A-Za-z_][\w]*)"?`;
    const tablesAfter = (pattern: RegExp) =>
      [...code.matchAll(pattern)].map((match) => match[1] as string);

    // Every table the migration creates, alters, indexes or grants is the new one; no existing
    // table (goals, goal_actions or another) gains anything, and its one trigger and one
    // function are its own.
    const created = tablesAfter(
      new RegExp(String.raw`\bCREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?${target}`, "gi"),
    );
    expect(created).toEqual(["goal_outbox"]);
    const altered = tablesAfter(
      new RegExp(String.raw`\bALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:ONLY\s+)?${target}`, "gi"),
    );
    expect(altered.length).toBeGreaterThan(0);
    expect(new Set(altered)).toEqual(new Set(["goal_outbox"]));
    const indexed = tablesAfter(
      new RegExp(
        String.raw`\bCREATE\s+(?:UNIQUE\s+)?INDEX\s+(?:CONCURRENTLY\s+)?(?:IF\s+NOT\s+EXISTS\s+)?\S+\s+ON\s+${target}`,
        "gi",
      ),
    );
    expect(indexed.length).toBeGreaterThan(0);
    expect(new Set(indexed)).toEqual(new Set(["goal_outbox"]));
    const policied = tablesAfter(
      new RegExp(String.raw`\bCREATE\s+POLICY\s+\S+\s+ON\s+${target}`, "gi"),
    );
    expect(policied.length).toBeGreaterThan(0);
    expect(new Set(policied)).toEqual(new Set(["goal_outbox"]));
    const granted = tablesAfter(
      new RegExp(String.raw`\bGRANT\s+[^;]*?\bON\s+(?:TABLE\s+)?${target}\s+TO\b`, "gi"),
    );
    expect(granted.length).toBeGreaterThan(0);
    expect(new Set(granted)).toEqual(new Set(["goal_outbox"]));
    // One grant, on the new table: the migration creates no view or other object to read around
    // row security, and grants nothing on the schema itself.
    expect(code.match(/\bGRANT\b/gi)).toHaveLength(1);
    expect(code).not.toMatch(/\bGRANT\s+[^;]*\bON\s+SCHEMA\b/i);
    expect(code).not.toMatch(/\bCREATE\s+(?:OR\s+REPLACE\s+)?(?:VIEW|TYPE|SCHEMA|SEQUENCE)\b/i);
    // The one trigger stands on the new table, bound to the one function the migration creates.
    const triggered = tablesAfter(
      new RegExp(String.raw`\bCREATE\s+TRIGGER\s+\S+\s+[\s\S]*?\bON\s+${target}`, "gi"),
    );
    expect(triggered).toEqual(["goal_outbox"]);
    expect(code.match(/\bCREATE\s+TRIGGER\b/gi)).toHaveLength(1);
    expect(
      tablesAfter(
        new RegExp(String.raw`\bCREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+${target}`, "gi"),
      ),
    ).toEqual(["goal_outbox_binding_is_frozen"]);
    expect(code.match(/\bCREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\b/gi)).toHaveLength(1);
    expect(
      tablesAfter(
        new RegExp(
          String.raw`\bALTER\s+(?:INDEX|FUNCTION|SEQUENCE|TYPE|VIEW|SCHEMA|ROLE)\s+${target}`,
          "gi",
        ),
      ),
    ).toEqual([]);

    // Nothing older is dropped, rewritten, renamed or taken from a role, and the migration
    // moves no row: an older release reads and writes as it did. The one privilege taken back
    // is the right to run the new trigger function outside its trigger.
    expect(code).not.toMatch(
      /\bDROP\s+(?:TABLE|INDEX|COLUMN|CONSTRAINT|POLICY|TRIGGER|FUNCTION|VIEW|TYPE)\b/i,
    );
    expect(code).not.toMatch(
      /\bINSERT\s+INTO\b|\bDELETE\s+FROM\b|\bUPDATE\s+"?[A-Za-z_]\w*"?\s+SET\b/i,
    );
    expect(code).not.toMatch(/\b(?:ADD|ALTER|DROP)\s+COLUMN\b|\bRENAME\b/i);
    expect(code.match(/\bREVOKE\b/gi)).toHaveLength(1);
    expect(code).toMatch(
      /\bREVOKE\s+EXECUTE\s+ON\s+FUNCTION\s+goal_outbox_binding_is_frozen\(\)\s+FROM\s+PUBLIC\b/,
    );
    // The runtime login stages and moves a delivery, and removes none itself.
    expect(code).toMatch(
      /\bGRANT\s+SELECT,\s*INSERT,\s+UPDATE\s+ON\s+"goal_outbox"\s+TO\s+rakazo_app\b/,
    );
    expect(code).not.toMatch(/\bGRANT\b[^;]*\b(?:DELETE|TRUNCATE)\b/i);
    expect(code).toMatch(
      /\bCREATE\s+POLICY\s+"goal_outbox_no_delete"\s+ON\s+"goal_outbox"\s+AS\s+RESTRICTIVE\s+FOR\s+DELETE\s+USING\s*\(\s*false\s*\)/,
    );
    // The due index leads with the time a delivery is due and covers the two states a sender
    // still picks up.
    expect(code).toMatch(
      /\bCREATE\s+INDEX\s+"goal_outbox_due_idx"\s+ON\s+"goal_outbox"\s*\(\s*"notBefore"\s*,\s*"goalId"\s*\)\s*WHERE\s+"state"\s+IN\s*\(\s*'pending'\s*,\s*'deferred'\s*\)/,
    );

    // The pinned objects of the new table are all there.
    for (const name of [
      "goal_outbox",
      "goal_outbox_pkey",
      "goal_outbox_state_check",
      "goal_outbox_generation_check",
      "goal_outbox_grantEpoch_check",
      "goal_outbox_attempt_check",
      "goal_outbox_sending_check",
      "goal_outbox_receipt_check",
      "goal_outbox_external_check",
      "goal_outbox_deliveryKey_check",
      "goal_outbox_recipientKey_check",
      "goal_outbox_channel_check",
      "goal_outbox_payloadHash_check",
      "goal_outbox_bodyRef_check",
      "goal_outbox_receiptRef_check",
      "goal_outbox_goalId_fkey",
      "goal_outbox_goalId_actionId_fkey",
      "goal_outbox_due_idx",
      "goal_outbox_binding_is_frozen",
      "goal_outbox_system",
      "goal_outbox_read",
      "goal_outbox_no_delete",
    ]) {
      expect(code, name).toMatch(new RegExp(String.raw`\b${name}\b`));
    }
  });

  it("creates the fourteen columns, keys, checks, index, policies and grant", async () => {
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
      WHERE table_schema = 'public' AND table_name = 'goal_outbox'
      ORDER BY ordinal_position`;
    expect(columns).toEqual([
      { column_name: "goalId", data_type: "text", is_nullable: "NO", column_default: null },
      { column_name: "deliveryKey", data_type: "text", is_nullable: "NO", column_default: null },
      { column_name: "recipientKey", data_type: "text", is_nullable: "NO", column_default: null },
      { column_name: "channel", data_type: "text", is_nullable: "NO", column_default: null },
      { column_name: "generation", data_type: "bigint", is_nullable: "NO", column_default: null },
      { column_name: "grantEpoch", data_type: "bigint", is_nullable: "NO", column_default: null },
      { column_name: "actionId", data_type: "text", is_nullable: "YES", column_default: null },
      { column_name: "bodyRef", data_type: "text", is_nullable: "YES", column_default: null },
      {
        column_name: "payloadHash",
        data_type: "text",
        is_nullable: "NO",
        column_default: null,
      },
      {
        column_name: "notBefore",
        data_type: "timestamp with time zone",
        is_nullable: "NO",
        column_default: null,
      },
      { column_name: "state", data_type: "text", is_nullable: "NO", column_default: null },
      {
        column_name: "attempt",
        data_type: "bigint",
        is_nullable: "NO",
        column_default: "0",
      },
      {
        column_name: "leaseUntil",
        data_type: "timestamp with time zone",
        is_nullable: "YES",
        column_default: null,
      },
      {
        column_name: "receiptRef",
        data_type: "text",
        is_nullable: "YES",
        column_default: null,
      },
    ]);

    // Both times are stored to the millisecond, as the dates a sender writes them.
    const precision = await owner.prisma.$queryRaw<
      Array<{ column_name: string; datetime_precision: number }>
    >`
      SELECT column_name, datetime_precision::int AS datetime_precision
      FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'goal_outbox'
        AND column_name IN ('notBefore', 'leaseUntil')
      ORDER BY column_name`;
    expect(precision).toEqual([
      { column_name: "leaseUntil", datetime_precision: 3 },
      { column_name: "notBefore", datetime_precision: 3 },
    ]);

    const constraints = await owner.prisma.$queryRaw<
      Array<{
        conname: string;
        contype: string;
        confupdtype: string;
        confdeltype: string;
        definition: string;
      }>
    >`
      SELECT conname, contype::text AS contype, confupdtype::text AS confupdtype,
             confdeltype::text AS confdeltype, pg_get_constraintdef(oid) AS definition
      FROM pg_constraint
      WHERE conrelid = 'public.goal_outbox'::regclass AND contype IN ('p', 'f', 'c', 'u')`;
    const byName = Object.fromEntries(constraints.map((row) => [row.conname, row]));
    expect(Object.keys(byName).sort()).toEqual([
      "goal_outbox_attempt_check",
      "goal_outbox_bodyRef_check",
      "goal_outbox_channel_check",
      "goal_outbox_deliveryKey_check",
      "goal_outbox_external_check",
      "goal_outbox_generation_check",
      "goal_outbox_goalId_actionId_fkey",
      "goal_outbox_goalId_fkey",
      "goal_outbox_grantEpoch_check",
      "goal_outbox_payloadHash_check",
      "goal_outbox_pkey",
      "goal_outbox_receiptRef_check",
      "goal_outbox_receipt_check",
      "goal_outbox_recipientKey_check",
      "goal_outbox_sending_check",
      "goal_outbox_state_check",
    ]);
    expect(byName.goal_outbox_pkey!.definition).toBe(
      'PRIMARY KEY ("goalId", "deliveryKey", "recipientKey", channel)',
    );
    // A delivery goes with its goal. One that names an action names one of its own goal, and
    // the action is not removed while the delivery cites it.
    const goalKey = byName.goal_outbox_goalId_fkey!;
    expect(goalKey).toMatchObject({ contype: "f", confupdtype: "c", confdeltype: "c" });
    expect(goalKey.definition).toBe(
      'FOREIGN KEY ("goalId") REFERENCES goals(id) ON UPDATE CASCADE ON DELETE CASCADE',
    );
    const actionKey = byName.goal_outbox_goalId_actionId_fkey!;
    expect(actionKey).toMatchObject({ contype: "f", confupdtype: "c", confdeltype: "a" });
    expect(actionKey.definition).toBe(
      'FOREIGN KEY ("goalId", "actionId") REFERENCES goal_actions("goalId", "actionId") ON UPDATE CASCADE',
    );

    // The eight states, the frozen numbers and the outcome rules.
    expect(byName.goal_outbox_state_check!.definition).toMatch(
      /CHECK \(\(state = ANY \(ARRAY\['pending'::text, 'deferred'::text, 'sending'::text, 'accepted'::text, 'confirmed'::text, 'cancelled'::text, 'uncertain'::text, 'failed'::text\]\)\)\)/,
    );
    expect(byName.goal_outbox_generation_check!.definition).toMatch(/CHECK \(\(generation > 0\)\)/);
    expect(byName.goal_outbox_grantEpoch_check!.definition).toMatch(
      /CHECK \(\("grantEpoch" > 0\)\)/,
    );
    expect(byName.goal_outbox_attempt_check!.definition).toMatch(/CHECK \(\(attempt >= 0\)\)/);
    expect(byName.goal_outbox_sending_check!.definition).toMatch(
      /CHECK \(\(\(state <> 'sending'::text\) OR \("leaseUntil" IS NOT NULL\)\)\)/,
    );
    expect(byName.goal_outbox_receipt_check!.definition).toMatch(
      /CHECK \(\(\(state <> ALL \(ARRAY\['accepted'::text, 'confirmed'::text\]\)\) OR \("receiptRef" IS NOT NULL\)\)\)/,
    );
    // The one channel that leaves the product cannot name no action.
    expect(byName.goal_outbox_external_check!.definition).toMatch(
      /CHECK \(\(\(channel <> 'external'::text\) OR \("actionId" IS NOT NULL\)\)\)/,
    );
    for (const [name, column, nullable] of [
      ["goal_outbox_deliveryKey_check", "deliveryKey", false],
      ["goal_outbox_recipientKey_check", "recipientKey", false],
      ["goal_outbox_channel_check", "channel", false],
      ["goal_outbox_payloadHash_check", "payloadHash", false],
      ["goal_outbox_bodyRef_check", "bodyRef", true],
      ["goal_outbox_receiptRef_check", "receiptRef", true],
    ] as const) {
      const printed = column === "channel" ? column : `"${column}"`;
      const nonblank = String.raw`${printed} ~ '[^ \t\n\r\f\v]'::text`;
      expect(byName[name]!.definition, name).toBe(
        nullable ? `CHECK (((${printed} IS NULL) OR (${nonblank})))` : `CHECK ((${nonblank}))`,
      );
    }

    const indexes = await owner.prisma.$queryRaw<Array<{ indexname: string; indexdef: string }>>`
      SELECT indexname, indexdef FROM pg_indexes
      WHERE schemaname = 'public' AND tablename = 'goal_outbox' ORDER BY indexname`;
    expect(indexes.map((index) => index.indexname)).toEqual([
      "goal_outbox_due_idx",
      "goal_outbox_pkey",
    ]);
    const defs = Object.fromEntries(indexes.map((index) => [index.indexname, index.indexdef]));
    expect(defs.goal_outbox_pkey).toMatch(
      /^CREATE UNIQUE INDEX goal_outbox_pkey ON public\.goal_outbox USING btree \("goalId", "deliveryKey", "recipientKey", channel\)$/,
    );
    expect(defs.goal_outbox_due_idx).toMatch(
      /^CREATE INDEX goal_outbox_due_idx ON public\.goal_outbox USING btree \("notBefore", "goalId"\) WHERE \(state = ANY \(ARRAY\['pending'::text, 'deferred'::text\]\)\)$/,
    );

    const policies = await owner.prisma.$queryRaw<
      Array<{
        policyname: string;
        cmd: string;
        permissive: string;
        qual: string;
        with_check: string | null;
      }>
    >`
      SELECT policyname, cmd, permissive, qual, with_check FROM pg_policies
      WHERE schemaname = 'public' AND tablename = 'goal_outbox' ORDER BY policyname`;
    expect(
      policies.map(({ policyname, cmd, permissive, with_check }) => ({
        policyname,
        cmd,
        permissive,
        with_check,
      })),
    ).toEqual([
      {
        policyname: "goal_outbox_no_delete",
        cmd: "DELETE",
        permissive: "RESTRICTIVE",
        with_check: null,
      },
      {
        policyname: "goal_outbox_read",
        cmd: "SELECT",
        permissive: "PERMISSIVE",
        with_check: null,
      },
      {
        policyname: "goal_outbox_system",
        cmd: "ALL",
        permissive: "PERMISSIVE",
        with_check: null,
      },
    ]);
    const policyOf = Object.fromEntries(policies.map((policy) => [policy.policyname, policy]));
    expect(policyOf.goal_outbox_no_delete!.qual).toMatch(/\bfalse\b/);
    expect(policyOf.goal_outbox_system!.qual).toBe("( SELECT app_rls_bypass() AS app_rls_bypass)");
    expect(policyOf.goal_outbox_read!.qual).toMatch(
      /^\(EXISTS \( SELECT 1\s+FROM goals g\s+WHERE \(g\.id = goal_outbox\."goalId"\)\)\)$/,
    );

    const [rls] = await owner.prisma.$queryRaw<Array<{ relrowsecurity: boolean }>>`
      SELECT relrowsecurity FROM pg_class
      WHERE relnamespace = 'public'::regnamespace AND relname = 'goal_outbox'`;
    expect(rls).toEqual({ relrowsecurity: true });
    // The freeze guard is the one user trigger of the table, bound to its trigger function.
    const triggers = await owner.prisma.$queryRaw<Array<{ tgname: string; definition: string }>>`
      SELECT tgname, pg_get_triggerdef(oid) AS definition FROM pg_trigger
      WHERE tgrelid = 'public.goal_outbox'::regclass AND NOT tgisinternal
      ORDER BY tgname`;
    expect(triggers).toEqual([
      {
        tgname: "goal_delivery_change",
        definition:
          "CREATE TRIGGER goal_delivery_change AFTER INSERT OR DELETE OR UPDATE OF state ON public.goal_outbox FOR EACH ROW EXECUTE FUNCTION notify_goal_member()",
      },
      {
        tgname: "goal_outbox_binding_is_frozen",
        definition:
          "CREATE TRIGGER goal_outbox_binding_is_frozen BEFORE UPDATE ON public.goal_outbox FOR EACH ROW EXECUTE FUNCTION goal_outbox_binding_is_frozen()",
      },
    ]);
    const functions = await owner.prisma.$queryRaw<Array<{ proname: string }>>`
      SELECT proname FROM pg_proc
      WHERE proname = 'goal_outbox_binding_is_frozen' AND prorettype = 'trigger'::regtype`;
    expect(functions).toEqual([{ proname: "goal_outbox_binding_is_frozen" }]);
    // The function runs from its trigger only: the runtime login does not hold EXECUTE on it.
    expect(
      await prisma.$queryRawUnsafe<Array<{ allowed: boolean }>>(
        `SELECT has_function_privilege(current_user, 'goal_outbox_binding_is_frozen()', 'EXECUTE') AS allowed`,
      ),
    ).toEqual([{ allowed: false }]);

    // The runtime login reads, stages and moves a delivery. Provisioning grants the commands on
    // every public table of the schema, so removing a delivery is held by the restrictive policy
    // tried below; TRUNCATE, which skips row policies, and the privileges over the table's own
    // rules are not granted at all.
    const [privileges] = await prisma.$queryRaw<Record<string, boolean>[]>`
      SELECT has_table_privilege(current_user, 'goal_outbox', 'SELECT') AS "select",
             has_table_privilege(current_user, 'goal_outbox', 'INSERT') AS "insert",
             has_table_privilege(current_user, 'goal_outbox', 'UPDATE') AS "update",
             has_table_privilege(current_user, 'goal_outbox', 'TRUNCATE') AS "truncate",
             has_table_privilege(current_user, 'goal_outbox', 'REFERENCES') AS "references",
             has_table_privilege(current_user, 'goal_outbox', 'TRIGGER') AS "trigger"`;
    expect(privileges).toEqual({
      select: true,
      insert: true,
      update: true,
      truncate: false,
      references: false,
      trigger: false,
    });
  });

  it("keeps the owner's copy and the chat's copy of one result as two rows and finds each by its recipient", async () => {
    const goalId = await addGoal("success");
    const runId = await addRun("success");
    const batchId = await addBatch(goalId, "b1", runId);
    // The action that authorizes the send to the chat: approved on its card, then bound to the
    // effect of the batch's run, as a real send leaves it.
    const actionId = await addAction(goalId, "a1", batchId);
    await system.$executeRaw`UPDATE "goal_actions" SET "state" = 'sending',
      "effectId" = ${await addEffect("success", runId)}
      WHERE "goalId" = ${goalId} AND "actionId" = ${actionId}`;
    const ownerCopy = delivery(to(goalId, "report@2", ada.userId, IN_APP), {
      bodyRef: "artifact:report-2",
    });
    const chatCopy = delivery(to(goalId, "report@2", ROOM, EXTERNAL), {
      actionId,
      bodyRef: "artifact:report-2",
    });
    await insertRow(system, ownerCopy);
    await insertRow(system, chatCopy);

    // Each staged on its own, committed, and read back from a second connection by its own
    // destination: the chat's copy under its action, the owner's without one.
    expect(await byKey(chatCopy)).toEqual([chatCopy]);
    expect(await byKey(ownerCopy)).toEqual([ownerCopy]);
    expect(await byKey(to(goalId, "report@2", bea.userId, IN_APP))).toEqual([]);
    expect(await stored(goalId)).toEqual([chatCopy, ownerCopy]);
  });

  it("refuses a replayed delivery on the key and keeps another recipient, channel or result as its own row", async () => {
    const goalId = await addGoal("replay");
    const first = delivery(to(goalId, "report@2", ada.userId, IN_APP));
    await insertRow(system, first);
    // Staged again with other content, the same delivery is not added a second time: the key
    // refuses it, and the first row stays as it was staged.
    const replay = delivery(to(goalId, "report@2", ada.userId, IN_APP), {
      payloadHash: "hash-rewritten",
      state: "cancelled",
      bodyRef: "artifact:other",
    });
    await expect(insertRow(system, replay)).rejects.toSatisfy(
      rawRefused("23505", /goal_outbox_pkey/),
    );
    // A sender that steps aside on the key adds nothing and writes over nothing.
    const [statement, params] = insertion(replay);
    await expect(
      system.$executeRawUnsafe(
        `${statement} ON CONFLICT ("goalId", "deliveryKey", "recipientKey", "channel") DO NOTHING`,
        ...params,
      ),
    ).resolves.toBe(0);
    expect(await stored(goalId)).toEqual([first]);

    // The same result to another recipient, the same result on another channel, and another
    // result to the same recipient are other deliveries.
    const mate = delivery(to(goalId, "report@2", bea.userId, IN_APP));
    const summary = delivery(to(goalId, "summary@1", ada.userId, IN_APP));
    const pushed = delivery(to(goalId, "report@2", ada.userId, "push"), { notBefore: LATER });
    for (const row of [mate, summary, pushed]) await insertRow(system, row);
    expect(await stored(goalId)).toEqual([first, mate, summary, pushed]);
    expect(await byKey(pushed)).toEqual([pushed]);
    // A replay of the first row is still refused with the other three around it.
    await expect(insertRow(system, replay)).rejects.toSatisfy(
      rawRefused("23505", /goal_outbox_pkey/),
    );
    expect(await stored(goalId)).toHaveLength(4);
  });

  it("refuses a send to a chat that has no valid action and leaves nothing of the failed transaction", async () => {
    const goalId = await addGoal("no-action");
    const batchId = await addBatch(goalId, "b1");
    // A send that leaves the product names no action at all,
    await expect(
      insertRow(system, delivery(to(goalId, "report@2", ROOM, EXTERNAL))),
    ).rejects.toSatisfy(rawRefused("23514", /goal_outbox_external_check/));
    // or names an action that no row of the goal's actions has.
    const unfound = delivery(to(goalId, "report@2", ROOM, EXTERNAL), { actionId: "a-missing" });
    await expect(insertRow(system, unfound)).rejects.toSatisfy(
      rawRefused("23503", /goal_outbox_goalId_actionId_fkey/),
    );
    expect(await stored(goalId)).toEqual([]);

    // The owner's copy and the chat's copy are staged in one transaction of the runtime login's
    // system context. The second write fails, and the rollback takes the first with it.
    const ownerCopy = delivery(to(goalId, "report@2", ada.userId, IN_APP));
    const failed = await runAsSystem(reason, () => runtime.pool.connect());
    try {
      await failed.query("BEGIN");
      await failed.query(...insertion(ownerCopy));
      await expect(
        failed.query(...insertion({ ...unfound, actionId: `${batchId}-no-action` })),
      ).rejects.toSatisfy(pooledRefused("23503", /goal_outbox_goalId_actionId_fkey/));
      await failed.query("ROLLBACK");
    } finally {
      failed.release();
    }
    expect(await stored(goalId)).toEqual([]);

    // Staged again under an approved action of its own goal, the same two writes commit
    // together and read back from a second connection.
    const actionId = await addAction(goalId, "a1", batchId);
    const chatCopy = delivery(to(goalId, "report@2", ROOM, EXTERNAL), { actionId });
    const staged = await runAsSystem(reason, () => runtime.pool.connect());
    try {
      await staged.query("BEGIN");
      await staged.query(...insertion(ownerCopy));
      await staged.query(...insertion(chatCopy));
      await staged.query("COMMIT");
    } finally {
      staged.release();
    }
    expect(await stored(goalId)).toEqual([chatCopy, ownerCopy]);
  });

  it("refuses a send that cites the action of another goal, and keeps the goal's own records as they were", async () => {
    const first = await addGoal("foreign-first");
    const firstBatch = await addBatch(first, "b1", await addRun("foreign-first"));
    const second = await addGoal("foreign-second");
    const secondBatch = await addBatch(second, "b1", await addRun("foreign-second"));
    // An approved action under each goal; only a goal's own action may send its result.
    const own = await addAction(first, "a1", firstBatch);
    const foreign = await addAction(second, "a2", secondBatch);
    const ownerCopy = delivery(to(first, "report@2", ada.userId, IN_APP));
    await insertRow(system, ownerCopy);

    // The fault the card names: the chat's copy of the first goal's result cites the second
    // goal's legitimate action. The composite key refuses it.
    await expect(
      insertRow(system, delivery(to(first, "report@2", ROOM, EXTERNAL), { actionId: foreign })),
    ).rejects.toSatisfy(rawRefused("23503", /goal_outbox_goalId_actionId_fkey/));
    // The first goal keeps only the record of its original channel, and the second keeps none.
    expect(destinations(await stored(first))).toEqual([
      { deliveryKey: "report@2", recipientKey: ada.userId, channel: IN_APP },
    ]);
    expect(await stored(second)).toEqual([]);

    // Restored: the owner's copy needs no action, for this result and for another, and the
    // chat's copy under the goal's own action is staged.
    const summary = delivery(to(first, "summary@1", ada.userId, IN_APP));
    const chatCopy = delivery(to(first, "report@2", ROOM, EXTERNAL), { actionId: own });
    await insertRow(system, summary);
    await insertRow(system, chatCopy);
    expect(await stored(first)).toEqual([chatCopy, ownerCopy, summary]);

    // A stored send is never moved to another action, not even to the other goal's, and never
    // loses the one it names: the freeze guard refuses the change before any key or check on
    // the row would judge it.
    for (const actionId of [foreign, null]) {
      await expect(move(chatCopy, { actionId })).rejects.toSatisfy(
        rawRefused("P0001", /keeps the destination, action and content it was staged with/),
      );
    }
    expect(await byKey(chatCopy)).toEqual([chatCopy]);

    // What a valid action means at the table: the action exists and belongs to the goal.
    // Whether it was approved is the writer's check (TASK-0083 stageDeliveryIn), so a send
    // citing a pending action of its own goal is a row the key accepts; a notice on another
    // channel names no action at all.
    const waiting = await addAction(first, "a9", firstBatch, false);
    const pendingSend = delivery(to(first, "report@3", ROOM, EXTERNAL), { actionId: waiting });
    await insertRow(system, pendingSend);
    expect(await byKey(pendingSend)).toEqual([pendingSend]);
    const notice = delivery(to(first, "notice@1", ada.userId, "inbox"), {
      state: "deferred",
      notBefore: LATER,
    });
    await insertRow(system, notice);
    expect(await byKey(notice)).toEqual([notice]);
  });

  it("keeps the destination, the action and the content a delivery was staged with, and lets only its outcome move", async () => {
    const goalId = await addGoal("frozen");
    const otherGoal = await addGoal("frozen-other");
    const batchId = await addBatch(goalId, "b1");
    const actionId = await addAction(goalId, "a1", batchId);
    const otherActionId = await addAction(goalId, "a2", batchId);
    const chatCopy = delivery(to(goalId, "report@2", ROOM, EXTERNAL), {
      actionId,
      bodyRef: "artifact:report-2",
      generation: 3n,
    });
    const ownerCopy = delivery(to(goalId, "report@2", ada.userId, IN_APP));
    await insertRow(system, chatCopy);
    await insertRow(system, ownerCopy);
    const refused = rawRefused(
      "P0001",
      /A goal outbox delivery keeps the destination, action and content it was staged with/,
    );

    // A sender in a system context cannot move the send to another recipient or channel, under
    // another result key or goal, nor swap its action or rewrite what it says. One column at a
    // time, so each is held on its own.
    for (const [name, set] of [
      ["recipient", { recipientKey: "room-b" }],
      ["channel", { channel: "chat" }],
      ["key", { deliveryKey: "summary@9" }],
      ["goal", { goalId: otherGoal }],
      ["action", { actionId: otherActionId }],
      ["action dropped", { actionId: null }],
      ["generation", { generation: 4n }],
      ["grant epoch", { grantEpoch: 2n }],
      ["digest", { payloadHash: "hash-rewritten" }],
      ["body", { bodyRef: "artifact:other" }],
    ] as const) {
      await expect(move(chatCopy, set), name).rejects.toSatisfy(refused);
      expect(await stored(goalId)).toEqual([chatCopy, ownerCopy]);
      expect(await stored(otherGoal)).toEqual([]);
    }
    expect(await byKey(chatCopy)).toEqual([chatCopy]);
    expect(await stored(otherGoal)).toEqual([]);

    await expect(move(ownerCopy, { goalId: otherGoal, recipientKey: ROOM })).rejects.toSatisfy(
      refused,
    );
    expect(await stored(goalId)).toEqual([chatCopy, ownerCopy]);
    expect(await stored(otherGoal)).toEqual([]);

    // The table owner may write any table, so only the trigger stands between it and a rewrite:
    // it guards every destination and content column, of the owner's copy as of the chat's.
    for (const [column, value] of [
      ["goalId", otherGoal],
      ["deliveryKey", "summary@9"],
      ["recipientKey", ROOM],
      ["channel", EXTERNAL],
      ["generation", "4"],
      ["grantEpoch", "2"],
      ["actionId", otherActionId],
      ["bodyRef", "artifact:other"],
      ["payloadHash", "hash-rewritten"],
    ] as const) {
      await expect(
        owner.prisma.$executeRawUnsafe(
          `UPDATE "goal_outbox" SET "${column}" = $1
           WHERE "goalId" = $2 AND "deliveryKey" = $3 AND "recipientKey" = $4 AND "channel" = $5`,
          value,
          ownerCopy.goalId,
          ownerCopy.deliveryKey,
          ownerCopy.recipientKey,
          ownerCopy.channel,
        ),
        column,
      ).rejects.toSatisfy(refused);
      expect(await stored(goalId)).toEqual([chatCopy, ownerCopy]);
      expect(await stored(otherGoal)).toEqual([]);
    }
    expect(await byKey(ownerCopy)).toEqual([ownerCopy]);

    // An upsert on the primary key that would move the stored row reaches the same row trigger.
    const [statement, params] = insertion(ownerCopy);
    await expect(
      system.$executeRawUnsafe(
        `${statement} ON CONFLICT ("goalId", "deliveryKey", "recipientKey", "channel") DO UPDATE SET "recipientKey" = $${params.length + 1}`,
        ...params,
        ROOM,
      ),
    ).rejects.toSatisfy(refused);
    expect(await stored(goalId)).toEqual([chatCopy, ownerCopy]);

    // What moves is how the delivery ends: its state, attempts, lease and receipt, and the time
    // a deferred delivery is due.
    await expect(
      move(chatCopy, { state: "sending", attempt: 1n, leaseUntil: LEASE }),
    ).resolves.toBe(1);
    await expect(
      move(chatCopy, { state: "accepted", leaseUntil: null, receiptRef: "r-1" }),
    ).resolves.toBe(1);
    await expect(move(ownerCopy, { state: "deferred", notBefore: LATER })).resolves.toBe(1);
    expect(await byKey(chatCopy)).toEqual([
      { ...chatCopy, state: "accepted", attempt: 1n, receiptRef: "r-1" },
    ]);
    expect(await byKey(ownerCopy)).toEqual([{ ...ownerCopy, state: "deferred", notBefore: LATER }]);
  });

  it("cascades a goal rename to its deliveries without changing their destination, action or content", async () => {
    const emptyGoal = await addGoal("rename-empty");
    const privateGoal = await addGoal("rename-private");
    const privateCopy = delivery(to(privateGoal, "report@2", ada.userId, IN_APP));
    await insertRow(system, privateCopy);

    const goalId = await addGoal("rename-with-action");
    const actionId = await addAction(goalId, "a1", await addBatch(goalId, "b1"));
    await insertRow(system, delivery(to(goalId, "report@2", ada.userId, IN_APP)));
    await insertRow(
      system,
      delivery(to(goalId, "report@2", ROOM, EXTERNAL), {
        actionId,
        bodyRef: "artifact:report-2",
        generation: 3n,
        grantEpoch: 2n,
      }),
    );

    for (const id of [emptyGoal, privateGoal]) {
      const before = await stored(id);
      const renamed = `${id}-renamed`;
      await expect(
        runAsSystem(reason, () =>
          owner.prisma.$executeRawUnsafe(
            'UPDATE "goals" SET "id" = $1 WHERE "id" = $2',
            renamed,
            id,
          ),
        ),
        id,
      ).resolves.toBe(1);
      const moved = before.map((row) => ({ ...row, goalId: renamed }));
      // Read through the runtime pool after the owner's statement commits.
      const rows = await system.$queryRawUnsafe<Delivery[]>(
        `SELECT ${selected} FROM "goal_outbox" WHERE "goalId" IN ($1, $2)`,
        id,
        renamed,
      );
      expect(rows.sort(byOrder)).toEqual(moved);
    }

    // A goal that has actions is not renamed at all: the action's own binding, from an earlier
    // migration, keeps the goal it was written under. The refusal leaves everything as it was.
    const renamed = `${goalId}-renamed`;
    const before = await stored(goalId);
    await expect(
      runAsSystem(reason, () =>
        owner.prisma.$executeRawUnsafe(
          'UPDATE "goals" SET "id" = $1 WHERE "id" = $2',
          renamed,
          goalId,
        ),
      ),
    ).rejects.toSatisfy(rawRefused("P0001", /A goal action keeps the binding it was written with/));
    expect(await stored(goalId)).toEqual(before);
    expect(await stored(renamed)).toEqual([]);
    expect(await system.goal.count({ where: { id: renamed } })).toBe(0);

    // With that earlier binding set aside for one rolled-back transaction, the same rename carries
    // the action's delivery too: its goal changes and nothing else, and it still names its action.
    const moved = before.map((row) => ({ ...row, goalId: renamed }));
    // A pooled connection reads counts and times as text; compare them as text.
    const plain = (row: Delivery) => ({
      ...row,
      generation: String(row.generation),
      grantEpoch: String(row.grantEpoch),
      attempt: String(row.attempt),
      notBefore: new Date(row.notBefore).toISOString(),
      leaseUntil: row.leaseUntil === null ? null : new Date(row.leaseUntil).toISOString(),
    });
    const held = await barrierClient();
    try {
      await held.query("BEGIN");
      await held.query('ALTER TABLE "goal_actions" DISABLE TRIGGER goal_action_binding_is_frozen');
      await held.query('UPDATE "goals" SET "id" = $1 WHERE "id" = $2', [renamed, goalId]);
      const { rows: carried } = await held.query<Delivery>(
        `SELECT ${selected} FROM "goal_outbox" WHERE "goalId" IN ($1, $2)`,
        [goalId, renamed],
      );
      expect(carried.map(plain).sort(byOrder)).toEqual(moved.map(plain));
      const { rows: actions } = await held.query<{ goalId: string; actionId: string }>(
        'SELECT "goalId", "actionId" FROM "goal_actions" WHERE "goalId" IN ($1, $2) AND "actionId" = $3',
        [goalId, renamed, actionId],
      );
      expect(actions).toEqual([{ goalId: renamed, actionId }]);
      await held.query("ROLLBACK");
    } finally {
      held.release();
    }
    expect(await stored(goalId)).toEqual(before);
    expect(await stored(renamed)).toEqual([]);

    // After a rename, a direct move of a delivery to another goal is still refused.
    const settled = `${privateGoal}-renamed`;
    const kept = await stored(settled);
    await expect(
      move(to(settled, "report@2", ada.userId, IN_APP), { goalId: `${emptyGoal}-renamed` }),
    ).rejects.toSatisfy(
      rawRefused(
        "P0001",
        /A goal outbox delivery keeps the destination, action and content it was staged with/,
      ),
    );
    expect(await stored(settled)).toEqual(kept);
    expect(await stored(`${emptyGoal}-renamed`)).toEqual([]);
  });

  it("rejects a direct rebind nested inside another trigger and rolls back the goal update", async () => {
    const goalId = await addGoal("nested-rebind");
    const otherGoal = await addGoal("nested-rebind-target");
    const row = delivery(to(goalId, "report@2", ada.userId, IN_APP));
    await insertRow(system, row);
    const name = `outbox_test_rebind_${suffix.replaceAll("-", "")}`;
    const client = await barrierClient();
    try {
      // Keep the fixture DDL scoped to this transaction, including on assertion failure.
      await client.query("BEGIN");
      await client.query(`CREATE FUNCTION "${name}"() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
          UPDATE "goal_outbox" SET "goalId" = TG_ARGV[0] WHERE "goalId" = OLD."id";
          RETURN NEW;
        END;
      $$`);
      await client.query(`CREATE TRIGGER "${name}" AFTER UPDATE OF "phase" ON "goals"
        FOR EACH ROW EXECUTE FUNCTION "${name}"('${otherGoal}')`);
      await expect(
        client.query('UPDATE "goals" SET "phase" = $1 WHERE "id" = $2', ["paused", goalId]),
      ).rejects.toSatisfy(
        pooledRefused(
          "P0001",
          /A goal outbox delivery keeps the destination, action and content it was staged with/,
        ),
      );
    } finally {
      try {
        await client.query("ROLLBACK");
      } finally {
        client.release();
      }
    }
    expect(await byKey(row)).toEqual([row]);
    expect(await stored(otherGoal)).toEqual([]);
    expect(await system.$queryRaw`SELECT "phase" FROM "goals" WHERE "id" = ${goalId}`).toEqual([
      { phase: "idle" },
    ]);
  });

  it("keeps a send under a lease and an acceptance under a receipt, on staging and on every later move", async () => {
    const goalId = await addGoal("states");
    const staged = (deliveryKey: string, extra: Partial<Delivery> = {}) =>
      delivery(to(goalId, deliveryKey, ada.userId, IN_APP), extra);

    // Staged outside the rules: an unknown state, a send no lease holds, an acceptance no
    // receipt shows, a number out of its range, and a delivery with no time it is due.
    for (const [deliveryKey, extra, check] of [
      ["paused", { state: "paused" }, /goal_outbox_state_check/],
      ["unheld", { state: "sending" }, /goal_outbox_sending_check/],
      ["unshown", { state: "accepted" }, /goal_outbox_receipt_check/],
      ["unproved", { state: "confirmed" }, /goal_outbox_receipt_check/],
      ["generation", { generation: 0n }, /goal_outbox_generation_check/],
      ["grant", { grantEpoch: 0n }, /goal_outbox_grantEpoch_check/],
      ["attempt", { attempt: -1n }, /goal_outbox_attempt_check/],
    ] as const) {
      await expect(insertRow(system, staged(deliveryKey, extra)), deliveryKey).rejects.toSatisfy(
        rawRefused("23514", check),
      );
    }
    await expect(
      system.$executeRawUnsafe(
        `INSERT INTO "goal_outbox"
           ("goalId", "deliveryKey", "recipientKey", "channel", "generation", "grantEpoch",
            "payloadHash", "state")
         VALUES ($1, 'no-due', $2, 'private', 1, 1, 'hash-no-due', 'pending')`,
        goalId,
        ada.userId,
      ),
    ).rejects.toSatisfy(rawRefused("23502", /"notBefore"/));
    expect(await stored(goalId)).toEqual([]);

    // Staged within them: each of the eight states, with the lease that holds the send and the
    // receipt the channel gave, and 64-bit numbers kept whole.
    const frozen = { generation: 2n ** 40n + 1n, grantEpoch: 2n ** 63n - 1n };
    const rows = [
      staged("pending", frozen),
      staged("deferred", { ...frozen, state: "deferred", notBefore: LATER }),
      staged("sending", { ...frozen, state: "sending", attempt: 1n, leaseUntil: LEASE }),
      staged("accepted", { ...frozen, state: "accepted", attempt: 1n, receiptRef: "r-accepted" }),
      staged("confirmed", {
        ...frozen,
        state: "confirmed",
        attempt: 1n,
        receiptRef: "r-confirmed",
      }),
      staged("cancelled", { ...frozen, state: "cancelled" }),
      staged("uncertain", { ...frozen, state: "uncertain", attempt: 2n, leaseUntil: LEASE }),
      staged("failed", { ...frozen, state: "failed", attempt: 3n }),
    ];
    for (const row of rows) await insertRow(system, row);
    expect(await stored(goalId)).toEqual([...rows].sort(byOrder));

    // Moved outside the rules, a delivery stays as it was staged.
    const moved = staged("moved", frozen);
    await insertRow(system, moved);
    for (const [set, check] of [
      [{ state: "sending", attempt: 1n }, /goal_outbox_sending_check/],
      [{ state: "accepted", attempt: 1n }, /goal_outbox_receipt_check/],
      [{ state: "failed", attempt: -1n }, /goal_outbox_attempt_check/],
      [{ state: "paused" }, /goal_outbox_state_check/],
    ] as const) {
      await expect(move(moved, set)).rejects.toSatisfy(rawRefused("23514", check));
    }
    expect(await byKey(moved)).toEqual([moved]);

    // Moved within them, each step committed and read back from a second connection: a send
    // held under a lease, an acceptance the lease has ended for and the receipt shows, and the
    // confirmation that keeps the receipt.
    await expect(move(moved, { state: "sending", attempt: 1n, leaseUntil: LEASE })).resolves.toBe(
      1,
    );
    expect(await byKey(moved)).toEqual([
      { ...moved, state: "sending", attempt: 1n, leaseUntil: LEASE },
    ]);
    await expect(
      move(moved, { state: "accepted", leaseUntil: null, receiptRef: "r-1" }),
    ).resolves.toBe(1);
    expect(await byKey(moved)).toEqual([
      { ...moved, state: "accepted", attempt: 1n, receiptRef: "r-1" },
    ]);
    await expect(move(moved, { state: "confirmed", receiptRef: null })).rejects.toSatisfy(
      rawRefused("23514", /goal_outbox_receipt_check/),
    );
    await expect(move(moved, { state: "confirmed" })).resolves.toBe(1);
    // What the channel never proved can end as uncertain, and then keeps no receipt to show.
    await expect(move(moved, { state: "uncertain", receiptRef: null })).resolves.toBe(1);
    expect(await byKey(moved)).toEqual([{ ...moved, state: "uncertain", attempt: 1n }]);
  });

  it("refuses blank text in place of a destination, a channel, a digest, a body reference or a receipt", async () => {
    const goalId = await addGoal("blank");
    for (const [column, check] of [
      ["deliveryKey", /goal_outbox_deliveryKey_check/],
      ["recipientKey", /goal_outbox_recipientKey_check/],
      ["channel", /goal_outbox_channel_check/],
      ["payloadHash", /goal_outbox_payloadHash_check/],
      ["bodyRef", /goal_outbox_bodyRef_check/],
      ["receiptRef", /goal_outbox_receiptRef_check/],
    ] as const) {
      for (const blank of ["", "  ", "   ", "\t", "\n", "\r", "\f", "\v", " \t\r\n", "\r\n\f\v"]) {
        await expect(
          insertRow(
            system,
            delivery(to(goalId, "report@2", ada.userId, IN_APP), { [column]: blank }),
          ),
          `${column} ${JSON.stringify(blank)}`,
        ).rejects.toSatisfy(rawRefused("23514", check));
      }
    }
    expect(await stored(goalId)).toEqual([]);

    // The same on a move: a receipt is a value or absent, never blank.
    const row = delivery(to(goalId, "report@2", ada.userId, IN_APP));
    await insertRow(system, row);
    await expect(move(row, { receiptRef: "  " })).rejects.toSatisfy(
      rawRefused("23514", /goal_outbox_receiptRef_check/),
    );
    expect(await byKey(row)).toEqual([row]);
    await expect(move(row, { receiptRef: "\t" })).rejects.toSatisfy(
      rawRefused("23514", /goal_outbox_receiptRef_check/),
    );
    expect(await byKey(row)).toEqual([row]);

    const exact = delivery(to(goalId, " report@2 ", "a\tb", " private "), {
      bodyRef: " body\tref ",
      payloadHash: " hash\tvalue ",
      receiptRef: " receipt\tref ",
    });
    await expect(insertRow(system, exact)).resolves.toBe(1);
    expect(await byKey(exact)).toEqual([exact]);
  });

  it("lets a member read only her own goal's deliveries, and takes no write from the request role", async () => {
    const ownGoal = await addGoal("rls-own");
    const mateGoal = await addGoal("rls-mate", beaChat, bea);
    const awayGoal = await addGoal("rls-away", away, awayMember);
    const actionId = await addAction(ownGoal, "a1", await addBatch(ownGoal, "b1"));
    const ownChat = delivery(to(ownGoal, "report@2", ROOM, EXTERNAL), { actionId });
    const ownCopy = delivery(to(ownGoal, "report@2", ada.userId, IN_APP));
    const mateCopy = delivery(to(mateGoal, "report@2", bea.userId, IN_APP));
    const awayCopy = delivery(to(awayGoal, "report@2", ada.userId, IN_APP));
    // A system context is the only writer: the request role has no insert policy.
    await runAsSystem(reason, async () => {
      for (const row of [ownChat, ownCopy, mateCopy, awayCopy]) await insertRow(prisma, row);
    });

    const visible = (tenant: { spaceId: string; userId: string }, goalId: string) =>
      runAsTenant(tenant, () =>
        prisma.$queryRawUnsafe<Array<{ deliveryKey: string; recipientKey: string }>>(
          `SELECT "deliveryKey", "recipientKey" FROM "goal_outbox"
           WHERE "goalId" = $1 ORDER BY "channel" ASC`,
          goalId,
        ),
      );
    // Both of her goal's deliveries, by the destination of each.
    expect(await visible(as(ada), ownGoal)).toEqual([
      { deliveryKey: "report@2", recipientKey: ROOM },
      { deliveryKey: "report@2", recipientKey: ada.userId },
    ]);
    expect(await visible(as(bea), ownGoal)).toEqual([]);
    expect(await visible(as(ada), mateGoal)).toEqual([]);
    expect(await visible(as(bea), mateGoal)).toEqual([
      { deliveryKey: "report@2", recipientKey: bea.userId },
    ]);
    // The same member in another Space of hers is another tenant to these deliveries.
    const elsewhere = { spaceId: otherSpace, userId: ada.userId };
    expect(await visible(elsewhere, awayGoal)).toEqual([
      { deliveryKey: "report@2", recipientKey: ada.userId },
    ]);
    expect(await visible(elsewhere, ownGoal)).toEqual([]);
    expect(await visible(as(ada), awayGoal)).toEqual([]);

    // No row is visible without a context, straight from the table.
    expect(
      await prisma.$queryRawUnsafe<Array<{ count: number }>>(
        `SELECT count(*)::int AS count FROM "goal_outbox" WHERE "goalId" = $1`,
        ownGoal,
      ),
    ).toEqual([{ count: 0 }]);

    // A tenant plain INSERT is refused by row security, for its own goal and for another's.
    const staged = delivery(to(ownGoal, "summary@1", ada.userId, IN_APP));
    await expect(runAsTenant(as(ada), () => insertRow(prisma, staged))).rejects.toSatisfy(
      rawRefused("42501", /row-level security/),
    );
    await expect(runAsTenant(as(bea), () => insertRow(prisma, staged))).rejects.toSatisfy(
      rawRefused("42501", /row-level security/),
    );
    // An upsert is refused the same way: the write is judged before any conflict is resolved.
    const [stagedSql, stagedParams] = insertion(staged);
    await expect(
      runAsTenant(as(ada), () =>
        prisma.$executeRawUnsafe(
          `${stagedSql} ON CONFLICT ("goalId", "deliveryKey", "recipientKey", "channel") DO UPDATE SET "state" = 'failed'`,
          ...stagedParams,
        ),
      ),
    ).rejects.toSatisfy(rawRefused("42501", /row-level security/));
    // Her session's update and delete reach no row, so the deliveries stay as staged.
    for (const write of [
      () =>
        runAsTenant(as(ada), () =>
          prisma.$executeRawUnsafe(
            `UPDATE "goal_outbox" SET "state" = 'cancelled' WHERE "goalId" = $1`,
            ownGoal,
          ),
        ),
      () =>
        runAsTenant(as(ada), () =>
          prisma.$executeRawUnsafe(`DELETE FROM "goal_outbox" WHERE "goalId" = $1`, ownGoal),
        ),
    ]) {
      await expect(write()).resolves.toBe(0);
    }
    // Without any context, an update or a delete straight from the runtime login reaches no row
    // either: no policy shows it one.
    for (const statement of [
      `UPDATE "goal_outbox" SET "state" = 'cancelled' WHERE "goalId" = $1`,
      `DELETE FROM "goal_outbox" WHERE "goalId" = $1`,
    ]) {
      await expect(prisma.$executeRawUnsafe(statement, ownGoal)).resolves.toBe(0);
    }
    expect(await stored(ownGoal)).toEqual([ownChat, ownCopy]);
  });

  it("hides a goal's deliveries from its member once the chat anchor or the membership binding is gone", async () => {
    const readable = (tenant: { spaceId: string; userId: string }, goalId: string) =>
      runAsTenant(tenant, () =>
        prisma.$queryRawUnsafe<Array<{ deliveryKey: string }>>(
          `SELECT "deliveryKey" FROM "goal_outbox" WHERE "goalId" = $1`,
          goalId,
        ),
      );
    // A goal whose private chat is gone is no longer readable through the request role, while
    // its delivery row itself stays.
    const chat = await newChat(ada);
    const anchored = await addGoal("anchor-gone", chat, ada);
    await insertRow(system, delivery(to(anchored, "report@2", ada.userId, IN_APP)));
    expect(await readable(as(ada), anchored)).toEqual([{ deliveryKey: "report@2" }]);
    await system.thread.delete({ where: { id: chat.threadId } });
    expect(await readable(as(ada), anchored)).toEqual([]);
    expect(await stored(anchored)).toHaveLength(1);

    // A goal whose member instance no longer exists is hidden the same way.
    const deeGoal = await addGoal("member-gone", deeChat, dee);
    await insertRow(system, delivery(to(deeGoal, "report@2", ada.userId, IN_APP)));
    expect(await readable(as(dee), deeGoal)).toEqual([{ deliveryKey: "report@2" }]);
    await system.spaceMember.delete({ where: { id: dee.membershipId } });
    expect(await readable(as(dee), deeGoal)).toEqual([]);
    expect(await stored(deeGoal)).toHaveLength(1);
  });

  it("ignores a bypass that a tenant session turns on itself, without the key", async () => {
    const ownGoal = await addGoal("bypass-own");
    const mateGoal = await addGoal("bypass-mate", beaChat, bea);
    await insertRow(system, delivery(to(ownGoal, "report@2", ada.userId, IN_APP)));
    await insertRow(system, delivery(to(mateGoal, "report@2", bea.userId, IN_APP)));

    const client = await runtime.pool.connect();
    try {
      for (const keyGuess of ["", "guess"]) {
        await client.query(
          "SELECT set_config('app.space_id', $1, false), set_config('app.user_id', $2, false), set_config('app.rls_bypass', 'on', false), set_config('app.rls_bypass_key', $3, false)",
          [space, ada.userId, keyGuess],
        );
        // Straight from the table: a join to goals would hide behind that table's own policies.
        const visible = await client.query<{ count: number }>(
          `SELECT count(*)::int AS count FROM "goal_outbox"`,
        );
        const own = await client.query<{ count: number }>(
          `SELECT count(*)::int AS count FROM "goal_outbox" o
           JOIN "goals" g ON g.id = o."goalId" WHERE g."ownerId" = $1`,
          [ada.userId],
        );
        // Hers to read, and not one delivery more: the key is what a bypass needs.
        expect(own.rows[0]!.count, keyGuess).toBeGreaterThan(0);
        expect(visible.rows[0]!.count, keyGuess).toBe(own.rows[0]!.count);
        await expect(
          client.query(
            `INSERT INTO "goal_outbox"
               ("goalId", "deliveryKey", "recipientKey", "channel", "generation", "grantEpoch",
                "payloadHash", "notBefore", "state")
             VALUES ($1, 'report@3', $2, 'private', 1, 1, 'hash-report@3', $3, 'pending')`,
            [mateGoal, bea.userId, DUE],
          ),
          keyGuess,
        ).rejects.toThrow(/row-level security/);
      }
    } finally {
      client.release(true);
    }
    expect(await stored(mateGoal)).toHaveLength(1);
  });

  it("lets only one of two simultaneous stagings of one delivery commit, refusing the other on the key", async () => {
    const goalId = await addGoal("race-key");
    const first = await barrierClient();
    const second = await barrierClient();
    let firstOpen = false;
    let secondBusy = false;
    // The same delivery, brought by two senders at once.
    const statement = `INSERT INTO "goal_outbox"
      ("goalId", "deliveryKey", "recipientKey", "channel", "generation", "grantEpoch",
       "payloadHash", "notBefore", "state")
      VALUES ($1, 'report@2', $2, 'private', 1, 1, 'hash-report@2', $3, 'pending')`;
    const params = [goalId, ada.userId, DUE];
    try {
      const firstPid = (await first.query<{ pid: number }>("SELECT pg_backend_pid() AS pid"))
        .rows[0]!.pid;
      await first.query("BEGIN");
      firstOpen = true;
      await first.query(statement, params);
      const secondPid = (await second.query<{ pid: number }>("SELECT pg_backend_pid() AS pid"))
        .rows[0]!.pid;
      await second.query("BEGIN");
      const started = second.query(statement, params).then(
        () => ({ ok: true as const }),
        (error: unknown) => ({ ok: false as const, error }),
      );
      secondBusy = true;
      // PostgreSQL shows the second sender waiting on the first, not failing on its own.
      const blockedPid = await waitForBlockedOn(
        firstPid,
        `the second staging of the delivery (${secondPid})`,
      );
      expect(blockedPid).toBe(secondPid);
      await first.query("COMMIT");
      firstOpen = false;
      const result = await started;
      secondBusy = false;
      await second.query("ROLLBACK").catch(() => undefined);
      const error = result.ok
        ? undefined
        : (result.error as { code?: string; constraint?: string });
      expect(result.ok).toBe(false);
      expect(error?.code).toBe("23505");
      expect(error?.constraint).toBe("goal_outbox_pkey");
    } finally {
      if (firstOpen) await first.query("ROLLBACK").catch(() => undefined);
      first.release();
      if (secondBusy) second.release(true);
      else second.release();
    }
    expect(await stored(goalId)).toEqual([delivery(to(goalId, "report@2", ada.userId, IN_APP))]);
  });

  it("removes no delivery on the runtime login, and holds TRUNCATE from it", async () => {
    const goalId = await addGoal("remove");
    const other = await addGoal("remove-other");
    const kept = delivery(to(goalId, "report@2", ada.userId, IN_APP));
    const alsoKept = delivery(to(other, "report@2", ada.userId, IN_APP));
    await insertRow(system, kept);
    await insertRow(system, alsoKept);
    const remove = `DELETE FROM "goal_outbox"`;

    // The request role has no policy for DELETE, so it reaches no row. A system context passes
    // the row policy, and a delete still reaches none: the restrictive policy holds every
    // session of the runtime login.
    for (const write of [
      () =>
        runAsTenant(as(ada), () =>
          prisma.$executeRawUnsafe(`${remove} WHERE "goalId" = $1`, goalId),
        ),
      () => runAsTenant(as(ada), () => prisma.$executeRawUnsafe(remove)),
      () =>
        runAsSystem(reason, () =>
          prisma.$executeRawUnsafe(`${remove} WHERE "goalId" = $1`, goalId),
        ),
      () => runAsSystem(reason, () => prisma.$executeRawUnsafe(remove)),
    ]) {
      await expect(write()).resolves.toBe(0);
    }
    // TRUNCATE skips row policies, so the runtime login must not hold that privilege at all.
    for (const wipe of [
      () => runAsTenant(as(ada), () => prisma.$executeRawUnsafe('TRUNCATE "goal_outbox"')),
      () => runAsSystem(reason, () => prisma.$executeRawUnsafe('TRUNCATE "goal_outbox"')),
    ]) {
      await expect(wipe()).rejects.toThrow(/permission denied/);
    }
    expect(await stored(goalId)).toEqual([kept]);
    expect(await stored(other)).toEqual([alsoKept]);
  });

  it("takes its deliveries with its goal, and keeps an action while a delivery cites it", async () => {
    const doomed = await addGoal("doomed");
    const doomedBatch = await addBatch(doomed, "b1", await addRun("doomed"));
    const doomedAction = await addAction(doomed, "a1", doomedBatch);
    const spared = await addGoal("spared");
    const sparedBatch = await addBatch(spared, "b1", await addRun("spared"));
    const sparedAction = await addAction(spared, "a1", sparedBatch);
    const uncited = await addGoal("uncited");
    const uncitedBatch = await addBatch(uncited, "b1");
    await addAction(uncited, "a1", uncitedBatch);
    const doomedCopy = delivery(to(doomed, "report@2", ada.userId, IN_APP));
    const doomedChat = delivery(to(doomed, "report@2", ROOM, EXTERNAL), {
      actionId: doomedAction,
    });
    const sparedCopy = delivery(to(spared, "report@2", ada.userId, IN_APP));
    const sparedChat = delivery(to(spared, "report@2", ROOM, EXTERNAL), {
      actionId: sparedAction,
    });
    const uncitedCopy = delivery(to(uncited, "report@2", ada.userId, IN_APP));
    for (const row of [doomedCopy, doomedChat, sparedCopy, sparedChat, uncitedCopy])
      await insertRow(system, row);

    // A goal that goes takes its deliveries with it, together with its batch and its actions.
    await runAsSystem(reason, () => system.goal.delete({ where: { id: doomed } }));
    expect(await stored(doomed)).toEqual([]);
    expect(await system.goalBatch.findMany({ where: { goalId: doomed } })).toEqual([]);
    expect(await system.goalAction.findMany({ where: { goalId: doomed } })).toEqual([]);
    expect(await stored(spared)).toEqual([sparedChat, sparedCopy]);

    // The batch of a cited action is not removed on its own, and neither is the action: the
    // delivery cites the action, and keeps the approval it was sent under. Nothing of the three
    // goes.
    for (const statement of [
      `DELETE FROM "goal_batches" WHERE "goalId" = $1 AND "batchId" = 'b1'`,
      `DELETE FROM "goal_actions" WHERE "goalId" = $1 AND "actionId" = 'a1'`,
    ]) {
      await expect(
        runAsSystem(reason, () => prisma.$executeRawUnsafe(statement, spared)),
      ).rejects.toSatisfy(rawRefused("23503", /goal_outbox_goalId_actionId_fkey/));
    }
    expect(
      await system.goalBatch.findMany({ where: { goalId: spared }, select: { batchId: true } }),
    ).toEqual([{ batchId: "b1" }]);
    expect(
      await system.goalAction.findMany({ where: { goalId: spared }, select: { actionId: true } }),
    ).toEqual([{ actionId: "a1" }]);
    expect(await stored(spared)).toEqual([sparedChat, sparedCopy]);

    // An action that no delivery cites goes alone, and the owner's copy that never named it
    // stays.
    await expect(
      runAsSystem(reason, () =>
        prisma.$executeRawUnsafe(
          `DELETE FROM "goal_actions" WHERE "goalId" = $1 AND "actionId" = 'a1'`,
          uncited,
        ),
      ),
    ).resolves.toBe(1);
    expect(await stored(uncited)).toEqual([uncitedCopy]);
  });

  it("scopes a delivery key to its goal and reads what is due in the order of the time each is due", async () => {
    const first = await addGoal("due-first");
    const second = await addGoal("due-second");
    // The same key under two goals is two deliveries, each found under its own goal.
    const firstCopy = delivery(to(first, "report@2", ada.userId, IN_APP));
    const secondCopy = delivery(to(second, "report@2", ada.userId, IN_APP));
    await insertRow(system, firstCopy);
    await insertRow(system, secondCopy);
    expect(await byKey(firstCopy)).toEqual([firstCopy]);
    expect(await byKey(secondCopy)).toEqual([secondCopy]);

    // What a sender picks up by noon: what is pending or deferred and due, earliest first. A
    // delivery sent, cancelled, proved, unknown or failed is not due again, and one deferred
    // past noon is not due yet.
    const early = delivery(to(first, "early", ada.userId, IN_APP), {
      notBefore: new Date("2026-02-01T07:00:00.000Z"),
    });
    const later = delivery(to(first, "later", ada.userId, IN_APP), {
      state: "deferred",
      notBefore: LATER,
    });
    const overdue = delivery(to(first, "overdue", ROOM, IN_APP), {
      state: "deferred",
      notBefore: new Date("2026-02-01T07:30:00.000Z"),
    });
    const settled = [
      delivery(to(first, "sent", ada.userId, IN_APP), { state: "sending", leaseUntil: LEASE }),
      delivery(to(first, "proved", ada.userId, IN_APP), { state: "confirmed", receiptRef: "r" }),
      delivery(to(first, "unknown", ada.userId, IN_APP), { state: "uncertain" }),
      delivery(to(first, "stopped", ada.userId, IN_APP), { state: "cancelled" }),
      delivery(to(first, "broken", ada.userId, IN_APP), { state: "failed" }),
    ];
    for (const row of [early, later, overdue, ...settled]) await insertRow(system, row);
    const due = await owner.prisma.$queryRawUnsafe<Array<{ deliveryKey: string; channel: string }>>(
      `SELECT "deliveryKey", "channel" FROM "goal_outbox"
       WHERE "goalId" = $1 AND "state" IN ('pending', 'deferred') AND "notBefore" <= $2
       ORDER BY "notBefore" ASC`,
      first,
      NOON,
    );
    expect(due).toEqual([
      { deliveryKey: "early", channel: IN_APP },
      { deliveryKey: "overdue", channel: IN_APP },
      { deliveryKey: "report@2", channel: IN_APP },
    ]);
    expect(await stored(first)).toHaveLength(9);
  });

  // Through the model, system context.
  it("reaches the table through the model from a system context, with its goal and its action from either side", async () => {
    const goalId = await addGoal("model-reach");
    const actionId = await addAction(goalId, "a1", await addBatch(goalId, "b1"));
    const ownerCopy = delivery(to(goalId, "report@2", ada.userId, IN_APP));
    const chatCopy = delivery(to(goalId, "report@2", ROOM, EXTERNAL), {
      actionId,
      bodyRef: "artifact:report-2",
    });
    // Staged through the model with what a sender names, a delivery comes back with its attempt
    // at zero and no lease or receipt yet.
    expect(await system.goalOutbox.create({ data: content(ownerCopy) })).toEqual(ownerCopy);
    expect(await system.goalOutbox.create({ data: content(chatCopy) })).toEqual(chatCopy);
    expect(await stored(goalId)).toEqual([chatCopy, ownerCopy]);

    // The goal reads its deliveries, and the action reads the one delivery that names it.
    expect(
      await system.goal.findUnique({
        where: { id: goalId },
        select: { outbox: { orderBy: [{ channel: "asc" }, { recipientKey: "asc" }] } },
      }),
    ).toEqual({ outbox: [chatCopy, ownerCopy] });
    expect(
      await system.goalAction.findUnique({
        where: { goalId_actionId: { goalId, actionId } },
        select: { outbox: true },
      }),
    ).toEqual({ outbox: [chatCopy] });

    // Through the model, a delivery names its goal and the action it was staged under; the
    // owner's copy names no action.
    expect(
      await system.goalOutbox.findUnique({
        where: whereKey(chatCopy),
        include: { goal: { select: { id: true } }, action: { select: { state: true } } },
      }),
    ).toEqual({ ...chatCopy, goal: { id: goalId }, action: { state: "approved" } });
    expect(
      await system.goalOutbox.findUnique({
        where: whereKey(ownerCopy),
        include: { goal: { select: { id: true } }, action: { select: { state: true } } },
      }),
    ).toEqual({ ...ownerCopy, goal: { id: goalId }, action: null });
  });

  // Through the model, protected table.
  it("treats the model as a protected table: a read without a context reaches nothing and is logged", async () => {
    const goalId = await addGoal("model-unscoped");
    await insertRow(system, delivery(to(goalId, "report@2", ada.userId, IN_APP)));
    expect(ROW_SECURITY_MODELS.has("GoalOutbox")).toBe(true);

    // No context reaches the stored row, and the call is logged for the run to fail on.
    expect(await prisma.goalOutbox.findMany({ where: { goalId } })).toEqual([]);
    expect(drainUnscopedDatabaseAccess()).toContainEqual(
      expect.stringMatching(/^GoalOutbox\.findMany\n/),
    );
  });

  // Through the model, refusals.
  it("maps the table's refusals through the model and leaves the stored rows as they were", async () => {
    const goalId = await addGoal("model-refusals");
    const other = await addGoal("model-refusals-other");
    const actionId = await addAction(goalId, "a1", await addBatch(goalId, "b1"));
    const foreign = await addAction(other, "a2", await addBatch(other, "b1"));
    const ownerCopy = delivery(to(goalId, "report@2", ada.userId, IN_APP));
    const chatCopy = delivery(to(goalId, "report@2", ROOM, EXTERNAL), { actionId });
    await system.goalOutbox.create({ data: content(ownerCopy) });
    await system.goalOutbox.create({ data: content(chatCopy) });

    // A system context moves the chat's copy on: pending to sending under a lease goes through...
    const moved = { ...chatCopy, state: "sending", leaseUntil: LEASE, attempt: 1n };
    await expect(
      system.goalOutbox.update({
        where: whereKey(chatCopy),
        data: { state: "sending", leaseUntil: LEASE, attempt: 1n },
      }),
    ).resolves.toEqual(moved);
    // ...and a send moved to another recipient is refused by the trigger, with its words.
    await expect(
      system.goalOutbox.update({ where: whereKey(moved), data: { recipientKey: bea.userId } }),
    ).rejects.toThrow(/keeps the destination, action and content it was staged with/);

    // The restrictive delete policy holds every session of the runtime login, a system context
    // included.
    await expect(system.goalOutbox.deleteMany({ where: { goalId } })).resolves.toEqual({
      count: 0,
    });

    // The same delivery again is a duplicate, an action of another goal is no action of this
    // goal, and the bounds hold through the model as they hold through raw SQL.
    await expect(
      system.goalOutbox.create({ data: content(ownerCopy) }),
      "the same delivery again",
    ).rejects.toSatisfy(isUniqueViolation);
    await expect(
      system.goalOutbox.create({
        data: content(delivery(to(goalId, "report@3", ROOM, EXTERNAL), { actionId: foreign })),
      }),
      "another goal's action",
    ).rejects.toSatisfy(isForeignKeyViolation);
    const refused: Array<[string, Prisma.GoalOutboxUncheckedCreateInput, RegExp]> = [
      [
        "a send with no action",
        content(delivery(to(goalId, "report@4", ROOM, EXTERNAL))),
        /violates check constraint "goal_outbox_external_check"/,
      ],
      [
        "a lease on nothing",
        content(delivery(to(goalId, "report@4", ada.userId, IN_APP), { state: "sending" })),
        /violates check constraint "goal_outbox_sending_check"/,
      ],
      [
        "an acceptance without a receipt",
        content(delivery(to(goalId, "report@4", ada.userId, IN_APP), { state: "accepted" })),
        /violates check constraint "goal_outbox_receipt_check"/,
      ],
      [
        "a state outside the eight",
        content(delivery(to(goalId, "report@4", ada.userId, IN_APP), { state: "sent" })),
        /violates check constraint "goal_outbox_state_check"/,
      ],
      [
        "a blank receipt",
        content(
          delivery(to(goalId, "report@4", ada.userId, IN_APP), {
            state: "confirmed",
            receiptRef: " ",
          }),
        ),
        /violates check constraint "goal_outbox_receiptRef_check"/,
      ],
    ];
    for (const [name, data, words] of refused) {
      await expect(system.goalOutbox.create({ data }), name).rejects.toThrow(words);
    }
    expect(await stored(goalId)).toEqual([moved, ownerCopy]);
  });

  // Through the model, request role.
  it("lets the request role read her own goal's deliveries through the model and take no write", async () => {
    const own = await addGoal("model-rls-own");
    const mate = await addGoal("model-rls-mate", beaChat, bea);
    const actionId = await addAction(own, "a1", await addBatch(own, "b1"));
    const ownChat = delivery(to(own, "report@2", ROOM, EXTERNAL), { actionId });
    const ownCopy = delivery(to(own, "report@2", ada.userId, IN_APP));
    const mateCopy = delivery(to(mate, "report@2", bea.userId, IN_APP));
    for (const row of [ownChat, ownCopy, mateCopy]) {
      await system.goalOutbox.create({ data: content(row) });
    }
    const before = await stored(own);

    // A member reads the deliveries of her own goal, and none of another member's.
    const visible = (reader: { spaceId: string; userId: string }, goalId: string) =>
      runAsTenant(reader, () =>
        prisma.goalOutbox.findMany({
          where: { goalId },
          orderBy: [{ channel: "asc" }, { recipientKey: "asc" }],
          select: { deliveryKey: true, recipientKey: true, channel: true, state: true },
        }),
      );
    const shown = (row: Delivery) => ({
      deliveryKey: row.deliveryKey,
      recipientKey: row.recipientKey,
      channel: row.channel,
      state: row.state,
    });
    expect(await visible(as(ada), own)).toEqual([shown(ownChat), shown(ownCopy)]);
    expect(await visible(as(ada), mate)).toEqual([]);
    expect(await visible(as(bea), mate)).toEqual([shown(mateCopy)]);

    // The request role has no policy for a write: its insert is refused, an update reaches no
    // row (which the model reports as a missing record), and a delete reaches no row.
    await expect(
      runAsTenant(as(ada), () =>
        prisma.goalOutbox.create({
          data: content(delivery(to(own, "summary@1", ada.userId, IN_APP))),
        }),
      ),
    ).rejects.toThrow(/violates row-level security/);
    await expect(
      runAsTenant(as(ada), () =>
        prisma.goalOutbox.update({ where: whereKey(ownChat), data: { state: "cancelled" } }),
      ),
    ).rejects.toSatisfy(isRecordNotFound);
    await expect(
      runAsTenant(as(ada), () => prisma.goalOutbox.deleteMany({ where: { goalId: own } })),
    ).resolves.toEqual({ count: 0 });
    expect(await stored(own)).toEqual(before);
  });
});
