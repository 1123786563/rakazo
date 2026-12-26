import { randomBytes, randomUUID } from "node:crypto";
import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { normalizeCreateGoal } from "@rakazo/contracts";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Prisma } from "../database/client.js";
import { createDb } from "../database/client.js";
import { deployMigrations } from "../database/deferred-migrations.js";
import {
  asSystem,
  runAsSystem,
  runAsSystemInTransaction,
  runAsTenant,
} from "../database/row-security.js";
import { IsolationError } from "../database/scope.js";
import { ContentDecryptionError } from "../encryption/content-crypto.js";
import type { GoalDisplayTitleSpace } from "../encryption/content-encryption.js";
import {
  contentEncryptionOf,
  openGoalDisplayTitle,
  sealGoalDisplayTitle,
} from "../encryption/content-encryption.js";
import { LocalKeyProvider } from "../encryption/content-keys.js";
import { bindSourceIn } from "./bind.js";
import { controlGoalIn } from "./control.js";
import { createGoalIn } from "./create.js";
import type { GoalSession } from "./scope.js";
import { requireGoalScope } from "./scope.js";

const databaseUrl = process.env.DATABASE_URL;
const ownerUrl = process.env.DATABASE_MIGRATION_URL ?? databaseUrl;
const describePostgres = process.env.VERIFY_DATABASE && databaseUrl ? describe : describe.skip;
const dbPackageDir = fileURLToPath(new URL("../..", import.meta.url));
const displayTitleMigration = "20270325000000_goal_display_title";

function urlFor(name: string) {
  const url = new URL(ownerUrl!);
  url.pathname = `/${name}`;
  return url.href;
}

const title = "Supplier quote follow-up";
const reason = "goal display title test fixture";

type Fixture = GoalSession & { botId: string; threadId: string; sourceId: string };

