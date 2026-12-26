import { createHash, randomUUID } from "node:crypto";
import { goalJobKey } from "@rakazo/adapter-kit";
import { deliveryKey } from "@rakazo/core";
import { goalActionRequestDigest } from "@rakazo/core/node/goal-action-key";
import { deferred } from "@rakazo/core/test-async";
import type {
  ActionRef,
  DeliveryAudience,
  DeliveryRow,
  DeliveryState,
  ResultRef,
} from "@rakazo/db";
import * as root from "@rakazo/db";
import { deliveryWorkId, publishGoalChangeIn, stageDeliveryIn } from "@rakazo/db";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Prisma, PrismaClient } from "../database/client.js";
import { createDb } from "../database/client.js";
import {
  asSystem,
  runAsSystem,
  runAsSystemInTransaction,
  runAsTenant,
} from "../database/row-security.js";
import { IsolationError } from "../database/scope.js";
import { finalizeRun } from "../threads/events.js";
import { CheckpointConflictError, checkpointIn } from "./checkpoint.js";
import {
  DeliveryConflictError,
  DeliveryNotApprovedError,
  DeliveryRecipientError,
  InvalidDeliveryError,
  ResultNotReadyError,
} from "./outbox.js";

// Needs DATABASE_URL as the runtime login, as `pnpm test:integration` provides after `pnpm db:migrate`.
const databaseUrl = process.env.DATABASE_URL;
const describePostgres = process.env.VERIFY_DATABASE && databaseUrl ? describe : describe.skip;

const MAX_VERSION = 9223372036854775807n;

type Member = { userId: string; membershipId: string; threadId: string };
type ActionSetup = {
  attachments?: string[];
  recipientKey?: string;
  version?: string;
  artifactRef?: string;
  state?: string;
  grantEpoch?: bigint;
  expiresAt?: Date;
};
type Stored = {
  goalId: string;
  deliveryKey: string;
  recipientKey: string;
  channel: string;
  generation: bigint;
  grantEpoch: bigint;
  actionId: string | null;
  bodyRef: string | null;
  payloadHash: string;
  notBefore: Date;
  state: DeliveryState;
  attempt: bigint;
  leaseUntil: Date | null;
  receiptRef: string | null;
};
type CodedError = Error & { kind?: string; code?: string };

const sha256 = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

