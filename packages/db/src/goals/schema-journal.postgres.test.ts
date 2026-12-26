import { createHash, randomUUID } from "node:crypto";
import { deferred } from "@rakazo/core/test-async";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PrismaClient } from "../database/client.js";
import { createDb } from "../database/client.js";
import { isRecordNotFound, isUniqueViolation } from "../database/prisma-errors.js";
import {
  asSystem,
  drainUnscopedDatabaseAccess,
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

type Member = { userId: string; membershipId: string; threadId: string };
type Chat = { botId: string; threadId: string };
type Decision = {
  goalId: string;
  commandKey: string;
  revision: bigint;
  inputHash: string;
  actorKind: string;
  disposition: string;
  subjectRef: string | null;
  reason: string | null;
  ruleVersion: string | null;
};

/** Every column of the table: none of them holds the text of a command. */
const COLUMNS = [
  "actorKind",
  "commandKey",
  "createdAt",
  "disposition",
  "goalId",
  "inputHash",
  "reason",
  "revision",
  "ruleVersion",
  "subjectRef",
];

describePostgres("goal journal receipts (PostgreSQL)", () => {
  const suffix = randomUUID();
  const organization = `goal-journal-org-${suffix}`;
  const space = `goal-journal-space-${suffix}`;
  const otherSpace = `goal-journal-other-${suffix}`;
  const reason = "goal journal test";
  let runtime: ReturnType<typeof createDb>;
  let owner: ReturnType<typeof createDb>;
  let prisma: PrismaClient;
  let system: PrismaClient;
  let botId = "";
  let ada: Member;
  let bea: Member;
  const userIds: string[] = [];
  const goal = (name: string) => `goal-journal-${name}-${suffix}`;
  const adaGoal = goal("ada");
  const beaGoal = goal("bea");

  const decision = (
    goalId: string,
    commandKey: string,
    revision: bigint,
    disposition: string,
  ): Decision => ({
    goalId,
    commandKey,
    revision,
    inputHash: `hash-${commandKey}`,
    actorKind: "member",
    disposition,
    subjectRef: `receipt-${commandKey}`,
    reason: null,
    ruleVersion: null,
  });
  const key = (goalId: string, commandKey: string) => ({
    goalId_commandKey: { goalId, commandKey },
  });
  const as = (member: Member) => ({ spaceId: space, userId: member.userId });
  const goalFor = (member: Member, id: string, chat?: Chat) => ({
    id,
    spaceId: space,
    ownerId: member.userId,
    membershipId: member.membershipId,
    botId: chat?.botId ?? botId,
    threadId: chat?.threadId ?? member.threadId,
    creationKey: `k-${id}`,
    creationHash: `hash-${id}`,
    instructionRef: `instruction-${id}`,
    policyRef: `policy-${id}`,
  });
  const addMember = async (name: string): Promise<{ userId: string }> => {
    const userId = `goal-journal-${name}-${suffix}`;
    userIds.push(userId);
    const data = { id: randomUUID(), organizationId: organization, userId, role: "owner" };
    await system.user.create({
      data: { id: userId, name, email: `${userId}@example.test`, emailVerified: false },
    });
    await system.member.create({ data: { ...data, createdAt: new Date() } });
    return { userId };
  };
  const addMembership = async (user: { userId: string }): Promise<Member> => {
    const data = { id: randomUUID(), organizationId: organization, spaceId: space };
    const membership = await system.spaceMember.create({
      data: { ...data, userId: user.userId, role: "owner", createdAt: new Date() },
    });
    const thread = await system.thread.create({
      data: { spaceId: space, userId: user.userId, memberBotId: botId, memberUserId: user.userId },
    });
    return { userId: user.userId, membershipId: membership.id, threadId: thread.id };
  };
  // A private chat of Ada's with a bot of its own, so removing it leaves her other goals alone.
  const newChat = async (): Promise<Chat> => {
    const own = await system.bot.create({
      data: { spaceId: space, userId: ada.userId, name: "Planner to go", color: "blue" },
    });
    const thread = await system.thread.create({
      data: { spaceId: space, userId: ada.userId, memberBotId: own.id, memberUserId: ada.userId },
    });
    return { botId: own.id, threadId: thread.id };
  };
  // The stored rows, read from the table owner's connection on a second pool.
  const storedReceipts = (where: { goalId: string }) =>
    runAsSystem(reason, () =>
      owner.prisma.goalJournal.findMany({
        where,
        orderBy: [{ revision: "asc" }, { commandKey: "asc" }],
      }),
    );
  const storedCount = (goalId: string) =>
    runAsSystem(reason, () => owner.prisma.goalJournal.count({ where: { goalId } }));

  beforeAll(async () => {
    runtime = createDb(runtimeUrl!);
    owner = createDb(migrationUrl!);
    prisma = runtime.prisma;
    system = asSystem(prisma);
    await system.organization.create({
      data: { id: organization, name: "Goal journal", slug: organization, createdAt: new Date() },
    });
    await system.space.create({
      data: { id: space, organizationId: organization, name: "Goals" },
    });
    const adaUser = await addMember("ada");
    const beaUser = await addMember("bea");
    botId = (
      await system.bot.create({
        data: { spaceId: space, userId: adaUser.userId, name: "Planner", color: "blue" },
      })
    ).id;
    ada = await addMembership(adaUser);
    bea = await addMembership(beaUser);
    // Ada also belongs to a second Space, where she has no chat with any bot.
    await system.space.create({
      data: { id: otherSpace, organizationId: organization, name: "Other" },
    });
    await system.spaceMember.create({
      data: {
        id: randomUUID(),
        organizationId: organization,
        spaceId: otherSpace,
        userId: ada.userId,
        role: "owner",
        createdAt: new Date(),
      },
    });
    await system.goal.create({ data: goalFor(ada, adaGoal) });
    await system.goal.create({ data: goalFor(bea, beaGoal) });
    await system.goalJournal.createMany({
      data: [
        decision(adaGoal, "k1", 2n, "paused"),
        decision(adaGoal, "k2", 3n, "idle"),
        decision(beaGoal, "b1", 2n, "ready"),
      ],
    });
  });

  afterAll(async () => {
    if (!prisma) return;
    try {
      await system.goal.deleteMany({ where: { spaceId: space } });
      await system.organization.deleteMany({ where: { id: organization } });
      await system.user.deleteMany({ where: { id: { in: userIds } } });
    } finally {
      await runtime.prisma.$disconnect();
      await runtime.pool.end();
      await owner.prisma.$disconnect();
      await owner.pool.end();
    }
  });

  it("reads a goal's receipts by revision and then by key, keeping the first decision", async () => {
    const paged = goal("paged");
    await system.goal.create({ data: goalFor(ada, paged) });
    const first = decision(paged, "k1", 2n, "paused");
    await system.goalJournal.create({ data: first });
    await system.goalJournal.create({ data: decision(paged, "k2", 3n, "idle") });
    // Two decisions at one revision, written out of key order.
    await system.goalJournal.create({ data: decision(paged, "k4-b", 4n, "running") });
    await system.goalJournal.create({ data: decision(paged, "k4-a", 4n, "waiting_input") });
    // A revision past 32 bits, which the counter of a long-lived goal will reach.
    await system.goalJournal.create({ data: decision(paged, "k5", 2n ** 33n, "running") });
    const page = (after?: string) =>
      runAsSystem(reason, () =>
        owner.prisma.goalJournal.findMany({
          where: { goalId: paged },
          orderBy: [{ revision: "asc" }, { commandKey: "asc" }],
          ...(after && { cursor: key(paged, after), skip: 1 }),
          take: 2,
          select: { commandKey: true, revision: true, disposition: true },
        }),
      );

    expect(await page()).toEqual([
      { commandKey: "k1", revision: 2n, disposition: "paused" },
      { commandKey: "k2", revision: 3n, disposition: "idle" },
    ]);
    expect(await page("k2")).toEqual([
      { commandKey: "k4-a", revision: 4n, disposition: "waiting_input" },
      { commandKey: "k4-b", revision: 4n, disposition: "running" },
    ]);
    expect(await page("k4-b")).toEqual([
      { commandKey: "k5", revision: 2n ** 33n, disposition: "running" },
    ]);
    expect(await storedReceipts({ goalId: paged })).toEqual([
      expect.objectContaining(first),
      expect.objectContaining({ commandKey: "k2", revision: 3n, disposition: "idle" }),
      expect.objectContaining({ commandKey: "k4-a" }),
      expect.objectContaining({ commandKey: "k4-b" }),
      expect.objectContaining({ commandKey: "k5" }),
    ]);

    const indexes = await owner.prisma.$queryRaw<Array<{ indexdef: string }>>`
      SELECT indexdef FROM pg_indexes WHERE tablename = 'goal_journal'`;
    expect(indexes.map((index) => index.indexdef)).toContainEqual(
      expect.stringContaining('("goalId", revision, "commandKey")'),
    );
  });

  it("refuses a second decision under the first command key and keeps the first receipt", async () => {
    const replaced = { ...decision(adaGoal, "k1", 9n, "stopped"), inputHash: "hash-replaced" };

    await expect(system.goalJournal.create({ data: replaced })).rejects.toSatisfy(
      isUniqueViolation,
    );
    // The table owner may write any table, so only the trigger stands between it and a rewrite.
    await expect(
      runAsSystem(reason, () =>
        owner.prisma.goalJournal.upsert({
          where: key(adaGoal, "k1"),
          create: replaced,
          update: { revision: 9n, disposition: "stopped", inputHash: "hash-replaced" },
        }),
      ),
    ).rejects.toThrow(/append-only/);

    expect(
      await runAsSystem(reason, () =>
        owner.prisma.goalJournal.findUnique({ where: key(adaGoal, "k1") }),
      ),
    ).toMatchObject({ revision: 2n, disposition: "paused", inputHash: "hash-k1" });
  });

  it("refuses to rewrite or remove a receipt, whoever tries", async () => {
    const where = key(adaGoal, "k1");
    const data = { disposition: "stopped" };
    const before = await storedCount(adaGoal);
    const first = () =>
      runAsSystem(reason, () =>
        owner.prisma.goalJournal.findUnique({
          where,
          select: { disposition: true, inputHash: true },
        }),
      );
    const stop = (client: PrismaClient) => client.$executeRaw`
      UPDATE "goal_journal" SET "disposition" = 'stopped'
      WHERE "goalId" = ${adaGoal} AND "commandKey" = 'k1'`;
    const removeAll = (client: PrismaClient) =>
      client.goalJournal.deleteMany({ where: { goalId: adaGoal } });

    // No policy covers UPDATE or DELETE, so the request role and a system context on the
    // runtime login both reach no row, whether they go through the client or straight to SQL.
    // An upsert that finds the row stops at that policy instead of rewriting it.
    await expect(
      runAsTenant(as(ada), () => prisma.goalJournal.update({ where, data })),
    ).rejects.toSatisfy(isRecordNotFound);
    await expect(
      runAsTenant(as(ada), () =>
        prisma.goalJournal.upsert({
          where,
          create: decision(adaGoal, "k1", 9n, "stopped"),
          update: data,
        }),
      ),
    ).rejects.toThrow(/violates row-level security policy/);
    expect(await runAsTenant(as(ada), () => stop(prisma))).toBe(0);
    expect(await runAsTenant(as(ada), () => removeAll(prisma))).toEqual({ count: 0 });
    expect(await runAsSystem(reason, () => stop(prisma))).toBe(0);
    expect(await runAsSystem(reason, () => removeAll(prisma))).toEqual({ count: 0 });
    // TRUNCATE skips row policies, so the runtime login must not hold that privilege at all.
    for (const wipe of [
      () => runAsTenant(as(ada), () => prisma.$executeRawUnsafe('TRUNCATE "goal_journal"')),
      () => runAsSystem(reason, () => prisma.$executeRawUnsafe('TRUNCATE "goal_journal"')),
    ]) {
      await expect(wipe()).rejects.toThrow(/permission denied/);
    }
    // The table owner may write any table, so only the trigger stands between it and a rewrite.
    // It guards every column of the receipt, not only the decision.
    for (const [column, value] of [
      ["disposition", "stopped"],
      ["inputHash", "hash-rewritten"],
      ["subjectRef", "receipt-rewritten"],
      ["reason", "rewritten"],
      ["ruleVersion", "policy-rewritten"],
      ["revision", "9"],
    ] as const) {
      await expect(
        runAsSystem(reason, () =>
          owner.prisma.$executeRawUnsafe(
            `UPDATE "goal_journal" SET "${column}" = $1
             WHERE "goalId" = $2 AND "commandKey" = 'k1'`,
            value,
            adaGoal,
          ),
        ),
        column,
      ).rejects.toThrow(/append-only/);
    }

    expect(await first()).toEqual({ disposition: "paused", inputHash: "hash-k1" });
    expect(await storedCount(adaGoal)).toBe(before);
  });

  it("lets the request role read and append only the receipts of goals it may read", async () => {
    const before = await storedCount(adaGoal);
    const beaBefore = await storedCount(beaGoal);
    const visible = (member: Member, goalId: string) =>
      runAsTenant(as(member), () =>
        prisma.goalJournal.findMany({ where: { goalId }, select: { commandKey: true } }),
      );

    expect((await visible(ada, adaGoal)).map((row) => row.commandKey).sort()).toEqual(["k1", "k2"]);
    expect(await visible(ada, beaGoal)).toEqual([]);
    expect(await visible(bea, adaGoal)).toEqual([]);
    expect((await visible(bea, beaGoal)).map((row) => row.commandKey)).toEqual(["b1"]);
    // A system context on the same login reads any goal's receipts: the policies on goals
    // are what let it through.
    expect(
      await runAsSystem(reason, () =>
        prisma.goalJournal.findMany({
          where: { goalId: beaGoal },
          orderBy: { commandKey: "asc" },
          select: { commandKey: true },
        }),
      ),
    ).toEqual([{ commandKey: "b1" }]);
    // The same member in another Space of hers is another tenant to this journal.
    expect(
      await runAsTenant({ spaceId: otherSpace, userId: ada.userId }, () =>
        prisma.goalJournal.count({ where: { goalId: adaGoal } }),
      ),
    ).toBe(0);

    await runAsTenant(as(ada), () =>
      prisma.goalJournal.create({ data: decision(adaGoal, "k3", 4n, "review") }),
    );
    expect(await storedReceipts({ goalId: adaGoal })).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ commandKey: "k3", disposition: "review" }),
      ]),
    );
    await expect(
      runAsTenant(as(ada), () =>
        prisma.goalJournal.create({ data: decision(beaGoal, "k3", 4n, "review") }),
      ),
    ).rejects.toThrow(/row-level security/);
    // A plain INSERT has no RETURNING for the read policy to catch, so the policy must hold.
    await expect(
      runAsTenant(
        as(ada),
        () => prisma.$executeRaw`
        INSERT INTO "goal_journal"
          ("goalId", "commandKey", "revision", "inputHash", "actorKind", "disposition")
        VALUES (${beaGoal}, 'k-plain', 1, 'hash-k-plain', 'member', 'ready')`,
      ),
    ).rejects.toThrow(/row-level security/);
    expect(await storedCount(beaGoal)).toBe(beaBefore);
    expect(await storedCount(adaGoal)).toBe(before + 1);

    expect(await prisma.goalJournal.findMany({ where: { goalId: adaGoal } })).toEqual([]);
    expect(drainUnscopedDatabaseAccess()).toContainEqual(
      expect.stringMatching(/^GoalJournal\.findMany\n/),
    );
  });

  it("ignores a bypass that a tenant session turns on itself, without the key", async () => {
    // Another member's receipt is in the journal for the flag to uncover.
    expect(await storedCount(beaGoal)).toBeGreaterThan(0);
    const client = await runtime.pool.connect();
    try {
      // What SQL run for a member could do to its own session, with no key and with a guess.
      for (const key of ["", "guess"]) {
        await client.query(
          "SELECT set_config('app.space_id', $1, false), set_config('app.user_id', $2, false), set_config('app.rls_bypass', 'on', false), set_config('app.rls_bypass_key', $3, false)",
          [space, ada.userId, key],
        );
        // Straight from the journal: a join to goals would hide behind that table's own policies.
        const visible = await client.query<{ count: number }>(
          `SELECT count(*)::int AS count FROM "goal_journal"`,
        );
        const own = await client.query<{ count: number }>(
          `SELECT count(*)::int AS count FROM "goal_journal" j
           JOIN "goals" g ON g.id = j."goalId" WHERE g."ownerId" = $1`,
          [ada.userId],
        );
        // Hers to read, and not one receipt more: the key is what a bypass needs.
        expect(own.rows[0]!.count, key).toBeGreaterThan(0);
        expect(visible.rows[0]!.count, key).toBe(own.rows[0]!.count);
        await expect(
          client.query(
            `INSERT INTO "goal_journal"
               ("goalId", "commandKey", "revision", "inputHash", "actorKind", "disposition")
             VALUES ($1, 'k-forged', 1, 'hash-k-forged', 'member', 'ready')`,
            [beaGoal],
          ),
          key,
        ).rejects.toThrow(/row-level security/);
      }
    } finally {
      client.release(true);
    }
  });

  it("hides a goal's receipts from its owner once the goal itself is hidden", async () => {
    const anchored = goal("anchored");
    const chat = await newChat();
    await system.goal.create({ data: goalFor(ada, anchored, chat) });
    await system.goalJournal.create({ data: decision(anchored, "k1", 1n, "ready") });
    const visible = () =>
      runAsTenant(as(ada), () => prisma.goalJournal.count({ where: { goalId: anchored } }));

    expect(await visible()).toBe(1);
    // The private chat is what ties this goal to its member; without it the goal is not hers.
    await system.thread.delete({ where: { id: chat.threadId } });

    expect(await visible()).toBe(0);
    await expect(
      runAsTenant(as(ada), () =>
        prisma.goalJournal.create({ data: decision(anchored, "k2", 2n, "ready") }),
      ),
    ).rejects.toThrow(/row-level security/);
    expect(await storedCount(anchored)).toBe(1);
  });

  it("goes with its goal, and a failed insert leaves nothing behind", async () => {
    const doomed = goal("doomed");
    await system.goal.create({ data: goalFor(ada, doomed) });
    await system.goalJournal.create({ data: decision(doomed, "k1", 1n, "ready") });
    await system.goal.delete({ where: { id: doomed } });
    expect(await storedCount(doomed)).toBe(0);

    const before = await storedCount(adaGoal);
    await expect(
      system.$transaction(async (tx) => {
        await tx.goalJournal.create({ data: decision(adaGoal, "k-aborted", 5n, "stopped") });
        throw new Error("abort the decision");
      }),
    ).rejects.toThrow(/abort the decision/);
    expect(await storedCount(adaGoal)).toBe(before);
  });

  it("keeps the digest and the references of a command, and has no column for its text", async () => {
    const audited = goal("audited");
    const instruction = `Watch three quotes for ${suffix} and mail the secret link`;
    const digest = createHash("sha256").update(instruction, "utf8").digest("hex");
    await system.goal.create({ data: goalFor(ada, audited) });
    await system.goalJournal.create({
      data: {
        ...decision(audited, "k1", 1n, "ready"),
        inputHash: digest,
        reason: "member_asked",
        ruleVersion: "policy-7",
      },
    });

    const [row] = await owner.prisma.$queryRaw<Array<Record<string, unknown>>>`
      SELECT * FROM "goal_journal" WHERE "goalId" = ${audited}`;
    expect(Object.keys(row!).sort()).toEqual(COLUMNS);
    expect(row!.inputHash).toBe(digest);
  });

  it("refuses a receipt without its goal, key, revision, digest, actor or decision", async () => {
    const bare = goal("bare");
    const receipt = {
      goalId: bare,
      commandKey: "k1",
      revision: 2,
      inputHash: "hash-k1",
      actorKind: "member",
      disposition: "paused",
    };
    await system.goal.create({ data: goalFor(ada, bare) });
    const insert = (row: Record<string, unknown>) => {
      const columns = Object.keys(row);
      return system.$executeRawUnsafe(
        `INSERT INTO "goal_journal" (${columns.map((column) => `"${column}"`).join(", ")})
         VALUES (${columns.map((_, index) => `$${index + 1}`).join(", ")})`,
        ...Object.values(row),
      );
    };

    // Written without a time, so the database stamps the receipt itself.
    const before = Date.now() - 1000;
    await insert(receipt);
    for (const column of Object.keys(receipt)) {
      const incomplete = Object.fromEntries(
        Object.entries(receipt).filter(([name]) => name !== column),
      );
      // A receipt that names no goal is stopped by the append policy before the constraint.
      await expect(insert(incomplete), column).rejects.toThrow(
        /null value in column|row-level security/,
      );
    }
    const stamped = await owner.prisma.$queryRaw<Array<{ createdAt: Date }>>`
      SELECT "createdAt" FROM "goal_journal" WHERE "goalId" = ${bare}`;
    expect(stamped[0]!.createdAt.getTime()).toBeGreaterThanOrEqual(before);
    expect(await storedCount(bare)).toBe(1);
  });

  it("keeps one receipt when two connections decide the same command key at once", async () => {
    const raced = goal("raced");
    await system.goal.create({ data: goalFor(ada, raced) });
    const inserted = deferred();
    const committed = deferred();
    const winner = system.$transaction(async (tx) => {
      await tx.goalJournal.create({ data: decision(raced, "k1", 2n, "paused") });
      inserted.resolve();
      await committed.promise;
    });
    await inserted.promise;
    const loser = system.$transaction((tx) =>
      tx.goalJournal.create({ data: decision(raced, "k1", 2n, "running") }),
    );
    committed.resolve();

    await expect(winner).resolves.toBeUndefined();
    await expect(loser).rejects.toSatisfy(isUniqueViolation);
    expect(await storedReceipts({ goalId: raced })).toEqual([
      expect.objectContaining({ commandKey: "k1", disposition: "paused" }),
    ]);
  });
});