describePostgres("Goal display title storage (PostgreSQL)", () => {
  const organizationId = randomUUID();
  const userIds = [randomUUID(), randomUUID()] as const;
  const master = { id: "display-title-master", key: randomBytes(32) };
  const otherMaster = { id: "other-display-title-master", key: randomBytes(32) };
  const clients: ReturnType<typeof createDb>[] = [];
  let writer: ReturnType<typeof createDb>;
  let reader: ReturnType<typeof createDb>;
  let owner: Fixture;
  let otherOwner: Fixture;
  let otherSpace: Fixture;

  function client(key = master, encryptContent = true) {
    const db = createDb(databaseUrl!, {
      keyProvider: new LocalKeyProvider([key]),
      encryptContent,
    });
    clients.push(db);
    return db;
  }

  async function fixture(spaceId: string, userId: string): Promise<Fixture> {
    const db = asSystem(writer.prisma);
    await db.spaceMember.create({
      data: {
        id: randomUUID(),
        spaceId,
        userId,
        organizationId,
        role: "owner",
        createdAt: new Date(),
      },
    });
    const bot = await db.bot.create({ data: { spaceId, userId, name: "Planner", color: "blue" } });
    const thread = await db.thread.create({
      data: { spaceId, userId, memberUserId: userId, memberBotId: bot.id },
    });
    const connection = await db.connection.create({
      data: {
        spaceId,
        userId,
        connectorId: "mail",
        provider: "imap",
        displayName: "Inbox",
        status: "connected",
      },
    });
    return { spaceId, userId, botId: bot.id, threadId: thread.id, sourceId: connection.id };
  }

  beforeAll(async () => {
    writer = client();
    reader = client();
    const db = asSystem(writer.prisma);
    await db.organization.create({
      data: {
        id: organizationId,
        name: "Display titles",
        slug: organizationId,
        createdAt: new Date(),
      },
    });
    for (const userId of userIds) {
      await db.user.create({
        data: { id: userId, name: "Member", email: `${userId}@example.test`, emailVerified: false },
      });
      await db.member.create({
        data: { id: randomUUID(), organizationId, userId, role: "member", createdAt: new Date() },
      });
    }
    const first = await db.space.create({
      data: { id: randomUUID(), organizationId, name: "First" },
    });
    const second = await db.space.create({
      data: { id: randomUUID(), organizationId, name: "Second" },
    });
    owner = await fixture(first.id, userIds[0]);
    otherOwner = await fixture(first.id, userIds[1]);
    otherSpace = await fixture(second.id, userIds[0]);
  });

  afterAll(async () => {
    try {
      if (writer) {
        const db = asSystem(writer.prisma);
        await db.goal.deleteMany({ where: { space: { organizationId } } });
        await db.organization.deleteMany({ where: { id: organizationId } });
        await db.user.deleteMany({ where: { id: { in: [...userIds] } } });
      }
    } finally {
      await Promise.all(
        clients.map(async ({ prisma, pool }) => {
          await prisma.$disconnect();
          await pool.end();
        }),
      );
    }
  });

  function create(member: Fixture) {
    const { spaceId, userId, botId, threadId, sourceId } = member;
    const intent = normalizeCreateGoal(
      {
        commandId: randomUUID(),
        botId,
        threadId,
        instruction: "Track supplier quotes",
        sourceSelections: [sourceId],
        policySelection: { mode: "read" },
        budgetSelection: { capMicros: "10", currency: "USD" },
        schedule: { zone: "UTC", at: "09:00" },
      },
      [],
    );
    const encryption = contentEncryptionOf(writer.prisma)!;
    return runAsTenant({ spaceId, userId }, () =>
      writer.prisma.$transaction((tx) => createGoalIn(tx, { spaceId, userId, encryption }, intent)),
    );
  }

  function read(session: GoalSession, id: string) {
    const { spaceId, userId } = session;
    return runAsTenant({ spaceId, userId }, () =>
      reader.prisma.goal.findUniqueOrThrow({
        where: { id },
        select: { id: true, ownerId: true, spaceId: true, displayTitleCiphertext: true },
      }),
    );
  }

  function authorized<T>(
    session: GoalSession,
    id: string,
    work: (tx: Prisma.TransactionClient, space: GoalDisplayTitleSpace) => Promise<T>,
    db = writer,
  ) {
    const { spaceId, userId } = session;
    return runAsTenant({ spaceId, userId }, () =>
      db.prisma.$transaction(async (tx) => {
        await requireGoalScope(tx, session, id);
        const row = await tx.goal.findUniqueOrThrow({
          where: { id },
          select: { id: true, ownerId: true, spaceId: true },
        });
        const encryption = contentEncryptionOf(tx);
        if (!encryption)
          throw new Error("Interactive transaction has no content encryption context");
        return work(tx, { goalId: row.id, spaceId: row.spaceId, ownerId: row.ownerId, encryption });
      }),
    );
  }

  function store(tx: Prisma.TransactionClient, id: string, displayTitleCiphertext: string | null) {
    return runAsSystemInTransaction(tx, reason, () =>
      tx.goal.update({
        where: { id },
        data: { displayTitleCiphertext },
        select: { id: true },
      }),
    );
  }

  function write(session: GoalSession, id: string, value: string | null, db = writer) {
    return authorized(
      session,
      id,
      async (tx, space) => {
        const sealed = await sealGoalDisplayTitle(space, value);
        await store(tx, id, sealed);
        if (sealed !== null) expect(await openGoalDisplayTitle(space, sealed)).toBe(value);
        return sealed;
      },
      db,
    );
  }

  async function open(session: GoalSession, id: string, db = reader) {
    const row = await read(session, id);
    const { displayTitleCiphertext } = row;
    if (displayTitleCiphertext === null) throw new Error("Expected a stored title");
    return runAsTenant({ userId: session.userId, spaceId: session.spaceId }, () =>
      openGoalDisplayTitle(
        {
          goalId: row.id,
          spaceId: row.spaceId,
          ownerId: row.ownerId,
          encryption: contentEncryptionOf(db.prisma)!,
        },
        displayTitleCiphertext,
      ),
    );
  }

  it("seals in an authorized transaction and reads, clears and resets on independent connections", async () => {
    const { id } = await create(owner);
    expect((await read(owner, id)).displayTitleCiphertext).toBeNull();
    await expect(write(otherOwner, id, title)).rejects.toBeInstanceOf(IsolationError);
    await write(owner, id, title);
    const stored = (await read(owner, id)).displayTitleCiphertext;
    expect(stored).toMatch(/^rkz1:/);
    expect(stored).not.toContain(title);
    await expect(open(owner, id)).resolves.toBe(title);

    await expect(write(owner, id, null)).resolves.toBeNull();
    expect((await read(owner, id)).displayTitleCiphertext).toBeNull();
    await write(owner, id, "New title");
    await expect(open(owner, id)).resolves.toBe("New title");
  });

  it.each([
    ["another Goal in the same Space with the same owner", () => owner],
    ["a Goal with another owner", () => otherOwner],
    ["a Goal in another Space", () => otherSpace],
  ] as const)("rejects ciphertext copied to %s", async (_label, targetFixture) => {
    const source = await create(owner);
    const target = targetFixture();
    const { id } = await create(target);
    await write(owner, source.id, title);
    const { displayTitleCiphertext } = await read(owner, source.id);
    expect(displayTitleCiphertext).toMatch(/^rkz1:/);
    await authorized(target, id, (tx) => store(tx, id, displayTitleCiphertext));
    expect((await read(target, id)).displayTitleCiphertext).toBe(displayTitleCiphertext);
    await expect(open(target, id)).rejects.toBeInstanceOf(ContentDecryptionError);
  });

  it("rejects non-sealed input and missing keys and rolls back a write when sealing is disabled", async () => {
    const { id } = await create(owner);
    const original = await write(owner, id, title);
    const disabled = client(master, false);
    const missing = client(otherMaster);
    await expect(open(owner, id, disabled)).resolves.toBe(title);
    await expect(open(owner, id, missing)).rejects.toThrow(/Master key .* is not configured/);
    await expect(write(owner, id, title, missing)).rejects.toThrow(
      /Master key .* is not configured/,
    );

    await expect(
      authorized(owner, id, async (_tx, space) => {
        if (original === null) throw new Error("Expected a stored title");
        return openGoalDisplayTitle({ ...space, ownerId: otherOwner.userId }, original);
      }),
    ).rejects.toBeInstanceOf(ContentDecryptionError);

    await expect(
      authorized(owner, id, (_tx, space) => openGoalDisplayTitle(space, title)),
    ).rejects.toBeInstanceOf(ContentDecryptionError);

    await expect(
      authorized(
        owner,
        id,
        async (tx, space) => {
          await store(tx, id, await sealGoalDisplayTitle(space, null));
          const changed = await tx.goal.findUniqueOrThrow({
            where: { id },
            select: { displayTitleCiphertext: true },
          });
          expect(changed.displayTitleCiphertext).toBeNull();
          await sealGoalDisplayTitle(space, "Must not persist");
        },
        disabled,
      ),
    ).rejects.toThrow(/content encryption is off/);

    expect((await read(owner, id)).displayTitleCiphertext).toBe(original);
    await expect(open(owner, id)).resolves.toBe(title);
  });

  it("keeps the title slot NULL across existing create, control and binding calls", async () => {
    const { id, revision } = await create(owner);
    const { spaceId, userId, sourceId } = owner;
    const session = { spaceId, userId };
    expect((await read(session, id)).displayTitleCiphertext).toBeNull();
    const control = await runAsTenant(session, () =>
      writer.prisma.$transaction((tx) =>
        controlGoalIn(tx, session, {
          goalId: id,
          commandId: randomUUID(),
          expectedRevision: revision,
          op: "pause",
        }),
      ),
    );
    expect(control.receipt).toMatchObject({ code: "applied", phase: "paused" });
    const bindings = await runAsSystem(reason, () =>
      writer.prisma.$transaction((tx) =>
        bindSourceIn(tx, { goalId: id, priorEpoch: "1" }, [{ ref: sourceId, mode: "snapshot" }]),
      ),
    );
    expect(bindings).toMatchObject([{ sourceId, mode: "snapshot", epoch: 2n }]);
    expect((await read(session, id)).displayTitleCiphertext).toBeNull();
  });

  it("keeps a goal created before the migration at SQL NULL once it is applied", async () => {
    const database = `display_title_${process.pid}_${Date.now()}`;
    const staged = mkdtempSync(path.join(tmpdir(), "display-title-migrations-"));
    const migrations = path.join(dbPackageDir, "prisma/migrations");
    const admin = new Client({ connectionString: urlFor("postgres") });
    let legacy: ReturnType<typeof createDb> | undefined;
    await admin.connect();
    try {
      // Every migration before this card's, then an old writer inserts a goal row.
      cpSync(migrations, staged, { recursive: true });
      rmSync(path.join(staged, displayTitleMigration), { recursive: true, force: true });
      await admin.query(`CREATE DATABASE "${database}"`);
      await deployMigrations({
        migrationUrl: urlFor(database),
        dbPackageDir,
        migrationsDir: staged,
      });

      legacy = createDb(urlFor(database));
      const db = asSystem(legacy.prisma, reason);
      const organization = randomUUID();
      const spaceId = randomUUID();
      const membershipId = randomUUID();
      const botId = randomUUID();
      const threadId = randomUUID();
      const legacyGoal = randomUUID();
      await db.organization.create({
        data: { id: organization, name: "Before", slug: organization, createdAt: new Date() },
      });
      await db.user.create({
        data: {
          id: userIds[0],
          name: "Legacy",
          email: `${userIds[0]}@example.test`,
          emailVerified: false,
        },
      });
      await db.member.create({
        data: {
          id: randomUUID(),
          organizationId: organization,
          userId: userIds[0],
          role: "member",
          createdAt: new Date(),
        },
      });
      await db.space.create({
        data: { id: spaceId, organizationId: organization, name: "Before" },
      });
      await db.spaceMember.create({
        data: {
          id: membershipId,
          spaceId,
          userId: userIds[0],
          organizationId: organization,
          role: "owner",
          createdAt: new Date(),
        },
      });
      await db.bot.create({
        data: { id: botId, spaceId, userId: userIds[0], name: "Planner", color: "blue" },
      });
      await db.thread.create({
        data: {
          id: threadId,
          spaceId,
          userId: userIds[0],
          memberUserId: userIds[0],
          memberBotId: botId,
        },
      });
      await db.$executeRaw`
        INSERT INTO "goals" ("id", "spaceId", "ownerId", "membershipId", "botId", "threadId",
          "creationKey", "creationHash", "instructionRef", "policyRef", "updatedAt")
        VALUES (${legacyGoal}, ${spaceId}, ${userIds[0]}, ${membershipId}, ${botId}, ${threadId},
          'legacy', 'legacy', 'instruction', 'policy', CURRENT_TIMESTAMP)`;

      // Then this card's migration runs on that database.
      cpSync(
        path.join(migrations, displayTitleMigration),
        path.join(staged, displayTitleMigration),
        {
          recursive: true,
        },
      );
      await deployMigrations({
        migrationUrl: urlFor(database),
        dbPackageDir,
        migrationsDir: staged,
      });

      const stored = await legacy.pool.query<{ isEmpty: boolean }>(
        'SELECT "displayTitleCiphertext" IS NULL AS "isEmpty" FROM "goals" WHERE "id" = $1',
        [legacyGoal],
      );
      expect(stored.rows).toEqual([{ isEmpty: true }]);
      const column = await legacy.pool.query<{
        is_nullable: string;
        column_default: string | null;
      }>(
        `SELECT is_nullable, column_default FROM information_schema.columns
          WHERE table_name = 'goals' AND column_name = 'displayTitleCiphertext'`,
      );
      expect(column.rows).toEqual([{ is_nullable: "YES", column_default: null }]);
    } finally {
      if (legacy) {
        await legacy.prisma.$disconnect();
        await legacy.pool.end();
      }
      await admin
        .query(`DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`)
        .catch(() => undefined);
      await admin.end().catch(() => undefined);
      rmSync(staged, { recursive: true, force: true });
    }
  }, 120_000);
});