describePostgres("stageDeliveryIn (PostgreSQL)", () => {
  const suffix = randomUUID();
  const organization = `goal-stage-org-${suffix}`;
  const space = `goal-stage-space-${suffix}`;
  const reason = "goal stage test";
  const TX = { maxWait: 10_000, timeout: 20_000 };
  const LIVE = new Date(Date.now() + 24 * 60 * 60 * 1000);
  const PAST = new Date(Date.now() - 24 * 60 * 60 * 1000);
  let db: ReturnType<typeof createDb>;
  let reader: ReturnType<typeof createDb>;
  let prisma: PrismaClient;
  let system: PrismaClient;
  let founder: Member;
  let u1: Member;
  let u2: Member;
  let botId = "";
  const userIds: string[] = [];

  const addMember = async (name: string, chat = true): Promise<Member> => {
    const userId = `goal-stage-${name}-${suffix}`;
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
    const membership = await system.spaceMember.create({
      data: {
        id: randomUUID(),
        organizationId: organization,
        spaceId: space,
        userId,
        role: "owner",
        createdAt: new Date(),
      },
    });
    const thread = chat
      ? await system.thread.create({
          data: { spaceId: space, userId, memberBotId: botId, memberUserId: userId },
        })
      : null;
    return { userId, membershipId: membership.id, threadId: thread?.id ?? "" };
  };

  const addGoal = async (
    name: string,
    setup: {
      owner?: Member;
      artifactRef?: string;
      sealed?: boolean;
      resultVersion?: bigint;
      generation?: bigint;
      grantEpoch?: bigint;
    } = {},
  ) => {
    const owner = setup.owner ?? u1;
    const id = `goal-stage-${name}-${suffix}`;
    await system.goal.create({
      data: {
        id,
        spaceId: space,
        ownerId: owner.userId,
        membershipId: owner.membershipId,
        botId,
        threadId: owner.threadId,
        creationKey: `k-${id}`,
        creationHash: `hash-${id}`,
        instructionRef: `instruction-${id}`,
        policyRef: `policy-${id}`,
        generation: setup.generation ?? 1n,
        revision: 2n,
        grantEpoch: setup.grantEpoch ?? 1n,
      },
    });
    const versions: bigint[] = [];
    for (let version = 1n; version <= (setup.resultVersion ?? 1n); version++) {
      await system.goal.update({ where: { id }, data: { resultVersion: version } });
      versions.push(version);
    }
    if (versions.length && setup.sealed !== false) await seal(id, versions, setup.artifactRef);
    return id;
  };

  const seal = async (goalId: string, versions: bigint[], artifactRef = "f1") => {
    const goal = await system.goal.findUniqueOrThrow({ where: { id: goalId } });
    await system.goalBatch.upsert({
      where: { goalId_batchId: { goalId, batchId: "publication" } },
      create: { goalId, batchId: "publication", generation: goal.generation, state: "closed" },
      update: {},
    });
    await system.goalCheckpoint.createMany({
      data: versions.map((version, index) => ({
        goalId,
        batchId: "publication",
        generation: goal.generation,
        version: goal.checkpointVersion + BigInt(index + 1),
        stepKey: `result@${version}`,
        progress: { artifactRef, digest: sha256(artifactRef) },
      })),
    });
    await system.goal.update({
      where: { id: goalId },
      data: { checkpointVersion: { increment: versions.length } },
    });
  };

  const addAction = async (goalId: string, actionId: string, setup: ActionSetup = {}) => {
    const state = setup.state ?? "approved";
    const goal = await system.goal.findUniqueOrThrow({ where: { id: goalId } });
    let batch = await system.goalBatch.findUnique({
      where: { goalId_batchId: { goalId, batchId: "b1" } },
    });
    if (!batch) {
      const anchor = { spaceId: space, botId, threadId: goal.threadId!, userId: goal.ownerId };
      const task = await system.task.create({
        data: { ...anchor, prompt: "Send result", status: "queued" },
      });
      const run = await system.run.create({
        data: {
          ...anchor,
          id: randomUUID(),
          taskId: task.id,
          trigger: "goal",
          status: "completed",
        },
      });
      batch = await system.goalBatch.create({
        data: { goalId, batchId: "b1", runId: run.id, generation: goal.generation, state: "open" },
      });
      const connection = await system.connection.create({
        data: {
          spaceId: space,
          userId: goal.ownerId,
          connectorId: "mail",
          provider: "imap",
          displayName: "Mail",
          status: "connected",
        },
      });
      await system.goalSource.create({
        data: { goalId, sourceId: "mail", mode: "append", bindingRef: connection.id },
      });
    }
    const source = await system.goalSource.findUniqueOrThrow({
      where: { goalId_sourceId: { goalId, sourceId: "mail" } },
    });
    const request = {
      recipientKey: setup.recipientKey ?? goal.ownerId,
      ...(setup.attachments && { message: { attachments: setup.attachments } }),
      inputs: [`${setup.artifactRef ?? "f1"}@${setup.version ?? "2"}`],
      connectionBindings: [{ sourceId: source.sourceId, bindingRef: source.bindingRef }],
    };
    const effect = await system.externalEffect.create({
      data: {
        spaceId: space,
        runId: batch.runId!,
        kind: "send",
        idempotencyKey: randomUUID(),
        status: "approved",
        request,
      },
    });
    await system.goalAction.create({
      data: {
        goalId,
        actionId,
        batchId: "b1",
        effectId: effect.id,
        requestHash: goalActionRequestDigest(request),
        intentRef: state === "pending" ? `preview-${actionId}` : null,
        grantEpoch: setup.grantEpoch ?? 1n,
        connectionVersion: 1n,
        expiresAt: setup.expiresAt ?? LIVE,
        waitMessageId: state === "pending" ? `${goalId}-card-${actionId}` : null,
        state,
        receiptRef: state === "confirmed" ? `receipt-${actionId}` : null,
      },
    });
    return actionId;
  };

  // Every call below opens a plain interactive transaction, so the function must set its own
  // system context (contract: all SQL inside runAsSystemInTransaction).
  const stage = (
    resultRef: ResultRef,
    audience: DeliveryAudience,
    actionRef?: ActionRef,
  ): Promise<DeliveryRow[]> =>
    prisma.$transaction((tx) => stageDeliveryIn(tx, resultRef, audience, actionRef), TX);

  // The same call with arguments the type system would refuse, for the shape checks.
  const callRaw = (tx: Prisma.TransactionClient, ...args: unknown[]): Promise<DeliveryRow[]> =>
    (
      stageDeliveryIn as unknown as (
        tx: Prisma.TransactionClient,
        ...rest: unknown[]
      ) => Promise<DeliveryRow[]>
    )(tx, ...args);

  const COLUMNS = `"goalId", "deliveryKey", "recipientKey", "channel", "generation", "grantEpoch",
    "actionId", "bodyRef", "payloadHash", "notBefore", "state", "attempt", "leaseUntil", "receiptRef"`;

  // Read back on a second pool, so the read runs on a connection that committed nothing.
  const stored = (goalId: string): Promise<Stored[]> =>
    runAsSystem(reason, () =>
      reader.prisma.$queryRawUnsafe<Stored[]>(
        `SELECT ${COLUMNS} FROM "goal_outbox" WHERE "goalId" = $1
         ORDER BY "channel" ASC, "deliveryKey" ASC, "recipientKey" ASC`,
        goalId,
      ),
    );

  const totalRows = async (): Promise<number> => {
    const [row] = await runAsSystem(reason, () =>
      reader.prisma.$queryRawUnsafe<Array<{ count: number }>>(
        `SELECT count(*)::int AS count FROM "goal_outbox"`,
      ),
    );
    return row!.count;
  };

  const totalRowsIn = (tx: Prisma.TransactionClient): Promise<number> =>
    runAsSystemInTransaction(tx, reason, async () => {
      const [row] = await tx.$queryRawUnsafe<Array<{ count: number }>>(
        `SELECT count(*)::int AS count FROM "goal_outbox"`,
      );
      return row!.count;
    });

  const goalRow = (goalId: string) =>
    runAsSystem(reason, () => reader.prisma.goal.findUniqueOrThrow({ where: { id: goalId } }));

  const actionRows = (goalId: string) =>
    runAsSystem(reason, () =>
      reader.prisma.goalAction.findMany({ where: { goalId }, orderBy: { actionId: "asc" } }),
    );

  // A row written by another sender, as the table's own tests leave it.
  const seed = async (
    goalId: string,
    key: { deliveryKey: string; recipientKey: string; channel: string },
    extra: Partial<Omit<Stored, "goalId" | "deliveryKey" | "recipientKey" | "channel">> = {},
  ): Promise<Stored> => {
    const row: Stored = {
      goalId,
      ...key,
      generation: 1n,
      grantEpoch: 1n,
      actionId: null,
      bodyRef: null,
      payloadHash: `seed-${key.deliveryKey}`,
      notBefore: new Date(Date.now() - 60_000),
      state: "pending",
      attempt: 0n,
      leaseUntil: null,
      receiptRef: null,
      ...extra,
    };
    const columns = Object.keys(row);
    const values = Object.values(row).map((value) =>
      typeof value === "bigint" ? value.toString() : value,
    );
    await system.$executeRawUnsafe(
      `INSERT INTO "goal_outbox" (${columns.map((column) => `"${column}"`).join(", ")})
       VALUES (${columns.map((_, index) => `$${index + 1}`).join(", ")})`,
      ...values,
    );
    return row;
  };

  // A delivery's outcome moves, as a sender moves it: only the given columns are set.
  const move = (
    goalId: string,
    key: { deliveryKey: string; recipientKey: string; channel: string },
    set: Record<string, unknown>,
  ) => {
    const entries = Object.entries(set);
    return system.$executeRawUnsafe(
      `UPDATE "goal_outbox" SET ${entries.map(([column], index) => `"${column}" = $${index + 1}`).join(", ")}
       WHERE "goalId" = $${entries.length + 1} AND "deliveryKey" = $${entries.length + 2}
         AND "recipientKey" = $${entries.length + 3} AND "channel" = $${entries.length + 4}`,
      ...entries.map(([, value]) => (typeof value === "bigint" ? value.toString() : value)),
      goalId,
      key.deliveryKey,
      key.recipientKey,
      key.channel,
    );
  };

  // Runs `act` in a transaction that commits after the refusal, and counts the rows in that same
  // transaction: a refusal throws before any INSERT, so the open transaction holds nothing new.
  const refused = async (
    act: (tx: Prisma.TransactionClient) => Promise<unknown>,
    ErrorClass: abstract new (...args: never[]) => Error,
  ): Promise<CodedError> => {
    const before = await totalRows();
    const outcome = await prisma.$transaction(async (tx) => {
      try {
        await act(tx);
        return { ok: true as const };
      } catch (error) {
        return { ok: false as const, error, after: await totalRowsIn(tx) };
      }
    }, TX);
    if (outcome.ok) throw new Error("the staging call was expected to be refused");
    const error = outcome.error as CodedError;
    expect(error).toBeInstanceOf(ErrorClass);
    expect(outcome.after).toBe(before);
    return error;
  };

  // A transaction client that records every property read, to show that validation passes
  // before the transaction is touched at all.
  const guarded = (tx: Prisma.TransactionClient) => {
    const touched: string[] = [];
    const proxy = new Proxy(tx as unknown as Record<PropertyKey, unknown>, {
      get(target, key) {
        touched.push(String(key));
        const value = Reflect.get(target, key, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    return { tx: proxy as unknown as Prisma.TransactionClient, touched };
  };

  const refusedWithoutSql = async (
    act: (tx: Prisma.TransactionClient) => Promise<unknown>,
    ErrorClass: abstract new (...args: never[]) => Error,
  ): Promise<CodedError> => {
    const before = await totalRows();
    const outcome = await prisma.$transaction(async (tx) => {
      const watched = guarded(tx);
      try {
        await act(watched.tx);
        return { ok: true as const };
      } catch (error) {
        return {
          ok: false as const,
          error,
          touched: watched.touched,
          after: await totalRowsIn(tx),
        };
      }
    }, TX);
    if (outcome.ok) throw new Error("the staging call was expected to be refused");
    const error = outcome.error as CodedError;
    expect(error).toBeInstanceOf(ErrorClass);
    expect(outcome.touched).toEqual([]);
    expect(outcome.after).toBe(before);
    return error;
  };

  // The work id a row carries: the goal id, then the digest of its delivery key, and nothing
  // that trips the work-id grammar (an identifier, a slash, and a 33-character identifier).
  const expectGoalWorkId = (row: DeliveryRow) => {
    const hash = createHash("sha256").update(row.deliveryKey).digest("hex").slice(0, 32);
    const token = `d${hash}`;
    expect(row.workId).toBe(`${row.goalId}/${token}`);
    expect(row.workId).toBe(deliveryWorkId(row.goalId, row.deliveryKey));
    expect(row.workId.split("/")).toEqual([row.goalId, token]);
    expect(row.workId).toMatch(/^[A-Za-z0-9][A-Za-z0-9_-]*\/d[0-9a-f]{32}$/);
    expect(row.workId.length).toBeLessThanOrEqual(192);
  };

  // A raw client whose session keeps the system settings, so it can lock protected rows.
  const barrierClient = (what: string) =>
    runAsSystem(`test barrier: ${what}`, () => db.pool.connect());

  // Keeps a rejection from going unhandled while the test waits on a barrier.
  const track = <T>(work: Promise<T>): Promise<T> => {
    work.catch(() => undefined);
    return work;
  };

  // Waits until PostgreSQL itself shows a session blocked on `holder`'s backend, and returns the
  // blocked backend's pid: evidence of the interleaving from the server, not from elapsed time.
  const waitForBlockedOn = async (holder: number, what: string): Promise<number> => {
    const monitor = await db.pool.connect();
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

  // The relation locks a backend holds, to show which row lock parked it.
  const grantedRelations = async (pid: number) => {
    const monitor = await db.pool.connect();
    try {
      const { rows } = await monitor.query<{ relation: string; mode: string }>(
        `SELECT l.relation::regclass::text AS relation, l.mode
         FROM pg_locks l WHERE l.pid = $1 AND l.locktype = 'relation' AND l.granted`,
        [pid],
      );
      return rows;
    } finally {
      monitor.release();
    }
  };

  // The backend a transaction in this file runs on.
  const backendOf = (tx: Prisma.TransactionClient) =>
    tx.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid() AS pid`.then(([own]) => own!.pid);

  // The backend a held transaction reports, or its failure when the transaction ends first.
  const heldBy = (reported: Promise<number>, held: Promise<unknown>) =>
    Promise.race([
      reported,
      held.then(() => {
        throw new Error("the held transaction ended before it reported its backend");
      }),
    ]);

  beforeAll(async () => {
    db = createDb(databaseUrl!);
    reader = createDb(databaseUrl!);
    prisma = db.prisma;
    system = asSystem(prisma);
    await system.organization.create({
      data: { id: organization, name: "Goal stage", slug: organization, createdAt: new Date() },
    });
    await system.space.create({ data: { id: space, organizationId: organization, name: "Goals" } });
    founder = await addMember("founder", false);
    botId = (
      await system.bot.create({
        data: { spaceId: space, userId: founder.userId, name: "Planner", color: "blue" },
        select: { id: true },
      })
    ).id;
    u1 = await addMember("u1");
    u2 = await addMember("u2");
  });

  afterAll(async () => {
    if (!prisma) return;
    try {
      await system.goal.deleteMany({ where: { spaceId: space } });
      await system.organization.deleteMany({ where: { id: organization } });
      await system.user.deleteMany({ where: { id: { in: userIds } } });
    } finally {
      await prisma.$disconnect();
      await db.pool.end();
      await reader.prisma.$disconnect();
      await reader.pool.end();
    }
  });

  describe("delivery work id", () => {
    it("derives a stable work id that fits the goal job key grammar and refuses ids that do not", () => {
      const goalId = `goal-stage-work-${suffix}`;
      const key = deliveryKey(goalId, "2", "u1", "external");
      const workId = deliveryWorkId(goalId, key);
      expect(workId).toBe(
        `${goalId}/d${createHash("sha256").update(key).digest("hex").slice(0, 32)}`,
      );
      expect(workId).toMatch(/^[A-Za-z0-9][A-Za-z0-9_-]*\/d[0-9a-f]{32}$/);
      expect(workId.length).toBeLessThanOrEqual(192);
      expect(deliveryWorkId(goalId, key)).toBe(workId);
      // Another channel, or another recipient, is another key and so another work id.
      expect(deliveryWorkId(goalId, deliveryKey(goalId, "2", "u1", "inbox"))).not.toBe(workId);
      expect(deliveryWorkId(goalId, deliveryKey(goalId, "2", "c1", "external"))).not.toBe(workId);

      // The longest first segment that keeps the derived id within 192 characters is accepted.
      const longest = "a".repeat(158);
      const full = deliveryWorkId(longest, key);
      expect(full).toHaveLength(192);
      expect(full).toMatch(/^[A-Za-z0-9][A-Za-z0-9_-]*\/d[0-9a-f]{32}$/);
      expect(() => deliveryWorkId("a".repeat(159), key)).toThrow(TypeError);

      // A goal id outside the grammar's first segment makes a derived id the grammar refuses.
      for (const bad of ["", "g/1", "g 1", "-g1", "_g1", "g:1", "g.1"]) {
        expect(() => deliveryWorkId(bad, key), JSON.stringify(bad)).toThrow(TypeError);
      }
    });
  });

  async function prepareFinish(name: string) {
    const goalId = await addGoal(name, { resultVersion: 0n });
    const artifactId = randomUUID();
    await addAction(goalId, "send-finished", { artifactRef: artifactId, version: "1" });
    const batch = await system.goalBatch.findFirstOrThrow({ where: { goalId } });
    const runId = batch.runId!;
    const run = await system.run.update({
      where: { id: runId },
      data: { status: "running", leaseOwner: "runner", leaseFence: 4, leaseExpiresAt: LIVE },
    });
    await system.goal.update({ where: { id: goalId }, data: { phase: "running" } });
    const attempt = await system.attempt.create({ data: { runId, fence: 4, status: "running" } });
    const file = { name: "result.txt", mimeType: "text/plain", size: 10 };
    const input = {
      spaceId: space,
      threadId: u1.threadId,
      botId,
      runId,
      taskId: run.taskId,
      attemptId: attempt.id,
      leaseOwner: "runner",
      leaseFence: 4,
      outcome: "completed" as const,
      blocks: [{ kind: "file" as const, artifactId, ...file }],
    };
    const finish = (overrides: Partial<Pick<typeof input, "leaseFence" | "attemptId">> = {}) =>
      runAsSystem(reason, () => finalizeRun(prisma, { ...input, ...overrides }));
    const hash = sha256("result");
    const storeResult = () =>
      system.artifact.create({
        data: {
          id: artifactId,
          spaceId: space,
          userId: u1.userId,
          memberUserId: u1.userId,
          botId,
          runId,
          ...file,
          hash,
          storageKey: randomUUID(),
        },
      });
    const goalReceipt = { stepKey: "result@1", artifactRef: artifactId, digest: hash };
    return { goalId, runId, artifactId, hash, input, finish, storeResult, goalReceipt, batch };
  }

  it("reads the sealed private file only while the stored result matches its checkpoint", async () => {
    const { goalId, input, storeResult, finish, artifactId } = await prepareFinish("visible");
    await storeResult();
    expect(await finish()).toBeTruthy();
    const { goals } = root.createGoalDb(prisma);
    const read = (knownRevision?: bigint) =>
      goals.get({ spaceId: space, userId: u1.userId }, { goalId, knownRevision });
    const saved = await read();
    if (saved.unchanged) throw new Error("Expected the current result");
    expect(saved.snapshot.latestResult).toEqual({
      version: "1",
      title: input.blocks[0]!.name,
      artifactRef: artifactId,
    });
    await system.artifact.update({
      where: { id: artifactId },
      data: { hash: sha256("different") },
    });
    const changed = await read(saved.snapshot.revision);
    if (changed.unchanged) throw new Error("File validity is independent of the command revision");
    expect(changed.snapshot.latestResult).toBeUndefined();
  });

  it("seals only this run's final private artifact and rolls back both deliveries with the terminal transaction", async () => {
    const { goalId, runId, artifactId, hash, input, finish, storeResult, goalReceipt } =
      await prepareFinish("finalize");
    await expect(finish({ leaseFence: 3 })).resolves.toBe(false);
    await expect(finish()).rejects.toBeInstanceOf(ResultNotReadyError);
    await storeResult();
    await expect(
      runAsSystem(reason, () =>
        finalizeRun(prisma, {
          ...input,
          goalReceipt: { ...goalReceipt, digest: "stale" },
        }),
      ),
    ).rejects.toBeInstanceOf(CheckpointConflictError);
    const rollback = new Error("interrupt after closing the batch");
    await expect(
      runAsSystem(reason, () =>
        finalizeRun(prisma, {
          ...input,
          goalReceipt,
          async onGoalClosedIn(tx, closed) {
            expect(closed).toMatchObject({
              goalId,
              state: "closed",
              resultVersion: 1n,
              checkpointVersion: 1n,
            });
            expect(await tx.goalOutbox.count({ where: { goalId } })).toBe(2);
            throw rollback;
          },
        }),
      ),
    ).rejects.toBe(rollback);
    expect(await stored(goalId)).toEqual([]);
    expect(await system.goalBatch.findUnique({ where: { runId } })).toMatchObject({
      state: "open",
    });
    await expect(finish({ attemptId: randomUUID() })).rejects.toThrow("Active run attempt");
    expect(await stored(goalId)).toEqual([]);
    expect(await goalRow(goalId)).toMatchObject({
      resultVersion: 0n,
      checkpointVersion: 0n,
      phase: "running",
    });
    expect(await finish()).toBeTruthy();
    expect(await finish()).toBe(false);
    expect(await stored(goalId)).toMatchObject([
      { channel: "external", actionId: "send-finished", bodyRef: artifactId },
      { channel: "inbox", actionId: null, bodyRef: artifactId },
    ]);
    const keys = (await stored(goalId)).map(
      (row) =>
        goalJobKey({
          stage: "delivery",
          workId: deliveryWorkId(goalId, row.deliveryKey),
          generation: String(row.generation),
        }).key,
    );
    const covered = await system.$queryRaw<Array<{ key: string }>>`
      SELECT j.key FROM graphile_worker._private_jobs j JOIN graphile_worker._private_tasks t ON t.id=j.task_id
      WHERE t.identifier='goal.recover' AND j.key=ANY(${keys}::text[]) AND j.job_queue_id IS NULL
        AND j.locked_at IS NULL AND j.attempts<j.max_attempts AND isfinite(j.run_at)
    `;
    expect(covered.map((job) => job.key).sort()).toEqual(keys.sort());
    expect(await system.goalCheckpoint.findMany({ where: { goalId } })).toMatchObject([
      { stepKey: "result@1", progress: { artifactRef: artifactId, digest: hash } },
    ]);
    expect(await system.goalBatch.findUnique({ where: { runId } })).toMatchObject({
      state: "closed",
    });
  });

  it("requires a single approved input across the entire frozen delivery request", async () => {
    const goalId = await addGoal("extra-input", { resultVersion: 2n });
    await addAction(goalId, "send-both", { attachments: ["other@1"] });
    await expect(
      stage(
        { goalId, artifactRef: "f1", version: "2" },
        { recipientKey: u1.userId, channels: ["inbox", "external"] },
        { actionId: "send-both" },
      ),
    ).rejects.toBeInstanceOf(DeliveryNotApprovedError);
    expect(await stored(goalId)).toEqual([]);
  });

  it("ignores an approval with extra inputs when sealing a single result", async () => {
    const { goalId, artifactId, finish, storeResult } = await prepareFinish("ignore-broad");
    await addAction(goalId, "send-both", {
      artifactRef: artifactId,
      version: "1",
      recipientKey: "room",
      attachments: ["another@2"],
    });
    await storeResult();
    expect(await finish()).toBeTruthy();
    expect(await stored(goalId)).toMatchObject([
      { channel: "external", actionId: "send-finished" },
      { channel: "inbox", actionId: null },
    ]);
  });

  it("stages one send per recipient and never replays it under a different action", async () => {
    const { goalId, artifactId, finish, storeResult } = await prepareFinish("two-approvals");
    await addAction(goalId, "second-approval", { artifactRef: artifactId, version: "1" });
    await storeResult();
    expect(await finish()).toBeTruthy();
    const rows = await stored(goalId);
    expect(rows).toHaveLength(2);
    const external = rows.find((row) => row.channel === "external")!;
    expect(external.recipientKey).toBe(u1.userId);
    const other = external.actionId === "send-finished" ? "second-approval" : "send-finished";
    // This row shares the delivery key text only. It cannot authorize another recipient.
    await seed(
      goalId,
      {
        deliveryKey: external.deliveryKey,
        recipientKey: "other",
        channel: "external",
      },
      { actionId: other },
    );
    const result = { goalId, artifactRef: artifactId, version: "1" };
    const audience = { recipientKey: u1.userId, channels: ["external"] };
    await expect(stage(result, audience, { actionId: other })).rejects.toBeInstanceOf(
      DeliveryNotApprovedError,
    );
    expect(await stage(result, audience, { actionId: external.actionId! })).toMatchObject([
      { code: "replayed", actionId: external.actionId, recipientKey: u1.userId },
    ]);
  });

  it("reuses the current batch's matching result checkpoint when closing the run", async () => {
    const { goalId, batch, input, storeResult, goalReceipt } = await prepareFinish("checkpoint");
    await storeResult();
    const version = await system.$transaction((tx) =>
      checkpointIn(
        tx,
        { goalId, batchId: batch.batchId, holder: input.leaseOwner },
        input.leaseFence,
        0n,
        goalReceipt,
      ),
    );
    expect(version).toBe(1n);
    expect(
      await runAsSystem(reason, () => finalizeRun(prisma, { ...input, goalReceipt })),
    ).toBeTruthy();
    expect(await goalRow(goalId)).toMatchObject({
      phase: "idle",
      resultVersion: 1n,
      checkpointVersion: version,
    });
    expect(await stored(goalId)).toHaveLength(2);
    expect(await system.goalCheckpoint.count({ where: { goalId } })).toBe(1);
  });

  it("replays an approved external row after the real terminal transaction closes the batch", async () => {
    const { goalId, artifactId, finish, storeResult } = await prepareFinish("replay-closed");
    await addAction(goalId, "other-send", {
      artifactRef: artifactId,
      version: "1",
      recipientKey: "different",
    });
    await storeResult();
    expect(await finish()).toBeTruthy();
    const rows = await stored(goalId);
    const result = { goalId, artifactRef: artifactId, version: "1" };
    const audience = { recipientKey: u1.userId, channels: ["inbox", "external"] };
    const action = { actionId: "send-finished" };
    const replay = await stage(result, audience, action);
    expect(replay.map(({ code }) => code)).toEqual(["replayed", "replayed"]);
    await expect(stage(result, audience, { actionId: "other-send" })).rejects.toBeInstanceOf(
      DeliveryNotApprovedError,
    );
    await system.goalSource.update({
      where: { goalId_sourceId: { goalId, sourceId: "mail" } },
      data: { epoch: 2n },
    });
    await expect(stage(result, audience, action)).rejects.toBeInstanceOf(DeliveryNotApprovedError);
    expect(await stored(goalId)).toEqual(rows);
  });

  describe("staging a result", () => {
    it("stages the owner's inbox copy and an approved external copy of one result, in channel order", async () => {
      const goalId = await addGoal("sample", { resultVersion: 2n, generation: 3n, grantEpoch: 2n });
      await addAction(goalId, "a1", { grantEpoch: 2n });
      const goalBefore = await goalRow(goalId);
      const actionsBefore = await actionRows(goalId);

      const started = Date.now();
      const rows = await stage(
        { goalId, artifactRef: "f1", version: "2" },
        { recipientKey: u1.userId, channels: ["inbox", "external"] },
        { actionId: "a1" },
      );
      const finished = Date.now();

      const digest = sha256(["goal-result", "f1", "2"]);
      const keyOf = (channel: string) => deliveryKey(goalId, "2", u1.userId, channel);
      const expectedRow = (channel: "inbox" | "external", actionId: string | null) => ({
        code: "staged" as const,
        workId: deliveryWorkId(goalId, keyOf(channel)),
        goalId,
        deliveryKey: keyOf(channel),
        recipientKey: u1.userId,
        channel,
        generation: 3n,
        grantEpoch: 2n,
        actionId,
        bodyRef: "f1",
        payloadHash: digest,
        notBefore: expect.any(Date),
        state: "pending" as const,
        attempt: 0n,
        leaseUntil: null,
        receiptRef: null,
      });
      // Two rows in the order asked for: the inbox copy names no action, the external one does.
      expect(rows).toEqual([expectedRow("inbox", null), expectedRow("external", "a1")]);
      const [inboxRow, externalRow] = rows;
      for (const row of rows) {
        expect(row.notBefore).toBeInstanceOf(Date);
        expect(row.notBefore.getTime()).toBeGreaterThanOrEqual(started - 2_000);
        expect(row.notBefore.getTime()).toBeLessThanOrEqual(finished + 2_000);
        expect(row.deliveryKey.startsWith("dk1:")).toBe(true);
        expect(row.payloadHash).toBe(digest);
        expectGoalWorkId(row);
      }
      expect(inboxRow!.channel).toBe("inbox");
      expect(inboxRow!.actionId).toBeNull();
      expect(externalRow!.channel).toBe("external");
      expect(externalRow!.actionId).toBe("a1");

      // A second connection reads the two rows exactly as returned, and nothing else was written.
      const back = await stored(goalId);
      expect(back).toEqual([
        {
          goalId,
          deliveryKey: keyOf("external"),
          recipientKey: u1.userId,
          channel: "external",
          generation: 3n,
          grantEpoch: 2n,
          actionId: "a1",
          bodyRef: "f1",
          payloadHash: digest,
          notBefore: externalRow!.notBefore,
          state: "pending",
          attempt: 0n,
          leaseUntil: null,
          receiptRef: null,
        },
        {
          goalId,
          deliveryKey: keyOf("inbox"),
          recipientKey: u1.userId,
          channel: "inbox",
          generation: 3n,
          grantEpoch: 2n,
          actionId: null,
          bodyRef: "f1",
          payloadHash: digest,
          notBefore: inboxRow!.notBefore,
          state: "pending",
          attempt: 0n,
          leaseUntil: null,
          receiptRef: null,
        },
      ]);
      // Each stored row leads back to the work id it was staged with, from its key alone.
      expect(new Set(back.map((row) => deliveryWorkId(row.goalId, row.deliveryKey)))).toEqual(
        new Set(rows.map((row) => row.workId)),
      );
      expect(await goalRow(goalId)).toEqual(goalBefore);
      expect(await actionRows(goalId)).toEqual(actionsBefore);
    });

    it("replays a committed delivery unchanged and returns the row's current outcome after it moves", async () => {
      const goalId = await addGoal("replay", { resultVersion: 2n, generation: 2n, grantEpoch: 3n });
      await addAction(goalId, "a1", { grantEpoch: 3n });
      const result = { goalId, artifactRef: "f1", version: "2" };
      const audience = { recipientKey: u1.userId, channels: ["inbox", "external"] };

      const first = await stage(result, audience, { actionId: "a1" });
      expect(first.map((row) => row.code)).toEqual(["staged", "staged"]);
      const before = await stored(goalId);
      expect(before).toHaveLength(2);

      // The same call again changes nothing: still two rows with the values first staged.
      const second = await stage(result, audience, { actionId: "a1" });
      expect(second.map((row) => row.code)).toEqual(["replayed", "replayed"]);
      expect(second).toEqual(first.map((row) => ({ ...row, code: "replayed" })));
      expect(await stored(goalId)).toEqual(before);

      // Once a row moved on, a repeat still replays it and reports its current state untouched.
      const lease = new Date(Date.now() + 60_000);
      const key = {
        deliveryKey: deliveryKey(goalId, "2", u1.userId, "inbox"),
        recipientKey: u1.userId,
        channel: "inbox",
      };
      await move(goalId, key, { state: "sending", leaseUntil: lease, attempt: 2n });
      const afterMove = await stored(goalId);

      const third = await stage(result, audience, { actionId: "a1" });
      expect(third.map((row) => row.code)).toEqual(["replayed", "replayed"]);
      expect(third).toEqual([
        { ...second[0]!, code: "replayed", state: "sending", leaseUntil: lease, attempt: 2n },
        second[1]!,
      ]);
      expect(await stored(goalId)).toEqual(afterMove);
    });

    it("replays the carried rows after a goal id rename instead of staging them again", async () => {
      const goalId = await addGoal("rename", {
        sealed: false,
        resultVersion: 2n,
        generation: 4n,
        grantEpoch: 2n,
      });
      const result = (id: string) => ({ goalId: id, artifactRef: "f1", version: "2" });
      const audience = { recipientKey: u1.userId, channels: ["inbox"] as const };
      const first = await seed(
        goalId,
        {
          deliveryKey: deliveryKey(goalId, "2", u1.userId, "inbox"),
          recipientKey: u1.userId,
          channel: "inbox",
        },
        { bodyRef: "f1", payloadHash: sha256(["goal-result", "f1", "2"]) },
      );

      // A13 carries the deliveries with the goal id; their key text still names the old id.
      await system.$executeRawUnsafe(
        `UPDATE "goals" SET "id" = $1 WHERE "id" = $2`,
        `${goalId}-renamed`,
        goalId,
      );
      const renamed = `${goalId}-renamed`;
      expect(await stored(goalId)).toEqual([]);
      expect(await stored(renamed)).toHaveLength(1);

      const [again] = await stage(result(renamed), audience);
      expect(again).toMatchObject({ code: "replayed", goalId: renamed, channel: "inbox" });
      expect(again?.deliveryKey).toBe(first!.deliveryKey);
      expect(again?.workId).toBe(deliveryWorkId(renamed, first!.deliveryKey));
      const rows = await stored(renamed);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        goalId: renamed,
        deliveryKey: first!.deliveryKey,
        recipientKey: u1.userId,
        channel: "inbox",
        payloadHash: first!.payloadHash,
        state: "pending",
      });
    });

    it("tells deliveries apart by their whole destination, not by the key text alone", async () => {
      const goalId = await addGoal("composite", { resultVersion: 2n });
      await addAction(goalId, "a1");
      const digest = sha256(["goal-result", "f1", "2"]);
      const key = deliveryKey(goalId, "2", u1.userId, "inbox");
      // Rows under the same key text but another recipient or channel are other deliveries: the
      // key, the recipient and the channel together are the destination.
      await seed(
        goalId,
        { deliveryKey: key, recipientKey: "someone-else", channel: "inbox" },
        { payloadHash: digest },
      );
      await seed(
        goalId,
        { deliveryKey: key, recipientKey: u1.userId, channel: "external" },
        { payloadHash: digest, actionId: "a1" },
      );
      const [row] = await stage(
        { goalId, artifactRef: "f1", version: "2" },
        { recipientKey: u1.userId, channels: ["inbox"] },
      );
      expect(row).toMatchObject({ code: "staged", channel: "inbox", recipientKey: u1.userId });
      expect(row?.deliveryKey).toBe(key);
      expect(await stored(goalId)).toHaveLength(3);
    });

    it("stages each channel on its own, keeping an existing inbox row as a replay", async () => {
      const goalId = await addGoal("channels", { resultVersion: 2n });
      await addAction(goalId, "a1");
      const result = { goalId, artifactRef: "f1", version: "2" };

      const inboxOnly = await stage(result, { recipientKey: u1.userId, channels: ["inbox"] });
      expect(inboxOnly.map((row) => [row.channel, row.code])).toEqual([["inbox", "staged"]]);
      expect(inboxOnly[0]!.actionId).toBeNull();
      expect(await stored(goalId)).toHaveLength(1);

      const both = await stage(
        result,
        { recipientKey: u1.userId, channels: ["inbox", "external"] },
        { actionId: "a1" },
      );
      expect(both.map((row) => [row.channel, row.code])).toEqual([
        ["inbox", "replayed"],
        ["external", "staged"],
      ]);
      expect(both[0]!.actionId).toBeNull();
      expect(both[1]!.actionId).toBe("a1");
      expect(both[0]!.workId).toBe(inboxOnly[0]!.workId);
      expect(both[0]!.notBefore).toEqual(inboxOnly[0]!.notBefore);
      expect(await stored(goalId)).toHaveLength(2);
    });

    it("stages an inbox-only audience with no action at all, and an external-only audience under its action", async () => {
      const goalId = await addGoal("single", { resultVersion: 3n });
      const result = (version: string) => ({ goalId, artifactRef: "f1", version });

      // No goal_actions row exists yet: the owner's copy needs no approval.
      const inboxOnly = await stage(result("2"), { recipientKey: u1.userId, channels: ["inbox"] });
      expect(inboxOnly.map((row) => [row.channel, row.code, row.actionId])).toEqual([
        ["inbox", "staged", null],
      ]);

      await addAction(goalId, "a1");
      await addAction(goalId, "room", { recipientKey: "c1" });
      const externalOnly = await stage(
        result("2"),
        { recipientKey: "c1", channels: ["external"] },
        { actionId: "room" },
      );
      expect(externalOnly.map((row) => [row.channel, row.code, row.actionId])).toEqual([
        ["external", "staged", "room"],
      ]);

      // The requested order is kept whichever way the channels are listed.
      await addAction(goalId, "v3", { version: "3" });
      const reversed = await stage(
        result("3"),
        { recipientKey: u1.userId, channels: ["external", "inbox"] },
        { actionId: "v3" },
      );
      expect(reversed.map((row) => [row.channel, row.code])).toEqual([
        ["external", "staged"],
        ["inbox", "staged"],
      ]);
      expect(await stored(goalId)).toHaveLength(4);
    });

    it("stages another result version and another external recipient under their own keys", async () => {
      const goalId = await addGoal("separate", { resultVersion: 3n, generation: 4n });
      await addAction(goalId, "a1");
      const both = { recipientKey: u1.userId, channels: ["inbox", "external"] };

      const v2 = await stage({ goalId, artifactRef: "f1", version: "2" }, both, { actionId: "a1" });
      await addAction(goalId, "room", { recipientKey: "c1" });
      await addAction(goalId, "v3", { version: "3" });
      const v3 = await stage({ goalId, artifactRef: "f1", version: "3" }, both, { actionId: "v3" });
      const room = await stage(
        { goalId, artifactRef: "f1", version: "2" },
        { recipientKey: "c1", channels: ["external"] },
        { actionId: "room" },
      );
      expect(v2.map((row) => row.code)).toEqual(["staged", "staged"]);
      expect(v3.map((row) => row.code)).toEqual(["staged", "staged"]);
      expect(room.map((row) => [row.channel, row.code])).toEqual([["external", "staged"]]);

      const keys = {
        v2Inbox: deliveryKey(goalId, "2", u1.userId, "inbox"),
        v2External: deliveryKey(goalId, "2", u1.userId, "external"),
        v3Inbox: deliveryKey(goalId, "3", u1.userId, "inbox"),
        v3External: deliveryKey(goalId, "3", u1.userId, "external"),
        room: deliveryKey(goalId, "2", "c1", "external"),
      };
      expect(new Set(Object.values(keys)).size).toBe(5);
      expect(v2.map((row) => row.deliveryKey)).toEqual([keys.v2Inbox, keys.v2External]);
      expect(v3.map((row) => row.deliveryKey)).toEqual([keys.v3Inbox, keys.v3External]);
      expect(room[0]!.deliveryKey).toBe(keys.room);
      expect(room[0]!.recipientKey).toBe("c1");
      expect(v2[0]!.payloadHash).toBe(sha256(["goal-result", "f1", "2"]));
      expect(v3[0]!.payloadHash).toBe(sha256(["goal-result", "f1", "3"]));
      expect(v3[0]!.payloadHash).not.toBe(v2[0]!.payloadHash);

      // The same version and recipient again is that row's own replay, not a new row.
      const again = await stage(
        { goalId, artifactRef: "f1", version: "2" },
        { recipientKey: "c1", channels: ["external"] },
        { actionId: "room" },
      );
      expect(again.map((row) => [row.code, row.deliveryKey])).toEqual([["replayed", keys.room]]);

      const rows = await stored(goalId);
      expect(rows).toHaveLength(5);
      expect(new Set(rows.map((row) => row.deliveryKey))).toEqual(new Set(Object.values(keys)));
      expect(new Set(rows.map((row) => deliveryWorkId(row.goalId, row.deliveryKey))).size).toBe(5);
    });

    it("accepts the longest artifact reference and recipient key", async () => {
      const artifact = "a".repeat(512);
      const room = "r".repeat(192);
      const goalId = await addGoal("bounds", { resultVersion: 2n, artifactRef: artifact });
      await addAction(goalId, "a1", { recipientKey: room, artifactRef: artifact, version: "1" });

      const rows = await stage(
        { goalId, artifactRef: artifact, version: "1" },
        { recipientKey: room, channels: ["external"] },
        { actionId: "a1" },
      );
      expect(rows).toHaveLength(1);
      expect(rows[0]!.bodyRef).toBe(artifact);
      expect(rows[0]!.recipientKey).toBe(room);
      expect(rows[0]!.deliveryKey).toBe(deliveryKey(goalId, "1", room, "external"));
      expect(rows[0]!.payloadHash).toBe(sha256(["goal-result", artifact, "1"]));
      expect(rows[0]!.code).toBe("staged");

      const back = await stored(goalId);
      expect(back).toHaveLength(1);
      expect(back[0]!.bodyRef).toBe(artifact);
      expect(back[0]!.recipientKey).toBe(room);
    });

    it("keeps a non-blank action id exactly as named on an external send, read back on a second connection", async () => {
      const goalId = await addGoal("action-id", { resultVersion: 2n });
      // A goal action is named by any non-blank text: padding, punctuation and non-ASCII are legal.
      const actionId = " 动作 act-1.v2:c/d_e ";
      await addAction(goalId, actionId, { recipientKey: "c1" });
      const result = { goalId, artifactRef: "f1", version: "2" };
      const room = { recipientKey: "c1", channels: ["external"] };

      const rows = await stage(result, room, { actionId });
      expect(rows.map((row) => [row.code, row.actionId, row.state])).toEqual([
        ["staged", actionId, "pending"],
      ]);
      const back = await stored(goalId);
      expect(back.map((row) => row.actionId)).toEqual([actionId]);
      // The named action and the delivery row carry the id untouched, nothing trimmed either side.
      expect((await actionRows(goalId)).map((action) => action.actionId)).toEqual([actionId]);
      const replay = await stage(result, room, { actionId });
      expect(replay.map((row) => [row.code, row.actionId])).toEqual([["replayed", actionId]]);
    });
  });

  describe("refusals", () => {
    it("refuses an external delivery without an approved action and writes nothing", async () => {
      const goalId = await addGoal("approval", { resultVersion: 2n });
      const result = { goalId, artifactRef: "f1", version: "2" };
      const room = { recipientKey: "c1", channels: ["external"] };

      // No action reference at all.
      const noRef = await refused(
        (tx) => stageDeliveryIn(tx, result, room),
        DeliveryNotApprovedError,
      );
      expect(noRef.kind).toBe("CONFLICT");
      expect(noRef.code).toBe("not_approved");

      // An action that exists but is in any state other than approved.
      for (const state of [
        "pending",
        "denied",
        "invalidated",
        "expired",
        "sending",
        "confirmed",
        "uncertain",
        "failed",
      ]) {
        const actionId = `a-${state}`;
        await addAction(goalId, actionId, { state });
        const error = await refused(
          (tx) => stageDeliveryIn(tx, result, room, { actionId }),
          DeliveryNotApprovedError,
        );
        expect(error.kind).toBe("CONFLICT");
        expect(error.code).toBe("not_approved");
      }

      // An action id no row of the goal has.
      const missingAction = await refused(
        (tx) => stageDeliveryIn(tx, result, room, { actionId: "a-missing" }),
        DeliveryNotApprovedError,
      );
      expect(missingAction.kind).toBe("CONFLICT");
      expect(missingAction.code).toBe("not_approved");
      expect(await stored(goalId)).toEqual([]);

      // The goal's own action, approved under its epoch with a live deadline, passes.
      await addAction(goalId, "a-approved", { recipientKey: "c1" });
      const rows = await stage(result, room, { actionId: "a-approved" });
      expect(rows.map((row) => [row.channel, row.code, row.actionId, row.state])).toEqual([
        ["external", "staged", "a-approved", "pending"],
      ]);
    });

    it("refuses an approved action granted under another epoch and stages one under the goal's current epoch", async () => {
      const goalId = await addGoal("epoch", { resultVersion: 2n, grantEpoch: 5n });
      await addAction(goalId, "a-stale", { recipientKey: "c1", grantEpoch: 4n });
      await addAction(goalId, "a-live", { recipientKey: "c1", grantEpoch: 5n });
      const result = { goalId, artifactRef: "f1", version: "2" };
      const room = { recipientKey: "c1", channels: ["external"] };

      const stale = await refused(
        (tx) => stageDeliveryIn(tx, result, room, { actionId: "a-stale" }),
        DeliveryNotApprovedError,
      );
      expect(stale.kind).toBe("CONFLICT");
      expect(stale.code).toBe("not_approved");
      expect(await stored(goalId)).toEqual([]);

      const rows = await stage(result, room, { actionId: "a-live" });
      expect(rows.map((row) => [row.channel, row.code, row.actionId, row.grantEpoch])).toEqual([
        ["external", "staged", "a-live", 5n],
      ]);
    });

    it("refuses an approved action past its expiry and stages one still live", async () => {
      const goalId = await addGoal("expiry", { resultVersion: 2n });
      await addAction(goalId, "a-expired", { recipientKey: "c1", expiresAt: PAST });
      await addAction(goalId, "a-live", { recipientKey: "c1", expiresAt: LIVE });
      const result = { goalId, artifactRef: "f1", version: "2" };
      const room = { recipientKey: "c1", channels: ["external"] };

      const expired = await refused(
        (tx) => stageDeliveryIn(tx, result, room, { actionId: "a-expired" }),
        DeliveryNotApprovedError,
      );
      expect(expired.kind).toBe("CONFLICT");
      expect(expired.code).toBe("not_approved");
      expect(await stored(goalId)).toEqual([]);

      const live = await stage(result, room, { actionId: "a-live" });
      expect(live.map((row) => [row.channel, row.code, row.actionId])).toEqual([
        ["external", "staged", "a-live"],
      ]);
    });

    it("refuses an action that belongs to another goal and stages the goal's own", async () => {
      const goalId = await addGoal("own", { resultVersion: 2n });
      const other = await addGoal("other", { resultVersion: 2n });
      await addAction(other, "a-foreign");
      await addAction(goalId, "a-own", { recipientKey: "c1" });
      const result = { goalId, artifactRef: "f1", version: "2" };
      const room = { recipientKey: "c1", channels: ["external"] };

      // The action id exists under the other goal only; this goal has no such action.
      const foreign = await refused(
        (tx) => stageDeliveryIn(tx, result, room, { actionId: "a-foreign" }),
        DeliveryNotApprovedError,
      );
      expect(foreign.kind).toBe("CONFLICT");
      expect(foreign.code).toBe("not_approved");
      expect(await stored(goalId)).toEqual([]);
      expect(await stored(other)).toEqual([]);

      const own = await stage(result, room, { actionId: "a-own" });
      expect(own.map((row) => [row.channel, row.code, row.actionId])).toEqual([
        ["external", "staged", "a-own"],
      ]);
    });

    it("writes nothing, not even the inbox row, when the external channel is refused", async () => {
      const goalId = await addGoal("atomic", { resultVersion: 2n });
      await addAction(goalId, "a-pending", { state: "pending" });
      const result = { goalId, artifactRef: "f1", version: "2" };
      const both = { recipientKey: u1.userId, channels: ["inbox", "external"] };

      const missing = await refused(
        (tx) => stageDeliveryIn(tx, result, both),
        DeliveryNotApprovedError,
      );
      expect(missing.code).toBe("not_approved");
      const pending = await refused(
        (tx) => stageDeliveryIn(tx, result, both, { actionId: "a-pending" }),
        DeliveryNotApprovedError,
      );
      expect(pending.code).toBe("not_approved");
      // The inbox channel alone would have staged; the refusal of the other leaves nothing.
      expect(await stored(goalId)).toEqual([]);
      const inbox = await stage(result, { recipientKey: u1.userId, channels: ["inbox"] });
      expect(inbox.map((row) => [row.channel, row.code])).toEqual([["inbox", "staged"]]);
    });

    it("requires a published version and the exact sealed artifact before either channel can be staged", async () => {
      const goalId = await addGoal("no-publication", { resultVersion: 0n, sealed: false });
      await addAction(goalId, "a1");
      const result = { goalId, artifactRef: "f1", version: "2" };
      const both = { recipientKey: u1.userId, channels: ["inbox", "external"] };
      await expect(stage(result, both, { actionId: "a1" })).rejects.toBeInstanceOf(
        ResultNotReadyError,
      );
      await system.goal.update({ where: { id: goalId }, data: { resultVersion: 1n } });
      await system.goal.update({ where: { id: goalId }, data: { resultVersion: 2n } });
      await expect(stage(result, both, { actionId: "a1" })).rejects.toBeInstanceOf(
        ResultNotReadyError,
      );
      await seal(goalId, [2n], "other");
      await expect(stage(result, both, { actionId: "a1" })).rejects.toBeInstanceOf(
        ResultNotReadyError,
      );
      expect(await stored(goalId)).toEqual([]);
    });

    it("does not reuse external approval after an input, destination or connection version changes", async () => {
      const goalId = await addGoal("destination", { resultVersion: 3n });
      await addAction(goalId, "a1");
      const result = { goalId, artifactRef: "f1", version: "2" };
      const both = { recipientKey: u1.userId, channels: ["inbox", "external"] };
      const action = { actionId: "a1" };
      await expect(
        stage(result, { recipientKey: "other", channels: ["external"] }, action),
      ).rejects.toBeInstanceOf(DeliveryNotApprovedError);
      await expect(stage({ ...result, version: "3" }, both, action)).rejects.toBeInstanceOf(
        DeliveryNotApprovedError,
      );
      await system.goalSource.update({
        where: { goalId_sourceId: { goalId, sourceId: "mail" } },
        data: { epoch: 2n },
      });
      await expect(stage(result, both, action)).rejects.toBeInstanceOf(DeliveryNotApprovedError);
      expect(await stored(goalId)).toEqual([]);
    });

    it("refuses a result version the goal has not published yet and stages it once the result is published", async () => {
      const goalId = await addGoal("unready", { resultVersion: 1n });
      await addAction(goalId, "a1");
      const result = { goalId, artifactRef: "f1", version: "2" };

      const inbox = await refused(
        (tx) => stageDeliveryIn(tx, result, { recipientKey: u1.userId, channels: ["inbox"] }),
        ResultNotReadyError,
      );
      expect(inbox.kind).toBe("CONFLICT");
      expect(inbox.code).toBe("result_not_ready");
      const external = await refused(
        (tx) =>
          stageDeliveryIn(
            tx,
            result,
            { recipientKey: "c1", channels: ["external"] },
            { actionId: "a1" },
          ),
        ResultNotReadyError,
      );
      expect(external.code).toBe("result_not_ready");
      expect(await stored(goalId)).toEqual([]);

      // The previously published version is still deliverable.
      const published = await stage(
        { goalId, artifactRef: "f1", version: "1" },
        { recipientKey: u1.userId, channels: ["inbox"] },
      );
      expect(published.map((row) => [row.channel, row.code])).toEqual([["inbox", "staged"]]);
      await seal(goalId, [2n]);
      await system.goal.update({ where: { id: goalId }, data: { resultVersion: 2n } });
      const ready = await stage(result, { recipientKey: u1.userId, channels: ["inbox"] });
      expect(ready.map((row) => [row.channel, row.code])).toEqual([["inbox", "staged"]]);
    });

    it("distinguishes an unpublished signed 64-bit version from an out-of-range argument", async () => {
      const goalId = await addGoal("max-version");
      await expect(
        stage(
          { goalId, artifactRef: "f1", version: MAX_VERSION.toString() },
          { recipientKey: u1.userId, channels: ["inbox"] },
        ),
      ).rejects.toBeInstanceOf(ResultNotReadyError);
      // One past the signed range is a malformed argument, refused before any SQL.
      const over = await refusedWithoutSql(
        (tx) =>
          stageDeliveryIn(
            tx,
            { goalId, artifactRef: "f1", version: "9223372036854775808" },
            { recipientKey: u1.userId, channels: ["inbox"] },
          ),
        TypeError,
      );
      expect(over).toBeInstanceOf(TypeError);
    });

    it("refuses an inbox delivery to anyone but the goal's owner and writes nothing", async () => {
      const goalId = await addGoal("owner", { resultVersion: 2n });
      await addAction(goalId, "a1");
      const result = { goalId, artifactRef: "f1", version: "2" };

      // Another member of the Space, or any other key, is not the owner's inbox.
      for (const audience of [
        { recipientKey: u2.userId, channels: ["inbox"] },
        { recipientKey: u2.userId, channels: ["inbox", "external"] },
        { recipientKey: "c1", channels: ["inbox"] },
      ]) {
        const error = await refused(
          (tx) => stageDeliveryIn(tx, result, audience),
          DeliveryRecipientError,
        );
        expect(error.kind).toBe("FORBIDDEN");
        expect(error.code).toBe("recipient_not_readable");
      }
      expect(await stored(goalId)).toEqual([]);

      const own = await stage(result, { recipientKey: u1.userId, channels: ["inbox"] });
      expect(own.map((row) => [row.channel, row.code])).toEqual([["inbox", "staged"]]);
    });

    it("refuses every channel once the owner's membership, chat or bot binding is gone", async () => {
      const result = (goalId: string) => ({ goalId, artifactRef: "f1", version: "2" });

      // The owner left the Space: the membership row is gone, the goal row stays.
      const leaver = await addMember("leaver");
      const left = await addGoal("left", { owner: leaver, resultVersion: 2n });
      await addAction(left, "a1");
      await system.spaceMember.delete({ where: { id: leaver.membershipId } });
      const leftAttempts: Array<[DeliveryAudience, ActionRef | undefined]> = [
        [{ recipientKey: leaver.userId, channels: ["inbox"] }, undefined],
        [{ recipientKey: "c1", channels: ["external"] }, { actionId: "a1" }],
      ];
      for (const [audience, actionRef] of leftAttempts) {
        const error = await refused(
          (tx) => stageDeliveryIn(tx, result(left), audience, actionRef),
          DeliveryRecipientError,
        );
        expect(error.kind).toBe("FORBIDDEN");
        expect(error.code).toBe("recipient_not_readable");
      }
      expect(await stored(left)).toEqual([]);

      // The owner's private chat is gone, which cleared the goal's thread binding.
      const unthreaded = await addMember("unthreaded");
      const chatted = await addGoal("unthreaded", { owner: unthreaded, resultVersion: 2n });
      await addAction(chatted, "a1");
      await system.thread.delete({ where: { id: unthreaded.threadId } });
      const noChat: Array<[DeliveryAudience, ActionRef | undefined]> = [
        [{ recipientKey: unthreaded.userId, channels: ["inbox"] }, undefined],
        [{ recipientKey: "c1", channels: ["external"] }, { actionId: "a1" }],
      ];
      for (const [audience, actionRef] of noChat) {
        const error = await refused(
          (tx) => stageDeliveryIn(tx, result(chatted), audience, actionRef),
          DeliveryRecipientError,
        );
        expect(error.code).toBe("recipient_not_readable");
      }
      expect(await stored(chatted)).toEqual([]);

      // The goal names a bot other than the member chat's bot.
      const otherBot = await system.bot.create({
        data: { spaceId: space, userId: founder.userId, name: "Other bot", color: "red" },
        select: { id: true },
      });
      const misbound = await addGoal("misbound", { resultVersion: 2n });
      await system.goal.update({ where: { id: misbound }, data: { botId: otherBot.id } });
      const wrongBot = await refused(
        (tx) =>
          stageDeliveryIn(tx, result(misbound), { recipientKey: u1.userId, channels: ["inbox"] }),
        DeliveryRecipientError,
      );
      expect(wrongBot.code).toBe("recipient_not_readable");
      expect(await stored(misbound)).toEqual([]);
    });

    it("refuses an unknown goal with IsolationError and writes nothing", async () => {
      const missing = `goal-stage-missing-${suffix}`;
      const inbox = await refused(
        (tx) =>
          stageDeliveryIn(
            tx,
            { goalId: missing, artifactRef: "f1", version: "1" },
            { recipientKey: u1.userId, channels: ["inbox"] },
          ),
        IsolationError,
      );
      expect(inbox).toBeInstanceOf(IsolationError);
      // The goal is looked up before the external approval it also lacks.
      const external = await refused(
        (tx) =>
          stageDeliveryIn(
            tx,
            { goalId: missing, artifactRef: "f1", version: "1" },
            { recipientKey: "c1", channels: ["external"] },
            { actionId: "a1" },
          ),
        IsolationError,
      );
      expect(external).toBeInstanceOf(IsolationError);
      expect(await stored(missing)).toEqual([]);
    });

    it("refuses invalid channel requests with InvalidDeliveryError before touching the database", async () => {
      const goalId = await addGoal("invalid-delivery", { resultVersion: 2n });
      await addAction(goalId, "a1");
      const result = { goalId, artifactRef: "f1", version: "2" };
      const ref = { actionId: "a1" };
      const cases: Array<[string, unknown[]]> = [
        ["no channels", [result, { recipientKey: u1.userId, channels: [] }]],
        ["unknown channel", [result, { recipientKey: "c1", channels: ["push"] }]],
        ["differently cased channel", [result, { recipientKey: u1.userId, channels: ["Inbox"] }]],
        ["padded channel", [result, { recipientKey: "c1", channels: ["external "] }]],
        [
          "unknown channel beside a valid one",
          [result, { recipientKey: u1.userId, channels: ["inbox", "push"] }],
        ],
        [
          "duplicate inbox channel",
          [result, { recipientKey: u1.userId, channels: ["inbox", "inbox"] }],
        ],
        [
          "duplicate external channel",
          [result, { recipientKey: "c1", channels: ["external", "external"] }, ref],
        ],
        [
          "actionRef without external",
          [result, { recipientKey: u1.userId, channels: ["inbox"] }, ref],
        ],
        ["no channels with actionRef", [result, { recipientKey: u1.userId, channels: [] }, ref]],
      ];
      for (const [label, args] of cases) {
        const error = await refusedWithoutSql((tx) => callRaw(tx, ...args), InvalidDeliveryError);
        expect(error.kind, label).toBe("BAD_REQUEST");
        expect(error.code, label).toBe("invalid_delivery");
      }
      expect(await stored(goalId)).toEqual([]);
    });

    it("refuses an approved action named by whitespace before any statement and stages under a real id", async () => {
      const goalId = await addGoal("blank-action", { resultVersion: 2n });
      const result = { goalId, artifactRef: "f1", version: "2" };
      const room = { recipientKey: "c1", channels: ["external"] };
      // Live approved actions named only by whitespace: the database takes the rows as they are.
      for (const blank of [" \t\n", "\u00a0", "\u3000", " \t\r\n\f\v"]) {
        await addAction(goalId, blank, { recipientKey: "c1" });
        const error = await refusedWithoutSql(
          (tx) => callRaw(tx, result, room, { actionId: blank }),
          TypeError,
        );
        expect(error.message).toBe("An action reference names a non-blank action id");
      }
      expect(await stored(goalId)).toEqual([]);

      // The same goal stages once its action is named by real text.
      await addAction(goalId, "a1", { recipientKey: "c1" });
      const rows = await stage(result, room, { actionId: "a1" });
      expect(rows.map((row) => [row.code, row.actionId])).toEqual([["staged", "a1"]]);
      expect((await stored(goalId)).map((row) => row.actionId)).toEqual(["a1"]);
    });

    it("rejects malformed arguments with TypeError before touching the database", async () => {
      const goalId = await addGoal("malformed", { resultVersion: 2n });
      await addAction(goalId, "a1");
      const result = { goalId, artifactRef: "f1", version: "2" };
      const audience = { recipientKey: u1.userId, channels: ["inbox"] };
      const external = { recipientKey: "c1", channels: ["external"] };
      const cases: Array<[string, unknown[]]> = [
        ["empty goal id", [{ ...result, goalId: "" }, audience]],
        ["numeric goal id", [{ ...result, goalId: 42 }, audience]],
        ["null goal id", [{ ...result, goalId: null }, audience]],
        ["missing goal id", [{ artifactRef: "f1", version: "2" }, audience]],
        ["empty artifact ref", [{ ...result, artifactRef: "" }, audience]],
        ["numeric artifact ref", [{ ...result, artifactRef: 42 }, audience]],
        ["null artifact ref", [{ ...result, artifactRef: null }, audience]],
        ["artifact ref with a space", [{ ...result, artifactRef: "f 1" }, audience]],
        ["artifact ref with a newline", [{ ...result, artifactRef: "f\n1" }, audience]],
        ["artifact ref of only whitespace", [{ ...result, artifactRef: " \t\n\r\f\v" }, audience]],
        [
          "artifact ref with a control character",
          [{ ...result, artifactRef: "f\u00001" }, audience],
        ],
        [
          "artifact ref over 512 characters",
          [{ ...result, artifactRef: "a".repeat(513) }, audience],
        ],
        ["zero version", [{ ...result, version: "0" }, audience]],
        ["leading-zero version", [{ ...result, version: "02" }, audience]],
        ["blank version", [{ ...result, version: "" }, audience]],
        ["decimal version", [{ ...result, version: "1.5" }, audience]],
        ["signed version", [{ ...result, version: "-1" }, audience]],
        ["padded version", [{ ...result, version: " 2" }, audience]],
        ["numeric version", [{ ...result, version: 2 }, audience]],
        [
          "version over the signed 64-bit range",
          [{ ...result, version: "9223372036854775808" }, audience],
        ],
        ["version over 19 digits", [{ ...result, version: "1".repeat(20) }, audience]],
        ["empty recipient key", [result, { recipientKey: "", channels: ["inbox"] }]],
        ["recipient key with a space", [result, { recipientKey: "u 1", channels: ["inbox"] }]],
        [
          "recipient key of only whitespace",
          [result, { recipientKey: " \t\n\r\f\v", channels: ["inbox"] }],
        ],
        ["recipient key with a slash", [result, { recipientKey: "u/1", channels: ["inbox"] }]],
        ["recipient key with a dot", [result, { recipientKey: "u.1", channels: ["inbox"] }]],
        [
          "recipient key starting with a dash",
          [result, { recipientKey: "-u1", channels: ["inbox"] }],
        ],
        [
          "recipient key starting with an underscore",
          [result, { recipientKey: "_u1", channels: ["inbox"] }],
        ],
        [
          "recipient key over 192 characters",
          [result, { recipientKey: "r".repeat(193), channels: ["inbox"] }],
        ],
        ["numeric recipient key", [result, { recipientKey: 42, channels: ["inbox"] }]],
        ["null recipient key", [result, { recipientKey: null, channels: ["inbox"] }]],
        ["channels as a string", [result, { recipientKey: u1.userId, channels: "inbox" }]],
        ["channels as null", [result, { recipientKey: u1.userId, channels: null }]],
        ["channels as an object", [result, { recipientKey: u1.userId, channels: {} }]],
        ["channels with a number", [result, { recipientKey: u1.userId, channels: ["inbox", 42] }]],
        ["channels with null", [result, { recipientKey: u1.userId, channels: ["inbox", null] }]],
        ["actionRef as null", [result, external, null]],
        ["actionRef as a string", [result, external, "a1"]],
        ["actionRef as a number", [result, external, 42]],
        ["actionRef without an id", [result, external, {}]],
        ["actionRef with a blank id", [result, external, { actionId: "" }]],
        ["actionRef with a numeric id", [result, external, { actionId: 42 }]],
        ["actionRef with a null id", [result, external, { actionId: null }]],
        ["actionRef with an id of only spaces", [result, external, { actionId: " " }]],
        [
          "actionRef with an id of only tabs and newlines",
          [result, external, { actionId: "\t\n" }],
        ],
        [
          "actionRef with an id of mixed whitespace",
          [result, external, { actionId: " \t\r\n\f\v" }],
        ],
        ["actionRef with a non-breaking space id", [result, external, { actionId: "\u00a0" }]],
        ["actionRef with an ideographic space id", [result, external, { actionId: "\u3000" }]],
        ["actionRef as an array", [result, external, []]],
      ];
      for (const [label, args] of cases) {
        const error = await refusedWithoutSql((tx) => callRaw(tx, ...args), TypeError);
        expect(error, label).toBeInstanceOf(TypeError);
      }
      expect(await stored(goalId)).toEqual([]);
    });

    it("judges refusals in order: arguments, goal, anchor, inbox recipient, version, approval, conflict", async () => {
      const unknown = `goal-stage-unknown-${suffix}`;
      // Argument validation comes before any lookup.
      const badArgs = await refusedWithoutSql(
        (tx) =>
          callRaw(
            tx,
            { goalId: unknown, artifactRef: "f1", version: "1" },
            { recipientKey: u1.userId, channels: [] },
          ),
        InvalidDeliveryError,
      );
      expect(badArgs.code).toBe("invalid_delivery");
      // A missing goal is not found before any other check.
      const missing = await refused(
        (tx) =>
          stageDeliveryIn(
            tx,
            { goalId: unknown, artifactRef: "f1", version: "2" },
            { recipientKey: "c1", channels: ["external"] },
            { actionId: "a1" },
          ),
        IsolationError,
      );
      expect(missing).toBeInstanceOf(IsolationError);

      // A broken anchor is judged before the inbox recipient and the result version.
      const leaver = await addMember("order-leaver");
      const gone = await addGoal("order-anchor", { owner: leaver, resultVersion: 1n });
      await system.spaceMember.delete({ where: { id: leaver.membershipId } });
      const anchorFirst = await refused(
        (tx) =>
          stageDeliveryIn(
            tx,
            { goalId: gone, artifactRef: "f1", version: "2" },
            { recipientKey: leaver.userId, channels: ["inbox"] },
          ),
        DeliveryRecipientError,
      );
      expect(anchorFirst.code).toBe("recipient_not_readable");

      // The inbox recipient is judged before the result version.
      const goalId = await addGoal("order", { resultVersion: 1n });
      await addAction(goalId, "a1");
      const recipientFirst = await refused(
        (tx) =>
          stageDeliveryIn(
            tx,
            { goalId, artifactRef: "f1", version: "2" },
            { recipientKey: u2.userId, channels: ["inbox"] },
          ),
        DeliveryRecipientError,
      );
      expect(recipientFirst.code).toBe("recipient_not_readable");

      // The result version is judged before the external approval.
      const versionFirst = await refused(
        (tx) =>
          stageDeliveryIn(
            tx,
            { goalId, artifactRef: "f1", version: "2" },
            { recipientKey: u1.userId, channels: ["inbox", "external"] },
          ),
        ResultNotReadyError,
      );
      expect(versionFirst.code).toBe("result_not_ready");

      // External approval is judged before a digest conflict on the inbox row.
      await seal(goalId, [2n]);
      await system.goal.update({ where: { id: goalId }, data: { resultVersion: 2n } });
      await stage(
        { goalId, artifactRef: "f1", version: "2" },
        { recipientKey: u1.userId, channels: ["inbox"] },
      );
      const approvalFirst = await refused(
        (tx) =>
          stageDeliveryIn(
            tx,
            { goalId, artifactRef: "f2", version: "2" },
            { recipientKey: u1.userId, channels: ["inbox", "external"] },
          ),
        DeliveryNotApprovedError,
      );
      expect(approvalFirst.code).toBe("not_approved");
      expect((await stored(goalId)).map((row) => [row.channel, row.bodyRef])).toEqual([
        ["inbox", "f1"],
      ]);
    });
  });

  describe("digest conflicts", () => {
    it("refuses a different digest for a staged key and leaves the staged row unchanged", async () => {
      const goalId = await addGoal("conflict", { resultVersion: 3n });
      await addAction(goalId, "a1");
      const audience = { recipientKey: u1.userId, channels: ["inbox", "external"] };
      const first = await stage({ goalId, artifactRef: "f1", version: "2" }, audience, {
        actionId: "a1",
      });
      expect(first.map((row) => row.code)).toEqual(["staged", "staged"]);
      const before = await stored(goalId);

      // The same version, recipient and channels with another body: a content conflict.
      const conflict = await refused(
        (tx) =>
          stageDeliveryIn(tx, { goalId, artifactRef: "f2", version: "2" }, audience, {
            actionId: "a1",
          }),
        DeliveryConflictError,
      );
      expect(conflict.kind).toBe("CONFLICT");
      expect(conflict.code).toBe("idempotency_conflict");
      expect(await stored(goalId)).toEqual(before);

      // The external channel alone is the same conflict, and the same digest replays.
      const externalConflict = await refused(
        (tx) =>
          stageDeliveryIn(
            tx,
            { goalId, artifactRef: "f2", version: "2" },
            { recipientKey: u1.userId, channels: ["external"] },
            { actionId: "a1" },
          ),
        DeliveryConflictError,
      );
      expect(externalConflict.code).toBe("idempotency_conflict");
      expect(await stored(goalId)).toEqual(before);
      const replay = await stage({ goalId, artifactRef: "f1", version: "2" }, audience, {
        actionId: "a1",
      });
      expect(replay.map((row) => row.code)).toEqual(["replayed", "replayed"]);
      expect(await stored(goalId)).toEqual(before);
    });

    it("writes no row for any channel when one of the requested channels conflicts", async () => {
      const goalId = await addGoal("conflict-atomic", { resultVersion: 5n });
      await addAction(goalId, "a1");
      const owner = u1.userId;
      const audience = (channels: string[]) => ({ recipientKey: owner, channels });
      // Each round stages one channel, then asks for both with another body: the staged channel
      // conflicts and the other is new. The conflicting channel is asked for first in one round
      // and last in the other, so a check that writes as it goes is caught either way.
      const rounds: Array<[string, "inbox" | "external", string[], string]> = [
        ["external staged, conflict asked for first", "external", ["external", "inbox"], "1"],
        ["external staged, conflict asked for last", "external", ["inbox", "external"], "2"],
        ["inbox staged, conflict asked for first", "inbox", ["inbox", "external"], "3"],
        ["inbox staged, conflict asked for last", "inbox", ["external", "inbox"], "4"],
      ];
      for (const [label, stagedChannel, requested, version] of rounds) {
        const action = { actionId: await addAction(goalId, `version-${version}`, { version }) };
        await stage(
          { goalId, artifactRef: "f1", version },
          audience([stagedChannel]),
          stagedChannel === "external" ? action : undefined,
        );
        const error = await refused(
          (tx) =>
            stageDeliveryIn(
              tx,
              { goalId, artifactRef: "f2", version },
              audience(requested),
              action,
            ),
          DeliveryConflictError,
        );
        expect(error.code, label).toBe("idempotency_conflict");
      }
      // Each round left only the row its first staging wrote: none for the other channel, none
      // of the other body.
      expect(
        (await stored(goalId)).map((row) => [row.channel, row.deliveryKey, row.bodyRef]),
      ).toEqual([
        ["external", deliveryKey(goalId, "1", owner, "external"), "f1"],
        ["external", deliveryKey(goalId, "2", owner, "external"), "f1"],
        ["inbox", deliveryKey(goalId, "3", owner, "inbox"), "f1"],
        ["inbox", deliveryKey(goalId, "4", owner, "inbox"), "f1"],
      ]);
    });

    it("judges a replay by the stored payload hash alone", async () => {
      const digest = sha256(["goal-result", "f1", "2"]);

      // A stored row matching the digest under a body reference written as something else: a
      // replay, reported with the row's current values.
      const matching = await addGoal("hash-match", { resultVersion: 2n });
      const matchingKey = deliveryKey(matching, "2", u1.userId, "inbox");
      const seeded = await seed(
        matching,
        { deliveryKey: matchingKey, recipientKey: u1.userId, channel: "inbox" },
        { bodyRef: "written-elsewhere", payloadHash: digest, state: "deferred" },
      );
      const replay = await stage(
        { goalId: matching, artifactRef: "f1", version: "2" },
        { recipientKey: u1.userId, channels: ["inbox"] },
      );
      expect(replay).toHaveLength(1);
      expect(replay[0]!.code).toBe("replayed");
      expect(replay[0]!.bodyRef).toBe("written-elsewhere");
      expect(replay[0]!.state).toBe("deferred");
      expect(replay[0]!.payloadHash).toBe(digest);
      expect(replay[0]!.notBefore).toEqual(seeded.notBefore);
      expect(await stored(matching)).toEqual([seeded]);

      // A stored row naming the same body reference under another digest: a conflict.
      const conflicting = await addGoal("hash-conflict", { resultVersion: 2n });
      const conflictingKey = deliveryKey(conflicting, "2", u1.userId, "inbox");
      const seededConflict = await seed(
        conflicting,
        { deliveryKey: conflictingKey, recipientKey: u1.userId, channel: "inbox" },
        { bodyRef: "f1", payloadHash: "stored-other-digest" },
      );
      const conflict = await refused(
        (tx) =>
          stageDeliveryIn(
            tx,
            { goalId: conflicting, artifactRef: "f1", version: "2" },
            { recipientKey: u1.userId, channels: ["inbox"] },
          ),
        DeliveryConflictError,
      );
      expect(conflict.kind).toBe("CONFLICT");
      expect(conflict.code).toBe("idempotency_conflict");
      expect(await stored(conflicting)).toEqual([seededConflict]);
    });
  });

  describe("transactions and row security", () => {
    it("keeps staged rows invisible before commit, writes nothing on rollback, and stages on a later commit", async () => {
      const goalId = await addGoal("rollback", { resultVersion: 2n });
      await addAction(goalId, "a1");
      const result = { goalId, artifactRef: "f1", version: "2" };
      const audience = { recipientKey: u1.userId, channels: ["inbox", "external"] };

      // The caller stages both rows, then fails before committing.
      const written = deferred<void>();
      const release = deferred<void>();
      const failing = track(
        prisma.$transaction(async (tx) => {
          const rows = await stageDeliveryIn(tx, result, audience, { actionId: "a1" });
          expect(rows.map((row) => row.code)).toEqual(["staged", "staged"]);
          written.resolve();
          await release.promise;
          throw new Error("caller failed after staging");
        }, TX),
      );
      await written.promise;
      // Before either commit or rollback, another connection sees neither row.
      expect(await stored(goalId)).toEqual([]);
      release.resolve();
      await expect(failing).rejects.toThrow("caller failed after staging");
      expect(await stored(goalId)).toEqual([]);

      // A committed call afterwards stages the same two rows fresh.
      const rows = await stage(result, audience, { actionId: "a1" });
      expect(rows.map((row) => row.code)).toEqual(["staged", "staged"]);
      expect(await stored(goalId)).toHaveLength(2);
    });

    it("runs in a plain or tenant-opened transaction and leaves the connection's context as it was", async () => {
      const goalId = await addGoal("context", { resultVersion: 2n });
      await addAction(goalId, "a1");
      const audience = { recipientKey: u1.userId, channels: ["inbox", "external"] };

      // A plain interactive transaction on the runtime login: the function sets its own system
      // context, since the session itself has none.
      const plain = await prisma.$transaction((tx) =>
        stageDeliveryIn(tx, { goalId, artifactRef: "f1", version: "2" }, audience, {
          actionId: "a1",
        }),
      );
      expect(plain.map((row) => row.code)).toEqual(["staged", "staged"]);

      // A transaction a tenant opened: the step runs as system and hands the session back as it
      // found it.
      await addAction(goalId, "v1", { version: "1" });
      const owned = await runAsTenant({ spaceId: space, userId: u1.userId }, () =>
        prisma.$transaction(async (tx) => {
          const before = await tx.$queryRaw<Array<{ bypass: string | null }>>`
            SELECT current_setting('app.rls_bypass', true) AS bypass`;
          const rows = await stageDeliveryIn(
            tx,
            { goalId, artifactRef: "f1", version: "1" },
            audience,
            { actionId: "v1" },
          );
          const after = await tx.$queryRaw<Array<{ bypass: string | null }>>`
            SELECT current_setting('app.rls_bypass', true) AS bypass`;
          return { rows, before: before[0]?.bypass ?? null, after: after[0]?.bypass ?? null };
        }, TX),
      );
      expect(owned.rows.map((row) => row.code)).toEqual(["staged", "staged"]);
      expect(owned.before).not.toBe("on");
      expect(owned.after).toBe(owned.before);
      expect(await stored(goalId)).toHaveLength(4);
    });

    it("touches the caller's transaction on a valid call, so the no-SQL refusals mean something", async () => {
      const goalId = await addGoal("guard-control", { resultVersion: 2n });
      await addAction(goalId, "a1");
      const touched = await prisma.$transaction(async (tx) => {
        const watched = guarded(tx);
        const rows = await stageDeliveryIn(
          watched.tx,
          { goalId, artifactRef: "f1", version: "2" },
          { recipientKey: u1.userId, channels: ["inbox"] },
        );
        expect(rows.map((row) => row.code)).toEqual(["staged"]);
        return watched.touched;
      }, TX);
      // The watched transaction behaves like the real one and records that the call used it;
      // every refused argument call leaves the same record empty.
      expect(touched.length).toBeGreaterThan(0);
      expect(await stored(goalId)).toHaveLength(1);
    });

    it("lets the owner's tenant read the staged deliveries and hides them without a context", async () => {
      const goalId = await addGoal("rls", { resultVersion: 2n });
      await addAction(goalId, "a1");
      await stage(
        { goalId, artifactRef: "f1", version: "2" },
        { recipientKey: u1.userId, channels: ["inbox", "external"] },
        { actionId: "a1" },
      );
      const select = `SELECT "channel", "recipientKey", "actionId" FROM "goal_outbox"
        WHERE "goalId" = $1 ORDER BY "channel" ASC`;
      const visible = (tenant: { spaceId: string; userId: string }) =>
        runAsTenant(tenant, () =>
          reader.prisma.$queryRawUnsafe<
            Array<{ channel: string; recipientKey: string; actionId: string | null }>
          >(select, goalId),
        );

      expect(await visible({ spaceId: space, userId: u1.userId })).toEqual([
        { channel: "external", recipientKey: u1.userId, actionId: "a1" },
        { channel: "inbox", recipientKey: u1.userId, actionId: null },
      ]);
      // Another member of the Space is no tenant of the owner's goal, and no context reads nothing.
      expect(await visible({ spaceId: space, userId: u2.userId })).toEqual([]);
      expect(
        await reader.prisma.$queryRawUnsafe<
          Array<{ channel: string; recipientKey: string; actionId: string | null }>
        >(select, goalId),
      ).toEqual([]);
    });
  });

  describe("concurrency", () => {
    it("replays when a second connection stages the same result while the first holds it uncommitted", async () => {
      const goalId = await addGoal("race-same", { resultVersion: 2n });
      await addAction(goalId, "a1");
      const result = { goalId, artifactRef: "f1", version: "2" };
      const audience = { recipientKey: u1.userId, channels: ["inbox", "external"] };

      const staged = deferred<number>();
      const release = deferred<void>();
      const first = track(
        prisma.$transaction(async (tx) => {
          const rows = await stageDeliveryIn(tx, result, audience, { actionId: "a1" });
          staged.resolve(await backendOf(tx));
          await release.promise;
          return rows;
        }, TX),
      );
      let second: Promise<DeliveryRow[]>;
      try {
        const pid = await heldBy(staged.promise, first);
        second = track(
          prisma.$transaction(
            (tx) => stageDeliveryIn(tx, result, audience, { actionId: "a1" }),
            TX,
          ),
        );
        // The second connection waits on the first transaction, which commits at the end of
        // its body.
        const blocked = await waitForBlockedOn(pid, "the second staging");
        expect(blocked).not.toBe(pid);
        release.resolve();
        const [firstRows, secondRows] = await Promise.all([first, second]);
        expect(firstRows.map((row) => row.code)).toEqual(["staged", "staged"]);
        expect(secondRows.map((row) => row.code)).toEqual(["replayed", "replayed"]);
        expect(secondRows).toEqual(firstRows.map((row) => ({ ...row, code: "replayed" })));
      } finally {
        release.resolve();
      }
      expect(await stored(goalId)).toHaveLength(2);
    });

    it("makes another result's staging wait on the goal row, then stage its own row", async () => {
      const goalId = await addGoal("race-other", { resultVersion: 3n });
      await addAction(goalId, "a1");
      const audience = { recipientKey: u1.userId, channels: ["inbox"] };

      const staged = deferred<number>();
      const release = deferred<void>();
      const first = track(
        prisma.$transaction(async (tx) => {
          const rows = await stageDeliveryIn(
            tx,
            { goalId, artifactRef: "f1", version: "2" },
            audience,
          );
          staged.resolve(await backendOf(tx));
          await release.promise;
          return rows;
        }, TX),
      );
      try {
        const pid = await heldBy(staged.promise, first);
        const second = track(
          prisma.$transaction(
            (tx) => stageDeliveryIn(tx, { goalId, artifactRef: "f1", version: "3" }, audience),
            TX,
          ),
        );
        const blocked = await waitForBlockedOn(pid, "the second result staging");
        // Another result shares no outbox row: the waiter parked on the goal row's lock.
        const relations = await grantedRelations(blocked);
        expect(relations).toContainEqual({ relation: "goals", mode: "RowShareLock" });
        expect(relations.filter((lock) => lock.relation === "goal_outbox")).toEqual([]);
        release.resolve();
        const [firstRows, secondRows] = await Promise.all([first, second]);
        expect(firstRows.map((row) => [row.channel, row.code])).toEqual([["inbox", "staged"]]);
        expect(secondRows.map((row) => [row.channel, row.code])).toEqual([["inbox", "staged"]]);
      } finally {
        release.resolve();
      }
      expect((await stored(goalId)).map((row) => row.deliveryKey).sort()).toEqual(
        [
          deliveryKey(goalId, "2", u1.userId, "inbox"),
          deliveryKey(goalId, "3", u1.userId, "inbox"),
        ].sort(),
      );
    });

    it.each(["withdrawn", "expired"])(
      "refuses an approval that was %s while waiting for the action lock",
      async (change) => {
        const goalId = await addGoal(`race-action-${change}`, { resultVersion: 2n });
        const expiring = change === "expired";
        if (expiring) {
          const [deadline] = await system.$queryRaw<[{ expiresAt: Date }]>`
            SELECT clock_timestamp() + interval '2 seconds' AS "expiresAt"
          `;
          await addAction(goalId, "a1", { ...deadline, recipientKey: "c1" });
        } else {
          await addAction(goalId, "a1", { recipientKey: "c1" });
        }
        const result = { goalId, artifactRef: "f1", version: "2" };
        const holder = await barrierClient("the action row");
        let open = false;
        try {
          await holder.query("BEGIN");
          open = true;
          const { rows } = await holder.query<{ pid: number }>(
            expiring
              ? `SELECT pg_backend_pid() AS pid FROM "goal_actions"
                 WHERE "goalId" = $1 AND "actionId" = 'a1' FOR UPDATE`
              : `UPDATE "goal_actions" SET "state" = 'invalidated'
                 WHERE "goalId" = $1 AND "actionId" = 'a1' RETURNING pg_backend_pid() AS pid`,
            [goalId],
          );
          const holderPid = rows[0]!.pid;
          const staging = track(
            prisma.$transaction(
              (tx) =>
                stageDeliveryIn(
                  tx,
                  result,
                  { recipientKey: "c1", channels: ["external"] },
                  { actionId: "a1" },
                ),
              TX,
            ),
          );
          await waitForBlockedOn(holderPid, "the external delivery to read the action");
          if (expiring) {
            // Hold the lock through expiry without an update that would force a fresh read.
            await holder.query(
              `SELECT pg_sleep_until("expiresAt") FROM "goal_actions"
               WHERE "goalId" = $1 AND "actionId" = 'a1'`,
              [goalId],
            );
          }
          await holder.query("COMMIT");
          open = false;
          const error = await staging.then(
            () => undefined,
            (thrown: unknown) => thrown,
          );
          expect(error).toBeInstanceOf(DeliveryNotApprovedError);
          expect((error as DeliveryNotApprovedError).kind).toBe("CONFLICT");
          expect((error as DeliveryNotApprovedError).code).toBe("not_approved");
        } finally {
          if (open) await holder.query("ROLLBACK").catch(() => undefined);
          holder.release();
        }
        expect(await stored(goalId)).toEqual([]);
      },
    );

    it("re-reads the goal under its row lock and refuses when the publication rolls back while waiting", async () => {
      const goalId = await addGoal("race-resultVersion", { resultVersion: 1n });
      const result = { goalId, artifactRef: "f1", version: "2" };
      const audience = { recipientKey: u1.userId, channels: ["inbox"] };
      const holder = await barrierClient("the goal row");
      let open = false;
      try {
        await holder.query("BEGIN");
        open = true;
        const { rows } = await holder.query<{ pid: number }>(
          `UPDATE "goals" SET "resultVersion" = 2 WHERE "id" = $1 RETURNING pg_backend_pid() AS pid`,
          [goalId],
        );
        const holderPid = rows[0]!.pid;
        const staging = track(
          prisma.$transaction((tx) => stageDeliveryIn(tx, result, audience), TX),
        );
        await waitForBlockedOn(holderPid, "the delivery to read the goal");
        await holder.query("ROLLBACK");
        open = false;
        const error = await staging.then(
          () => undefined,
          (thrown: unknown) => thrown,
        );
        expect(error).toBeInstanceOf(ResultNotReadyError);
        expect((error as ResultNotReadyError).kind).toBe("CONFLICT");
        expect((error as ResultNotReadyError).code).toBe("result_not_ready");
      } finally {
        if (open) await holder.query("ROLLBACK").catch(() => undefined);
        holder.release();
      }
      expect(await stored(goalId)).toEqual([]);

      await seal(goalId, [2n]);
      await system.goal.update({ where: { id: goalId }, data: { resultVersion: 2n } });
      const rows = await stage(result, audience);
      expect(rows.map((row) => [row.channel, row.code])).toEqual([["inbox", "staged"]]);
    });
  });

  it("exports delivery registration, the delivery id and the goal change signal from the package root", async () => {
    expect(root.stageDeliveryIn).toBe(stageDeliveryIn);
    expect(root.deliveryWorkId).toBe(deliveryWorkId);
    expect(root.publishGoalChangeIn).toBe(publishGoalChangeIn);
    const membership = { spaceId: space, memberId: founder.membershipId };
    await runAsSystem(reason, () =>
      prisma.$transaction((tx) => publishGoalChangeIn(tx, membership), TX),
    );
  });
});
