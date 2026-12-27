import { randomUUID } from "node:crypto";
import { ClientError } from "@rakazo/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PrismaClient } from "../database/client.js";
import { createDb } from "../database/client.js";
import { asSystem, runAsSystem, runAsTenant } from "../database/row-security.js";
import { IsolationError } from "../database/scope.js";
import type { GoalHistoryCursor, GoalHistoryPage, GoalHistoryRow } from "./history.js";
import { readGoalHistory } from "./history.js";
import type { DecisionReceipt, RecordedDecision } from "./journal.js";
import { recordDecisionIn } from "./journal.js";
import type { GoalSession } from "./scope.js";

const databaseUrl = process.env.DATABASE_URL;
const describePostgres = process.env.VERIFY_DATABASE && databaseUrl ? describe : describe.skip;

type Member = { userId: string; membershipId: string; threadId: string };

type JournalFixture = {
  commandKey: string;
  revision: bigint;
  inputHash: string;
  disposition: string;
  subjectRef?: string;
  reason?: string;
  ruleVersion?: string;
};

const jsonOf = (value: unknown): string =>
  JSON.stringify(value, (_key, item: unknown) =>
    typeof item === "bigint" ? item.toString() : item,
  ) ?? "";

describePostgres("readGoalHistory (PostgreSQL)", () => {
  const suffix = randomUUID();
  const organization = `goal-history-org-${suffix}`;
  const space = `goal-history-space-${suffix}`;
  const otherSpace = `goal-history-other-${suffix}`;
  const reason = "goal history test";
  let db: ReturnType<typeof createDb>;
  let prisma: PrismaClient;
  let system: PrismaClient;
  let botId = "";
  let ada: Member;
  let bea: Member;
  const userIds: string[] = [];

  const addUser = async (name: string): Promise<Member> => {
    const userId = `goal-history-${name}-${suffix}`;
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

  const addGoal = async (member: Member, fixture: { revision?: bigint; phase?: string } = {}) => {
    const id = randomUUID();
    await system.goal.create({
      data: {
        id,
        spaceId: space,
        ownerId: member.userId,
        membershipId: member.membershipId,
        botId,
        threadId: member.threadId,
        creationKey: `creation-key-${id}`,
        creationHash: `creation-hash-${id}`,
        instructionRef: `instruction-${id}`,
        policyRef: `policy-${id}`,
        phase: fixture.phase ?? "idle",
        revision: fixture.revision ?? 1n,
      },
    });
    return id;
  };

  const addJournalRow = async (goalId: string, row: JournalFixture): Promise<void> => {
    await system.goalJournal.create({
      data: {
        goalId,
        commandKey: row.commandKey,
        revision: row.revision,
        inputHash: row.inputHash,
        actorKind: "system",
        disposition: row.disposition,
        subjectRef: row.subjectRef ?? null,
        reason: row.reason ?? null,
        ruleVersion: row.ruleVersion ?? null,
      },
    });
  };

  const sessionOf = (member: Member, spaceId = space): GoalSession => ({
    userId: member.userId,
    spaceId,
  });

  const readAs = (
    client: PrismaClient,
    session: GoalSession,
    goalId: string,
    after: GoalHistoryCursor | null,
    limit: number,
  ): Promise<GoalHistoryPage> =>
    runAsTenant(session, () =>
      client.$transaction((tx) => readGoalHistory(tx, session, goalId, after, limit), {
        timeout: 20_000,
      }),
    );

  const readAsSystem = (
    session: GoalSession,
    goalId: string,
    after: GoalHistoryCursor | null,
    limit: number,
  ): Promise<GoalHistoryPage> =>
    runAsSystem(reason, () =>
      prisma.$transaction((tx) => readGoalHistory(tx, session, goalId, after, limit), {
        timeout: 20_000,
      }),
    );

  // A decision as a system writer records it, for fixture rows a request did not send.
  const recordSystem = (
    goalId: string,
    commandId: string,
    inputHash: string,
    receipt: DecisionReceipt,
  ): Promise<RecordedDecision> =>
    runAsSystem(reason, () =>
      prisma.$transaction((tx) => recordDecisionIn(tx, goalId, commandId, inputHash, receipt), {
        timeout: 20_000,
      }),
    );

  // A decision as a request sends it: inside the signed-in member's context and transaction.
  const recordAs = (
    member: Member,
    goalId: string,
    commandId: string,
    inputHash: string,
    receipt: DecisionReceipt,
  ): Promise<RecordedDecision> =>
    runAsTenant(sessionOf(member), () =>
      prisma.$transaction((tx) => recordDecisionIn(tx, goalId, commandId, inputHash, receipt), {
        timeout: 20_000,
      }),
    );

  const rejectionOf = async (work: Promise<unknown>): Promise<unknown> => {
    const outcome = await work.then(
      (value) => ({ refused: false as const, value }),
      (error: unknown) => ({ refused: true as const, error }),
    );
    if (!outcome.refused) {
      throw new Error(
        `expected readGoalHistory to refuse but it resolved with ${jsonOf(outcome.value)}`,
      );
    }
    return outcome.error;
  };

  const refusalOf = async (work: Promise<unknown>): Promise<IsolationError> => {
    const error = await rejectionOf(work);
    expect(error).toBeInstanceOf(IsolationError);
    if (!(error instanceof IsolationError)) throw new Error("expected an IsolationError");
    return error;
  };

  beforeAll(async () => {
    db = createDb(databaseUrl!);
    prisma = db.prisma;
    system = asSystem(prisma, reason);
    const now = new Date();
    await system.organization.create({
      data: { id: organization, name: "Goal history", slug: organization, createdAt: now },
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

  it("pages two recorded decisions in order with a cursor to the next page", async () => {
    const goalId = await addGoal(ada);
    const pauseKey = `cmd-pause-${suffix}`;
    const resumeKey = `cmd-resume-${suffix}`;
    await recordSystem(goalId, pauseKey, `raw-pause-${suffix}`, { phase: "paused", revision: 2n });
    await recordSystem(goalId, resumeKey, `raw-resume-${suffix}`, {
      phase: "running",
      revision: 3n,
    });

    const first = await readAs(prisma, sessionOf(ada), goalId, null, 1);
    expect(first.rows).toEqual([
      {
        revision: 2n,
        order: 1,
        op: "paused",
        at: expect.any(Date),
        actor: "system",
        reason: null,
        ruleVersion: null,
        reference: null,
      },
    ]);
    expect(first.nextCursor).toEqual({ revision: 2n, commandKey: pauseKey });

    const second = await readAs(prisma, sessionOf(ada), goalId, first.nextCursor, 1);
    expect(second.rows).toEqual([
      {
        revision: 3n,
        order: 2,
        op: "running",
        at: expect.any(Date),
        actor: "system",
        reason: null,
        ruleVersion: null,
        reference: null,
      },
    ]);
    expect(second.nextCursor).toBeNull();

    const third = await readAs(
      prisma,
      sessionOf(ada),
      goalId,
      { revision: 3n, commandKey: resumeKey },
      1,
    );
    expect(third).toEqual({ rows: [], nextCursor: null });

    expect([...first.rows, ...second.rows].map((row) => row.op)).toEqual(["paused", "running"]);
  });

  it("orders rows recorded at one revision by commandKey across pages", async () => {
    const goalId = await addGoal(ada);
    const keys = [`hist-${suffix}-a`, `hist-${suffix}-b`, `hist-${suffix}-c`];
    const dispositions = ["pause", "resume", "stop"];
    for (const [index, commandKey] of keys.entries()) {
      await addJournalRow(goalId, {
        commandKey,
        revision: 5n,
        inputHash: `hash-${index}`,
        disposition: dispositions[index]!,
      });
    }

    const first = await readAs(prisma, sessionOf(ada), goalId, null, 2);
    expect(first.rows.map((row) => [row.order, row.revision, row.op])).toEqual([
      [1, 5n, "pause"],
      [2, 5n, "resume"],
    ]);
    expect(first.nextCursor).toEqual({ revision: 5n, commandKey: keys[1] });

    const second = await readAs(prisma, sessionOf(ada), goalId, first.nextCursor, 2);
    expect(second.rows.map((row) => [row.order, row.revision, row.op])).toEqual([[3, 5n, "stop"]]);
    expect(second.nextCursor).toBeNull();

    // The two pages together hold every row once: no repeat, no miss.
    expect([...first.rows, ...second.rows].map((row) => row.order)).toEqual([1, 2, 3]);
    expect([...first.rows, ...second.rows].map((row) => row.op)).toEqual(dispositions);
  });

  it("keeps the whole-history order continuous across pages", async () => {
    const goalId = await addGoal(ada);
    const revisions = [2n, 3n, 4n, 10n, 11n];
    const dispositions = ["pause", "resume", "stop", "start", "finish"];
    for (const [index, revision] of revisions.entries()) {
      await addJournalRow(goalId, {
        commandKey: `hist-${suffix}-${dispositions[index]}`,
        revision,
        inputHash: `hash-${index}`,
        disposition: dispositions[index]!,
      });
    }

    const rows: Array<GoalHistoryPage["rows"][number]> = [];
    let after: GoalHistoryCursor | null = null;
    for (;;) {
      const page = await readAs(prisma, sessionOf(ada), goalId, after, 2);
      rows.push(...page.rows);
      if (page.nextCursor === null) break;
      after = page.nextCursor;
    }
    // Ten sorts between two and eleven, so a text sort of the revision would reorder these.
    expect(rows.map((row) => row.revision)).toEqual([2n, 3n, 4n, 10n, 11n]);
    expect(rows.map((row) => row.order)).toEqual([1, 2, 3, 4, 5]);
    expect(rows.map((row) => row.op)).toEqual(dispositions);
  });

  it("projects only the whitelisted row fields and no digest or key", async () => {
    const marker = `raw-${suffix}`;
    const goalId = await addGoal(ada);
    await recordSystem(goalId, `cmd-pause-${suffix}`, `pause-${marker}`, {
      phase: "paused",
      revision: 2n,
    });
    await addJournalRow(goalId, {
      commandKey: `hist-${suffix}-b`,
      revision: 3n,
      inputHash: `direct-${marker}`,
      disposition: "resume",
      subjectRef: "msg-1",
      reason: "held",
      ruleVersion: "v3",
    });

    const page = await readAs(prisma, sessionOf(ada), goalId, null, 100);
    expect(page.rows.map((row) => row.revision)).toEqual([2n, 3n]);
    expect(page.nextCursor).toBeNull();
    for (const row of page.rows) {
      expect(Object.keys(row)).toEqual([
        "revision",
        "order",
        "op",
        "at",
        "actor",
        "reason",
        "ruleVersion",
        "reference",
      ]);
    }
    const rowsAsText = jsonOf(page.rows);
    expect(rowsAsText).not.toContain(marker);
    expect(rowsAsText).not.toContain("inputHash");
    expect(rowsAsText).not.toContain("commandKey");

    // A page that ends in a cursor still carries no digest or key in its rows.
    const firstPage = await readAs(prisma, sessionOf(ada), goalId, null, 1);
    expect(jsonOf(firstPage.rows)).not.toContain(marker);
    expect(jsonOf(firstPage.rows)).not.toContain("commandKey");
  });

  it("refuses history for a goal outside the session's scope", async () => {
    const goalId = await addGoal(ada, { revision: 2n });
    await addJournalRow(goalId, {
      commandKey: `hist-${suffix}-a`,
      revision: 2n,
      inputHash: `hash-${suffix}`,
      disposition: "pause",
    });

    // A refusal returns nothing: each call throws instead of resolving with a page.
    await refusalOf(readAs(prisma, sessionOf(bea), goalId, null, 50));
    await refusalOf(readAs(prisma, sessionOf(ada, otherSpace), goalId, null, 50));
    await refusalOf(readAs(prisma, sessionOf(ada), randomUUID(), null, 50));
  });

  it("refuses an out-of-range limit before the scope check or any read", async () => {
    const goalId = await addGoal(ada, { revision: 2n });
    await addJournalRow(goalId, {
      commandKey: `hist-${suffix}-a`,
      revision: 2n,
      inputHash: `hash-${suffix}`,
      disposition: "pause",
    });

    for (const limit of [0, 101, 1.5, Number.NaN]) {
      const error = await rejectionOf(readAs(prisma, sessionOf(ada), goalId, null, limit));
      expect(error).toBeInstanceOf(ClientError);
      expect(error).toMatchObject({
        kind: "BAD_REQUEST",
        code: "invalid_limit",
        message: "The page limit must be between 1 and 100.",
      });
    }

    // An unknown goal id gets the limit refusal, not a scope lookup: validation runs first.
    const unknown = await rejectionOf(readAs(prisma, sessionOf(ada), randomUUID(), null, 0));
    expect(unknown).toBeInstanceOf(ClientError);
    expect(unknown).not.toBeInstanceOf(IsolationError);
    expect(unknown).toMatchObject({ code: "invalid_limit" });
  });

  it("starts strictly after the given cursor and stays empty past the last row", async () => {
    const goalId = await addGoal(ada);
    const pauseKey = `cmd-pause-${suffix}`;
    const resumeKey = `cmd-resume-${suffix}`;
    await recordSystem(goalId, pauseKey, `hash-pause-${suffix}`, {
      phase: "paused",
      revision: 2n,
    });
    await recordSystem(goalId, resumeKey, `hash-resume-${suffix}`, {
      phase: "running",
      revision: 3n,
    });

    // The pause cursor does not hand the pause row back: the next page starts at running.
    const resumed = await readAs(
      prisma,
      sessionOf(ada),
      goalId,
      { revision: 2n, commandKey: pauseKey },
      10,
    );
    expect(resumed.rows.map((row) => [row.order, row.revision, row.op])).toEqual([
      [2, 3n, "running"],
    ]);

    // A cursor on the same revision but an earlier key still admits the running row.
    const sameRevision = await readAs(
      prisma,
      sessionOf(ada),
      goalId,
      { revision: 3n, commandKey: "a" },
      10,
    );
    expect(sameRevision.rows.map((row) => row.op)).toEqual(["running"]);

    const atEnd = await readAs(
      prisma,
      sessionOf(ada),
      goalId,
      { revision: 3n, commandKey: resumeKey },
      10,
    );
    expect(atEnd).toEqual({ rows: [], nextCursor: null });

    const past = await readAs(
      prisma,
      sessionOf(ada),
      goalId,
      { revision: 99n, commandKey: "zzz" },
      10,
    );
    expect(past).toEqual({ rows: [], nextCursor: null });
  });

  it("pages only the requested goal's rows when another goal's journal shares the database", async () => {
    const firstGoal = await addGoal(ada);
    const secondGoal = await addGoal(ada);
    await addJournalRow(firstGoal, {
      commandKey: `hist-${suffix}-a`,
      revision: 2n,
      inputHash: "h-a",
      disposition: "first-pause",
    });
    await addJournalRow(secondGoal, {
      commandKey: `hist-${suffix}-b`,
      revision: 3n,
      inputHash: "h-b",
      disposition: "second-resume",
    });
    await addJournalRow(firstGoal, {
      commandKey: `hist-${suffix}-c`,
      revision: 4n,
      inputHash: "h-c",
      disposition: "first-stop",
    });
    await addJournalRow(secondGoal, {
      commandKey: `hist-${suffix}-d`,
      revision: 5n,
      inputHash: "h-d",
      disposition: "second-start",
    });

    const page = await readAs(prisma, sessionOf(ada), firstGoal, null, 100);
    expect(page.rows.map((row) => row.op)).toEqual(["first-pause", "first-stop"]);
    // The order numbers the goal's own history, not the table the two goals share.
    expect(page.rows.map((row) => row.order)).toEqual([1, 2]);
    expect(jsonOf(page.rows)).not.toContain("second-");

    // A cursor taken from the other goal hands back none of its rows.
    const past = await readAs(
      prisma,
      sessionOf(ada),
      firstGoal,
      { revision: 5n, commandKey: `hist-${suffix}-d` },
      100,
    );
    expect(past).toEqual({ rows: [], nextCursor: null });
    expect(jsonOf(past.rows)).not.toContain("second-");
  });

  it("returns an empty page for a goal with no journal rows", async () => {
    const goalId = await addGoal(ada);
    expect(await readAs(prisma, sessionOf(ada), goalId, null, 10)).toEqual({
      rows: [],
      nextCursor: null,
    });
  });

  it("maps reason, ruleVersion and subjectRef and leaves unset ones null", async () => {
    const goalId = await addGoal(ada, { revision: 4n });
    await addJournalRow(goalId, {
      commandKey: `hist-${suffix}-a`,
      revision: 2n,
      inputHash: "h-a",
      disposition: "pause",
      subjectRef: "msg-9",
      reason: "held for review",
      ruleVersion: "v7",
    });
    await recordSystem(goalId, `cmd-resume-${suffix}`, "h-b", { phase: "running", revision: 5n });

    // The time of a row is the one the journal recorded for that decision, as the owner stored it.
    const stored = await system.goalJournal.findMany({
      where: { goalId },
      orderBy: [{ revision: "asc" }, { commandKey: "asc" }],
      select: { createdAt: true },
    });
    expect(stored).toHaveLength(2);

    // Typed against the contract, so a field that changes kind or disappears fails to compile.
    const expected: readonly GoalHistoryRow[] = [
      {
        revision: 2n,
        order: 1,
        op: "pause",
        at: stored[0]!.createdAt,
        actor: "system",
        reason: "held for review",
        ruleVersion: "v7",
        reference: "msg-9",
      },
      {
        revision: 5n,
        order: 2,
        op: "running",
        at: stored[1]!.createdAt,
        actor: "system",
        reason: null,
        ruleVersion: null,
        reference: null,
      },
    ];
    const page = await readAs(prisma, sessionOf(ada), goalId, null, 10);
    expect(page.rows).toEqual(expected);
  });

  it("keeps the member and system actor kinds distinct and readable by their member", async () => {
    const goalId = await addGoal(ada);
    await recordSystem(goalId, `cmd-pause-${suffix}`, "hash-pause", {
      phase: "paused",
      revision: 2n,
    });
    await recordAs(ada, goalId, `cmd-resume-${suffix}`, "hash-resume", {
      phase: "running",
      revision: 3n,
    });

    // The same session that sent the resume reads both rows back under its tenant context.
    const page = await readAs(prisma, sessionOf(ada), goalId, null, 10);
    expect(page.rows.map((row) => [row.actor, row.op])).toEqual([
      ["system", "paused"],
      ["member", "running"],
    ]);
  });

  it("reads committed rows from a second connection after the write commits", async () => {
    const goalId = await addGoal(ada);
    await recordAs(ada, goalId, `cmd-pause-${suffix}`, "hash-pause", {
      phase: "paused",
      revision: 2n,
    });
    await recordAs(ada, goalId, `cmd-resume-${suffix}`, "hash-resume", {
      phase: "running",
      revision: 3n,
    });

    const committed = await readAs(prisma, sessionOf(ada), goalId, null, 100);
    expect(committed.rows.map((row) => row.op)).toEqual(["paused", "running"]);

    const other = createDb(databaseUrl!);
    try {
      const fromSecondPool = await readAs(other.prisma, sessionOf(ada), goalId, null, 100);
      expect(fromSecondPool).toEqual(committed);
    } finally {
      await Promise.all([other.prisma.$disconnect(), other.pool.end()]);
    }
  });

  it("shows no rolled-back decision and keeps earlier rows", async () => {
    const goalId = await addGoal(ada);
    await recordAs(ada, goalId, `cmd-pause-${suffix}`, "hash-pause", {
      phase: "paused",
      revision: 2n,
    });
    const stopKey = `cmd-stop-${suffix}`;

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

    const page = await readAs(prisma, sessionOf(ada), goalId, null, 10);
    expect(page.rows.map((row) => row.op)).toEqual(["paused"]);
    expect(page.rows.map((row) => row.order)).toEqual([1]);
  });

  it("reads under a system context within the session's own scope and no wider", async () => {
    const goalId = await addGoal(ada, { revision: 2n });
    await addJournalRow(goalId, {
      commandKey: `hist-${suffix}-a`,
      revision: 2n,
      inputHash: `hash-${suffix}`,
      disposition: "pause",
    });

    const owner = await readAsSystem(sessionOf(ada), goalId, null, 10);
    expect(owner.rows.map((row) => row.op)).toEqual(["pause"]);

    // The session check holds under a system context too: bypassing row-level security does
    // not let another member's session read the goal's history.
    await refusalOf(readAsSystem(sessionOf(bea), goalId, null, 10));
    await refusalOf(readAsSystem(sessionOf(ada, otherSpace), goalId, null, 10));
  });

  it("carries revisions past 2^53 as bigints through rows and cursors", async () => {
    const large = 9007199254740993n;
    const goalId = await addGoal(ada, { revision: large });
    const firstKey = `hist-${suffix}-a`;
    const secondKey = `hist-${suffix}-b`;
    await addJournalRow(goalId, {
      commandKey: firstKey,
      revision: large,
      inputHash: "h-a",
      disposition: "pause",
    });
    await addJournalRow(goalId, {
      commandKey: secondKey,
      revision: large + 1n,
      inputHash: "h-b",
      disposition: "resume",
    });

    const first = await readAs(prisma, sessionOf(ada), goalId, null, 1);
    expect(first.rows[0]?.revision).toBe(large);
    expect(typeof first.rows[0]?.revision).toBe("bigint");
    expect(first.nextCursor).toEqual({ revision: large, commandKey: firstKey });

    const second = await readAs(prisma, sessionOf(ada), goalId, first.nextCursor, 1);
    expect(second.rows[0]?.revision).toBe(large + 1n);
    expect(second.rows[0]?.order).toBe(2);
    expect(second.nextCursor).toBeNull();
  });
});
