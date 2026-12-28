import { randomUUID } from "node:crypto";
import { deliveryKey } from "@rakazo/core";
import { deferred } from "@rakazo/core/test-async";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PrismaClient } from "../database/client.js";
import { createDb } from "../database/client.js";
import { asSystem, runAsSystem, runAsTenant } from "../database/row-security.js";
import { IsolationError } from "../database/scope.js";
import type { SourceMode } from "./bind.js";
import { recordDecisionIn } from "./journal.js";
import type { GoalRead, GoalSnapshot, GoalSourceView } from "./read.js";
import { readGoal } from "./read.js";
import type { GoalSession } from "./scope.js";

const databaseUrl = process.env.DATABASE_URL;
const describePostgres = process.env.VERIFY_DATABASE && databaseUrl ? describe : describe.skip;

type Member = { userId: string; membershipId: string; threadId: string };
type Chat = { botId: string; threadId: string };

type GoalFixture = {
  id?: string;
  phase?: string;
  revision?: bigint;
  chat?: Chat;
  creationKey?: string;
  creationHash?: string;
  instructionRef?: string;
  policyRef?: string;
};

type SourceFixture = {
  sourceId: string;
  bindingRef?: string;
  routineId?: string | null;
  ruleRef?: string | null;
  replayUntil?: Date | null;
  epoch?: bigint;
  mode?: SourceMode;
  cursorVersion?: bigint;
  cursorRef?: string | null;
  enabled?: boolean;
};

type StoredState = {
  goal: { revision: bigint; phase: string; updatedAt: Date };
  journalCount: number;
  sources: Array<{
    sourceId: string;
    bindingRef: string;
    routineId: string | null;
    ruleRef: string | null;
    replayUntil: Date | null;
    epoch: bigint;
    mode: string;
    cursorVersion: bigint;
    cursorRef: string | null;
    enabled: boolean;
  }>;
};

const jsonOf = (value: unknown): string =>
  JSON.stringify(value, (_key, item: unknown) =>
    typeof item === "bigint" ? item.toString() : item,
  ) ?? "";

const snapshotOf = (result: GoalRead): GoalSnapshot => {
  expect(result.unchanged).toBe(false);
  if (result.unchanged) throw new Error("expected a snapshot");
  return result.snapshot;
};

const unchangedRevisionOf = (result: GoalRead): bigint => {
  expect(result.unchanged).toBe(true);
  if (!result.unchanged) throw new Error("expected an unchanged marker");
  return result.revision;
};

