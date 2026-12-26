import { randomUUID } from "node:crypto";
import type { CreateGoalInput, CreateGoalIntent } from "@rakazo/contracts";
import { normalizeCreateGoal, toGoalCommand } from "@rakazo/contracts";
import type { Deferred } from "@rakazo/core/test-async";
import { deferred } from "@rakazo/core/test-async";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as z from "zod";
import type { Prisma, PrismaClient } from "../database/client.js";
import { createDb } from "../database/client.js";
import { createRowId } from "../database/row-id.js";
import { asSystem, runAsSystem, runAsTenant } from "../database/row-security.js";
import { IsolationError } from "../database/scope.js";
import type { ContentEncryption } from "../encryption/content-encryption.js";
import { contentEncryptionOf, openGoalContent } from "../encryption/content-encryption.js";
import { SpaceDeletionInProgressError, SpacePausedError } from "../spaces/spaces.js";
import type { CreateGoalScope, GoalView } from "./create.js";
import { createGoalIn } from "./create.js";
import { IdempotencyConflictError, recordDecisionIn } from "./journal.js";
import type { GoalSession } from "./scope.js";

const databaseUrl = process.env.DATABASE_URL;
const describePostgres = process.env.VERIFY_DATABASE && databaseUrl ? describe : describe.skip;

/** One deadline for every poll of a barrier, inside the transactions' 20s budget. */
const BARRIER_POLL_BUDGET_MS = 4_000;

const INSTRUCTION = "Track the three supplier quotes for the studio refit";

type Member = { userId: string; membershipId: string; threadId: string };

type StoredGoal = {
  id: string;
  spaceId: string;
  ownerId: string;
  membershipId: string;
  botId: string | null;
  threadId: string | null;
  creationKey: string;
  creationHash: string;
  instructionRef: string;
  policyRef: string;
  phase: string;
  revision: bigint;
};

type StoredBinding = {
  goalId: string;
  sourceId: string;
  bindingRef: string;
  routineId: string | null;
  epoch: bigint;
  mode: string;
  cursorVersion: bigint;
  cursorRef: string | null;
  enabled: boolean;
};

type StoredReceipt = {
  goalId: string;
  commandKey: string;
  revision: bigint;
  inputHash: string;
  actorKind: string;
  disposition: string;
};

/** What a command left in the three tables a creation writes. */
type Stored = { goals: StoredGoal[]; sources: StoredBinding[]; journal: StoredReceipt[] };

