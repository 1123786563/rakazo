import { randomUUID } from "node:crypto";
import { access } from "node:fs/promises";
import { normalizeCreateGoal } from "@rakazo/contracts";
import { describe, expect, it } from "vitest";
import type { Prisma } from "../database/client.js";
import { createDb } from "../database/client.js";
import { describeRowSecurity } from "../database/database-access.js";
import * as security from "../database/row-security.js";
import { createGoalDb } from "./index.js";

const previous = process.env.A27_PREVIOUS;
const runtimeUrl = process.env.DATABASE_URL;
const migrationUrl = process.env.DATABASE_MIGRATION_URL;
const postgres =
  process.env.VERIFY_DATABASE && runtimeUrl && migrationUrl && runtimeUrl !== migrationUrl;
const expected = {
  Goal: "goals",
  GoalSource: "goal_sources",
  GoalTimer: "goal_timers",
  GoalBatch: "goal_batches",
  GoalInbox: "goal_inbox",
  GoalCheckpoint: "goal_checkpoints",
  GoalAction: "goal_actions",
  GoalBudgetWindow: "goal_budget_windows",
  GoalReservation: "goal_reservations",
  GoalOutbox: "goal_outbox",
  GoalJournal: "goal_journal",
};
const pairs = Object.entries(expected).sort(([a], [b]) => a.localeCompare(b));

function evidence(label: string, details: object) {
  process.stdout.write(`${label} ${JSON.stringify(details)}\n`);
}

type Models = Record<string, { dbName: string | null }>;
type Version = {
  name: "previous" | "generated";
  create: typeof createDb;
  security: typeof security;
  describe: typeof describeRowSecurity;
};
const generated: Version = {
  name: "generated",
  create: createDb,
  security,
  describe: describeRowSecurity,
};

async function loadPrevious(): Promise<Version> {
  if (!previous || !/^a27\.[A-Za-z0-9]{8}$/.test(previous))
    throw new Error("A27_PREVIOUS must be a basename of the form a27.XXXXXXXX");
  const root = `../../.tmp/${previous}/src`;
  const artifact = `${root}/generated/prisma/client.ts`;
  try {
    await access(new URL(artifact, import.meta.url));
    const clientPath = `${root}/database/client.ts`;
    const securityPath = `${root}/database/row-security.ts`;
    const accessPath = `${root}/database/database-access.ts`;
    const client = (await import(clientPath)) as typeof import("../database/client.js");
    return {
      name: "previous",
      create: client.createDb,
      security: (await import(securityPath)) as typeof security,
      describe: ((await import(accessPath)) as typeof import("../database/database-access.js"))
        .describeRowSecurity,
    };
  } catch (cause) {
    throw new Error(`A27 previous client could not load from ${root} (expected ${artifact})`, {
      cause,
    });
  }
}

async function connected<T>(
  version: Version,
  use: (db: ReturnType<typeof createDb>["prisma"]) => Promise<T>,
  encryptContent = false,
): Promise<T> {
  const { prisma, pool } = version.create(runtimeUrl!, { encryptContent });
  try {
    return await use(prisma);
  } finally {
    try {
      await prisma.$disconnect();
    } finally {
      await pool.end();
    }
  }
}

type Db = ReturnType<typeof createDb>["prisma"];

async function identity(version: Version, db: Db) {
  const [row] = await db.$queryRaw<
    Array<{
      database: string;
      pid: number;
      role: string;
      login: string;
      superuser: boolean;
      bypassRole: boolean;
      owns: boolean;
      bypass: boolean;
    }>
  >`
    SELECT current_database() AS database, pg_backend_pid() AS pid,
      current_user AS role, session_user AS login, r.rolsuper AS superuser,
      r.rolbypassrls AS "bypassRole", pg_has_role(current_user, c.relowner, 'USAGE') AS owns,
      app_rls_bypass() AS bypass
    FROM pg_roles r, pg_class c WHERE r.rolname = current_user AND c.oid = 'public.goals'::regclass
  `;
  expect(row, `${version.name} restricted runtime role`).toMatchObject({
    superuser: false,
    bypassRole: false,
    owns: false,
    bypass: false,
  });
  expect(row!.role).toBe(row!.login);
  expect(await version.describe(db)).toEqual({ role: row!.role, enforced: true });
  evidence(`A27 ${version.name} runtime`, {
    role: row!.role,
    login: row!.login,
    enforced: true,
    owns: row!.owns,
    superuser: row!.superuser,
    bypassRole: row!.bypassRole,
    bypass: row!.bypass,
  });
  return row!;
}

