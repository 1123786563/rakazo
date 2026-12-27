import { randomUUID } from "node:crypto";
import { deferred } from "@rakazo/core/test-async";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PrismaClient } from "../database/client.js";
import { createDb } from "../database/client.js";
import {
  asSystem,
  runAsSystem,
  runAsSystemInTransaction,
  runAsTenant,
} from "../database/row-security.js";
import { IsolationError } from "../database/scope.js";
import { withTransactionRetry } from "../database/transaction-retry.js";
import type { BindScope, GoalSourceBinding, SourceMode, SourceSelection } from "./bind.js";
import { bindSourceIn, GoalSourceConflictError } from "./bind.js";
import type { GoalScope, GoalSession } from "./scope.js";
import { requireGoalScope } from "./scope.js";

// Needs DATABASE_URL as the runtime login and DATABASE_MIGRATION_URL as the table owner,
// as `pnpm test:integration` provides after `pnpm db:migrate`.
const runtimeUrl = process.env.DATABASE_URL;
const migrationUrl = process.env.DATABASE_MIGRATION_URL;
const describePostgres =
  process.env.VERIFY_DATABASE && runtimeUrl && migrationUrl && runtimeUrl !== migrationUrl
    ? describe
    : describe.skip;

type Member = { userId: string; membershipId: string; threadId: string };
type Chat = { spaceId: string; botId: string; threadId: string };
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

const bySourceId = (a: { sourceId: string }, b: { sourceId: string }) =>
  a.sourceId < b.sourceId ? -1 : a.sourceId > b.sourceId ? 1 : 0;