describePostgres("readGoal (PostgreSQL)", () => {
  const suffix = randomUUID();
  const organization = `goal-read-org-${suffix}`;
  const space = `goal-read-space-${suffix}`;
  const otherSpace = `goal-read-other-${suffix}`;
  const reason = "goal read test";
  let db: ReturnType<typeof createDb>;
  let prisma: PrismaClient;
  let system: PrismaClient;
  let botId = "";
  let ada: Member;
  let bea: Member;
  const userIds: string[] = [];

  const addUser = async (name: string): Promise<Member> => {
    const userId = `goal-read-${name}-${suffix}`;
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
    return { userId, membershipId: "", threadId: "" };
  };

  // A member instance in a Space, with its private chat with the Space's planner.
  const join = async (member: Member, spaceId = space, chatBotId = botId): Promise<Member> => {
    const membership = await system.spaceMember.create({
      data: {
        id: randomUUID(),
        organizationId: organization,
        spaceId,
        userId: member.userId,
        role: "owner",
        createdAt: new Date(),
      },
    });
    const thread = await system.thread.create({
      data: { spaceId, userId: member.userId, memberBotId: chatBotId, memberUserId: member.userId },
    });
    return { userId: member.userId, membershipId: membership.id, threadId: thread.id };
  };

  // A private chat of the member with a new bot, leaving the member's own chat alone.
  const newChat = async (member: Member): Promise<Chat> => {
    const bot = await system.bot.create({
      data: { spaceId: space, userId: member.userId, name: "Read planner", color: "blue" },
    });
    const thread = await system.thread.create({
      data: {
        spaceId: space,
        userId: member.userId,
        memberBotId: bot.id,
        memberUserId: member.userId,
      },
    });
    return { botId: bot.id, threadId: thread.id };
  };

  const addConnection = (userId: string, id: string = randomUUID()): Promise<string> =>
    system.connection
      .create({
        data: {
          id,
          spaceId: space,
          userId,
          connectorId: "mail",
          provider: "imap",
          displayName: "Inbox",
          status: "connected",
        },
        select: { id: true },
      })
      .then((row) => row.id);

  const addGoal = async (member: Member, fixture: GoalFixture = {}): Promise<string> => {
    const id = fixture.id ?? randomUUID();
    const chat = fixture.chat ?? { botId, threadId: member.threadId };
    await system.goal.create({
      data: {
        id,
        spaceId: space,
        ownerId: member.userId,
        membershipId: member.membershipId,
        botId: chat.botId,
        threadId: chat.threadId,
        creationKey: fixture.creationKey ?? `creation-key-${id}`,
        creationHash: fixture.creationHash ?? `creation-hash-${id}`,
        instructionRef: fixture.instructionRef ?? `instruction-${id}`,
        policyRef: fixture.policyRef ?? `policy-${id}`,
        phase: fixture.phase ?? "idle",
        revision: fixture.revision ?? 1n,
      },
    });
    return id;
  };

  const addSource = async (
    goalId: string,
    ownerId: string,
    source: SourceFixture,
  ): Promise<void> => {
    const bindingRef = source.bindingRef ?? (await addConnection(ownerId));
    await system.goalSource.create({
      data: {
        goalId,
        sourceId: source.sourceId,
        bindingRef,
        routineId: source.routineId ?? null,
        ruleRef: source.ruleRef ?? null,
        replayUntil: source.replayUntil ?? null,
        epoch: source.epoch ?? 1n,
        mode: source.mode ?? "append",
        cursorVersion: source.cursorVersion ?? 0n,
        cursorRef: source.cursorRef ?? null,
        enabled: source.enabled ?? true,
      },
    });
  };

  const sessionOf = (member: { userId: string }, spaceId = space): GoalSession => ({
    userId: member.userId,
    spaceId,
  });

  // A read as a request runs it: inside the signed-in member's context and transaction.
  const readAs = (
    client: PrismaClient,
    session: GoalSession,
    goalId: string,
    knownRevision?: bigint,
  ): Promise<GoalRead> =>
    runAsTenant(session, () =>
      client.$transaction((tx) => readGoal(tx, session, goalId, knownRevision), {
        timeout: 20_000,
      }),
    );

  // What a call refused with; a call that resolves at all fails the test.
  const refusalOf = async (work: Promise<unknown>): Promise<IsolationError> => {
    const outcome = await work.then(
      (value) => ({ refused: false as const, value }),
      (error: unknown) => ({ refused: true as const, error }),
    );
    if (!outcome.refused) {
      throw new Error(`expected readGoal to refuse but it resolved with ${jsonOf(outcome.value)}`);
    }
    expect(outcome.error).toBeInstanceOf(IsolationError);
    if (!(outcome.error instanceof IsolationError)) throw new Error("expected an IsolationError");
    return outcome.error;
  };

  // A revoked read at the stored revision refuses like an unknown goal id and never says unchanged.
  const expectRevokedAtOwnRevision = async (
    session: GoalSession,
    goalId: string,
    storedRevision: bigint,
  ): Promise<IsolationError> => {
    const unknown = await refusalOf(readAs(prisma, session, randomUUID(), storedRevision));
    const revoked = await refusalOf(readAs(prisma, session, goalId, storedRevision));
    expect(revoked.constructor).toBe(unknown.constructor);
    expect(revoked.message).toBe(unknown.message);
    expect((revoked as unknown as { code?: unknown }).code).toBe(
      (unknown as unknown as { code?: unknown }).code,
    );
    return revoked;
  };

  const storedState = async (client: PrismaClient, goalId: string): Promise<StoredState> => {
    const goal = await client.goal.findUniqueOrThrow({
      where: { id: goalId },
      select: { revision: true, phase: true, updatedAt: true },
    });
    const journalCount = await client.goalJournal.count({ where: { goalId } });
    const sources = await client.goalSource.findMany({
      where: { goalId },
      orderBy: { sourceId: "asc" },
      select: {
        sourceId: true,
        bindingRef: true,
        routineId: true,
        ruleRef: true,
        replayUntil: true,
        epoch: true,
        mode: true,
        cursorVersion: true,
        cursorRef: true,
        enabled: true,
      },
    });
    return { goal, journalCount, sources };
  };

  beforeAll(async () => {
    db = createDb(databaseUrl!);
    prisma = db.prisma;
    system = asSystem(prisma, reason);
    const now = new Date();
    await system.organization.create({
      data: { id: organization, name: "Goal read", slug: organization, createdAt: now },
    });
    await system.space.create({ data: { id: space, organizationId: organization, name: "Goals" } });
    await system.space.create({
      data: { id: otherSpace, organizationId: organization, name: "Other" },
    });
    const adaUser = await addUser("ada");
    const beaUser = await addUser("bea");
    botId = (
      await system.bot.create({
        data: { spaceId: space, userId: adaUser.userId, name: "Planner", color: "blue" },
      })
    ).id;
    ada = await join(adaUser);
    bea = await join(beaUser);
    const otherBot = await system.bot.create({
      data: { spaceId: otherSpace, userId: adaUser.userId, name: "Other planner", color: "blue" },
    });
    await join(adaUser, otherSpace, otherBot.id);
  });

  afterAll(async () => {
    if (!prisma) return;
    try {
      await system.goal.deleteMany({ where: { spaceId: { in: [space, otherSpace] } } });
      await system.organization.deleteMany({ where: { id: organization } });
      await system.user.deleteMany({ where: { id: { in: userIds } } });
    } finally {
      await prisma.$disconnect();
      await db.pool.end();
    }
  });

  it("shows only the owner's current result delivery without exposing its references", async () => {
    const goalId = await addGoal(ada);
    await system.goal.update({ where: { id: goalId }, data: { resultVersion: 1n } });
    await system.goalOutbox.create({
      data: {
        goalId,
        recipientKey: ada.userId,
        channel: "inbox",
        generation: 1n,
        grantEpoch: 1n,
        deliveryKey: deliveryKey(goalId, "1", ada.userId, "inbox"),
        payloadHash: "private-hash",
        bodyRef: "private-artifact",
        state: "pending",
        notBefore: new Date(0),
      },
    });
    const view = snapshotOf(await readAs(prisma, sessionOf(ada), goalId));
    expect(view.delivery).toBe("pending");
    expect(
      JSON.stringify(view, (_, value) => (typeof value === "bigint" ? String(value) : value)),
    ).not.toContain("private-");
    await system.goal.update({ where: { id: goalId }, data: { resultVersion: 2n } });
    expect(snapshotOf(await readAs(prisma, sessionOf(ada), goalId)).delivery).toBeUndefined();
  });

  it("returns the current snapshot when the owner's known revision is behind", async () => {
    const goalId = await addGoal(ada, { phase: "running", revision: 3n });
    await addSource(goalId, ada.userId, { sourceId: "inbox", mode: "append", epoch: 1n });
    await addSource(goalId, ada.userId, {
      sourceId: "quotes",
      mode: "delta",
      epoch: 2n,
      enabled: false,
    });

    const result = await readAs(prisma, sessionOf(ada), goalId, 2n);
    expect(result).toEqual({
      unchanged: false,
      snapshot: {
        id: goalId,
        revision: 3n,
        phase: "running",
        displayTitle: null,
        sources: [
          { sourceId: "inbox", mode: "append", epoch: 1n, enabled: true },
          { sourceId: "quotes", mode: "delta", epoch: 2n, enabled: false },
        ],
      },
    });
    const snapshot = snapshotOf(result);
    expect(snapshot.id).toBe(goalId);
    expect(snapshot.revision).toBe(3n);
    expect(typeof snapshot.revision).toBe("bigint");
    expect(snapshot.phase).toBe("running");
  });

  it("returns only the unchanged marker and revision when the known revision is current", async () => {
    const goalId = await addGoal(ada, { phase: "paused", revision: 3n });
    await addSource(goalId, ada.userId, { sourceId: "inbox" });

    const result = await readAs(prisma, sessionOf(ada), goalId, 3n);
    expect(result).toEqual({ unchanged: true, revision: 3n });
    expect(Object.keys(result)).toEqual(["unchanged", "revision"]);
    expect("snapshot" in result).toBe(false);
    expect(typeof unchangedRevisionOf(result)).toBe("bigint");
    expect(unchangedRevisionOf(result)).toBe(3n);
  });

  it("reads the snapshot for a missing, later or much older known revision", async () => {
    const goalId = await addGoal(ada, { phase: "ready", revision: 3n });
    await addSource(goalId, ada.userId, { sourceId: "inbox" });
    const expected = {
      id: goalId,
      revision: 3n,
      phase: "ready",
      displayTitle: null,
      sources: [{ sourceId: "inbox", mode: "append", epoch: 1n, enabled: true }],
    };

    expect(snapshotOf(await readAs(prisma, sessionOf(ada), goalId))).toEqual(expected);
    expect(snapshotOf(await readAs(prisma, sessionOf(ada), goalId, 4n))).toEqual(expected);
    expect(snapshotOf(await readAs(prisma, sessionOf(ada), goalId, 0n))).toEqual(expected);
    expect(await readAs(prisma, sessionOf(ada), goalId, 3n)).toEqual({
      unchanged: true,
      revision: 3n,
    });
  });

  it("compares revisions past 2^53 as bigints", async () => {
    const stored = 9007199254740993n;
    const goalId = await addGoal(ada, { phase: "running", revision: stored });
    await addSource(goalId, ada.userId, { sourceId: "inbox" });

    const behind = snapshotOf(await readAs(prisma, sessionOf(ada), goalId, 9007199254740992n));
    expect(behind.revision).toBe(stored);
    expect(typeof behind.revision).toBe("bigint");

    expect(await readAs(prisma, sessionOf(ada), goalId, stored)).toEqual({
      unchanged: true,
      revision: stored,
    });
  });

  it("projects only the whitelisted snapshot and source fields", async () => {
    const markers = {
      instructionRef: `instruction-marker-${suffix}`,
      policyRef: `policy-marker-${suffix}`,
      creationKey: `creation-key-marker-${suffix}`,
      creationHash: `creation-hash-marker-${suffix}`,
      bindingRef: `binding-marker-${suffix}`,
      routineId: `routine-marker-${suffix}`,
      ruleRef: `rule-marker-${suffix}`,
      replayUntil: "2099-07-04T12:34:56.789Z",
      cursorRef: `cursor-ref-marker-${suffix}`,
      cursorVersion: 737373737373n,
    };
    await system.routine.create({
      data: {
        id: markers.routineId,
        spaceId: space,
        botId,
        userId: ada.userId,
        name: "Marker routine",
        prompt: "Marker prompt",
        crons: [],
      },
    });
    await addConnection(ada.userId, markers.bindingRef);
    const replayUntil = new Date(markers.replayUntil);
    const goalId = await addGoal(ada, {
      phase: "paused",
      revision: 7n,
      creationKey: markers.creationKey,
      creationHash: markers.creationHash,
      instructionRef: markers.instructionRef,
      policyRef: markers.policyRef,
    });
    await addSource(goalId, ada.userId, {
      sourceId: "inbox",
      bindingRef: markers.bindingRef,
      routineId: markers.routineId,
      ruleRef: markers.ruleRef,
      replayUntil,
      epoch: 11n,
      mode: "append",
      cursorVersion: markers.cursorVersion,
      cursorRef: markers.cursorRef,
      enabled: true,
    });
    await addSource(goalId, ada.userId, {
      sourceId: "archive",
      bindingRef: markers.bindingRef,
      ruleRef: markers.ruleRef,
      replayUntil,
      epoch: 12n,
      mode: "snapshot",
      cursorVersion: markers.cursorVersion,
      cursorRef: markers.cursorRef,
      enabled: false,
    });
    await addSource(goalId, ada.userId, {
      sourceId: "quotes",
      bindingRef: markers.bindingRef,
      ruleRef: markers.ruleRef,
      replayUntil,
      epoch: 13n,
      mode: "delta",
      cursorVersion: markers.cursorVersion,
      cursorRef: markers.cursorRef,
      enabled: true,
    });

    const snapshot = snapshotOf(await readAs(prisma, sessionOf(ada), goalId, 6n));
    expect(Object.keys(snapshot).sort()).toEqual([
      "displayTitle",
      "id",
      "phase",
      "revision",
      "sources",
    ]);
    for (const source of snapshot.sources) {
      expect(Object.keys(source).sort()).toEqual(["enabled", "epoch", "mode", "sourceId"]);
    }
    expect(snapshot.id).toBe(goalId);
    expect(snapshot.revision).toBe(7n);
    expect(snapshot.phase).toBe("paused");
    expect(snapshot.sources).toEqual([
      { sourceId: "archive", mode: "snapshot", epoch: 12n, enabled: false },
      { sourceId: "inbox", mode: "append", epoch: 11n, enabled: true },
      { sourceId: "quotes", mode: "delta", epoch: 13n, enabled: true },
    ]);

    const serialized = jsonOf(snapshot);
    for (const forbidden of [
      markers.instructionRef,
      markers.policyRef,
      markers.creationKey,
      markers.creationHash,
      markers.bindingRef,
      markers.routineId,
      markers.ruleRef,
      markers.replayUntil,
      markers.cursorRef,
      String(markers.cursorVersion),
      space,
      ada.userId,
      ada.membershipId,
      botId,
      ada.threadId,
    ]) {
      expect(serialized).not.toContain(forbidden);
    }
  });

  it("orders sources by sourceId in code-unit order", async () => {
    const goalId = await addGoal(ada, { phase: "running" });
    const fixtures: SourceFixture[] = [
      { sourceId: "b", epoch: 5n, mode: "snapshot", enabled: false },
      { sourceId: "B", epoch: 4n, mode: "delta", enabled: true },
      { sourceId: "a", epoch: 3n, mode: "append", enabled: true },
      { sourceId: "中", epoch: 2n, mode: "append", enabled: false },
      { sourceId: "A", epoch: 1n, mode: "snapshot", enabled: true },
    ];
    for (const fixture of fixtures) await addSource(goalId, ada.userId, fixture);

    const snapshot = snapshotOf(await readAs(prisma, sessionOf(ada), goalId));
    const expected: readonly GoalSourceView[] = [
      { sourceId: "A", mode: "snapshot", epoch: 1n, enabled: true },
      { sourceId: "B", mode: "delta", epoch: 4n, enabled: true },
      { sourceId: "a", mode: "append", epoch: 3n, enabled: true },
      { sourceId: "b", mode: "snapshot", epoch: 5n, enabled: false },
      { sourceId: "中", mode: "append", epoch: 2n, enabled: false },
    ];
    expect(snapshot.sources.map((source) => source.sourceId)).toEqual(["A", "B", "a", "b", "中"]);
    expect(snapshot.sources).toEqual(expected);
    for (const source of snapshot.sources) {
      expect(typeof source.epoch).toBe("bigint");
      expect(["append", "snapshot", "delta"]).toContain(source.mode);
      expect(typeof source.enabled).toBe("boolean");
    }
  });

  it("refuses a member removed from the Space at the stored revision", async () => {
    const eve = await join(await addUser("eve"));
    const goalId = await addGoal(eve, { revision: 3n });
    await system.spaceMember.delete({ where: { id: eve.membershipId } });
    await expectRevokedAtOwnRevision(sessionOf(eve), goalId, 3n);
  });

  it("refuses another member of the same Space reading the goal at the stored revision", async () => {
    const goalId = await addGoal(ada, { revision: 3n });
    await expectRevokedAtOwnRevision(sessionOf(bea), goalId, 3n);
  });

  it("refuses the owner from another Space session at the stored revision", async () => {
    const goalId = await addGoal(ada, { revision: 3n });
    await expectRevokedAtOwnRevision(sessionOf(ada, otherSpace), goalId, 3n);
  });

  it("refuses the old goal after the member left and rejoined with a new membership", async () => {
    const fayUser = await addUser("fay");
    const fay = await join(fayUser);
    const goalId = await addGoal(fay, { revision: 3n });
    await system.spaceMember.delete({ where: { id: fay.membershipId } });
    const rejoined = await system.spaceMember.create({
      data: {
        id: randomUUID(),
        organizationId: organization,
        spaceId: space,
        userId: fayUser.userId,
        role: "owner",
        createdAt: new Date(),
      },
    });
    expect(rejoined.id).not.toBe(fay.membershipId);
    await expectRevokedAtOwnRevision(sessionOf(fayUser), goalId, 3n);
  });

  it("refuses when the goal's chat was deleted", async () => {
    const chat = await newChat(ada);
    const goalId = await addGoal(ada, { revision: 3n, chat });
    await system.thread.delete({ where: { id: chat.threadId } });
    const row = await system.goal.findUniqueOrThrow({
      where: { id: goalId },
      select: { threadId: true },
    });
    expect(row.threadId).toBeNull();
    await expectRevokedAtOwnRevision(sessionOf(ada), goalId, 3n);
  });

  it("refuses when the goal's chat has another memberBotId", async () => {
    const chat = await newChat(ada);
    const goalId = await addGoal(ada, { revision: 3n, chat });
    const replacement = await system.bot.create({
      data: { spaceId: space, userId: ada.userId, name: "Replacement planner", color: "blue" },
    });
    await system.thread.update({
      where: { id: chat.threadId },
      data: { memberBotId: replacement.id },
    });
    await expectRevokedAtOwnRevision(sessionOf(ada), goalId, 3n);
  });

  it("refuses a deleted goal at its stored revision", async () => {
    const goalId = await addGoal(ada, { revision: 3n });
    await system.goal.delete({ where: { id: goalId } });
    await expectRevokedAtOwnRevision(sessionOf(ada), goalId, 3n);
  });

  it("refuses when the goal's bot was deleted", async () => {
    const chat = await newChat(ada);
    const goalId = await addGoal(ada, { revision: 3n, chat });
    await system.bot.delete({ where: { id: chat.botId } });
    const row = await system.goal.findUniqueOrThrow({
      where: { id: goalId },
      select: { botId: true },
    });
    expect(row.botId).toBeNull();
    await expectRevokedAtOwnRevision(sessionOf(ada), goalId, 3n);
  });

  it("refuses an unknown goal id for an authorized member", async () => {
    const unknown = randomUUID();
    const first = await refusalOf(readAs(prisma, sessionOf(ada), unknown, 3n));
    const second = await refusalOf(readAs(prisma, sessionOf(ada), unknown));
    expect(first).toBeInstanceOf(IsolationError);
    expect(second.constructor).toBe(first.constructor);
    expect(second.message).toBe(first.message);
  });

  it("writes nothing on a read, even in a transaction that rolls back", async () => {
    const goalId = await addGoal(ada, { phase: "paused", revision: 2n });
    await addSource(goalId, ada.userId, {
      sourceId: "inbox",
      epoch: 1n,
      mode: "append",
      cursorVersion: 3n,
      cursorRef: `cursor-ref-${suffix}`,
      enabled: true,
    });
    await addSource(goalId, ada.userId, {
      sourceId: "quotes",
      epoch: 2n,
      mode: "snapshot",
      enabled: false,
    });
    await system.goalJournal.create({
      data: {
        goalId,
        commandKey: `cmd-before-${suffix}`,
        revision: 2n,
        inputHash: `hash-before-${suffix}`,
        actorKind: "member",
        disposition: "paused",
      },
    });
    const before = await storedState(system, goalId);

    expect(snapshotOf(await readAs(prisma, sessionOf(ada), goalId, 1n)).revision).toBe(2n);
    expect(await readAs(prisma, sessionOf(ada), goalId, 2n)).toEqual({
      unchanged: true,
      revision: 2n,
    });
    expect(await storedState(system, goalId)).toEqual(before);

    const read = deferred<void>();
    const release = deferred<void>();
    const other = createDb(databaseUrl!);
    const otherSystem = asSystem(other.prisma, reason);
    const pending = runAsTenant(sessionOf(ada), () =>
      prisma.$transaction(
        async (tx) => {
          await readGoal(tx, sessionOf(ada), goalId, 1n);
          read.resolve();
          await release.promise;
          throw new Error("the reader rolled back");
        },
        { timeout: 20_000 },
      ),
    );
    pending.catch((error: unknown) => read.reject(error));
    try {
      await read.promise;
      expect(await storedState(otherSystem, goalId)).toEqual(before);
      release.resolve();
      await expect(pending).rejects.toThrow("the reader rolled back");
      expect(await storedState(otherSystem, goalId)).toEqual(before);
    } finally {
      release.resolve();
      await pending.catch(() => undefined);
      await Promise.all([other.prisma.$disconnect(), other.pool.end()]);
    }
  });

  it("reads a committed decision on another connection and leaves a rolled-back one unseen", async () => {
    const goalId = await addGoal(ada, { phase: "idle", revision: 1n });
    await addSource(goalId, ada.userId, { sourceId: "inbox", mode: "append", epoch: 1n });
    const pauseKey = `cmd-pause-${suffix}`;
    const stopKey = `cmd-stop-${suffix}`;

    const committed = await runAsTenant(sessionOf(ada), () =>
      prisma.$transaction(
        (tx) =>
          recordDecisionIn(tx, goalId, pauseKey, "hash-pause", {
            phase: "paused",
            revision: 2n,
          }),
        { timeout: 20_000 },
      ),
    );
    expect(committed).toEqual({ code: "applied", phase: "paused", revision: 2n });

    const other = createDb(databaseUrl!);
    try {
      const snapshot = snapshotOf(await readAs(other.prisma, sessionOf(ada), goalId));
      expect(snapshot).toEqual({
        id: goalId,
        revision: 2n,
        phase: "paused",
        displayTitle: null,
        sources: [{ sourceId: "inbox", mode: "append", epoch: 1n, enabled: true }],
      });
      expect(snapshotOf(await readAs(other.prisma, sessionOf(ada), goalId, 1n))).toEqual(snapshot);
      expect(await readAs(other.prisma, sessionOf(ada), goalId, 2n)).toEqual({
        unchanged: true,
        revision: 2n,
      });

      await expect(
        runAsTenant(sessionOf(ada), () =>
          prisma.$transaction(
            async (tx) => {
              await recordDecisionIn(tx, goalId, stopKey, "hash-stop", {
                phase: "stopped",
                revision: 3n,
              });
              throw new Error("the writer rolled back the decision");
            },
            { timeout: 20_000 },
          ),
        ),
      ).rejects.toThrow("the writer rolled back the decision");

      const after = snapshotOf(await readAs(other.prisma, sessionOf(ada), goalId));
      expect(after.revision).toBe(2n);
      expect(after.phase).toBe("paused");
      const journal = await asSystem(other.prisma, reason).goalJournal.findMany({
        where: { goalId },
        select: { commandKey: true },
      });
      expect(journal.map((row) => row.commandKey)).toEqual([pauseKey]);
      expect(journal.map((row) => row.commandKey)).not.toContain(stopKey);
    } finally {
      await Promise.all([other.prisma.$disconnect(), other.pool.end()]);
    }
  });

  it("gives the owner the same result under tenant and system contexts", async () => {
    const goalId = await addGoal(ada, { phase: "running", revision: 4n });
    await addSource(goalId, ada.userId, { sourceId: "inbox", mode: "delta", epoch: 2n });
    await addSource(goalId, ada.userId, {
      sourceId: "quotes",
      mode: "append",
      epoch: 1n,
      enabled: false,
    });

    const tenantResult = await readAs(prisma, sessionOf(ada), goalId, 3n);
    const systemResult = await runAsSystem(reason, () =>
      prisma.$transaction((tx) => readGoal(tx, sessionOf(ada), goalId, 3n), {
        timeout: 20_000,
      }),
    );
    expect(systemResult).toEqual(tenantResult);
    expect(snapshotOf(systemResult)).toEqual(snapshotOf(tenantResult));

    const tenantUnchanged = await readAs(prisma, sessionOf(ada), goalId, 4n);
    const systemUnchanged = await runAsSystem(reason, () =>
      prisma.$transaction((tx) => readGoal(tx, sessionOf(ada), goalId, 4n), {
        timeout: 20_000,
      }),
    );
    expect(systemUnchanged).toEqual(tenantUnchanged);
    expect(tenantUnchanged).toEqual({ unchanged: true, revision: 4n });

    await refusalOf(readAs(prisma, sessionOf(bea), goalId, 4n));
    // The session check holds under a system context too: bypassing row-level security does
    // not let another member's session see the goal or its unchanged marker.
    await refusalOf(
      runAsSystem(reason, () =>
        prisma.$transaction((tx) => readGoal(tx, sessionOf(bea), goalId, 4n), {
          timeout: 20_000,
        }),
      ),
    );
  });

  it("carries no instruction or internal reference in a revocation error", async () => {
    const markers = {
      instructionRef: `revocation-instruction-marker-${suffix}`,
      policyRef: `revocation-policy-marker-${suffix}`,
      creationKey: `revocation-creation-key-marker-${suffix}`,
      creationHash: `revocation-creation-hash-marker-${suffix}`,
      bindingRef: `revocation-binding-marker-${suffix}`,
      ruleRef: `revocation-rule-marker-${suffix}`,
      cursorRef: `revocation-cursor-ref-marker-${suffix}`,
    };
    await addConnection(ada.userId, markers.bindingRef);
    const goalId = await addGoal(ada, {
      revision: 3n,
      phase: "running",
      creationKey: markers.creationKey,
      creationHash: markers.creationHash,
      instructionRef: markers.instructionRef,
      policyRef: markers.policyRef,
    });
    await addSource(goalId, ada.userId, {
      sourceId: "inbox",
      bindingRef: markers.bindingRef,
      ruleRef: markers.ruleRef,
      cursorRef: markers.cursorRef,
    });

    const error = await refusalOf(readAs(prisma, sessionOf(bea), goalId, 3n));
    for (const forbidden of [
      markers.instructionRef,
      markers.policyRef,
      markers.creationKey,
      markers.creationHash,
      markers.bindingRef,
      markers.ruleRef,
      markers.cursorRef,
      goalId,
    ]) {
      expect(error.message).not.toContain(forbidden);
    }
    const unknown = await refusalOf(readAs(prisma, sessionOf(bea), randomUUID(), 3n));
    expect(error.message).toBe(unknown.message);
  });
});