async function mixed<T>(use: (old: Version, oldDb: Db, newDb: Db) => Promise<T>) {
  const old = await loadPrevious();
  return connected(old, (oldDb) =>
    connected(generated, async (newDb) => {
      const [a, b] = await Promise.all([identity(old, oldDb), identity(generated, newDb)]);
      expect(a.database, "same migrated database").toBe(b.database);
      expect(a.pid, "independent backend connections").not.toBe(b.pid);
      return use(old, oldDb, newDb);
    }),
  );
}

async function fixture<T>(
  db: Db,
  use: (f: {
    owner: { spaceId: string; userId: string };
    peer: { spaceId: string; userId: string };
    outside: { spaceId: string; userId: string };
    membershipId: string;
    bots: [string, string];
  }) => Promise<T>,
) {
  const organizationId = randomUUID();
  const otherOrganization = randomUUID();
  const spaceId = randomUUID();
  const otherSpace = randomUUID();
  const users = [randomUUID(), randomUUID(), randomUUID()] as const;
  const membershipId = randomUUID();
  const bots = [randomUUID(), randomUUID()] as [string, string];
  const now = new Date();
  try {
    await security.runAsSystem("A27 fixture setup", () =>
      db.$transaction(async (tx) => {
        for (const id of [organizationId, otherOrganization])
          await tx.organization.create({ data: { id, name: "A27", slug: id, createdAt: now } });
        await tx.space.create({ data: { id: spaceId, organizationId, name: "A27" } });
        await tx.space.create({
          data: { id: otherSpace, organizationId: otherOrganization, name: "Outside A27" },
        });
        for (const [index, userId] of users.entries()) {
          const org = index === 2 ? otherOrganization : organizationId;
          const space = index === 2 ? otherSpace : spaceId;
          await tx.user.create({
            data: {
              id: userId,
              name: "A27",
              email: `${userId}@example.test`,
              emailVerified: false,
            },
          });
          await tx.member.create({
            data: { id: randomUUID(), organizationId: org, userId, role: "owner", createdAt: now },
          });
          await tx.spaceMember.create({
            data: {
              id: index === 0 ? membershipId : randomUUID(),
              organizationId: org,
              userId,
              spaceId: space,
              role: "owner",
              createdAt: now,
            },
          });
        }
        for (const id of bots)
          await tx.bot.create({ data: { id, spaceId, userId: users[0], name: id, color: "blue" } });
      }),
    );
    return await use({
      owner: { spaceId, userId: users[0] },
      peer: { spaceId, userId: users[1] },
      outside: { spaceId: otherSpace, userId: users[2] },
      membershipId,
      bots,
    });
  } finally {
    await security.runAsSystem("A27 fixture cleanup", () =>
      db.$transaction(async (tx) => {
        await tx.organization.deleteMany({
          where: { id: { in: [organizationId, otherOrganization] } },
        });
        await tx.user.deleteMany({ where: { id: { in: [...users] } } });
      }),
    );
  }
}

type Tenant = { spaceId: string; userId: string };

function group(owner: Tenant, botId: string) {
  const data = { ...owner, botId };
  const thread = { ...data, id: randomUUID() };
  const task = {
    ...data,
    id: randomUUID(),
    threadId: thread.id,
    prompt: "A27 synthetic prompt",
    status: "completed",
  };
  const run = {
    ...data,
    id: randomUUID(),
    threadId: thread.id,
    taskId: task.id,
    trigger: "created",
    status: "completed",
  };
  return { thread, task, run };
}

async function insert(tx: Prisma.TransactionClient, rows: ReturnType<typeof group>) {
  await tx.thread.create({ data: rows.thread });
  await tx.task.create({ data: { ...rows.task, status: "queued" } });
  await tx.run.create({ data: { ...rows.run, status: "queued" } });
}

async function write(version: Version, db: Db, owner: Tenant, rows: ReturnType<typeof group>) {
  try {
    await version.security.runAsTenant(owner, () =>
      db.$transaction(async (tx) => {
        await insert(tx, rows);
        await tx.run.update({ where: { id: rows.run.id }, data: { status: "completed" } });
        await tx.task.update({ where: { id: rows.task.id }, data: { status: "completed" } });
      }),
    );
  } catch (cause) {
    throw new Error(`A27 ${version.name} ordinary Thread → Task → Run write failed`, { cause });
  }
}