describePostgres("bindSourceIn (PostgreSQL)", () => {
  const suffix = randomUUID();
  const organization = `goal-bind-org-${suffix}`;
  const space = `goal-bind-space-${suffix}`;
  const otherSpace = `goal-bind-other-${suffix}`;
  const reason = "goal bind test";
  let runtime: ReturnType<typeof createDb>;
  let owner: ReturnType<typeof createDb>;
  let prisma: PrismaClient;
  let system: PrismaClient;
  let inbox = "";
  let archive = "";
  let faraway = "";
  let companyWide = "";
  let home: Chat;
  let away: Chat;
  let ada: Member;
  let bea: Member;
  const userIds: string[] = [];

  const addUser = async (name: string): Promise<{ userId: string }> => {
    const userId = `goal-bind-${name}-${suffix}`;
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
  // A member instance in a Space, with its private chat with that Space's planner.
  const join = async (user: { userId: string }, chat: Chat): Promise<Member> => {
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
  const addGoal = async (member: Member = ada, chat: Chat = home): Promise<string> => {
    const id = `goal-bind-${randomUUID()}`;
    await system.goal.create({
      data: {
        id,
        spaceId: chat.spaceId,
        ownerId: member.userId,
        membershipId: member.membershipId,
        botId: chat.botId,
        threadId: member.threadId,
        creationKey: `k-${id}`,
        creationHash: `hash-${id}`,
        instructionRef: `instruction-${id}`,
        policyRef: `policy-${id}`,
      },
    });
    return id;
  };
  const addRoutine = (
    name: string,
    chat: Chat = home,
    options: { member?: Member; memberUserId?: string } = {},
  ): Promise<string> =>
    system.routine
      .create({
        data: {
          spaceId: chat.spaceId,
          botId: chat.botId,
          userId: (options.member ?? ada).userId,
          name,
          prompt: `Prompt of ${name}`,
          crons: [],
          ...(options.memberUserId ? { memberUserId: options.memberUserId } : {}),
        },
        select: { id: true },
      })
      .then((row) => row.id);
  const scopeOf = (goalId: string, member: Member = ada, chat: Chat = home): BindScope => ({
    goalId,
    memberId: member.membershipId,
    threadId: member.threadId,
    botId: chat.botId,
  });
  const bind = (scope: BindScope, selections: readonly SourceSelection[]) =>
    runAsSystem(reason, () =>
      prisma.$transaction((tx) => bindSourceIn(tx, scope, selections), { timeout: 20_000 }),
    );
  // The stored rows, read from the table owner's pool on a second connection.
  const stored = (goalId: string): Promise<StoredBinding[]> =>
    runAsSystem(reason, () =>
      owner.prisma.goalSource.findMany({
        where: { goalId },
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
      }),
    ).then((rows) => rows.sort(bySourceId));

  beforeAll(async () => {
    runtime = createDb(runtimeUrl!);
    owner = createDb(migrationUrl!);
    prisma = runtime.prisma;
    system = asSystem(prisma);
    await system.organization.create({
      data: { id: organization, name: "Goal bind", slug: organization, createdAt: new Date() },
    });
    await system.space.create({ data: { id: space, organizationId: organization, name: "Goals" } });
    await system.space.create({
      data: { id: otherSpace, organizationId: organization, name: "Other" },
    });
    const adaUser = await addUser("ada");
    const beaUser = await addUser("bea");
    home = { spaceId: space, botId: "", threadId: "" };
    home.botId = (
      await system.bot.create({
        data: { spaceId: space, userId: adaUser.userId, name: "Planner", color: "blue" },
      })
    ).id;
    away = { spaceId: otherSpace, botId: "", threadId: "" };
    away.botId = (
      await system.bot.create({
        data: { spaceId: otherSpace, userId: adaUser.userId, name: "Planner away", color: "blue" },
      })
    ).id;
    ada = await join(adaUser, home);
    bea = await join(beaUser, home);
    await join(adaUser, away);
    inbox = (
      await system.connection.create({
        data: {
          spaceId: space,
          userId: adaUser.userId,
          connectorId: "mail",
          provider: "imap",
          displayName: "Inbox",
          status: "connected",
        },
        select: { id: true },
      })
    ).id;
    archive = (
      await system.connection.create({
        data: {
          spaceId: space,
          userId: adaUser.userId,
          connectorId: "mail",
          provider: "imap",
          displayName: "Archive",
          status: "connected",
        },
        select: { id: true },
      })
    ).id;
    faraway = (
      await system.connection.create({
        data: {
          spaceId: otherSpace,
          userId: adaUser.userId,
          connectorId: "mail",
          provider: "imap",
          displayName: "Elsewhere",
          status: "connected",
        },
        select: { id: true },
      })
    ).id;
    companyWide = (
      await system.connection.create({
        data: {
          spaceId: null,
          userId: null,
          organizationId: organization,
          connectorId: "mail",
          provider: "imap",
          displayName: "Company inbox",
          status: "connected",
        },
        select: { id: true },
      })
    ).id;
  });

  afterAll(async () => {
    if (!prisma) return;
    try {
      await system.goal.deleteMany({ where: { spaceId: { in: [space, otherSpace] } } });
      await system.routine.deleteMany({ where: { spaceId: { in: [space, otherSpace] } } });
      await system.organization.deleteMany({ where: { id: organization } });
      await system.user.deleteMany({ where: { id: { in: userIds } } });
    } finally {
      await runtime.prisma.$disconnect();
      await runtime.pool.end();
      await owner.prisma.$disconnect();
      await owner.pool.end();
    }
  });

  it("writes the three approved sources of a goal with the first binding number and an empty cursor", async () => {
    const goal = await addGoal();
    const watch = await addRoutine("Watch the inbox");
    const modes: SourceMode[] = ["append", "delta", "snapshot"];
    const selections: SourceSelection[] = [
      { ref: inbox, mode: "snapshot" },
      { ref: archive, mode: "delta" },
      { ref: watch, mode: "append", connection: inbox },
    ];

    expect(modes).toContain(selections[0]!.mode);
    const rows: GoalSourceBinding[] = await bind(scopeOf(goal), selections);

    expect(rows.map((row) => row.sourceId)).toEqual([inbox, archive, watch].sort());
    expect(rows).toEqual(
      [
        {
          goalId: goal,
          sourceId: archive,
          bindingRef: archive,
          routineId: null,
          epoch: 1n,
          mode: "delta",
          cursorVersion: 0n,
          cursorRef: null,
          enabled: true,
        },
        {
          goalId: goal,
          sourceId: inbox,
          bindingRef: inbox,
          routineId: null,
          epoch: 1n,
          mode: "snapshot",
          cursorVersion: 0n,
          cursorRef: null,
          enabled: true,
        },
        {
          goalId: goal,
          sourceId: watch,
          bindingRef: inbox,
          routineId: watch,
          epoch: 1n,
          mode: "append",
          cursorVersion: 0n,
          cursorRef: null,
          enabled: true,
        },
      ].sort(bySourceId),
    );
    // A second connection reads back the same three bindings.
    expect(await stored(goal)).toEqual([...rows].sort(bySourceId));
  });

  it("gives a re-granted source the next binding number and starts its cursor over", async () => {
    const goal = await addGoal();
    await bind(scopeOf(goal), [
      { ref: inbox, mode: "snapshot" },
      { ref: archive, mode: "delta" },
    ]);
    await system.goalSource.update({
      where: { goalId_sourceId: { goalId: goal, sourceId: inbox } },
      data: { cursorVersion: 4n, cursorRef: "opaque-4", enabled: false },
    });

    const rows = await bind(scopeOf(goal), [{ ref: inbox, mode: "delta" }]);

    expect(rows).toEqual([
      {
        goalId: goal,
        sourceId: inbox,
        bindingRef: inbox,
        routineId: null,
        epoch: 2n,
        mode: "delta",
        cursorVersion: 0n,
        cursorRef: null,
        enabled: true,
      },
    ]);
    // The source that was not re-granted keeps its binding and its number.
    expect((await stored(goal)).find((row) => row.sourceId === archive)).toMatchObject({
      epoch: 1n,
      mode: "delta",
    });
  });

  it("lets a source bound again after its removal continue the numbering from what the caller saw", async () => {
    const goal = await addGoal();
    await bind(scopeOf(goal), [{ ref: inbox, mode: "snapshot" }]);
    await bind(scopeOf(goal), [{ ref: inbox, mode: "delta" }]);
    expect((await stored(goal))[0]?.epoch).toBe(2n);
    await system.goalSource.delete({
      where: { goalId_sourceId: { goalId: goal, sourceId: inbox } },
    });

    const rows = await bind({ goalId: goal, priorEpoch: "2" }, [{ ref: inbox, mode: "snapshot" }]);

    expect(rows[0]).toMatchObject({
      epoch: 3n,
      mode: "snapshot",
      cursorVersion: 0n,
      cursorRef: null,
    });
    // The prior number is the floor for every binding the call writes.
    const fresh = await addGoal();
    const after = await bind({ goalId: fresh, priorEpoch: "5" }, [{ ref: archive, mode: "delta" }]);
    expect(after[0]).toMatchObject({ epoch: 6n });
  });

  it("moves a routine source to the connection it is re-granted with, and starts its cursor over", async () => {
    const goal = await addGoal();
    const routine = await addRoutine("Digest");
    await bind(scopeOf(goal), [{ ref: routine, connection: inbox, mode: "append" }]);
    await system.goalSource.update({
      where: { goalId_sourceId: { goalId: goal, sourceId: routine } },
      data: { cursorVersion: 7n, cursorRef: "opaque-7" },
    });

    const rows = await bind(scopeOf(goal), [{ ref: routine, connection: archive, mode: "append" }]);

    expect(rows).toEqual([
      {
        goalId: goal,
        sourceId: routine,
        bindingRef: archive,
        routineId: routine,
        epoch: 2n,
        mode: "append",
        cursorVersion: 0n,
        cursorRef: null,
        enabled: true,
      },
    ]);
  });

  it("refuses another member's connection or a disconnected one in the same Space", async () => {
    const goal = await addGoal();
    for (const [userId, status] of [
      [bea.userId, "connected"],
      [ada.userId, "disconnected"],
    ] as const) {
      const connection = await system.connection.create({
        data: {
          spaceId: space,
          userId,
          connectorId: "mail",
          provider: "imap",
          displayName: "Personal",
          status,
        },
      });
      await expect(
        bind(scopeOf(goal), [
          { ref: inbox, mode: "snapshot" },
          { ref: connection.id, mode: "delta" },
        ]),
      ).rejects.toBeInstanceOf(IsolationError);
      expect(await stored(goal)).toEqual([]);
    }
  });

  it("refuses a connection outside the goal's Space and leaves every binding of the call unwritten", async () => {
    const goal = await addGoal();
    const routine = await addRoutine("Foreign reader");
    const refused: SourceSelection[][] = [
      [
        { ref: inbox, mode: "snapshot" },
        { ref: archive, mode: "delta" },
        { ref: faraway, mode: "append" },
      ],
      [
        { ref: inbox, mode: "snapshot" },
        { ref: companyWide, mode: "delta" },
      ],
      [
        { ref: inbox, mode: "snapshot" },
        { ref: `missing-${suffix}`, mode: "delta" },
      ],
      [{ ref: routine, connection: faraway, mode: "append" }],
    ];
    for (const selections of refused) {
      await expect(bind(scopeOf(goal), selections)).rejects.toBeInstanceOf(IsolationError);
    }
    expect(await stored(goal)).toEqual([]);

    // A refusal takes the rest of the caller's transaction with it: an earlier write is gone.
    const other = await addGoal();
    await expect(
      runAsSystem(reason, () =>
        prisma.$transaction(
          async (tx) => {
            await tx.goalSource.create({
              data: { goalId: other, sourceId: "earlier", bindingRef: inbox, mode: "append" },
            });
            return bindSourceIn(tx, scopeOf(goal), [
              { ref: inbox, mode: "snapshot" },
              { ref: faraway, mode: "append" },
            ]);
          },
          { timeout: 20_000 },
        ),
      ),
    ).rejects.toBeInstanceOf(IsolationError);
    expect(await stored(other)).toEqual([]);
    expect(await stored(goal)).toEqual([]);
  });

  it("refuses a routine that is not the goal owner's own in the goal's Space", async () => {
    const goal = await addGoal();
    const beas = await addRoutine("Bea's routine", home, { member: bea });
    const theirs = await addRoutine("Bea's private routine", home, { memberUserId: bea.userId });
    const elsewhere = await addRoutine("Away", away);
    const ownPrivate = await addRoutine("My private routine", home, { memberUserId: ada.userId });

    for (const routine of [beas, theirs, elsewhere, `missing-${suffix}`]) {
      await expect(
        bind(scopeOf(goal), [{ ref: routine, connection: inbox, mode: "append" }]),
        routine,
      ).rejects.toBeInstanceOf(IsolationError);
    }
    expect(await stored(goal)).toEqual([]);

    // Nothing is written before every selection is checked, so a caller that keeps its
    // transaction after the refusal leaves no binding of the valid selections either.
    await runAsSystem(reason, () =>
      prisma.$transaction(
        async (tx) => {
          await expect(
            bindSourceIn(tx, scopeOf(goal), [
              { ref: inbox, mode: "snapshot" },
              { ref: beas, connection: archive, mode: "append" },
            ]),
          ).rejects.toBeInstanceOf(IsolationError);
        },
        { timeout: 20_000 },
      ),
    );
    expect(await stored(goal)).toEqual([]);

    const rows = await bind(scopeOf(goal), [
      { ref: ownPrivate, connection: inbox, mode: "append" },
    ]);
    expect(rows[0]).toMatchObject({ routineId: ownPrivate, bindingRef: inbox, epoch: 1n });
  });

  it("lands two first bindings of one source on a goal as two generations, not as a conflict", async () => {
    const goal = await addGoal();
    const first = deferred();
    const release = deferred();
    const one = runAsSystem(reason, () =>
      prisma.$transaction(
        async (tx) => {
          await bindSourceIn(tx, scopeOf(goal), [{ ref: inbox, mode: "snapshot" }]);
          first.resolve();
          await release.promise;
        },
        { timeout: 20_000 },
      ),
    );
    await first.promise;
    const two = bind(scopeOf(goal), [{ ref: inbox, mode: "delta" }]);
    two.catch(() => undefined);
    await new Promise((resolve) => setTimeout(resolve, 300));
    release.resolve();

    await expect(one).resolves.toBeUndefined();
    expect(await two).toMatchObject([
      { sourceId: inbox, epoch: 2n, mode: "delta", cursorVersion: 0n },
    ]);
    expect(await stored(goal)).toMatchObject([{ sourceId: inbox, epoch: 2n, mode: "delta" }]);
  });

  it("refuses a routine another goal already holds, and writes none of the other selections", async () => {
    const first = await addGoal();
    const second = await addGoal();
    const routine = await addRoutine("Held elsewhere");
    await bind(scopeOf(second), [{ ref: routine, connection: inbox, mode: "append" }]);
    const held = await stored(second);

    await expect(
      bind(scopeOf(first), [
        { ref: inbox, mode: "snapshot" },
        { ref: archive, mode: "delta" },
        { ref: routine, connection: inbox, mode: "append" },
      ]),
    ).rejects.toBeInstanceOf(GoalSourceConflictError);
    expect(await stored(first)).toEqual([]);
    expect(await stored(second)).toEqual(held);

    // Even when the caller keeps the transaction, nothing before the refusal was written.
    await runAsSystem(reason, () =>
      prisma.$transaction(
        async (tx) => {
          await expect(
            bindSourceIn(tx, scopeOf(first), [
              { ref: inbox, mode: "snapshot" },
              { ref: routine, connection: archive, mode: "append" },
            ]),
          ).rejects.toBeInstanceOf(GoalSourceConflictError);
        },
        { timeout: 20_000 },
      ),
    );
    expect(await stored(first)).toEqual([]);
  });

  it("refuses a routine that another source of the same goal holds", async () => {
    const goal = await addGoal();
    const routine = await addRoutine("Held by a feed source");
    await system.goalSource.create({
      data: {
        goalId: goal,
        sourceId: "feed",
        bindingRef: inbox,
        mode: "append",
        routineId: routine,
      },
    });

    await expect(
      bind(scopeOf(goal), [{ ref: routine, connection: inbox, mode: "append" }]),
    ).rejects.toBeInstanceOf(GoalSourceConflictError);
    expect((await stored(goal)).map((row) => row.sourceId)).toEqual(["feed"]);
  });

  it("checks the scope of the goal under its lock and binds from the one requireGoalScope returns", async () => {
    const goal = await addGoal();
    const good = scopeOf(goal);
    for (const scope of [
      { ...good, memberId: bea.membershipId },
      { ...good, threadId: bea.threadId },
      { ...good, botId: away.botId },
      { goalId: `missing-${suffix}` },
    ]) {
      await expect(
        bind(scope, [{ ref: inbox, mode: "snapshot" }]),
        JSON.stringify(scope),
      ).rejects.toBeInstanceOf(IsolationError);
    }
    expect(await stored(goal)).toEqual([]);

    // The supported path: the member's transaction checks the goal, then binds under the system context.
    const session: GoalSession = { userId: ada.userId, spaceId: space };
    await runAsTenant(session, () =>
      prisma.$transaction(
        async (tx) => {
          const scope: GoalScope = await requireGoalScope(tx, session, goal);
          return runAsSystemInTransaction(tx, reason, () =>
            bindSourceIn(tx, scope, [{ ref: inbox, mode: "snapshot" }]),
          );
        },
        { timeout: 20_000 },
      ),
    );
    expect(await stored(goal)).toMatchObject([{ sourceId: inbox, epoch: 1n, mode: "snapshot" }]);
  });

  it("refuses malformed input before touching the database and accepts an empty list as a no-op", async () => {
    const goal = await addGoal();
    const scope = scopeOf(goal);
    const bad = [
      () => bind(scope, [{ ref: inbox, mode: "stream" as SourceMode }]),
      () =>
        bind(scope, [
          { ref: inbox, mode: "snapshot" },
          { ref: inbox, mode: "delta" },
        ]),
      () => bind(scope, [{ ref: "", mode: "snapshot" }]),
      () => bind(scope, [{ ref: inbox } as unknown as SourceSelection]),
      () => bind(scope, "not a list" as unknown as SourceSelection[]),
      () => bind(scope, [null as unknown as SourceSelection]),
      () => bind({ goalId: "" }, [{ ref: inbox, mode: "snapshot" }]),
      () => bind({ ...scope, priorEpoch: "0" }, [{ ref: inbox, mode: "snapshot" }]),
      () => bind({ ...scope, priorEpoch: "-1" }, [{ ref: inbox, mode: "snapshot" }]),
      () => bind({ ...scope, priorEpoch: "01" }, [{ ref: inbox, mode: "snapshot" }]),
      () => bind({ ...scope, priorEpoch: "soon" }, [{ ref: inbox, mode: "snapshot" }]),
      () =>
        bind({ ...scope, priorEpoch: "9223372036854775808" }, [{ ref: inbox, mode: "snapshot" }]),
      () =>
        bind({ ...scope, priorEpoch: 2 as unknown as string }, [{ ref: inbox, mode: "snapshot" }]),
    ];
    for (const [index, attempt] of bad.entries()) {
      await expect(attempt(), String(index)).rejects.toBeInstanceOf(TypeError);
    }
    expect(await stored(goal)).toEqual([]);

    expect(await bind(scope, [])).toEqual([]);
    await expect(bind({ goalId: `missing-${suffix}` }, [])).rejects.toBeInstanceOf(IsolationError);
    expect(await stored(goal)).toEqual([]);
  });

  it("keeps one routine when two goals bind it at once and refuses the other whole", async () => {
    const first = await addGoal();
    const second = await addGoal();
    const routine = await addRoutine("Contended");
    const inserted = deferred();
    const committed = deferred();
    const winner = runAsSystem(reason, () =>
      prisma.$transaction(
        async (tx) => {
          await bindSourceIn(tx, scopeOf(first), [
            { ref: routine, connection: inbox, mode: "append" },
          ]);
          inserted.resolve();
          await committed.promise;
        },
        { timeout: 20_000 },
      ),
    );
    await inserted.promise;
    const loser = runAsSystem(reason, () =>
      prisma.$transaction(
        (tx) =>
          bindSourceIn(tx, scopeOf(second), [{ ref: routine, connection: inbox, mode: "append" }]),
        { timeout: 20_000 },
      ),
    );
    // The second binding waits on the first and fails cleanly once it commits.
    loser.catch(() => undefined);
    await new Promise((resolve) => setTimeout(resolve, 300));
    committed.resolve();

    await expect(winner).resolves.toBeUndefined();
    await expect(loser).rejects.toBeInstanceOf(GoalSourceConflictError);
    expect(await stored(first)).toMatchObject([
      { sourceId: routine, routineId: routine, epoch: 1n },
    ]);
    expect(await stored(second)).toEqual([]);
  });

  it("serializes two re-grants of one source on its goal and never gives both the same number", async () => {
    const goal = await addGoal();
    await bind(scopeOf(goal), [{ ref: inbox, mode: "snapshot" }]);
    const first = deferred();
    const release = deferred();
    const one = runAsSystem(reason, () =>
      prisma.$transaction(
        async (tx) => {
          await bindSourceIn(tx, scopeOf(goal), [{ ref: inbox, mode: "delta" }]);
          first.resolve();
          await release.promise;
        },
        { timeout: 20_000 },
      ),
    );
    await first.promise;
    const two = bind(scopeOf(goal), [{ ref: inbox, mode: "snapshot" }]);
    two.catch(() => undefined);
    await new Promise((resolve) => setTimeout(resolve, 300));
    release.resolve();

    await expect(one).resolves.toBeUndefined();
    const rows = await two;
    expect(rows).toMatchObject([
      { sourceId: inbox, epoch: 3n, mode: "snapshot", cursorVersion: 0n },
    ]);
    expect(await stored(goal)).toMatchObject([{ sourceId: inbox, epoch: 3n, mode: "snapshot" }]);
  });

  it("persists the binding on the supported retry path beside a writer that holds its routine", async () => {
    const goal = await addGoal();
    const routine = await addRoutine("Busy");
    // A routine writer in the order finalizeRun takes: the routine row, then the goal's chat thread.
    const holdsRoutine = deferred();
    const writer = runAsSystem(reason, () =>
      prisma.$transaction(
        async (tx) => {
          await tx.$queryRaw`SELECT id FROM routines WHERE id = ${routine} FOR UPDATE`;
          holdsRoutine.resolve();
          await new Promise((resolve) => setTimeout(resolve, 300));
          await tx.$queryRaw`SELECT id FROM threads WHERE id = ${ada.threadId} FOR UPDATE`;
        },
        { timeout: 20_000 },
      ),
    );
    await holdsRoutine.promise;
    const session: GoalSession = { userId: ada.userId, spaceId: space };
    const binding = withTransactionRetry(() =>
      runAsTenant(session, () =>
        prisma.$transaction(
          async (tx) => {
            const scope: GoalScope = await requireGoalScope(tx, session, goal);
            return runAsSystemInTransaction(tx, reason, () =>
              bindSourceIn(tx, scope, [{ ref: routine, connection: inbox, mode: "append" }]),
            );
          },
          { timeout: 20_000 },
        ),
      ),
    );
    const [writerOutcome, bindingOutcome] = await Promise.allSettled([writer, binding]);

    if (writerOutcome.status === "rejected") {
      // Postgres may pick the writer as the deadlock victim; the binding still commits.
      expect(String(writerOutcome.reason)).toMatch(/40P01|deadlock/i);
    }
    expect(bindingOutcome.status).toBe("fulfilled");
    expect(await stored(goal)).toMatchObject([
      { sourceId: routine, routineId: routine, epoch: 1n },
    ]);
  });
});