describePostgres("createGoalIn (PostgreSQL)", () => {
  const suffix = randomUUID();
  const organization = `goal-create-org-${suffix}`;
  const space = `goal-create-space-${suffix}`;
  const otherSpace = `goal-create-other-${suffix}`;
  const reason = "goal create test";
  let runtime: ReturnType<typeof createDb>;
  let prisma: PrismaClient;
  let system: PrismaClient;
  let encryption: ContentEncryption;
  let botId = "";
  let siblingBotId = "";
  let ada: Member;
  let bea: Member;
  let cal: Member;
  let inbox = "";
  let archive = "";
  let quotes = "";
  let faraway = "";
  const userIds: string[] = [];

  const addUser = async (name: string): Promise<{ userId: string }> => {
    const userId = `goal-create-${name}-${suffix}`;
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

  // A member instance in the Space, with its private chat with the Space's planner.
  const join = async (user: { userId: string }, chatBotId = botId): Promise<Member> => {
    const membership = await system.spaceMember.create({
      data: {
        id: randomUUID(),
        organizationId: organization,
        spaceId: space,
        userId: user.userId,
        role: "owner",
        createdAt: new Date(),
      },
    });
    const thread = await system.thread.create({
      data: {
        spaceId: space,
        userId: user.userId,
        memberBotId: chatBotId,
        memberUserId: user.userId,
      },
    });
    return { userId: user.userId, membershipId: membership.id, threadId: thread.id };
  };

  const addConnection = (spaceId: string, userId: string, displayName: string): Promise<string> =>
    system.connection
      .create({
        data: {
          spaceId,
          userId,
          connectorId: "mail",
          provider: "imap",
          displayName,
          status: "connected",
        },
        select: { id: true },
      })
      .then((row) => row.id);

  const scopeOf = (member: { userId: string }): CreateGoalScope => ({
    spaceId: space,
    userId: member.userId,
    encryption,
  });
  const sessionOf = (member: { userId: string }): GoalSession => ({
    userId: member.userId,
    spaceId: space,
  });

  // A create request as the contracts validate it: the caller's three sources, read-only, with a
  // budget and a schedule, for the member's own chat with the planner.
  const intentOf = (input: Partial<CreateGoalInput> = {}): CreateGoalIntent =>
    normalizeCreateGoal(
      {
        commandId: randomUUID(),
        botId,
        threadId: ada.threadId,
        instruction: INSTRUCTION,
        sourceSelections: [inbox, archive, quotes],
        policySelection: { mode: "read" },
        budgetSelection: { capMicros: "10", currency: "USD" },
        schedule: { zone: "UTC", at: "09:00" },
        ...input,
      },
      [],
    );

  // The creation as a request runs it: inside the signed-in member's context and transaction.
  const send = (member: { userId: string }, intent: CreateGoalIntent): Promise<GoalView> =>
    runAsTenant(sessionOf(member), () =>
      prisma.$transaction((tx) => createGoalIn(tx, scopeOf(member), intent), { timeout: 20_000 }),
    );

  // The same creation as a system writer runs it, where no tenant's row-level security applies.
  const sendAsSystem = (member: { userId: string }, intent: CreateGoalIntent): Promise<GoalView> =>
    runAsSystem(reason, () =>
      prisma.$transaction((tx) => createGoalIn(tx, scopeOf(member), intent), { timeout: 20_000 }),
    );

  // What a call refused with. A call that does not refuse hands back its result, which is none of these.
  const refusalOf = (work: Promise<unknown>): Promise<unknown> =>
    work.catch((error: unknown) => error);

  // Reads on a second pool, through a client that ran no part of the creation.
  const readElsewhere = <T>(
    read: (client: PrismaClient, opener: ContentEncryption) => Promise<T>,
  ): Promise<T> => {
    const other = createDb(databaseUrl!, { encryptContent: true });
    return runAsSystem(reason, () =>
      read(other.prisma, contentEncryptionOf(other.prisma)!),
    ).finally(() => Promise.all([other.prisma.$disconnect(), other.pool.end()]));
  };

  // What a command left in the three tables a creation writes, as a given client reads them.
  const readStored = async (client: PrismaClient, commandId: string): Promise<Stored> => {
    const goals = await client.goal.findMany({
      where: { spaceId: space, creationKey: commandId },
      select: {
        id: true,
        spaceId: true,
        ownerId: true,
        membershipId: true,
        botId: true,
        threadId: true,
        creationKey: true,
        creationHash: true,
        instructionRef: true,
        policyRef: true,
        phase: true,
        revision: true,
      },
      orderBy: { id: "asc" },
    });
    const goalIds = goals.map((goal) => goal.id);
    const [sources, journal] = await Promise.all([
      client.goalSource.findMany({
        where: { goalId: { in: goalIds } },
        select: {
          goalId: true,
          sourceId: true,
          bindingRef: true,
          routineId: true,
          epoch: true,
          mode: true,
          cursorVersion: true,
          cursorRef: true,
          enabled: true,
        },
        orderBy: [{ goalId: "asc" }, { sourceId: "asc" }],
      }),
      client.goalJournal.findMany({
        where: { goalId: { in: goalIds } },
        select: {
          goalId: true,
          commandKey: true,
          revision: true,
          inputHash: true,
          actorKind: true,
          disposition: true,
        },
        orderBy: { commandKey: "asc" },
      }),
    ]);
    return { goals, sources, journal };
  };
  const storedFor = (commandId: string): Promise<Stored> =>
    readElsewhere((client) => readStored(client, commandId));

  // Rows of the Space in the three tables a creation writes, and in the tables it must leave alone.
  const tableCounts = () =>
    readElsewhere(async (client) => {
      const own = { goal: { spaceId: space } };
      const [goals, sources, receipts, runs, routines] = await Promise.all([
        client.goal.count({ where: { spaceId: space } }),
        client.goalSource.count({ where: own }),
        client.goalJournal.count({ where: own }),
        client.run.count({ where: { spaceId: space } }),
        client.routine.count({ where: { spaceId: space } }),
      ]);
      return { goals, sources, receipts, runs, routines };
    });

  // Keeps a rejection from going unhandled while the test waits on a barrier.
  const track = <T>(work: Promise<T>): Promise<T> => {
    work.catch(() => undefined);
    return work;
  };

  // A raw client whose session keeps the system settings, so it can lock protected rows.
  const barrierClient = (what: string) =>
    runAsSystem(`test barrier: ${what}`, () => runtime.pool.connect());

  // Waits until PostgreSQL itself shows the session `waiting` blocked by the session `holder`, and
  // tells whether it waits there for the Space's advisory lock or for a lock the creation takes later.
  const waitForBlockedOn = async (holder: number, waiting: number): Promise<boolean> => {
    const monitor = await runtime.pool.connect();
    try {
      return await vi.waitFor(
        async () => {
          const { rows } = await monitor.query(
            `SELECT pg_blocking_pids($2::int) @> ARRAY[$1::int] AS blocked,
                      EXISTS (
                        SELECT 1 FROM pg_locks
                        WHERE pid = $2::int AND locktype = 'advisory' AND NOT granted
                      ) AS "advisory"
               FROM pg_stat_activity WHERE pid = $2::int`,
            [holder, waiting],
          );
          if (!rows[0]?.blocked) {
            throw new Error(
              `timed out waiting for backend ${waiting} to wait on backend ${holder}`,
            );
          }
          return rows[0].advisory as boolean;
        },
        { interval: 100, timeout: BARRIER_POLL_BUDGET_MS },
      );
    } finally {
      monitor.release();
    }
  };

  // Lets both transactions finish, even when the wait failed, so a failed wait leaves nothing
  // running into the next test; the wait's own failure is the one reported.
  const settleContention = async (
    release: Deferred,
    work: ReadonlyArray<Promise<unknown>>,
    wait: () => Promise<void>,
  ): Promise<void> => {
    let waitError: unknown;
    try {
      await wait();
    } catch (error) {
      waitError = error;
    }
    release.resolve();
    await Promise.allSettled(work);
    if (waitError !== undefined) throw waitError;
  };

  // The first of two transactions with one creation key: it creates the goal, reports its backend,
  // and holds every lock it took until `release` resolves. `end` is how the transaction finishes.
  const createAndHold = (
    intent: CreateGoalIntent,
    release: Promise<void>,
    end: () => void | Promise<void>,
  ) => {
    const entered = deferred<{ view: GoalView; pid: number }>();
    const work = track(
      runAsTenant(sessionOf(ada), () =>
        prisma.$transaction(
          async (tx) => {
            const view = await createGoalIn(tx, scopeOf(ada), intent);
            const [own] = await tx.$queryRaw<Array<{ pid: number }>>`
              SELECT pg_backend_pid() AS pid
            `;
            entered.resolve({ view, pid: own!.pid });
            await release;
            await end();
            return view;
          },
          { timeout: 20_000 },
        ),
      ),
    );
    // A creation that fails never reaches the barrier: its failure is what the test then sees.
    work.catch((error: unknown) => entered.reject(error));
    return { entered: entered.promise, work };
  };

  // The second transaction: it starts while the first holds the key, and reports its backend first.
  const createAfter = (intent: CreateGoalIntent) => {
    const started = deferred<number>();
    const work = track(
      runAsTenant(sessionOf(ada), () =>
        prisma.$transaction(
          async (tx) => {
            const [own] = await tx.$queryRaw<Array<{ pid: number }>>`
              SELECT pg_backend_pid() AS pid
            `;
            started.resolve(own!.pid);
            return createGoalIn(tx, scopeOf(ada), intent);
          },
          { timeout: 20_000 },
        ),
      ),
    );
    work.catch((error: unknown) => started.reject(error));
    return { started: started.promise, work };
  };

  beforeAll(async () => {
    runtime = createDb(databaseUrl!, { encryptContent: true });
    prisma = runtime.prisma;
    system = asSystem(prisma);
    encryption = contentEncryptionOf(prisma)!;
    const now = new Date();
    await system.organization.create({
      data: { id: organization, name: "Goal create", slug: organization, createdAt: now },
    });
    await system.space.create({ data: { id: space, organizationId: organization, name: "Goals" } });
    await system.space.create({
      data: { id: otherSpace, organizationId: organization, name: "Other" },
    });
    const adaUser = await addUser("ada");
    const beaUser = await addUser("bea");
    const calUser = await addUser("cal");
    botId = (
      await system.bot.create({
        data: { spaceId: space, userId: adaUser.userId, name: "Planner", color: "blue" },
      })
    ).id;
    // A second bot of the same Space, which none of the members' chats is with.
    siblingBotId = (
      await system.bot.create({
        data: { spaceId: space, userId: adaUser.userId, name: "Another planner", color: "blue" },
      })
    ).id;
    ada = await join(adaUser);
    bea = await join(beaUser);
    cal = await join(calUser);
    inbox = await addConnection(space, adaUser.userId, "Inbox");
    archive = await addConnection(space, adaUser.userId, "Archive");
    quotes = await addConnection(space, adaUser.userId, "Quotes");
    faraway = await addConnection(otherSpace, adaUser.userId, "Elsewhere");
  });

  afterAll(async () => {
    if (!prisma) return;
    try {
      await system.goal.deleteMany({ where: { spaceId: { in: [space, otherSpace] } } });
      await system.organization.deleteMany({ where: { id: organization } });
      await system.user.deleteMany({ where: { id: { in: userIds } } });
    } finally {
      await prisma.$disconnect();
      await runtime.pool.end();
    }
  });

  it("creates a goal at revision 1 with three read sources and one receipt, and no run or routine", async () => {
    const before = await tableCounts();
    const intent = intentOf();

    const view = await send(ada, intent);

    const sorted = [inbox, archive, quotes].sort();
    expect(view).toEqual({
      id: expect.any(String),
      revision: 1n,
      phase: "idle",
      sources: sorted.map((sourceId) => ({
        goalId: view.id,
        sourceId,
        bindingRef: sourceId,
        routineId: null,
        epoch: 1n,
        mode: "append",
        cursorVersion: 0n,
        cursorRef: null,
        enabled: true,
      })),
    });

    // A second connection, on a client that ran no part of the creation, reads it all back.
    const { goals, sources, journal, opened } = await readElsewhere(async (client, opener) => {
      const stored = await readStored(client, intent.commandId);
      const [goal] = stored.goals;
      if (!goal) throw new Error("the creation wrote no goal");
      return {
        ...stored,
        opened: await openGoalContent(
          { spaceId: space, ownerId: ada.userId, encryption: opener },
          goal.instructionRef,
        ),
      };
    });
    expect(goals).toHaveLength(1);
    const goal = goals[0]!;
    expect(goal).toMatchObject({
      id: view.id,
      spaceId: space,
      ownerId: ada.userId,
      membershipId: ada.membershipId,
      botId,
      threadId: ada.threadId,
      creationKey: intent.commandId,
      policyRef: "read",
      phase: "idle",
      revision: 1n,
    });
    // The digest is one hash, stored on the goal and on its receipt, and holds no plaintext.
    expect(goal.creationHash).toMatch(/^[0-9a-f]{64}$/);
    expect(goal.creationHash).not.toContain(INSTRUCTION);
    expect(journal).toEqual([
      {
        goalId: view.id,
        commandKey: intent.commandId,
        revision: 1n,
        inputHash: goal.creationHash,
        actorKind: "member",
        disposition: "idle",
      },
    ]);
    // The instruction is stored sealed, and opens for its owner on the connection that read it.
    expect(goal.instructionRef).not.toContain(INSTRUCTION);
    expect(opened).toBe(INSTRUCTION);
    expect(sources).toEqual(view.sources);

    // One goal, three bindings and one receipt more: no run and no routine was written.
    expect(await tableCounts()).toEqual({
      ...before,
      goals: before.goals + 1,
      sources: before.sources + 3,
      receipts: before.receipts + 1,
    });
  });

  it("hands back the same goal when the same creation key is sent again, and writes nothing more", async () => {
    const intent = intentOf();
    const first = await send(ada, intent);
    const written = await storedFor(intent.commandId);
    expect(written.goals).toHaveLength(1);
    expect(written.sources).toHaveLength(3);
    expect(written.journal).toHaveLength(1);

    expect(await send(ada, intent)).toEqual(first);

    expect(await storedFor(intent.commandId)).toEqual(written);
  });

  it("returns a UUID accepted by pause commands and reads, with the same ID on disk and on replay", async () => {
    const intent = intentOf();
    const view = await send(ada, intent);

    const command = toGoalCommand({
      goalId: view.id,
      commandId: randomUUID(),
      op: "pause",
      expectedRevision: "1",
    });

    expect(command.goalId).toBe(view.id);
    expect(z.uuid().safeParse(view.id).success).toBe(true);
    expect((await storedFor(intent.commandId)).goals.map((goal) => goal.id)).toEqual([view.id]);
    expect((await send(ada, intent)).id).toBe(view.id);
  });

  it("replays the same creation key on a separate connection and keeps one goal", async () => {
    const intent = intentOf();
    const view = await send(ada, intent);

    const replay = await readElsewhere((client, opener) =>
      runAsTenant(sessionOf(ada), () =>
        client.$transaction(
          (tx) => createGoalIn(tx, { ...scopeOf(ada), encryption: opener }, intent),
          { timeout: 20_000 },
        ),
      ),
    );

    expect(replay.id).toBe(view.id);
    expect((await storedFor(intent.commandId)).goals.map((goal) => goal.id)).toEqual([view.id]);
  });

  it("preserves a stored legacy ID on replay without accepting it in pause commands", async () => {
    const intent = intentOf();
    const view = await send(ada, intent);
    const [goal] = (await storedFor(intent.commandId)).goals;
    if (!goal) throw new Error("the creation wrote no goal");

    const legacyId = createRowId();
    await system.goal.delete({ where: { id: view.id } });
    await system.goal.create({ data: { ...goal, id: legacyId } });
    const before = await storedFor(intent.commandId);
    const countsBefore = await tableCounts();

    expect((await send(ada, intent)).id).toBe(legacyId);
    expect(await storedFor(intent.commandId)).toEqual(before);
    expect(await tableCounts()).toEqual(countsBefore);
    expect(() =>
      toGoalCommand({
        goalId: legacyId,
        commandId: randomUUID(),
        op: "pause",
        expectedRevision: "1",
      }),
    ).toThrow(/Invalid UUID/);
  });

  it("refuses a creation key sent again with another budget or instruction, and replays the same sources in another order", async () => {
    const intent = intentOf();
    const first = await send(ada, intent);
    const written = await storedFor(intent.commandId);
    expect(written.goals).toHaveLength(1);

    const { commandId } = intent;
    const refused: Array<[string, CreateGoalIntent]> = [
      [
        "another budget",
        intentOf({ commandId, budgetSelection: { capMicros: "2500000", currency: "USD" } }),
      ],
      [
        "another instruction",
        intentOf({ commandId, instruction: `${INSTRUCTION} and draft a summary` }),
      ],
    ];
    for (const [label, attempt] of refused) {
      const refusal = await refusalOf(send(ada, attempt));
      expect(refusal, label).toBeInstanceOf(IdempotencyConflictError);
      expect(refusal, label).toHaveProperty("kind", "CONFLICT");
      expect(refusal, label).toHaveProperty("code", "idempotency_conflict");
    }
    // The first goal, its digest and its receipt are as they were written.
    expect(await storedFor(commandId)).toEqual(written);

    // The same three sources named in another order are the same command.
    expect(
      await send(ada, intentOf({ commandId, sourceSelections: [quotes, inbox, archive] })),
    ).toEqual(first);
    expect(await storedFor(commandId)).toEqual(written);
  });

  it("orders replay sources by source id code unit, not by the database collation", async () => {
    // The Space's collation sorts "a..." before "B..."; code units put "B" first.
    const connection = (id: string, displayName: string) =>
      system.connection
        .create({
          data: {
            id,
            spaceId: space,
            userId: ada.userId,
            connectorId: "mail",
            provider: "imap",
            displayName,
            status: "connected",
          },
          select: { id: true },
        })
        .then((row) => row.id);
    const upper = await connection(`B-source-${suffix}`, "Upper source");
    const lower = await connection(`a-source-${suffix}`, "Lower source");
    const intent = intentOf({ sourceSelections: [lower, upper, inbox] });
    const expected = [lower, upper, inbox].sort();
    expect(expected[0]).toBe(upper);
    expect((await send(ada, intent)).sources.map((source) => source.sourceId)).toEqual(expected);
    // The replay reads the goal's stored sources back in the same order.
    const replayed = await send(ada, intent);
    expect(replayed.sources.map((source) => source.sourceId)).toEqual(expected);
  });

  it("hands back the goal as a writer left it, once the replay has waited for the goal's row", async () => {
    const intent = intentOf();
    const created = await send(ada, intent);
    // A system writer holds the goal's row until it ends. It holds no Space lock.
    const held = deferred<number>();
    const release = deferred();
    const writer = track(
      runAsSystem(reason, () =>
        prisma.$transaction(
          async (tx) => {
            await recordDecisionIn(tx, created.id, "pause", "pause-hash", {
              phase: "paused",
              revision: 2n,
            });
            const [own] = await tx.$queryRaw<Array<{ pid: number }>>`
              SELECT pg_backend_pid() AS pid
            `;
            held.resolve(own!.pid);
            await release.promise;
          },
          { timeout: 20_000 },
        ),
      ),
    );
    const writerPid = await held.promise;

    const replay = createAfter(intent);
    const replayPid = await replay.started;
    await settleContention(release, [writer, replay.work], async () => {
      // Past the Space's lock, the replay waits for the goal's row the writer holds.
      expect(await waitForBlockedOn(writerPid, replayPid)).toBe(false);
    });

    // It answers with the goal as the writer left it, not as it was when the command first arrived.
    expect(await replay.work).toEqual({ ...created, revision: 2n, phase: "paused" });
    const stored = await storedFor(intent.commandId);
    expect(stored.goals.map((goal) => [goal.revision, goal.phase])).toEqual([[2n, "paused"]]);
    expect(stored.sources).toHaveLength(3);
    // Two receipts, the creation and the writer's: the replay added none.
    expect(
      stored.journal
        .map((receipt) => `${receipt.commandKey} ${receipt.revision} ${receipt.disposition}`)
        .sort(),
    ).toEqual([`${intent.commandId} 1 idle`, "pause 2 paused"]);
  });

  it("makes a second transaction with the same key wait for the first, then take the goal it committed", async () => {
    const intent = intentOf();
    const release = deferred();
    const first = createAndHold(intent, release.promise, () => undefined);
    const { view, pid } = await first.entered;

    const second = createAfter(intent);
    const secondPid = await second.started;
    await settleContention(release, [first.work, second.work], async () => {
      // Nothing of the first transaction is visible while it is open.
      expect((await storedFor(intent.commandId)).goals).toEqual([]);
      // The second waits on the first at the Space's lock, the first statement of the creation.
      expect(await waitForBlockedOn(pid, secondPid)).toBe(true);
    });

    expect(await first.work).toEqual(view);
    expect(await second.work).toEqual(view);
    const stored = await storedFor(intent.commandId);
    expect(stored.goals).toHaveLength(1);
    expect(stored.sources).toHaveLength(3);
    expect(stored.journal).toHaveLength(1);
  });

  it("lets the transaction that waited create the goal once the first transaction rolls back", async () => {
    const intent = intentOf();
    const release = deferred();
    const first = createAndHold(intent, release.promise, () => {
      throw new Error("the caller gave up");
    });
    const { pid } = await first.entered;

    const second = createAfter(intent);
    const secondPid = await second.started;
    await settleContention(release, [first.work, second.work], async () => {
      expect(await waitForBlockedOn(pid, secondPid)).toBe(true);
    });

    await expect(first.work).rejects.toThrow("the caller gave up");
    const view = await second.work;
    expect(view).toMatchObject({ revision: 1n, phase: "idle" });
    const stored = await storedFor(intent.commandId);
    expect(stored.goals.map((goal) => goal.id)).toEqual([view.id]);
    expect(stored.sources).toHaveLength(3);
    expect(stored.journal).toHaveLength(1);
  });

  it("leaves nothing in any table when a write fails before the second binding, and the same command then creates the goal", async () => {
    const intent = intentOf();
    const before = await tableCounts();
    const fault = new Error("injected failure before the second binding write");
    let bindingWrites = 0;
    // The caller's transaction with one fault: the second binding write throws before it runs.
    const failingSecondBinding = (tx: Prisma.TransactionClient): Prisma.TransactionClient =>
      new Proxy(tx, {
        get(target, property) {
          if (property !== "goalSource") return Reflect.get(target, property);
          return new Proxy(target.goalSource, {
            get(source, name) {
              const member = Reflect.get(source, name);
              if (name !== "create") return member;
              return (...args: unknown[]) => {
                bindingWrites += 1;
                if (bindingWrites === 2) throw fault;
                return Reflect.apply(member, source, args);
              };
            },
          });
        },
      });

    const refusal = await refusalOf(
      runAsTenant(sessionOf(ada), () =>
        prisma.$transaction((tx) => createGoalIn(failingSecondBinding(tx), scopeOf(ada), intent), {
          timeout: 20_000,
        }),
      ),
    );

    expect(refusal).toBe(fault);
    expect(bindingWrites).toBe(2);
    expect(await storedFor(intent.commandId)).toEqual({ goals: [], sources: [], journal: [] });
    expect(await tableCounts()).toEqual(before);

    const view = await send(ada, intent);
    const stored = await storedFor(intent.commandId);
    expect(stored.goals.map((goal) => goal.id)).toEqual([view.id]);
    expect(stored.sources).toHaveLength(3);
    expect(stored.journal).toHaveLength(1);
  });

  it("refuses another member's chat, a bot that is not the chat's, a chat in another Space, a source outside the Space and a member outside the Space, writing nothing", async () => {
    const outsider = await addUser("outsider");
    const otherBot = await system.bot.create({
      data: { spaceId: otherSpace, userId: ada.userId, name: "Elsewhere planner", color: "blue" },
    });
    const otherChat = await system.thread.create({
      data: {
        spaceId: otherSpace,
        userId: ada.userId,
        memberBotId: otherBot.id,
        memberUserId: ada.userId,
      },
    });
    const before = await tableCounts();
    const refused: Array<[string, { userId: string }, CreateGoalIntent]> = [
      ["another member's private chat", ada, intentOf({ threadId: bea.threadId })],
      ["a bot that is not the chat's", ada, intentOf({ botId: siblingBotId })],
      [
        "a private chat in another Space",
        ada,
        intentOf({ threadId: otherChat.id, botId: otherBot.id }),
      ],
      [
        "a source that is not a connection of this Space",
        ada,
        intentOf({ sourceSelections: [inbox, faraway, quotes] }),
      ],
      ["a member who is not in the Space", outsider, intentOf()],
    ];
    const failures: unknown[] = [];
    for (const [label, member, intent] of refused) {
      // The checks are the code's own: they refuse under a tenant and under a system context alike.
      for (const run of [send, sendAsSystem]) {
        const failure = await refusalOf(run(member, intent));
        expect(failure, label).toBeInstanceOf(IsolationError);
        failures.push(failure);
      }
    }
    // Every refusal reads as the same not-found, so none tells which part did not match.
    expect(new Set(failures.map((failure) => (failure as Error).message))).toEqual(
      new Set(["Resource not found"]),
    );
    for (const [, , intent] of refused) {
      expect(await storedFor(intent.commandId)).toEqual({ goals: [], sources: [], journal: [] });
    }
    expect(await tableCounts()).toEqual(before);
  });

  it("lets the owner create the goal under row-level security and read it back, and shows another member none of it", async () => {
    const intent = intentOf();
    const view = await send(ada, intent);
    // What a member of the Space reads through the request role, on their own connection.
    const visibleTo = (member: Member) =>
      runAsTenant(sessionOf(member), () =>
        Promise.all([
          prisma.goal.findMany({ where: { creationKey: intent.commandId }, select: { id: true } }),
          prisma.goalSource.findMany({
            where: { goalId: view.id },
            select: { sourceId: true },
            orderBy: { sourceId: "asc" },
          }),
          prisma.goalJournal.findMany({ where: { goalId: view.id }, select: { commandKey: true } }),
        ]).then(([goals, sources, receipts]) => ({
          goals: goals.map((goal) => goal.id),
          sources: sources.map((source) => source.sourceId),
          receipts: receipts.map((receipt) => receipt.commandKey),
        })),
      );

    expect(await visibleTo(ada)).toEqual({
      goals: [view.id],
      sources: [inbox, archive, quotes].sort(),
      receipts: [intent.commandId],
    });
    expect(await visibleTo(bea)).toEqual({ goals: [], sources: [], receipts: [] });
  });

  it("refuses the old goal to a member who left the Space and came back as a new member instance", async () => {
    const sourceSelections = [await addConnection(space, cal.userId, "Cal's inbox")];
    const intent = intentOf({ threadId: cal.threadId, sourceSelections });
    await send(cal, intent);
    const written = await storedFor(intent.commandId);
    expect(written.goals).toHaveLength(1);

    // Cal leaves the Space and rejoins: a new member instance, with a new private chat.
    await system.spaceMember.delete({ where: { id: cal.membershipId } });
    const returnedBot = await system.bot.create({
      data: { spaceId: space, userId: cal.userId, name: "Planner again", color: "blue" },
    });
    const returned = await join({ userId: cal.userId }, returnedBot.id);
    expect(returned.membershipId).not.toBe(cal.membershipId);

    expect(await refusalOf(send(returned, intent))).toBeInstanceOf(IsolationError);
    // The check is the code's own, not only what row-level security hides from the member.
    expect(await refusalOf(sendAsSystem(returned, intent))).toBeInstanceOf(IsolationError);
    // The same key with another intent is not found either, not a conflict: the old goal is
    // checked before the intent it recorded.
    const changed = intentOf({
      threadId: cal.threadId,
      sourceSelections,
      commandId: intent.commandId,
      budgetSelection: { capMicros: "11", currency: "USD" },
    });
    expect(await refusalOf(send(returned, changed))).toBeInstanceOf(IsolationError);
    expect(await storedFor(intent.commandId)).toEqual(written);

    // The member who came back creates a goal of their own in their new chat.
    const fresh = await send(
      returned,
      intentOf({ threadId: returned.threadId, botId: returnedBot.id, sourceSelections }),
    );
    expect(fresh).toMatchObject({ revision: 1n, phase: "idle" });
    expect(await storedFor(intent.commandId)).toEqual(written);
  });

  it("waits for the member's row and refuses once that member has left and rejoined meanwhile", async () => {
    const dana = await join(await addUser("dana"));
    const intent = intentOf({
      threadId: dana.threadId,
      sourceSelections: [await addConnection(space, dana.userId, "Dana's inbox")],
    });
    const before = await tableCounts();
    const holder = await barrierClient("member lock");
    const started = deferred<number>();
    const creation = track(
      runAsTenant(sessionOf(dana), () =>
        prisma.$transaction(
          async (tx) => {
            const [own] = await tx.$queryRaw<Array<{ pid: number }>>`
              SELECT pg_backend_pid() AS pid
            `;
            started.resolve(own!.pid);
            return createGoalIn(tx, scopeOf(dana), intent);
          },
          { timeout: 20_000 },
        ),
      ),
    );
    let waitError: unknown;
    try {
      await holder.query("BEGIN");
      await holder.query(
        'SELECT "id" FROM "space_members" WHERE "spaceId" = $1 AND "userId" = $2 FOR UPDATE',
        [space, dana.userId],
      );
      const { rows: own } = await holder.query<{ pid: number }>("SELECT pg_backend_pid() AS pid");
      try {
        // Past the Space's lock, the creation waits for the member's row.
        expect(await waitForBlockedOn(own[0]!.pid, await started.promise)).toBe(false);
      } catch (error) {
        waitError = error;
      }

      // Dana leaves and rejoins in the transaction that holds her member row.
      await holder.query('DELETE FROM "space_members" WHERE "spaceId" = $1 AND "userId" = $2', [
        space,
        dana.userId,
      ]);
      await holder.query(
        `INSERT INTO "space_members" ("id", "organizationId", "spaceId", "userId", "role", "createdAt")
         VALUES ($1, $2, $3, $4, 'owner', now())`,
        [randomUUID(), organization, space, dana.userId],
      );
      await holder.query("COMMIT");
    } finally {
      await holder.query("ROLLBACK").catch(() => undefined);
      holder.release();
    }
    await Promise.allSettled([creation]);
    if (waitError !== undefined) throw waitError;

    // The creation waited for a member instance that is gone: it refuses instead of writing for the
    // new one unasked.
    expect(await refusalOf(creation)).toBeInstanceOf(IsolationError);
    expect(await storedFor(intent.commandId)).toEqual({ goals: [], sources: [], journal: [] });
    expect(await tableCounts()).toEqual(before);

    // Sent again, the same command creates the goal under the member instance Dana is now.
    expect(await send({ userId: dana.userId }, intent)).toMatchObject({
      revision: 1n,
      phase: "idle",
    });
  });

  it("waits for the private chat's row and refuses once the chat is gone meanwhile", async () => {
    const erin = await join(await addUser("erin"));
    const intent = intentOf({
      threadId: erin.threadId,
      sourceSelections: [await addConnection(space, erin.userId, "Erin's inbox")],
    });
    const before = await tableCounts();
    const holder = await barrierClient("chat lock");
    const started = deferred<number>();
    const creation = track(
      runAsTenant(sessionOf(erin), () =>
        prisma.$transaction(
          async (tx) => {
            const [own] = await tx.$queryRaw<Array<{ pid: number }>>`
              SELECT pg_backend_pid() AS pid
            `;
            started.resolve(own!.pid);
            return createGoalIn(tx, scopeOf(erin), intent);
          },
          { timeout: 20_000 },
        ),
      ),
    );
    let waitError: unknown;
    try {
      await holder.query("BEGIN");
      await holder.query('SELECT "id" FROM "threads" WHERE "id" = $1 FOR UPDATE', [erin.threadId]);
      const { rows: own } = await holder.query<{ pid: number }>("SELECT pg_backend_pid() AS pid");
      try {
        // Past the Space's lock and the member's row, the creation waits for the chat's row.
        expect(await waitForBlockedOn(own[0]!.pid, await started.promise)).toBe(false);
      } catch (error) {
        waitError = error;
      }

      // The chat is deleted in the transaction that holds its row.
      await holder.query('DELETE FROM "threads" WHERE "id" = $1', [erin.threadId]);
      await holder.query("COMMIT");
    } finally {
      await holder.query("ROLLBACK").catch(() => undefined);
      holder.release();
    }
    await Promise.allSettled([creation]);
    if (waitError !== undefined) throw waitError;

    // The creation waited for a chat that is gone: it refuses instead of writing unasked.
    expect(await refusalOf(creation)).toBeInstanceOf(IsolationError);
    expect(await storedFor(intent.commandId)).toEqual({ goals: [], sources: [], journal: [] });
    expect(await tableCounts()).toEqual(before);
  });

  it("refuses a Space that takes no new work while it is paused or being deleted", async () => {
    const before = await tableCounts();
    await system.space.update({ where: { id: space }, data: { pausedAt: new Date() } });
    try {
      expect(await refusalOf(send(ada, intentOf()))).toBeInstanceOf(SpacePausedError);
    } finally {
      await system.space.update({ where: { id: space }, data: { pausedAt: null } });
    }
    await system.space.update({ where: { id: space }, data: { deletingAt: new Date() } });
    try {
      expect(await refusalOf(send(ada, intentOf()))).toBeInstanceOf(SpaceDeletionInProgressError);
    } finally {
      await system.space.update({ where: { id: space }, data: { deletingAt: null } });
    }
    expect(await tableCounts()).toEqual(before);

    // The Space takes the creation once it resumes.
    expect(await send(ada, intentOf())).toMatchObject({ revision: 1n, phase: "idle" });
  });

  it("records a creation that runs under a system context as the system's", async () => {
    const intent = intentOf();
    const view = await sendAsSystem(ada, intent);
    const stored = await storedFor(intent.commandId);
    expect(stored.goals.map((goal) => goal.id)).toEqual([view.id]);
    expect(stored.journal).toEqual([
      {
        goalId: view.id,
        commandKey: intent.commandId,
        revision: 1n,
        inputHash: stored.goals[0]?.creationHash,
        actorKind: "system",
        disposition: "idle",
      },
    ]);
  });
});