async function read(
  version: Version,
  db: Db,
  owner: Tenant,
  rows: ReturnType<typeof group>,
  stage: string,
) {
  const row = await version.security.runAsTenant(owner, () =>
    db.run.findFirst({
      where: { id: rows.run.id },
      include: { task: true, thread: true },
    }),
  );
  expect(row, `${stage}: ${version.name} reads the committed group`).toMatchObject({
    ...rows.run,
    task: rows.task,
    thread: rows.thread,
  });
}

async function invisible(version: Version, db: Db, tenant: Tenant, rows: ReturnType<typeof group>) {
  await version.security.runAsTenant(tenant, async () => {
    expect(
      await db.thread.findFirst({ where: { id: rows.thread.id } }),
      `${version.name} cross-space Thread`,
    ).toBeNull();
    expect(
      await db.task.findFirst({ where: { id: rows.task.id } }),
      `${version.name} cross-space Task`,
    ).toBeNull();
    expect(
      await db.run.findFirst({ where: { id: rows.run.id } }),
      `${version.name} cross-space Run`,
    ).toBeNull();
  });
}

function models(db: Db): Models {
  return (db as unknown as { _runtimeDataModel: { models: Models } })._runtimeDataModel.models;
}

async function catalog(db: Db) {
  const rows = await db.$queryRaw<Array<{ relname: string }>>`
    SELECT relname FROM pg_class
    WHERE relnamespace = 'public'::regnamespace AND relkind = 'r' AND relrowsecurity
  `;
  return new Set(rows.map(({ relname }) => relname));
}

function missingPairs(candidate: Models, tables: ReadonlySet<string>) {
  return pairs.filter(
    ([name, table]) =>
      !Object.hasOwn(candidate, name) ||
      (candidate[name]?.dbName ?? name) !== table ||
      !security.ROW_SECURITY_MODELS.has(name) ||
      !tables.has(table),
  );
}

function registeredTables(candidate: Models, names: ReadonlySet<string>) {
  const owners = new Map<string, string>();
  for (const name of names) {
    if (!Object.hasOwn(candidate, name)) throw new Error(`unmapped registered model: ${name}`);
    const table = candidate[name]?.dbName ?? name;
    const owner = owners.get(table);
    if (owner) throw new Error(`duplicate table mapping: ${owner} and ${name} → ${table}`);
    owners.set(table, name);
  }
  return [...owners.keys()].sort();
}

function goal(owner: Tenant, membershipId: string, botId: string) {
  const id = randomUUID();
  return {
    id,
    spaceId: owner.spaceId,
    ownerId: owner.userId,
    membershipId,
    botId,
    threadId: randomUUID(),
    creationKey: id,
    creationHash: `hash-${id}`,
    instructionRef: `instruction-${id}`,
    policyRef: `policy-${id}`,
  };
}

async function insertGoal(tx: Prisma.TransactionClient, data: ReturnType<typeof goal>) {
  await tx.thread.create({
    data: {
      id: data.threadId,
      spaceId: data.spaceId,
      userId: data.ownerId,
      memberUserId: data.ownerId,
      memberBotId: data.botId,
    },
  });
  await tx.goal.create({ data });
}

async function rollback(version: Version, writer: Db, owner: Tenant, botId: string) {
  const rows = group(owner, botId);
  const sentinel = new Error("A27 deliberate transaction rollback");
  await expect(
    version.security.runAsTenant(owner, () =>
      writer.$transaction(async (tx) => {
        await insert(tx, rows);
        throw sentinel;
      }),
    ),
    `${version.name} rollback sentinel`,
  ).rejects.toBe(sentinel);
  await connected(version, async (reader) => {
    await version.security.runAsSystem("A27 verify rolled-back rows", async () => {
      expect(
        [
          await reader.thread.count({ where: { id: rows.thread.id } }),
          await reader.task.count({ where: { id: rows.task.id } }),
          await reader.run.count({ where: { id: rows.run.id } }),
        ],
        `${version.name} rollback residuals: Thread, Task, Run`,
      ).toEqual([0, 0, 0]);
    });
  });
}

