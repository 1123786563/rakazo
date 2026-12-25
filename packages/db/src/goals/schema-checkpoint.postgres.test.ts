import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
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
import {
  dropRunTurnCheckpoint,
  RUN_TURN_CHECKPOINT_KIND,
  saveRunTurnCheckpoint,
} from "../runs/run-turn-checkpoint.js";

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
type Checkpoint = {
  goalId: string;
  version: bigint;
  generation: bigint;
  batchId: string;
  stepKey: string;
  schemaVersion: number;
  progress: unknown;
  createdAt: Date;
};
type Draft = { goalId: string; batchId: string } & Record<string, unknown>;
type Sql = Pick<PrismaClient, "$executeRawUnsafe">;

describePostgres("goal checkpoints (PostgreSQL)", () => {
  const suffix = randomUUID();
  const organization = `goal-checkpoint-org-${suffix}`;
  const space = `goal-checkpoint-space-${suffix}`;
  const otherSpace = `goal-checkpoint-other-${suffix}`;
  const reason = "goal checkpoint test";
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
  const goal = (name: string) => `goal-checkpoint-${name}-${suffix}`;
  const runId = (name: string) => `goal-checkpoint-run-${name}-${suffix}`;

  const batch = (goalId: string, batchId: string, extra: Partial<Batch> = {}): Batch => ({
    goalId,
    batchId,
    runId: null,
    generation: 1n,
    state: "open",
    ...extra,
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
    const userId = `goal-checkpoint-${name}-${suffix}`;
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
  const addBatch = (goalId: string, batchId: string, extra: Partial<Batch> = {}) =>
    system.goalBatch.create({ data: batch(goalId, batchId, extra) });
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
  const addRun = async (
    name: string,
    chat: Chat = home,
    fields: { status?: string; leaseOwner?: string; leaseFence?: number } = {},
  ) => {
    const id = runId(name);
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
        ...fields,
      },
    });
    return id;
  };

  // A stored progress value is JSONB; the SQL text form keeps every JSON type a test sends.
  const quote = (ref: string, digest: string) => JSON.stringify({ artifactRef: ref, digest });
  const row = (
    goalId: string,
    batchId: string,
    version: bigint | number,
    stepKey: string,
    extra: Record<string, unknown> = {},
  ): Draft => ({
    goalId,
    version: BigInt(version),
    generation: 1n,
    batchId,
    stepKey,
    progress: quote("f1", "h1"),
    ...extra,
  });
  // Inserts a row naming only the given columns, so a test can leave a defaulted column out.
  const insertRow = (client: Sql, values: Record<string, unknown>) => {
    const columns = Object.keys(values);
    return client.$executeRawUnsafe(
      `INSERT INTO "goal_checkpoints" (${columns.map((column) => `"${column}"`).join(", ")})
       VALUES (${columns.map((_, index) => `$${index + 1}`).join(", ")})`,
      ...Object.values(values),
    );
  };
  // Every row of a goal, read from the table owner's connection on a second pool.
  const stored = (goalId: string) =>
    owner.prisma.$queryRawUnsafe<Checkpoint[]>(
      `SELECT "goalId", "version", "generation", "batchId", "stepKey", "schemaVersion", "progress", "createdAt"
       FROM "goal_checkpoints" WHERE "goalId" = $1 ORDER BY "version" ASC`,
      goalId,
    );
  // The database's own clock, in the representation createdAt stores.
  const clock = async () =>
    (
      await owner.prisma.$queryRawUnsafe<Array<{ now: string }>>(
        `SELECT CURRENT_TIMESTAMP::timestamp(3)::text AS now`,
      )
    )[0]!.now;
  // How much room a progress object takes in the column: bytes and characters of its text form.
  const textSize = async (progress: Record<string, unknown>) =>
    (
      await owner.prisma.$queryRawUnsafe<Array<{ bytes: number; chars: number }>>(
        `SELECT octet_length($1::jsonb::text)::int AS bytes, char_length($1::jsonb::text)::int AS chars`,
        JSON.stringify(progress),
      )
    )[0]!;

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
  const migrationCode = () =>
    readFileSync(
      new URL(
        "../../prisma/migrations/20270318000000_goal_checkpoints/migration.sql",
        import.meta.url,
      ),
      "utf8",
    )
      .replace(/\/\*[\s\S]*?\*\//g, " ")
      .replace(/--[^\n]*/g, " ");

  beforeAll(async () => {
    runtime = createDb(runtimeUrl!);
    owner = createDb(migrationUrl!);
    prisma = runtime.prisma;
    system = asSystem(prisma);
    await system.organization.create({
      data: {
        id: organization,
        name: "Goal checkpoints",
        slug: organization,
        createdAt: new Date(),
      },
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

  it("creates only goal_checkpoints and its own objects in its migration", () => {
    const code = migrationCode();
    const target = String.raw`(?:(?:"?public"?\.)?)"?([A-Za-z_][\w]*)"?`;
    const tablesAfter = (pattern: RegExp) =>
      [...code.matchAll(pattern)].map((match) => match[1] as string);

    // Every table the migration creates, alters, indexes, policies, triggers or grants is the
    // new one; no existing table (goals, goal_batches or another) gains anything.
    const created = tablesAfter(
      new RegExp(String.raw`\bCREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?${target}`, "gi"),
    );
    expect(created).toEqual(["goal_checkpoints"]);
    const altered = tablesAfter(
      new RegExp(String.raw`\bALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:ONLY\s+)?${target}`, "gi"),
    );
    expect(altered.length).toBeGreaterThan(0);
    expect(new Set(altered)).toEqual(new Set(["goal_checkpoints"]));
    const indexed = tablesAfter(
      new RegExp(
        String.raw`\bCREATE\s+(?:UNIQUE\s+)?INDEX\s+(?:CONCURRENTLY\s+)?(?:IF\s+NOT\s+EXISTS\s+)?\S+\s+ON\s+${target}`,
        "gi",
      ),
    );
    expect(indexed.length).toBeGreaterThan(0);
    expect(new Set(indexed)).toEqual(new Set(["goal_checkpoints"]));
    const policied = tablesAfter(
      new RegExp(String.raw`\bCREATE\s+POLICY\s+\S+\s+ON\s+${target}`, "gi"),
    );
    expect(policied.length).toBeGreaterThan(0);
    expect(new Set(policied)).toEqual(new Set(["goal_checkpoints"]));
    const triggered = tablesAfter(
      new RegExp(
        String.raw`\bCREATE\s+(?:OR\s+REPLACE\s+)?TRIGGER\s+\S+\s+[\s\S]*?\bON\s+${target}`,
        "gi",
      ),
    );
    expect(triggered).toEqual(["goal_checkpoints"]);
    const granted = tablesAfter(
      new RegExp(String.raw`\bGRANT\s+[^;]*?\bON\s+(?:TABLE\s+)?${target}\s+TO\b`, "gi"),
    );
    expect(granted.length).toBeGreaterThan(0);
    expect(new Set(granted)).toEqual(new Set(["goal_checkpoints"]));
    expect(
      tablesAfter(
        new RegExp(
          String.raw`\bALTER\s+(?:INDEX|FUNCTION|SEQUENCE|TYPE|VIEW|SCHEMA|ROLE)\s+${target}`,
          "gi",
        ),
      ),
    ).toEqual([]);

    // The only function created is the append-only guard; nothing is dropped, rewritten or
    // granted a write command beyond insert.
    const functions = tablesAfter(
      new RegExp(String.raw`\bCREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+${target}`, "gi"),
    );
    expect(functions).toEqual(["goal_checkpoints_append_only"]);
    expect(code).not.toMatch(
      /\bDROP\s+(?:TABLE|INDEX|COLUMN|CONSTRAINT|POLICY|TRIGGER|FUNCTION|VIEW|TYPE)\b/i,
    );
    expect(code).not.toMatch(
      /\bINSERT\s+INTO\b|\bDELETE\s+FROM\b|\bUPDATE\s+"?[A-Za-z_]\w*"?\s+SET\b/i,
    );
    expect(code).not.toMatch(/\b(?:ADD|ALTER|DROP)\s+COLUMN\b|\bRENAME\b/i);
    expect(code).not.toMatch(/\bREVOKE\b/i);
    expect(code).toMatch(
      /\bGRANT\s+SELECT,\s*INSERT\s+ON\s+"goal_checkpoints"\s+TO\s+rakazo_app\b/,
    );
    expect(code).not.toMatch(/\bGRANT\b[^;]*\b(?:UPDATE|DELETE|TRUNCATE)\b/i);
    expect(code).toMatch(
      /\bCREATE\s+POLICY\s+"goal_checkpoints_no_delete"\s+ON\s+"goal_checkpoints"\s+AS\s+RESTRICTIVE\s+FOR\s+DELETE\s+USING\s*\(\s*false\s*\)/,
    );

    // The pinned objects of the new table are all there.
    for (const name of [
      "goal_checkpoints",
      "goal_checkpoints_pkey",
      "goal_checkpoints_version_check",
      "goal_checkpoints_progress_check",
      "goal_checkpoints_goalId_batchId_fkey",
      "goal_checkpoints_goalId_stepKey_key",
      "goal_checkpoints_append_only",
      "goal_checkpoints_no_update",
      "goal_checkpoints_system",
      "goal_checkpoints_read",
      "goal_checkpoints_no_delete",
    ]) {
      expect(code, name).toMatch(new RegExp(String.raw`\b${name}\b`));
    }
  });

  it("creates the eight columns, keys, checks, policies and grant", async () => {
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
      WHERE table_schema = 'public' AND table_name = 'goal_checkpoints'
      ORDER BY ordinal_position`;
    expect(columns).toEqual([
      { column_name: "goalId", data_type: "text", is_nullable: "NO", column_default: null },
      { column_name: "version", data_type: "bigint", is_nullable: "NO", column_default: null },
      { column_name: "generation", data_type: "bigint", is_nullable: "NO", column_default: null },
      { column_name: "batchId", data_type: "text", is_nullable: "NO", column_default: null },
      { column_name: "stepKey", data_type: "text", is_nullable: "NO", column_default: null },
      {
        column_name: "schemaVersion",
        data_type: "smallint",
        is_nullable: "NO",
        column_default: "1",
      },
      { column_name: "progress", data_type: "jsonb", is_nullable: "NO", column_default: null },
      {
        column_name: "createdAt",
        data_type: "timestamp without time zone",
        is_nullable: "NO",
        column_default: "CURRENT_TIMESTAMP",
      },
    ]);

    // The receipt time is stored to the millisecond.
    const [precision] = await owner.prisma.$queryRaw<Array<{ datetime_precision: number }>>`
      SELECT datetime_precision::int AS datetime_precision FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'goal_checkpoints'
        AND column_name = 'createdAt'`;
    expect(precision).toEqual({ datetime_precision: 3 });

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
      WHERE conrelid = 'public.goal_checkpoints'::regclass AND contype IN ('p', 'f', 'c', 'u')
      ORDER BY conname`;
    const byName = Object.fromEntries(constraints.map((row) => [row.conname, row]));
    expect(Object.keys(byName).sort()).toEqual([
      "goal_checkpoints_goalId_batchId_fkey",
      "goal_checkpoints_pkey",
      "goal_checkpoints_progress_check",
      "goal_checkpoints_version_check",
    ]);
    const foreignKey = byName.goal_checkpoints_goalId_batchId_fkey!;
    expect(foreignKey).toMatchObject({ contype: "f", confupdtype: "c", confdeltype: "c" });
    expect(foreignKey.definition).toContain(
      'FOREIGN KEY ("goalId", "batchId") REFERENCES goal_batches("goalId", "batchId")',
    );
    expect(foreignKey.definition).toMatch(/\bON UPDATE CASCADE\b/);
    expect(foreignKey.definition).toMatch(/\bON DELETE CASCADE\b/);
    expect(byName.goal_checkpoints_pkey!.definition).toBe('PRIMARY KEY ("goalId", version)');
    expect(byName.goal_checkpoints_version_check!.definition).toMatch(/CHECK \(\(version > 0\)\)/);
    const progressCheck = byName.goal_checkpoints_progress_check!.definition;
    expect(progressCheck).toMatch(/jsonb_typeof\(progress\) = 'object'::text/);
    expect(progressCheck).toMatch(/octet_length\(\(progress\)::text\) <= 16384/);

    const indexes = await owner.prisma.$queryRaw<Array<{ indexname: string; indexdef: string }>>`
      SELECT indexname, indexdef FROM pg_indexes
      WHERE schemaname = 'public' AND tablename = 'goal_checkpoints' ORDER BY indexname`;
    expect(indexes.map((index) => index.indexname)).toEqual([
      "goal_checkpoints_goalId_stepKey_key",
      "goal_checkpoints_pkey",
    ]);
    const defs = Object.fromEntries(indexes.map((index) => [index.indexname, index.indexdef]));
    expect(defs.goal_checkpoints_pkey).toMatch(
      /^CREATE UNIQUE INDEX goal_checkpoints_pkey ON public\.goal_checkpoints USING btree \("goalId", version\)$/,
    );
    expect(defs.goal_checkpoints_goalId_stepKey_key).toMatch(
      /^CREATE UNIQUE INDEX "goal_checkpoints_goalId_stepKey_key" ON public\.goal_checkpoints USING btree \("goalId", "stepKey"\)$/,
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
      WHERE schemaname = 'public' AND tablename = 'goal_checkpoints' ORDER BY policyname`;
    expect(
      policies.map(({ policyname, cmd, permissive, with_check }) => ({
        policyname,
        cmd,
        permissive,
        with_check,
      })),
    ).toEqual([
      {
        policyname: "goal_checkpoints_no_delete",
        cmd: "DELETE",
        permissive: "RESTRICTIVE",
        with_check: null,
      },
      {
        policyname: "goal_checkpoints_read",
        cmd: "SELECT",
        permissive: "PERMISSIVE",
        with_check: null,
      },
      {
        policyname: "goal_checkpoints_system",
        cmd: "ALL",
        permissive: "PERMISSIVE",
        with_check: null,
      },
    ]);
    const policyOf = Object.fromEntries(policies.map((policy) => [policy.policyname, policy]));
    expect(policyOf.goal_checkpoints_no_delete!.qual).toMatch(/\bfalse\b/);
    expect(policyOf.goal_checkpoints_system!.qual).toBe(
      "( SELECT app_rls_bypass() AS app_rls_bypass)",
    );
    expect(policyOf.goal_checkpoints_read!.qual).toMatch(
      /^\(EXISTS \( SELECT 1\s+FROM goals g\s+WHERE \(g\.id = goal_checkpoints\."goalId"\)\)\)$/,
    );

    const [rls] = await owner.prisma.$queryRaw<Array<{ relrowsecurity: boolean }>>`
      SELECT relrowsecurity FROM pg_class
      WHERE relnamespace = 'public'::regnamespace AND relname = 'goal_checkpoints'`;
    expect(rls).toEqual({ relrowsecurity: true });

    // The append-only guard is the one user trigger of the table, bound to its trigger function.
    const triggers = await owner.prisma.$queryRaw<Array<{ tgname: string; definition: string }>>`
      SELECT tgname, pg_get_triggerdef(oid) AS definition FROM pg_trigger
      WHERE tgrelid = 'public.goal_checkpoints'::regclass AND NOT tgisinternal
      ORDER BY tgname`;
    expect(triggers).toEqual([
      {
        tgname: "goal_checkpoints_no_update",
        definition: expect.stringMatching(
          /BEFORE UPDATE ON (?:public\.)?goal_checkpoints FOR EACH ROW EXECUTE FUNCTION (?:public\.)?goal_checkpoints_append_only\(\)/,
        ),
      },
    ]);
    const functions = await owner.prisma.$queryRaw<Array<{ proname: string }>>`
      SELECT proname FROM pg_proc
      WHERE proname = 'goal_checkpoints_append_only' AND prorettype = 'trigger'::regtype`;
    expect(functions).toEqual([{ proname: "goal_checkpoints_append_only" }]);

    // The runtime login reads and appends; TRUNCATE, which skips row policies, is not granted.
    const [privileges] = await prisma.$queryRaw<Record<string, boolean>[]>`
      SELECT has_table_privilege(current_user, 'goal_checkpoints', 'SELECT') AS "select",
             has_table_privilege(current_user, 'goal_checkpoints', 'INSERT') AS "insert",
             has_table_privilege(current_user, 'goal_checkpoints', 'TRUNCATE') AS "truncate",
             has_table_privilege(current_user, 'goal_checkpoints', 'REFERENCES') AS "references",
             has_table_privilege(current_user, 'goal_checkpoints', 'TRIGGER') AS "trigger"`;
    expect(privileges).toEqual({
      select: true,
      insert: true,
      truncate: false,
      references: false,
      trigger: false,
    });
  });

  it("appends two steps to a real open batch and reads them back by version", async () => {
    const goalId = await addGoal("success");
    await addBatch(goalId, "b1", { generation: 1n });
    // The database's own clock bounds the receipt time, so the check shares no clock with it.
    const before = await clock();
    await insertRow(system, row(goalId, "b1", 1n, "quote/a/v1", { progress: quote("f1", "h1") }));
    await insertRow(system, row(goalId, "b1", 2n, "quote/b/v1", { progress: quote("f2", "h2") }));
    const after = await clock();

    const rows = await stored(goalId);
    expect(rows).toHaveLength(2);
    expect(
      rows.map(
        ({ goalId: id, version, generation, batchId, stepKey, schemaVersion, progress }) => ({
          goalId: id,
          version,
          generation,
          batchId,
          stepKey,
          schemaVersion,
          progress,
        }),
      ),
    ).toEqual([
      {
        goalId,
        version: 1n,
        generation: 1n,
        batchId: "b1",
        stepKey: "quote/a/v1",
        schemaVersion: 1,
        progress: { artifactRef: "f1", digest: "h1" },
      },
      {
        goalId,
        version: 2n,
        generation: 1n,
        batchId: "b1",
        stepKey: "quote/b/v1",
        schemaVersion: 1,
        progress: { artifactRef: "f2", digest: "h2" },
      },
    ]);
    for (const { createdAt } of rows) expect(createdAt).toBeInstanceOf(Date);
    const [within] = await owner.prisma.$queryRawUnsafe<Array<{ count: number }>>(
      `SELECT count(*)::int AS count FROM "goal_checkpoints"
       WHERE "goalId" = $1 AND "createdAt" >= $2::timestamp(3) AND "createdAt" <= $3::timestamp(3)`,
      goalId,
      before,
      after,
    );
    expect(within).toEqual({ count: 2 });

    // The receipt of one version is read by its primary key, and the order can be reversed.
    const receipt = await system.$queryRawUnsafe<Array<{ stepKey: string; progress: unknown }>>(
      `SELECT "stepKey", "progress" FROM "goal_checkpoints"
       WHERE "goalId" = $1 AND "version" = $2`,
      goalId,
      1,
    );
    expect(receipt).toEqual([
      { stepKey: "quote/a/v1", progress: { artifactRef: "f1", digest: "h1" } },
    ]);
    const newestFirst = await owner.prisma.$queryRawUnsafe<
      Array<{ version: bigint; stepKey: string }>
    >(
      `SELECT "version", "stepKey" FROM "goal_checkpoints"
       WHERE "goalId" = $1 ORDER BY "version" DESC`,
      goalId,
    );
    expect(newestFirst).toEqual([
      { version: 2n, stepKey: "quote/b/v1" },
      { version: 1n, stepKey: "quote/a/v1" },
    ]);
  });

  it("keeps both checkpoints readable after the short-lived run turn snapshot is reclaimed", async () => {
    const goalId = await addGoal("snapshot");
    const run = await addRun("snapshot", home, {
      status: "running",
      leaseOwner: "worker-a",
      leaseFence: 1,
    });
    await addBatch(goalId, "b1", { runId: run, generation: 1n });
    await insertRow(system, row(goalId, "b1", 1n, "quote/a/v1", { progress: quote("f1", "h1") }));
    await insertRow(system, row(goalId, "b1", 2n, "quote/b/v1", { progress: quote("f2", "h2") }));

    // The run's own turn snapshot lives beside the goal's checkpoints for the length of the turn.
    const checkpointRun = { id: run, spaceId: space };
    await saveRunTurnCheckpoint(system, checkpointRun, "worker-a", 1, "turn-state");
    expect(
      await system.externalEffect.findMany({
        where: { runId: run, kind: RUN_TURN_CHECKPOINT_KIND },
        select: { status: true, request: true },
      }),
    ).toEqual([{ status: RUN_TURN_CHECKPOINT_KIND, request: {} }]);
    await dropRunTurnCheckpoint(system, checkpointRun, "worker-a", 1);
    expect(
      await system.externalEffect.count({ where: { runId: run, kind: RUN_TURN_CHECKPOINT_KIND } }),
    ).toBe(0);
    expect((await stored(goalId)).map(({ version, progress }) => ({ version, progress }))).toEqual([
      { version: 1n, progress: { artifactRef: "f1", digest: "h1" } },
      { version: 2n, progress: { artifactRef: "f2", digest: "h2" } },
    ]);

    // The run going away clears its snapshot and leaves the batch as history with both steps.
    await system.run.delete({ where: { id: run } });
    expect(
      await runAsSystem(reason, () =>
        owner.prisma.goalBatch.findUnique({
          where: { goalId_batchId: { goalId, batchId: "b1" } },
          select: { runId: true, state: true },
        }),
      ),
    ).toEqual({ runId: null, state: "open" });
    expect((await stored(goalId)).map(({ version, progress }) => ({ version, progress }))).toEqual([
      { version: 1n, progress: { artifactRef: "f1", digest: "h1" } },
      { version: 2n, progress: { artifactRef: "f2", digest: "h2" } },
    ]);
  });

  it("refuses a new attempt that rewrites a finished step under a new version, keeping the first digest", async () => {
    const goalId = await addGoal("replay");
    await addBatch(goalId, "b1");
    await addBatch(goalId, "b2", { state: "closed" });
    await insertRow(system, row(goalId, "b1", 1n, "quote/a/v1", { progress: quote("f1", "h1") }));
    await insertRow(system, row(goalId, "b1", 2n, "quote/b/v1", { progress: quote("f2", "h2") }));

    // A new attempt submitting the first step again under a new version and a new batch fails
    // on the goal-wide step key, as does one inside the same batch.
    await expect(
      insertRow(
        system,
        row(goalId, "b2", 3n, "quote/a/v1", { progress: quote("f1-retry", "h1-retry") }),
      ),
    ).rejects.toSatisfy(uniqueRefused("goal_checkpoints_goalId_stepKey_key"));
    await expect(
      insertRow(
        system,
        row(goalId, "b1", 3n, "quote/a/v1", { progress: quote("f1-retry", "h1-retry") }),
      ),
    ).rejects.toSatisfy(uniqueRefused("goal_checkpoints_goalId_stepKey_key"));
    // A version already used cannot carry another step, in the same batch or in another one.
    for (const batchId of ["b1", "b2"]) {
      await expect(
        insertRow(system, row(goalId, batchId, 1n, "quote/c/v1", { progress: quote("f3", "h3") })),
        batchId,
      ).rejects.toSatisfy(uniqueRefused("goal_checkpoints_pkey"));
    }
    // A transaction that fails on the repeat takes its earlier row back with it, and the version
    // it used is free again for the next transaction.
    await expect(
      system.$transaction(async (tx) => {
        await insertRow(tx, row(goalId, "b2", 4n, "quote/d/v1"));
        await insertRow(tx, row(goalId, "b2", 5n, "quote/a/v1"));
      }),
    ).rejects.toSatisfy(uniqueRefused("goal_checkpoints_goalId_stepKey_key"));
    await insertRow(system, row(goalId, "b2", 4n, "quote/d/v1", { progress: quote("f4", "h4") }));

    const rows = await stored(goalId);
    expect(rows).toHaveLength(3);
    expect(rows[2]).toMatchObject({
      version: 4n,
      batchId: "b2",
      stepKey: "quote/d/v1",
      progress: { artifactRef: "f4", digest: "h4" },
    });
    expect(rows[0]).toMatchObject({
      version: 1n,
      stepKey: "quote/a/v1",
      progress: { artifactRef: "f1", digest: "h1" },
    });
    expect(rows[1]).toMatchObject({
      version: 2n,
      stepKey: "quote/b/v1",
      progress: { artifactRef: "f2", digest: "h2" },
    });
  });

  it("refuses a checkpoint whose batch belongs to another goal and leaves nothing behind", async () => {
    const goalA = await addGoal("mismatch-a");
    const mate = await addGoal("mismatch-mate", beaChat, bea);
    const goalB = await addGoal("mismatch-b");
    await addBatch(goalA, "own");
    await addBatch(mate, "foreign");
    await addBatch(goalB, "b1");

    const cases: Array<[string, Draft]> = [
      ["a batch of another goal", row(goalA, "foreign", 1n, "quote/a/v1")],
      ["a batch that exists nowhere", row(goalA, "missing", 1n, "quote/a/v1")],
      ["a goal that exists nowhere", row(goal("mismatch-ghost"), "own", 1n, "quote/a/v1")],
      ["this goal's batch under another goal", row(goalB, "own", 1n, "quote/a/v1")],
    ];
    for (const [name, draft] of cases) {
      await expect(insertRow(system, draft), name).rejects.toSatisfy(
        rawRefused("23503", /goal_checkpoints_goalId_batchId_fkey/),
      );
    }
    expect(await stored(goalA)).toEqual([]);
    expect(await stored(mate)).toEqual([]);

    // A transaction that wrote one good row and then a mismatched one rolls back both.
    await expect(
      system.$transaction(async (tx) => {
        await insertRow(tx, row(goalA, "own", 1n, "quote/a/v1"));
        await insertRow(tx, row(goalA, "foreign", 2n, "quote/b/v1"));
      }),
    ).rejects.toSatisfy(rawRefused("23503", /goal_checkpoints_goalId_batchId_fkey/));
    expect(await stored(goalA)).toEqual([]);
    expect(await stored(goalB)).toEqual([]);

    // After the failure the same key writes cleanly in a new transaction.
    await insertRow(system, row(goalA, "own", 1n, "quote/a/v1"));
    expect(await stored(goalA)).toMatchObject([{ version: 1n, batchId: "own" }]);
  });

  it("holds version and progress to their bounds and needs every required column", async () => {
    const goalId = await addGoal("bounds");
    await addBatch(goalId, "b1");

    for (const version of [0n, -1n]) {
      await expect(
        insertRow(system, row(goalId, "b1", version, `quote/v${version}/v1`)),
      ).rejects.toSatisfy(rawRefused("23514", /goal_checkpoints_version_check/));
    }
    const badProgress: Array<[string, string]> = [
      ["array", JSON.stringify([1, 2])],
      ["string", JSON.stringify("f1")],
      ["number", JSON.stringify(42)],
      ["boolean", JSON.stringify(true)],
      ["json-null", "null"],
    ];
    for (const [name, value] of badProgress) {
      await expect(
        insertRow(system, row(goalId, "b1", 1n, `quote/${name}/v1`, { progress: value })),
        name,
      ).rejects.toSatisfy(rawRefused("23514", /goal_checkpoints_progress_check/));
    }
    // SQL NULL is stopped by the NOT NULL column before the check sees it.
    await expect(
      insertRow(system, { ...row(goalId, "b1", 1n, "quote/sql-null/v1"), progress: null }),
    ).rejects.toSatisfy(rawRefused("23502", /null value in column "progress"/));

    // The progress text size is bounded at exactly 16 KiB, measured on the JSONB text form.
    const exact = { k: "x".repeat(16375) };
    expect(await textSize(exact)).toEqual({ bytes: 16384, chars: 16384 });
    await insertRow(
      system,
      row(goalId, "b1", 2n, "quote/exact/v1", { progress: JSON.stringify(exact) }),
    );
    const tooBig = { k: "x".repeat(16376) };
    expect(await textSize(tooBig)).toEqual({ bytes: 16385, chars: 16385 });
    await expect(
      insertRow(
        system,
        row(goalId, "b1", 3n, "quote/too-big/v1", { progress: JSON.stringify(tooBig) }),
      ),
    ).rejects.toSatisfy(rawRefused("23514", /goal_checkpoints_progress_check/));

    // The bound counts UTF-8 bytes of the stored text, not characters: "é" takes two bytes, so
    // this object fits 16384 characters in 16385 bytes and only an octet bound refuses it.
    const multibyteOver = { k: `${"x".repeat(16374)}é` };
    const multibyteExact = { k: `${"x".repeat(16373)}é` };
    expect(await textSize(multibyteOver)).toEqual({ bytes: 16385, chars: 16384 });
    expect(await textSize(multibyteExact)).toEqual({ bytes: 16384, chars: 16383 });
    await expect(
      insertRow(
        system,
        row(goalId, "b1", 3n, "quote/multibyte-over/v1", {
          progress: JSON.stringify(multibyteOver),
        }),
      ),
    ).rejects.toSatisfy(rawRefused("23514", /goal_checkpoints_progress_check/));
    await insertRow(
      system,
      row(goalId, "b1", 5n, "quote/multibyte-exact/v1", {
        progress: JSON.stringify(multibyteExact),
      }),
    );

    // A transaction refused by the progress check takes its earlier legal row back with it.
    await expect(
      system.$transaction(async (tx) => {
        await insertRow(tx, row(goalId, "b1", 6n, "quote/rolled/v1"));
        await insertRow(
          tx,
          row(goalId, "b1", 7n, "quote/rolled/v2", { progress: JSON.stringify(tooBig) }),
        );
      }),
    ).rejects.toSatisfy(rawRefused("23514", /goal_checkpoints_progress_check/));

    // An explicit schema version and a 64-bit generation round-trip; so does a 64-bit version.
    const wide = 2n ** 63n - 1n;
    await insertRow(
      system,
      row(goalId, "b1", 4n, "quote/wide-generation/v1", {
        schemaVersion: 2,
        generation: wide,
      }),
    );
    await insertRow(system, row(goalId, "b1", wide, "quote/wide-version/v1"));

    // Every column without a default is required.
    const complete = row(goalId, "b1", 5n, "quote/complete/v1");
    for (const column of ["goalId", "version", "generation", "batchId", "stepKey", "progress"]) {
      const incomplete = Object.fromEntries(
        Object.entries(complete).filter(([name]) => name !== column),
      );
      await expect(insertRow(system, incomplete), column).rejects.toSatisfy(
        rawRefused("23502", new RegExp(`null value in column "${column}"`)),
      );
    }

    const rows = await stored(goalId);
    expect(rows.map(({ version }) => version)).toEqual([2n, 4n, 5n, wide]);
    expect(rows[0]).toMatchObject({ stepKey: "quote/exact/v1", progress: exact });
    expect(rows[1]).toMatchObject({
      stepKey: "quote/wide-generation/v1",
      schemaVersion: 2,
      generation: wide,
    });
    expect(rows[2]).toMatchObject({
      stepKey: "quote/multibyte-exact/v1",
      progress: multibyteExact,
    });
    expect(rows[3]).toMatchObject({
      stepKey: "quote/wide-version/v1",
      schemaVersion: 1,
      generation: 1n,
    });
  });

  it("refuses to rewrite a checkpoint whoever tries, and the request role removes none", async () => {
    const goalId = await addGoal("append-only");
    const otherGoal = await addGoal("append-only-other");
    await addBatch(goalId, "b1");
    await addBatch(goalId, "b2", { state: "closed" });
    await addBatch(otherGoal, "b1");
    await insertRow(system, row(goalId, "b1", 1n, "quote/a/v1", { progress: quote("f1", "h1") }));
    await insertRow(system, row(goalId, "b1", 2n, "quote/b/v1", { progress: quote("f2", "h2") }));
    const before = await stored(goalId);
    const rewrite = `UPDATE "goal_checkpoints" SET "progress" = '{"artifactRef":"rewritten"}'::jsonb`;
    const remove = `DELETE FROM "goal_checkpoints"`;

    // The request role has no policy for UPDATE or DELETE, so it reaches no row.
    for (const write of [
      () =>
        runAsTenant(as(ada), () =>
          prisma.$executeRawUnsafe(`${rewrite} WHERE "goalId" = $1`, goalId),
        ),
      () => runAsTenant(as(ada), () => prisma.$executeRawUnsafe(rewrite)),
      () =>
        runAsTenant(as(ada), () =>
          prisma.$executeRawUnsafe(`${remove} WHERE "goalId" = $1`, goalId),
        ),
      () => runAsTenant(as(ada), () => prisma.$executeRawUnsafe(remove)),
    ]) {
      await expect(write()).resolves.toBe(0);
    }
    // A system context reaches the rows for an update, which the trigger refuses; a delete
    // reaches none even there: the restrictive policy holds every runtime-login session.
    for (const wipe of [
      () =>
        runAsSystem(reason, () =>
          prisma.$executeRawUnsafe(`${remove} WHERE "goalId" = $1`, goalId),
        ),
      () => runAsSystem(reason, () => prisma.$executeRawUnsafe(remove)),
    ]) {
      await expect(wipe()).resolves.toBe(0);
    }

    // A system context passes the row policy, and the trigger still refuses the rewrite.
    await expect(
      runAsSystem(reason, () =>
        prisma.$executeRawUnsafe(
          `UPDATE "goal_checkpoints" SET "progress" = '{"artifactRef":"rewritten"}'::jsonb
           WHERE "goalId" = $1 AND "version" = 1`,
          goalId,
        ),
      ),
    ).rejects.toThrow(/goal_checkpoints is append-only/);

    // The table owner may write any table, so only the trigger stands between it and a rewrite.
    // It guards every column of the receipt, not only the progress.
    for (const [column, value] of [
      ["stepKey", "quote/rewritten/v1"],
      ["progress", '{"artifactRef":"f9","digest":"h9"}'],
      ["generation", "9"],
      ["schemaVersion", "9"],
      ["batchId", "b2"],
      ["version", "9"],
      ["createdAt", "2000-01-01T00:00:00Z"],
      ["goalId", otherGoal],
    ] as const) {
      await expect(
        runAsSystem(reason, () =>
          owner.prisma.$executeRawUnsafe(
            `UPDATE "goal_checkpoints" SET "${column}" = $1
             WHERE "goalId" = $2 AND "version" = 1`,
            value,
            goalId,
          ),
        ),
        column,
      ).rejects.toThrow(/goal_checkpoints is append-only/);
    }

    // An upsert on the primary key reaches the same row trigger.
    await expect(
      runAsSystem(reason, () =>
        owner.prisma.$executeRawUnsafe(
          `INSERT INTO "goal_checkpoints"
             ("goalId", "version", "generation", "batchId", "stepKey", "progress")
           VALUES ($1, 1, 1, $2, 'quote/a/v9', '{"artifactRef":"f9","digest":"h9"}'::jsonb)
           ON CONFLICT ("goalId", "version") DO UPDATE
             SET "stepKey" = 'quote/a/v9', "progress" = '{"artifactRef":"f9","digest":"h9"}'::jsonb`,
          goalId,
          "b1",
        ),
      ),
    ).rejects.toThrow(/goal_checkpoints is append-only/);

    // TRUNCATE skips row policies, so the runtime login must not hold that privilege at all.
    for (const wipe of [
      () => runAsTenant(as(ada), () => prisma.$executeRawUnsafe('TRUNCATE "goal_checkpoints"')),
      () => runAsSystem(reason, () => prisma.$executeRawUnsafe('TRUNCATE "goal_checkpoints"')),
    ]) {
      await expect(wipe()).rejects.toThrow(/permission denied/);
    }
    expect(await stored(goalId)).toEqual(before);
  });

  it("refuses to rename a batch while its checkpoints would have to follow, keeping every row as written", async () => {
    const goalId = await addGoal("rename");
    await addBatch(goalId, "b1");
    await insertRow(system, row(goalId, "b1", 1n, "quote/a/v1", { progress: quote("f1", "h1") }));
    // The composite foreign key is ON UPDATE CASCADE, yet an append-only checkpoint may not
    // change its batchId: the cascade update reaches the row trigger and the statement fails.
    await expect(
      runAsSystem(reason, () =>
        owner.prisma.$executeRawUnsafe(
          `UPDATE "goal_batches" SET "batchId" = 'renamed' WHERE "goalId" = $1 AND "batchId" = 'b1'`,
          goalId,
        ),
      ),
    ).rejects.toThrow(/goal_checkpoints is append-only/);
    expect(
      await system.goalBatch.findMany({ where: { goalId }, select: { batchId: true } }),
    ).toEqual([{ batchId: "b1" }]);
    expect(await stored(goalId)).toMatchObject([
      {
        version: 1n,
        batchId: "b1",
        stepKey: "quote/a/v1",
        progress: { artifactRef: "f1", digest: "h1" },
      },
    ]);
  });

  it("lets a member read only her own goal's checkpoints, and takes no write from the request role", async () => {
    const ownGoal = await addGoal("rls-own");
    const mateGoal = await addGoal("rls-mate", beaChat, bea);
    const awayGoal = await addGoal("rls-away", away, awayMember);
    await addBatch(ownGoal, "b1");
    await addBatch(mateGoal, "b1");
    await addBatch(awayGoal, "b1");
    // A system context is the only writer: the request role has no insert policy.
    await runAsSystem(reason, async () => {
      await insertRow(prisma, row(ownGoal, "b1", 1n, "quote/a/v1"));
      await insertRow(prisma, row(mateGoal, "b1", 1n, "quote/a/v1"));
      await insertRow(prisma, row(awayGoal, "b1", 1n, "quote/a/v1"));
    });

    const visible = (tenant: { spaceId: string; userId: string }, goalId: string) =>
      runAsTenant(tenant, () =>
        prisma.$queryRawUnsafe<Array<{ version: bigint; stepKey: string }>>(
          `SELECT "version", "stepKey" FROM "goal_checkpoints"
           WHERE "goalId" = $1 ORDER BY "version" ASC`,
          goalId,
        ),
      );
    expect(await visible(as(ada), ownGoal)).toEqual([{ version: 1n, stepKey: "quote/a/v1" }]);
    expect(await visible(as(bea), ownGoal)).toEqual([]);
    expect(await visible(as(ada), mateGoal)).toEqual([]);
    expect(await visible(as(bea), mateGoal)).toEqual([{ version: 1n, stepKey: "quote/a/v1" }]);
    // The same member in another Space of hers is another tenant to these checkpoints.
    const elsewhere = { spaceId: otherSpace, userId: ada.userId };
    expect(await visible(elsewhere, awayGoal)).toEqual([{ version: 1n, stepKey: "quote/a/v1" }]);
    expect(await visible(elsewhere, ownGoal)).toEqual([]);
    expect(await visible(as(ada), awayGoal)).toEqual([]);

    // No row is visible without a context, straight from the table.
    expect(
      await prisma.$queryRawUnsafe<Array<{ count: number }>>(
        `SELECT count(*)::int AS count FROM "goal_checkpoints" WHERE "goalId" = $1`,
        ownGoal,
      ),
    ).toEqual([{ count: 0 }]);

    // A tenant plain INSERT is refused by row security, for its own goal and for another's.
    await expect(
      runAsTenant(as(ada), () =>
        insertRow(prisma, row(ownGoal, "b1", 2n, "quote/b/v1", { progress: quote("f2", "h2") })),
      ),
    ).rejects.toSatisfy(rawRefused("42501", /row-level security/));
    await expect(
      runAsTenant(as(bea), () => insertRow(prisma, row(ownGoal, "b1", 2n, "quote/b/v1"))),
    ).rejects.toSatisfy(rawRefused("42501", /row-level security/));
    expect(await stored(ownGoal)).toHaveLength(1);
  });

  it("hides a goal's checkpoints from its member once the chat anchor or the membership binding is gone", async () => {
    const readable = (tenant: { spaceId: string; userId: string }, goalId: string) =>
      runAsTenant(tenant, () =>
        prisma.$queryRawUnsafe<Array<{ stepKey: string }>>(
          `SELECT "stepKey" FROM "goal_checkpoints" WHERE "goalId" = $1`,
          goalId,
        ),
      );
    // A goal whose private chat is gone is no longer readable through the request role, while
    // its checkpoint row itself stays.
    const chat = await newChat(ada);
    const anchored = await addGoal("anchor-gone", chat, ada);
    await addBatch(anchored, "b1");
    await insertRow(system, row(anchored, "b1", 1n, "quote/a/v1"));
    expect(await readable(as(ada), anchored)).toEqual([{ stepKey: "quote/a/v1" }]);
    await system.thread.delete({ where: { id: chat.threadId } });
    expect(await readable(as(ada), anchored)).toEqual([]);
    expect(await stored(anchored)).toHaveLength(1);

    // A goal whose member instance no longer exists is hidden the same way.
    const deeGoal = await addGoal("member-gone", deeChat, dee);
    await addBatch(deeGoal, "b1");
    await insertRow(system, row(deeGoal, "b1", 1n, "quote/a/v1", { progress: quote("f5", "h5") }));
    expect(await readable(as(dee), deeGoal)).toEqual([{ stepKey: "quote/a/v1" }]);
    await system.spaceMember.delete({ where: { id: dee.membershipId } });
    expect(await readable(as(dee), deeGoal)).toEqual([]);
    expect(await stored(deeGoal)).toHaveLength(1);
  });

  it("ignores a bypass that a tenant session turns on itself, without the key", async () => {
    const ownGoal = await addGoal("bypass-own");
    const mateGoal = await addGoal("bypass-mate", beaChat, bea);
    await addBatch(ownGoal, "b1");
    await addBatch(mateGoal, "b1");
    await insertRow(system, row(ownGoal, "b1", 1n, "quote/a/v1"));
    await insertRow(system, row(mateGoal, "b1", 1n, "quote/a/v1"));

    const client = await runtime.pool.connect();
    try {
      for (const keyGuess of ["", "guess"]) {
        await client.query(
          "SELECT set_config('app.space_id', $1, false), set_config('app.user_id', $2, false), set_config('app.rls_bypass', 'on', false), set_config('app.rls_bypass_key', $3, false)",
          [space, ada.userId, keyGuess],
        );
        // Straight from the table: a join to goals would hide behind that table's own policies.
        const visible = await client.query<{ count: number }>(
          `SELECT count(*)::int AS count FROM "goal_checkpoints"`,
        );
        const own = await client.query<{ count: number }>(
          `SELECT count(*)::int AS count FROM "goal_checkpoints" c
           JOIN "goals" g ON g.id = c."goalId" WHERE g."ownerId" = $1`,
          [ada.userId],
        );
        // Hers to read, and not one checkpoint more: the key is what a bypass needs.
        expect(own.rows[0]!.count, keyGuess).toBeGreaterThan(0);
        expect(visible.rows[0]!.count, keyGuess).toBe(own.rows[0]!.count);
        await expect(
          client.query(
            `INSERT INTO "goal_checkpoints"
               ("goalId", "version", "generation", "batchId", "stepKey", "progress")
             VALUES ($1, 2, 1, 'b1', 'quote/b/v1', '{}'::jsonb)`,
            [mateGoal],
          ),
          keyGuess,
        ).rejects.toThrow(/row-level security/);
      }
    } finally {
      client.release(true);
    }
  });

  it("reads committed checkpoints back from a second connection ordered by version", async () => {
    const goalId = await addGoal("second-connection");
    await addBatch(goalId, "b1");
    // Written out of order, each statement committed on the request login's system context.
    await runAsSystem(reason, async () => {
      await insertRow(prisma, row(goalId, "b1", 2n, "quote/b/v1", { progress: quote("f2", "h2") }));
      await insertRow(prisma, row(goalId, "b1", 1n, "quote/a/v1", { progress: quote("f1", "h1") }));
    });
    // The table owner's second pool reads both committed rows in version order.
    expect(
      (await stored(goalId)).map(({ version, stepKey, progress }) => ({
        version,
        stepKey,
        progress,
      })),
    ).toEqual([
      { version: 1n, stepKey: "quote/a/v1", progress: { artifactRef: "f1", digest: "h1" } },
      { version: 2n, stepKey: "quote/b/v1", progress: { artifactRef: "f2", digest: "h2" } },
    ]);

    // A fresh client on the request login sees the same committed rows as a system context.
    const second = createDb(runtimeUrl!);
    try {
      const rows = await runAsSystem(reason, () =>
        second.prisma.$queryRawUnsafe<Array<{ version: bigint; stepKey: string }>>(
          `SELECT "version", "stepKey" FROM "goal_checkpoints"
           WHERE "goalId" = $1 ORDER BY "version" ASC`,
          goalId,
        ),
      );
      expect(rows).toEqual([
        { version: 1n, stepKey: "quote/a/v1" },
        { version: 2n, stepKey: "quote/b/v1" },
      ]);
      // The same two receipts through that client's request-role scope.
      const scoped = await runAsTenant(as(ada), () =>
        second.prisma.$queryRawUnsafe<Array<{ version: bigint; digest: string }>>(
          `SELECT "version", "progress"->>'digest' AS "digest" FROM "goal_checkpoints"
           WHERE "goalId" = $1 ORDER BY "version" ASC`,
          goalId,
        ),
      );
      expect(scoped).toEqual([
        { version: 1n, digest: "h1" },
        { version: 2n, digest: "h2" },
      ]);
    } finally {
      await second.prisma.$disconnect();
      await second.pool.end();
    }
  });

  it("deletes a goal's checkpoints with the goal and leaves other goals' checkpoints", async () => {
    const doomed = await addGoal("cascade-doomed");
    const mate = await addGoal("cascade-mate", beaChat, bea);
    const spared = await addGoal("cascade-spared");
    for (const goalId of [doomed, mate, spared]) {
      await addBatch(goalId, "b1");
      await insertRow(system, row(goalId, "b1", 1n, "quote/a/v1"));
      await insertRow(system, row(goalId, "b1", 2n, "quote/b/v1", { progress: quote("f2", "h2") }));
    }

    // The table owner's connection deletes the goal; its batch and both checkpoints go with it.
    await runAsSystem(reason, () => owner.prisma.goal.delete({ where: { id: doomed } }));
    expect(await stored(doomed)).toEqual([]);
    expect(await stored(mate)).toHaveLength(2);
    expect(await stored(spared)).toHaveLength(2);

    // A second goal deleted through the request login's system context takes its own rows only.
    await system.goal.delete({ where: { id: mate } });
    expect(await stored(mate)).toEqual([]);
    expect(await stored(spared)).toHaveLength(2);

    // Deleting one batch takes only that batch's checkpoints. A referential action is not held
    // by the row policies, so it reaches the checkpoints from the owner connection and from the
    // runtime login's system context alike.
    const split = await addGoal("cascade-split");
    await addBatch(split, "b1", { state: "closed" });
    await addBatch(split, "b2");
    await insertRow(system, row(split, "b1", 1n, "quote/a/v1"));
    await insertRow(system, row(split, "b2", 2n, "quote/b/v1", { progress: quote("f2", "h2") }));
    await runAsSystem(reason, () =>
      owner.prisma.goalBatch.delete({
        where: { goalId_batchId: { goalId: split, batchId: "b1" } },
      }),
    );
    expect(await stored(split)).toMatchObject([{ version: 2n, batchId: "b2" }]);
    await system.goalBatch.delete({
      where: { goalId_batchId: { goalId: split, batchId: "b2" } },
    });
    expect(await stored(split)).toEqual([]);
    expect(await system.goal.count({ where: { id: split } })).toBe(1);
    expect(await stored(spared)).toHaveLength(2);
  });

  it("scopes step keys and batch ids per goal and reads versions in order", async () => {
    const first = await addGoal("scope-first");
    const second = await addGoal("scope-second");
    await addBatch(first, "b1");
    await addBatch(first, "b2", { state: "closed" });
    await addBatch(second, "b1");
    // The same step key and batch id complete a step in two different goals.
    await insertRow(system, row(first, "b1", 1n, "quote/a/v1", { progress: quote("f1", "h1") }));
    await insertRow(
      system,
      row(second, "b1", 1n, "quote/a/v1", { progress: quote("f1-other", "h1-other") }),
    );
    // Within one goal the step key is unique across its batches, even when both use the same step.
    await expect(
      insertRow(
        system,
        row(first, "b2", 2n, "quote/a/v1", { progress: quote("f1-retry", "h1-retry") }),
      ),
    ).rejects.toSatisfy(uniqueRefused("goal_checkpoints_goalId_stepKey_key"));
    // Rows written out of version order still read in order.
    await insertRow(system, row(first, "b1", 4n, "quote/d/v1", { progress: quote("f4", "h4") }));
    await insertRow(system, row(first, "b1", 3n, "quote/c/v1", { progress: quote("f3", "h3") }));
    expect((await stored(first)).map(({ version, stepKey }) => ({ version, stepKey }))).toEqual([
      { version: 1n, stepKey: "quote/a/v1" },
      { version: 3n, stepKey: "quote/c/v1" },
      { version: 4n, stepKey: "quote/d/v1" },
    ]);
    expect(
      (await stored(second)).map(({ batchId, stepKey, progress }) => ({
        batchId,
        stepKey,
        progress,
      })),
    ).toEqual([
      {
        batchId: "b1",
        stepKey: "quote/a/v1",
        progress: { artifactRef: "f1-other", digest: "h1-other" },
      },
    ]);
  });

  // The tests below reach the table through the model; the ones above use raw SQL only, as the
  // model did not exist when they were written.

  // The same receipt as `row`, as the model takes it: the progress is a JSON value, not its text.
  const receipt = (
    goalId: string,
    batchId: string,
    version: bigint,
    stepKey: string,
    progress: Prisma.InputJsonValue = { artifactRef: "f1", digest: "h1" },
  ): Prisma.GoalCheckpointUncheckedCreateInput => ({
    goalId,
    version,
    generation: 1n,
    batchId,
    stepKey,
    progress,
  });
  const receiptKey = (goalId: string, version: bigint) => ({ goalId_version: { goalId, version } });

  it("reaches the table through the model from a system context and reads both receipts back by version", async () => {
    const goalId = await addGoal("model-reach");
    const real = await addBatch(goalId, "b1");
    const first = { artifactRef: "f1", digest: "h1" };
    const second = { artifactRef: "f2", digest: "h2" };
    // No schema version and no receipt time are given: the column defaults fill both.
    await system.goalCheckpoint.create({ data: receipt(goalId, "b1", 1n, "quote/a/v1", first) });
    await system.goalCheckpoint.create({ data: receipt(goalId, "b1", 2n, "quote/b/v1", second) });

    // The table owner's second pool reads both committed rows in version order, each naming
    // the batch it belongs to.
    const rows = await runAsSystem(reason, () =>
      owner.prisma.goalCheckpoint.findMany({
        where: { goalId },
        orderBy: { version: "asc" },
        include: { batch: true },
      }),
    );
    expect(
      rows.map(
        ({ version, generation, batchId, stepKey, schemaVersion, progress, createdAt, batch }) => ({
          version,
          generation,
          batchId,
          stepKey,
          schemaVersion,
          progress,
          createdAt,
          batch,
        }),
      ),
    ).toEqual([
      {
        version: 1n,
        generation: 1n,
        batchId: "b1",
        stepKey: "quote/a/v1",
        schemaVersion: 1,
        progress: first,
        createdAt: expect.any(Date),
        batch: real,
      },
      {
        version: 2n,
        generation: 1n,
        batchId: "b1",
        stepKey: "quote/b/v1",
        schemaVersion: 1,
        progress: second,
        createdAt: expect.any(Date),
        batch: real,
      },
    ]);
    // From the goal's side the same two receipts read in the same order. The goal reaches them
    // through its batches: the table has no key of its own to the goal.
    expect(
      await system.goal.findUnique({
        where: { id: goalId },
        select: {
          batches: {
            select: {
              checkpoints: {
                orderBy: { version: "asc" },
                select: { version: true, stepKey: true },
              },
            },
          },
        },
      }),
    ).toEqual({
      batches: [
        {
          checkpoints: [
            { version: 1n, stepKey: "quote/a/v1" },
            { version: 2n, stepKey: "quote/b/v1" },
          ],
        },
      ],
    });
  });

  it("treats the model as a protected table: a read without a context reaches nothing and is logged", async () => {
    const goalId = await addGoal("model-unscoped");
    await addBatch(goalId, "b1");
    await system.goalCheckpoint.create({ data: receipt(goalId, "b1", 1n, "quote/a/v1") });
    expect(ROW_SECURITY_MODELS.has("GoalCheckpoint")).toBe(true);

    // No context reaches the stored row, and the call is logged for the run to fail on.
    expect(await prisma.goalCheckpoint.findMany({ where: { goalId } })).toEqual([]);
    expect(drainUnscopedDatabaseAccess()).toContainEqual(
      expect.stringMatching(/^GoalCheckpoint\.findMany\n/),
    );
  });

  it("maps the table's refusals through the model and leaves the stored rows as they were", async () => {
    const goalId = await addGoal("model-refusals");
    const other = await addGoal("model-refusals-other");
    await addBatch(goalId, "b1");
    await addBatch(other, "theirs");
    await system.goalCheckpoint.create({ data: receipt(goalId, "b1", 1n, "quote/a/v1") });
    const before = await stored(goalId);

    // A system context reaches the row, and the append-only trigger still refuses the rewrite.
    await expect(
      system.goalCheckpoint.update({
        where: receiptKey(goalId, 1n),
        data: { progress: { artifactRef: "rewritten" } },
      }),
    ).rejects.toThrow(/goal_checkpoints is append-only/);
    // The restrictive delete policy holds every session of the runtime login, a system
    // context included.
    await expect(system.goalCheckpoint.deleteMany({ where: { goalId } })).resolves.toEqual({
      count: 0,
    });
    // A batch of another goal cannot carry a checkpoint, and a finished step has one receipt
    // whatever the version of a repeat.
    await expect(
      system.goalCheckpoint.create({ data: receipt(goalId, "theirs", 2n, "quote/c/v1") }),
    ).rejects.toSatisfy(isForeignKeyViolation);
    await expect(
      system.goalCheckpoint.create({
        data: receipt(goalId, "b1", 2n, "quote/a/v1", {
          artifactRef: "f1-retry",
          digest: "h1-retry",
        }),
      }),
    ).rejects.toSatisfy(isUniqueViolation);
    // The bounds hold through the model as they hold through raw SQL.
    const refused: Array<[string, Prisma.GoalCheckpointUncheckedCreateInput, RegExp]> = [
      [
        "version 0",
        receipt(goalId, "b1", 0n, "quote/zero/v1"),
        /violates check constraint "goal_checkpoints_version_check"/,
      ],
      [
        "an array as the progress",
        receipt(goalId, "b1", 2n, "quote/array/v1", [1, 2]),
        /violates check constraint "goal_checkpoints_progress_check"/,
      ],
      [
        "a progress over 16 KiB",
        receipt(goalId, "b1", 2n, "quote/too-big/v1", { k: "x".repeat(16376) }),
        /violates check constraint "goal_checkpoints_progress_check"/,
      ],
    ];
    for (const [name, data, words] of refused) {
      await expect(system.goalCheckpoint.create({ data }), name).rejects.toThrow(words);
    }
    expect(await stored(goalId)).toEqual(before);
  });

  it("lets the request role read her own goal's checkpoints through the model and take no write", async () => {
    const ownGoal = await addGoal("model-rls-own");
    const mateGoal = await addGoal("model-rls-mate", beaChat, bea);
    await addBatch(ownGoal, "b1");
    await addBatch(mateGoal, "b1");
    await system.goalCheckpoint.create({ data: receipt(ownGoal, "b1", 1n, "quote/a/v1") });
    await system.goalCheckpoint.create({
      data: receipt(ownGoal, "b1", 2n, "quote/b/v1", { artifactRef: "f2", digest: "h2" }),
    });
    await system.goalCheckpoint.create({ data: receipt(mateGoal, "b1", 1n, "quote/a/v1") });
    const before = await stored(ownGoal);

    // A member reads the checkpoints of her own goal, and none of another member's.
    const visible = (goalId: string) =>
      runAsTenant(as(ada), () =>
        prisma.goalCheckpoint.findMany({
          where: { goalId },
          orderBy: { version: "asc" },
          select: { version: true, stepKey: true, progress: true },
        }),
      );
    expect(await visible(ownGoal)).toEqual([
      { version: 1n, stepKey: "quote/a/v1", progress: { artifactRef: "f1", digest: "h1" } },
      { version: 2n, stepKey: "quote/b/v1", progress: { artifactRef: "f2", digest: "h2" } },
    ]);
    expect(await visible(mateGoal)).toEqual([]);

    // The request role has no policy for a write: its insert is refused, and an update or a
    // delete reaches no row.
    await expect(
      runAsTenant(as(ada), () =>
        prisma.goalCheckpoint.create({ data: receipt(ownGoal, "b1", 3n, "quote/c/v1") }),
      ),
    ).rejects.toThrow(/violates row-level security/);
    await expect(
      runAsTenant(as(ada), () =>
        prisma.goalCheckpoint.update({
          where: receiptKey(ownGoal, 1n),
          data: { progress: { artifactRef: "rewritten" } },
        }),
      ),
    ).rejects.toSatisfy(isRecordNotFound);
    await expect(
      runAsTenant(as(ada), () => prisma.goalCheckpoint.deleteMany({ where: { goalId: ownGoal } })),
    ).resolves.toEqual({ count: 0 });
    expect(await stored(ownGoal)).toEqual(before);
  });
});