describe("A27 generated client", () => {
  it.skipIf(!postgres)(
    "protects all 11 goal tables and restricts private goal and journal reads",
    async () => {
      const verify = async (db: Db) => {
        const candidate = models(db);
        const tables = await catalog(db);
        const missing = missingPairs(candidate, tables);
        const registered = registeredTables(candidate, security.ROW_SECURITY_MODELS);
        expect(missing, "generated missing goal pairs").toEqual([]);
        expect(registered, "generated protected catalog").toEqual([...tables].sort());
        expect(() => registeredTables(candidate, new Set(["A27Missing"]))).toThrow(
          "unmapped registered model: A27Missing",
        );
        expect(() =>
          registeredTables(
            { ...candidate, A27Alias: { dbName: "goals" } },
            new Set(["Goal", "A27Alias"]),
          ),
        ).toThrow("duplicate table mapping: Goal and A27Alias → goals");
        await fixture(db, async ({ owner, peer, outside, membershipId, bots }) => {
          const data = goal(owner, membershipId, bots[0]);
          const journal = {
            goalId: data.id,
            commandKey: "a27",
            revision: 1n,
            inputHash: "a27",
            actorKind: "user",
            disposition: "accepted",
          };
          await security.runAsSystem("A27 private goal and journal fixture", () =>
            db.$transaction(async (tx) => {
              await insertGoal(tx, data);
              await tx.goalJournal.create({ data: journal });
            }),
          );
          const readGoal = () => db.goal.findFirst({ where: { id: data.id } });
          const readJournal = () =>
            db.goalJournal.findFirst({
              where: { goalId: data.id, commandKey: journal.commandKey },
            });
          expect(await security.runAsTenant(owner, readGoal)).toMatchObject(data);
          expect(await security.runAsTenant(owner, readJournal)).toMatchObject(journal);
          for (const tenant of [peer, outside]) {
            expect(await security.runAsTenant(tenant, readGoal)).toBeNull();
            expect(await security.runAsTenant(tenant, readJournal)).toBeNull();
          }
          expect(security.drainUnscopedDatabaseAccess()).toEqual([]);
          try {
            expect(await readGoal()).toBeNull();
            expect(await readJournal()).toBeNull();
          } finally {
            expect(
              security
                .drainUnscopedDatabaseAccess()
                .map((site) => site.split("\n")[0])
                .sort(),
            ).toEqual(["Goal.findFirst", "GoalJournal.findFirst"]);
          }
        });
        evidence("A27 generated catalog", {
          protectedGoalModels: pairs.length - missing.length,
          missing,
          extra: [],
          remapped: [],
        });
      };
      if (previous !== undefined) await mixed((_old, _oldDb, db) => verify(db));
      else
        await connected(generated, async (db) => {
          await identity(generated, db);
          await verify(db);
        });
    },
  );
});

if (previous === undefined) {
  describe("A27 generated-only ordinary threads", () => {
    it.skipIf(!postgres)("commits and rereads a group through a fresh connection", async () => {
      await connected(generated, (db) =>
        fixture(db, async ({ owner, outside, bots }) => {
          const rows = group(owner, bots[0]);
          await write(generated, db, owner, rows);
          await connected(generated, async (reader) => {
            await read(generated, reader, owner, rows, "generated-only");
            await invisible(generated, reader, outside, rows);
          });
        }),
      );
    });

    it.skipIf(!postgres)("leaves zero rows after a failed transaction", async () => {
      await connected(generated, (db) =>
        fixture(db, ({ owner, bots }) => rollback(generated, db, owner, bots[0])),
      );
    });
  });
}

const mixedIt = it.skipIf(!postgres || previous === undefined);
const unavailable = previous === undefined ? " (A27_PREVIOUS unset)" : "";

describe("A27 both clients", () => {
  mixedIt(`writes and reads ordinary groups on independent connections${unavailable}`, async () => {
    await mixed((old, oldDb, db) =>
      fixture(db, async ({ owner, outside, bots }) => {
        const oldRows = group(owner, bots[0]);
        const newRows = group(owner, bots[1]);
        await write(old, oldDb, owner, oldRows);
        await write(generated, db, owner, newRows);
        for (const [version, writer, own, other] of [
          [old, oldDb, oldRows, newRows],
          [generated, db, newRows, oldRows],
        ] as const) {
          const writerPid = await writer.$queryRaw<
            Array<{ pid: number }>
          >`SELECT pg_backend_pid() AS pid`;
          await connected(version, async (reader) => {
            expect(
              await reader.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid() AS pid`,
            ).not.toEqual(writerPid);
            await read(version, reader, owner, own, "same-version");
            await read(version, reader, owner, other, "cross-version");
            await invisible(version, reader, outside, own);
            await invisible(version, reader, outside, other);
          });
          evidence(`A27 ${version.name} ordinary groups`, {
            written: 1,
            sameVersion: 1,
            crossVersion: 1,
          });
        }
      }),
    );
  });

  mixedIt(`detects missing goal pairs in the stale client${unavailable}`, async () => {
    await mixed(async (old, oldDb, db) => {
      const tables = await catalog(db);
      const oldModels = models(oldDb);
      const currentModels = models(db);
      const missing = missingPairs(oldModels, tables);
      expect(missing, "previous missing goal pairs").toEqual(pairs);
      expect(missingPairs(currentModels, tables), "generated missing goal pairs").toEqual([]);
      const oldTables = registeredTables(oldModels, old.security.ROW_SECURITY_MODELS);
      evidence("A27 previous catalog", {
        protectedGoalModels: pairs.length - missing.length,
        missing,
        extra: Object.keys(oldModels)
          .filter((name) => !Object.hasOwn(currentModels, name))
          .sort(),
        remapped: Object.keys(oldModels)
          .filter(
            (name) =>
              Object.hasOwn(currentModels, name) &&
              (oldModels[name]?.dbName ?? name) !== (currentModels[name]?.dbName ?? name),
          )
          .sort(),
        generatedOnlyModels: Object.keys(currentModels)
          .filter((name) => !Object.hasOwn(oldModels, name))
          .sort(),
        previousOnlyProtectedTables: oldTables.filter((table) => !tables.has(table)),
        generatedOnlyProtectedTables: [...tables]
          .filter((table) => !oldTables.includes(table))
          .sort(),
      });
    });
  });

  mixedIt(
    `keeps old runs and the private goal readable after switching readers${unavailable}`,
    async () => {
      await mixed((old, oldDb, db) =>
        fixture(db, async ({ owner, bots }) => {
          const oldRows = group(owner, bots[0]);
          const newRows = group(owner, bots[1]);
          await write(old, oldDb, owner, oldRows);
          const goalId = await connected(
            generated,
            async (writer) => {
              await write(generated, writer, owner, newRows);
              const { chat, source } = await security.runAsSystem("A27 public goal inputs", () =>
                writer.$transaction(async (tx) => ({
                  chat: await tx.thread.create({
                    data: { ...owner, memberUserId: owner.userId, memberBotId: bots[0] },
                  }),
                  source: await tx.connection.create({
                    data: {
                      ...owner,
                      connectorId: "mail",
                      provider: "imap",
                      displayName: "Inbox",
                      status: "connected",
                    },
                  }),
                })),
              );
              const intent = normalizeCreateGoal(
                {
                  commandId: randomUUID(),
                  botId: bots[0],
                  threadId: chat.id,
                  instruction: "Track synthetic inbox changes",
                  sourceSelections: [source.id],
                  policySelection: { mode: "read" },
                  budgetSelection: { capMicros: "10", currency: "USD" },
                  schedule: { zone: "UTC", at: "09:00" },
                },
                [],
              );
              const goals = createGoalDb(writer).goals;
              const created = await goals.create(owner, intent);
              expect(created).toMatchObject({ revision: 1n, phase: "idle" });
              expect(await goals.create(owner, intent)).toEqual(created);
              return created.id;
            },
            true,
          );
          await connected(old, async (reader) => {
            await read(old, reader, owner, oldRows, "rollback reader");
            await read(old, reader, owner, newRows, "rollback reader");
          });
          await connected(generated, async (reader) => {
            const goals = createGoalDb(reader).goals;
            expect(await goals.get(owner, { goalId })).toMatchObject({
              unchanged: false,
              snapshot: { id: goalId, revision: 1n, phase: "idle" },
            });
            expect(await goals.history(owner, { goalId, limit: 10 })).toMatchObject({
              rows: [expect.objectContaining({ revision: 1n, op: "idle" })],
            });
          });
          evidence("A27 reader switch", { previousRuns: 2, generatedGoals: 1 });
        }),
      );
    },
  );

  mixedIt(`leaves zero rows after a failed transaction in each version${unavailable}`, async () => {
    await mixed((old, oldDb, db) =>
      fixture(db, async ({ owner, bots }) => {
        await rollback(old, oldDb, owner, bots[0]);
        await rollback(generated, db, owner, bots[1]);
        evidence("A27 rollback residual rows", { previous: [0, 0, 0], generated: [0, 0, 0] });
      }),
    );
  });
});
