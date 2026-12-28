import { createHash, randomUUID } from "node:crypto";
import { stableJsonValue } from "@rakazo/core/node/approval-effect-key";
import { deferred } from "@rakazo/core/test-async";
import type { PoolClient } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Prisma, PrismaClient } from "../database/client.js";
import { createDb } from "../database/client.js";
import { asSystem, runAsSystem } from "../database/row-security.js";
import { IsolationError } from "../database/scope.js";
import {
  lockSpaceForContentCreation,
  SpaceDeletionInProgressError,
  SpacePausedError,
} from "../spaces/spaces.js";
import type {
  ApprovalAction,
  ApprovalCard,
  ApprovalInvalidated,
  ApprovalInvalidReason,
  ApprovalPermit,
  ApprovalVerdict,
} from "./approval-check.js";
import { databaseNowIn, validateApprovalIn } from "./approval-check.js";
import type { GoalSession } from "./scope.js";

// Needs DATABASE_URL as the runtime login, as `pnpm test:integration` provides after
// `pnpm db:migrate`. Row-level security stays on: the check runs in a system context, as the
// answer writer does, and checks the session itself.
const databaseUrl = process.env.DATABASE_URL;
const describePostgres = process.env.VERIFY_DATABASE && databaseUrl ? describe : describe.skip;

/** One deadline for every poll of a barrier, inside the transactions' 20s budget. */
const BARRIER_POLL_BUDGET_MS = 4_000;

const ACTION_ID = "a1";
const PREVIEW = "h1";
const INPUTS = ["p1@2"] as const;
const EXPIRES = new Date("2026-01-15T12:00:00.000Z");

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
type Bindings = ApprovalAction["connectionBindings"];
const requestDigest = (inputs: readonly string[], connectionBindings: Bindings) =>
  sha256(stableJsonValue({ inputs, connectionBindings }));

type Member = { userId: string; membershipId: string; threadId: string; botId: string };

describePostgres("validateApprovalIn (PostgreSQL)", () => {
  const suffix = randomUUID();
  const organization = `goal-approval-org-${suffix}`;
  const space = `goal-approval-space-${suffix}`;
  const otherSpace = `goal-approval-other-${suffix}`;
  let db: ReturnType<typeof createDb>;
  let prisma: PrismaClient;
  let system: PrismaClient;
  let ada: Member;
  let bea: Member;
  const userIds: string[] = [];
  let scenarioCount = 0;

  const addUser = async (name: string): Promise<string> => {
    const userId = `goal-approval-${name}-${suffix}`;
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
    return userId;
  };

  // A member instance in a Space with a planner bot and the member's private chat.
  const join = async (userId: string, spaceId = space): Promise<Member> => {
    const membership = await system.spaceMember.create({
      data: {
        id: randomUUID(),
        organizationId: organization,
        spaceId,
        userId,
        role: "owner",
        createdAt: new Date(),
      },
    });
    const bot = await system.bot.create({
      data: { spaceId, userId, name: "Planner", color: "blue" },
    });
    const thread = await system.thread.create({
      data: { spaceId, userId, memberBotId: bot.id, memberUserId: userId },
    });
    return { userId, membershipId: membership.id, threadId: thread.id, botId: bot.id };
  };

  // A run of the member's private chat, which a batch may name.
  const addRun = async (member: Member): Promise<string> => {
    const task = await system.task.create({
      data: {
        spaceId: space,
        botId: member.botId,
        threadId: member.threadId,
        userId: member.userId,
        prompt: "Approval check run",
        status: "queued",
      },
      select: { id: true },
    });
    const run = await system.run.create({
      data: {
        id: randomUUID(),
        spaceId: space,
        botId: member.botId,
        threadId: member.threadId,
        taskId: task.id,
        userId: member.userId,
        status: "queued",
        trigger: "user",
      },
      select: { id: true },
    });
    return run.id;
  };

  type ScenarioOptions = {
    member?: Member;
    messageId?: string;
    action?: Partial<ApprovalAction>;
    /** Frozen inputs of the stored action; the default is the one the claim carries. */
    storedInputs?: readonly string[];
    /** Request of the effect the action names; the recorded digest is then its own digest. */
    effectRequest?: Prisma.InputJsonObject | ((bindings: Bindings) => Prisma.InputJsonObject);
    expiresAt?: Date;
    runId?: string;
    withSource?: boolean;
    withSecondSource?: boolean;
  };
  type VerifyOverrides = {
    session?: GoalSession;
    card?: Partial<ApprovalCard>;
    action?: Partial<ApprovalAction>;
    dbNow?: () => Promise<Date>;
  };
  type Scenario = {
    goalId: string;
    batchId: string;
    actionId: string;
    sourceId: string;
    connectionId: string;
    member: Member;
    expiresAt: Date;
    requestHash: string;
    effectId: string | null;
    session: GoalSession;
    card: ApprovalCard;
    action: ApprovalAction;
    verify: (overrides?: VerifyOverrides) => Promise<ApprovalVerdict>;
  };

  // One goal with an open batch, a bound connected source and one pending approval action on
  // card message `messageId`. Every bound value matches the claim unless an option says otherwise.
  const scenario = async (options: ScenarioOptions = {}): Promise<Scenario> => {
    scenarioCount += 1;
    const id = `${scenarioCount}`;
    const member = options.member ?? ada;
    const goalId = `goal-approval-${id}-${suffix}`;
    const batchId = `batch-${id}-${suffix}`;
    const sourceId = `source-${id}-${suffix}`;
    const waitMessageId = options.messageId ?? `msg-${id}-${suffix}`;
    const expiresAt = options.expiresAt ?? EXPIRES;
    const inputs = options.storedInputs ?? INPUTS;
    const createConnection = (label: string) =>
      system.connection.create({
        data: {
          spaceId: space,
          userId: member.userId,
          connectorId: "mail",
          provider: "imap",
          displayName: label,
          status: "connected",
        },
        select: { id: true },
      });
    const connection = await createConnection(`Inbox ${id}`);
    const connectionBindings = [{ sourceId, bindingRef: connection.id }];
    if (options.withSecondSource) {
      const second = await createConnection(`Second inbox ${id}`);
      // Put the second source first in the frozen array, opposite the SQL source order.
      connectionBindings.unshift({ sourceId: `${sourceId}-second`, bindingRef: second.id });
    }
    const request =
      typeof options.effectRequest === "function"
        ? options.effectRequest(connectionBindings)
        : options.effectRequest && { ...options.effectRequest, connectionBindings };
    let runId = options.runId ?? null;
    let effectId: string | null = null;
    if (request) {
      // The effect is a record of the batch's own run, as the action's trigger requires.
      runId ??= await addRun(member);
      effectId = (
        await system.externalEffect.create({
          data: {
            spaceId: space,
            runId,
            kind: "send",
            idempotencyKey: randomUUID(),
            status: "pending",
            request,
          },
          select: { id: true },
        })
      ).id;
    }
    const requestHash = request
      ? sha256(stableJsonValue(request))
      : requestDigest(inputs, connectionBindings);
    await system.goal.create({
      data: {
        id: goalId,
        spaceId: space,
        ownerId: member.userId,
        membershipId: member.membershipId,
        botId: member.botId,
        threadId: member.threadId,
        creationKey: `k-${goalId}`,
        creationHash: `hash-${goalId}`,
        instructionRef: `instruction-${goalId}`,
        policyRef: `policy-${goalId}`,
        generation: 3n,
        grantEpoch: 4n,
      },
    });
    await system.goalBatch.create({
      data: { goalId, batchId, runId, generation: 3n, state: "open" },
    });
    if (options.withSource !== false) {
      for (const binding of connectionBindings) {
        await system.goalSource.create({
          data: {
            goalId,
            ...binding,
            epoch: 5n,
            mode: "append",
            enabled: true,
          },
        });
      }
    }
    await system.goalAction.create({
      data: {
        goalId,
        actionId: ACTION_ID,
        batchId,
        effectId,
        requestHash,
        intentRef: PREVIEW,
        grantEpoch: 4n,
        connectionVersion: 5n,
        expiresAt,
        waitMessageId,
        state: "pending",
      },
    });
    const session: GoalSession = { userId: member.userId, spaceId: space };
    const card: ApprovalCard = {
      member: member.membershipId,
      messageId: waitMessageId,
      actionId: ACTION_ID,
      previewDigest: PREVIEW,
    };
    const action: ApprovalAction = {
      inputs: [...inputs],
      connectionBindings,
      generation: "3",
      grantEpoch: "4",
      connectionVersion: "5",
      ...options.action,
    };
    const defaultNow = () => new Date(expiresAt.getTime() - 1000);
    const verify = (overrides: VerifyOverrides = {}) => {
      const claimed = overrides.card ? { ...card, ...overrides.card } : card;
      const frozen = overrides.action ? { ...action, ...overrides.action } : action;
      const who = overrides.session ?? session;
      const dbNow = overrides.dbNow ?? (async () => defaultNow());
      return system.$transaction((tx) => validateApprovalIn(tx, who, claimed, frozen, dbNow), {
        timeout: 20_000,
      });
    };
    return {
      goalId,
      batchId,
      actionId: ACTION_ID,
      sourceId,
      connectionId: connection.id,
      member,
      expiresAt,
      requestHash,
      effectId,
      session,
      card,
      action,
      verify,
    };
  };

  const expectInvalid = (
    verdict: ApprovalVerdict,
    expected: ApprovalInvalidReason,
    label?: string,
  ): ApprovalInvalidated => {
    expect(Object.isFrozen(verdict), label).toBe(true);
    expect(verdict, label).toEqual({ outcome: "invalidated", reason: expected });
    if (verdict.outcome !== "invalidated") throw new Error("expected an invalidated verdict");
    return verdict;
  };

  const expectPermit = (verdict: ApprovalVerdict, label?: string): ApprovalPermit => {
    if (verdict.outcome !== "permit") {
      throw new Error(`${label ?? "the verdict"} was invalidated: ${verdict.reason}`);
    }
    return verdict;
  };

  const settle = (work: Promise<unknown>): Promise<unknown> =>
    work.then(
      () => undefined,
      (error: unknown) => error,
    );

  // Every row the check reads, read on a second transaction, to show it wrote nothing.
  const snapshotIn = async (tx: Prisma.TransactionClient, s: Scenario) => ({
    goal: await tx.goal.findUnique({ where: { id: s.goalId } }),
    batch: await tx.goalBatch.findUnique({
      where: { goalId_batchId: { goalId: s.goalId, batchId: s.batchId } },
    }),
    action: await tx.goalAction.findUnique({
      where: { goalId_actionId: { goalId: s.goalId, actionId: s.actionId } },
    }),
    sources: await tx.goalSource.findMany({
      where: { goalId: s.goalId },
      orderBy: { sourceId: "asc" },
    }),
    connection: await tx.connection.findUnique({ where: { id: s.connectionId } }),
  });
  const snapshot = (s: Scenario) =>
    system.$transaction((tx) => snapshotIn(tx, s), { timeout: 20_000 });

  // A raw client whose session keeps the system settings, so it can lock protected rows.
  const barrierClient = (what: string) =>
    runAsSystem(`test barrier: ${what}`, () => db.pool.connect());

  // Keeps a rejection from going unhandled while the test waits on a barrier.
  const track = <T>(work: Promise<T>): Promise<T> => {
    work.catch(() => undefined);
    return work;
  };

  const backendPid = async (client: PoolClient): Promise<number> => {
    const { rows } = await client.query<{ pid: number }>("SELECT pg_backend_pid() AS pid");
    return rows[0]!.pid;
  };

  // Waits until PostgreSQL itself shows a session waiting for a lock `holder` holds.
  const waitForBlockedOn = async (holder: number, what: string, deadline: number) => {
    const monitor = await db.pool.connect();
    try {
      await vi.waitFor(
        async () => {
          const { rows } = await monitor.query(
            "SELECT pid FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND pg_blocking_pids(pid) @> ARRAY[$1::int]",
            [holder],
          );
          if (!rows[0]) {
            throw new Error(`timed out waiting for ${what} to block on backend ${holder}`);
          }
        },
        { interval: 100, timeout: Math.max(0, deadline - performance.now()) },
      );
    } finally {
      monitor.release();
    }
  };

  // Runs a `NOWAIT` probe: true when another transaction holds the row, and a
  // failure for any other reason, so a refused probe never hides a broken query.
  const lockRefused = async (client: PoolClient, query: string, params: unknown[]) => {
    const failure: unknown = await settle(client.query(query, params));
    if (failure === undefined) return false;
    expect(failure, `${query} failed for another reason`).toMatchObject({ code: "55P03" });
    return true;
  };

  // Waits until `work` waits for a lock `holder` holds; a check that ends first fails the wait
  // with its own failure.
  const waitForLockWait = <T>(work: Promise<T>, holder: number, what: string) =>
    Promise.race([
      waitForBlockedOn(holder, what, performance.now() + BARRIER_POLL_BUDGET_MS),
      work.then(() => {
        throw new Error(`${what} ended before it waited for the lock`);
      }),
    ]);

  beforeAll(async () => {
    db = createDb(databaseUrl!);
    prisma = db.prisma;
    system = asSystem(prisma);
    await system.organization.create({
      data: { id: organization, name: "Goal approval", slug: organization, createdAt: new Date() },
    });
    await system.space.create({ data: { id: space, organizationId: organization, name: "Goals" } });
    await system.space.create({
      data: { id: otherSpace, organizationId: organization, name: "Other" },
    });
    ada = await join(await addUser("ada"));
    bea = await join(await addUser("bea"));
    await join(ada.userId, otherSpace);
  });

  afterAll(async () => {
    if (!prisma) return;
    try {
      await system.goal.deleteMany({ where: { spaceId: { in: [space, otherSpace] } } });
      await system.connection.deleteMany({ where: { spaceId: { in: [space, otherSpace] } } });
      await system.run.deleteMany({ where: { spaceId: { in: [space, otherSpace] } } });
      await system.task.deleteMany({ where: { spaceId: { in: [space, otherSpace] } } });
      await system.organization.deleteMany({ where: { id: organization } });
      await system.user.deleteMany({ where: { id: { in: userIds } } });
    } finally {
      await prisma.$disconnect();
      await db.pool.end();
    }
  });

  it("permits a matching pending approval with every bound field checked", async () => {
    const claimedInputs = ["p1@2"];
    const s = await scenario({ messageId: "msg1", action: { inputs: claimedInputs } });
    const beforeDeadline = new Date(s.expiresAt.getTime() - 1);
    const claimBefore = JSON.stringify({ card: s.card, action: s.action });

    const verdict = await s.verify({ dbNow: async () => beforeDeadline });
    const expected: ApprovalPermit = {
      outcome: "permit",
      goalId: s.goalId,
      batchId: s.batchId,
      runId: null,
      actionId: s.actionId,
      memberId: s.member.membershipId,
      threadId: s.member.threadId,
      messageId: "msg1",
      inputs: ["p1@2"],
      requestHash: sha256(
        `{"connectionBindings":[{"bindingRef":"${s.connectionId}","sourceId":"${s.sourceId}"}],"inputs":["p1@2"]}`,
      ),
      previewDigest: PREVIEW,
      generation: 3n,
      grantEpoch: 4n,
      connectionVersion: 5n,
      expiresAt: EXPIRES,
      decidedAt: beforeDeadline,
    };
    expect(verdict).toEqual(expected);
    const permit = expectPermit(verdict);
    expect(Object.isFrozen(permit)).toBe(true);
    expect(Object.isFrozen(permit.inputs)).toBe(true);
    expect(permit.decidedAt).not.toBe(beforeDeadline);

    // The claim is not changed or frozen by the check, and the permit carries its own inputs.
    expect(JSON.stringify({ card: s.card, action: s.action })).toBe(claimBefore);
    expect(() => claimedInputs.push("p2@2")).not.toThrow();
    expect(permit.inputs).toEqual(["p1@2"]);
  });

  it("permits with the real database clock from databaseNowIn and reports the batch run", async () => {
    const runId = await addRun(ada);
    const s = await scenario({ runId, expiresAt: new Date(Date.now() + 60 * 60 * 1000) });
    const seen = await system.$transaction(
      async (tx) => {
        const readClock = databaseNowIn(tx);
        const [before] = await tx.$queryRaw<Array<{ at: Date }>>`
          SELECT clock_timestamp() AS at
        `;
        const initial = await readClock();
        const verdict = await validateApprovalIn(tx, s.session, s.card, s.action, readClock);
        const [after] = await tx.$queryRaw<Array<{ at: Date }>>`
          SELECT clock_timestamp() AS at
        `;
        const latest = await readClock();
        return { verdict, before: before!.at, initial, after: after!.at, latest };
      },
      { timeout: 20_000 },
    );
    const permit = expectPermit(seen.verdict);
    expect(permit.runId).toBe(runId);
    expect(permit.decidedAt).toBeInstanceOf(Date);
    expect(seen.initial.getTime()).toBeGreaterThanOrEqual(seen.before.getTime());
    expect(permit.decidedAt.getTime()).toBeGreaterThanOrEqual(seen.initial.getTime());
    expect(permit.decidedAt.getTime()).toBeLessThanOrEqual(seen.after.getTime());
    expect(seen.latest.getTime()).toBeGreaterThanOrEqual(seen.after.getTime());
  });

  it.each(["UTC", "Asia/Shanghai", "America/Los_Angeles"])(
    "compares the database clock and stored deadline on the same basis in %s",
    async (zone) => {
      const url = new URL(databaseUrl!);
      url.searchParams.set("options", `-c timezone=${zone}`);
      const zoned = createDb(url.href);
      try {
        const zonedSystem = asSystem(zoned.prisma);
        const [server] = await zonedSystem.$queryRaw<Array<{ at: Date }>>`
          SELECT clock_timestamp() AT TIME ZONE 'UTC' AS at
        `;
        const expiresSoon = new Date(server!.at.getTime() + 60 * 60 * 1000);
        const alreadyExpired = new Date(server!.at.getTime() - 60 * 60 * 1000);
        const verify = async (expiresAt: Date) => {
          const s = await scenario({ expiresAt });
          return zonedSystem.$transaction(async (tx) => {
            const [session] = await tx.$queryRaw<Array<{ name: string }>>`
              SELECT current_setting('TimeZone') AS name
            `;
            expect(session?.name).toBe(zone);
            return validateApprovalIn(tx, s.session, s.card, s.action, databaseNowIn(tx));
          });
        };

        expectInvalid(await verify(alreadyExpired), "expired");
        const permit = expectPermit(await verify(expiresSoon));
        expect(permit.expiresAt).toEqual(expiresSoon);
        expect(permit.decidedAt.getTime()).toBeGreaterThanOrEqual(server!.at.getTime());
        expect(permit.decidedAt.getTime()).toBeLessThan(expiresSoon.getTime());
      } finally {
        await zoned.prisma.$disconnect();
        await zoned.pool.end();
      }
    },
  );

  it("returns invalidated card_unknown when no action waits on the card message", async () => {
    const s = await scenario();
    expectInvalid(
      await s.verify({ card: { messageId: `no-such-card-${suffix}` } }),
      "card_unknown",
    );
  });

  it("returns invalidated card_mismatch when the card names another action", async () => {
    const s = await scenario();
    expectInvalid(await s.verify({ card: { actionId: "a2" } }), "card_mismatch");
  });

  // An update cannot change a frozen binding. Replace the row under the same key
  // after the unlocked card lookup, while the check waits for the Space lock.
  const replaceDuringLookup = async (
    s: Scenario,
    change: { waitMessageId: string } | { batchId: string },
  ) => {
    const holder = await barrierClient("card lookup");
    try {
      await holder.query("BEGIN");
      await holder.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [space]);
      const pid = await backendPid(holder);
      const checking = track(s.verify());
      await waitForLockWait(checking, pid, "the check after card lookup");
      await system.$transaction(async (tx) => {
        const original = await tx.goalAction.delete({
          where: { goalId_actionId: { goalId: s.goalId, actionId: s.actionId } },
        });
        await tx.goalAction.create({ data: { ...original, ...change } });
      });
      await holder.query("COMMIT");
      return await checking;
    } finally {
      await holder.query("ROLLBACK").catch(() => undefined);
      holder.release();
    }
  };

  it("rejects a replacement card on the same action while waiting for the Space lock", async () => {
    const s = await scenario();
    expectInvalid(await replaceDuringLookup(s, { waitMessageId: randomUUID() }), "card_mismatch");
  });

  it("rechecks the batch of the locked action after the card lookup", async () => {
    const s = await scenario();
    const batchId = "closed-batch";
    await system.goalBatch.create({
      data: { goalId: s.goalId, batchId, generation: 3n, state: "closed" },
    });
    const verdict = await replaceDuringLookup(s, { batchId });
    expectInvalid(await s.verify(), "batch_changed", "a fresh lookup of the same action");
    expectInvalid(verdict, "batch_changed", "while waiting for the Space lock");
  });

  // The scope check reads the goal without its lock. A writer that holds the goal row while the
  // check waits for it can rebind the goal: the locked read must not carry the earlier scope on.
  const rebindWhileWaitingForGoal = async (change: string, params: unknown[]) => {
    const s = await scenario();
    const holder = await barrierClient("goal lock");
    try {
      await holder.query("BEGIN");
      await holder.query('SELECT "id" FROM "goals" WHERE "id" = $1 FOR UPDATE', [s.goalId]);
      const pid = await backendPid(holder);
      const checking = track(s.verify());
      await waitForLockWait(checking, pid, "the check at the goal lock");
      await holder.query(change, [s.goalId, ...params]);
      await holder.query("COMMIT");
      expect(await settle(checking), change).toBeInstanceOf(IsolationError);
      expect(await settle(s.verify()), "a fresh check").toBeInstanceOf(IsolationError);
    } finally {
      await holder.query("ROLLBACK").catch(() => undefined);
      holder.release();
    }
  };

  it("refuses a goal unbound from its chat while the check waited for the goal lock", async () => {
    await rebindWhileWaitingForGoal('UPDATE "goals" SET "threadId" = NULL WHERE "id" = $1', []);
  });

  it("refuses a goal moved to another member while the check waited for the goal lock", async () => {
    await rebindWhileWaitingForGoal(
      'UPDATE "goals" SET "ownerId" = $2, "membershipId" = $3, "threadId" = $4, "botId" = $5 WHERE "id" = $1',
      [bea.userId, bea.membershipId, bea.threadId, bea.botId],
    );
  });

  it("returns invalidated not_pending for an approved, denied or expired action", async () => {
    for (const state of ["approved", "denied", "expired"] as const) {
      const s = await scenario();
      await system.goalAction.update({
        where: { goalId_actionId: { goalId: s.goalId, actionId: s.actionId } },
        data: { state },
      });
      expectInvalid(await s.verify(), "not_pending", state);
    }
  });

  it("returns invalidated member_changed when the card names another member instance", async () => {
    const s = await scenario();
    expectInvalid(await s.verify({ card: { member: bea.membershipId } }), "member_changed");
    expectInvalid(await s.verify({ card: { member: `member-${suffix}` } }), "member_changed");
  });

  it("returns invalidated preview_changed when the digest differs from the frozen preview", async () => {
    const s = await scenario();
    expectInvalid(await s.verify({ card: { previewDigest: "h2" } }), "preview_changed");
  });

  it("returns invalidated inputs_changed for any change to the frozen input revision set", async () => {
    const cases: Array<[string, readonly string[], readonly string[]]> = [
      ["another version", ["p1@2"], ["p1@3"]],
      ["another entry", ["p1@2"], ["p2@2"]],
      ["another order", ["p1@2", "p2@2"], ["p2@2", "p1@2"]],
      ["an added entry", ["p1@2"], ["p1@2", "p2@2"]],
      ["a removed entry", ["p1@2", "p2@2"], ["p1@2"]],
    ];
    for (const [label, stored, claimed] of cases) {
      const s = await scenario({ storedInputs: stored, action: { inputs: claimed } });
      expectInvalid(await s.verify(), "inputs_changed", label);
    }
  });

  // The request the action's bound effect sends: a recipient, a quote and an attachment revision.
  const BOUND_REQUEST = {
    destination: "room-a",
    quote: { micros: "10", currency: "USD" },
    attachments: ["p1@2"],
  };

  it("permits a bound effect whose request still hashes to the recorded digest", async () => {
    const s = await scenario({ effectRequest: BOUND_REQUEST });
    const verdict = expectPermit(await s.verify(), "a bound effect");
    expect(verdict.requestHash).toBe(s.requestHash);
    expect(verdict.inputs).toEqual([...INPUTS]);
  });

  it.each([false, true])("permits multiple frozen bindings (effect bound: %s)", async (bound) => {
    const s = await scenario({
      withSecondSource: true,
      effectRequest: bound ? BOUND_REQUEST : undefined,
    });
    expectPermit(await s.verify());
    const connectionBindings = [...s.action.connectionBindings].reverse();
    const reordered = await s.verify({ action: { connectionBindings } });
    if (bound) expectPermit(reordered);
    else expectInvalid(reordered, "inputs_changed");
  });

  it("rejects missing or malformed frozen connection bindings", async () => {
    const s = await scenario({ effectRequest: BOUND_REQUEST });
    const [binding] = s.action.connectionBindings;
    const malformed: Array<[string, unknown]> = [
      ["missing", undefined],
      ["not an array", binding],
      ["empty", []],
      ["null entry", [null]],
      ["primitive entry", ["binding"]],
      ["duplicate sourceId", [binding, { ...binding, bindingRef: "another" }]],
      ["non-string sourceId", [{ ...binding, sourceId: 42 }]],
      ["non-string bindingRef", [{ ...binding, bindingRef: 42 }]],
      ["empty sourceId", [{ ...binding, sourceId: "" }]],
      ["blank bindingRef", [{ ...binding, bindingRef: " " }]],
    ];
    for (const [label, connectionBindings] of malformed) {
      expectInvalid(
        await s.verify({ action: { connectionBindings: connectionBindings as Bindings } }),
        "connection_changed",
        label,
      );
    }
  });

  it("rejects extra, missing or replaced bindings for enabled sources", async () => {
    const s = await scenario({ effectRequest: BOUND_REQUEST, withSecondSource: true });
    const [second, first] = s.action.connectionBindings;
    const verifyBindings = (connectionBindings: Bindings) =>
      s.verify({ action: { connectionBindings } });
    expectInvalid(await verifyBindings([first!]), "connection_changed", "missing enabled source");
    expectInvalid(
      await verifyBindings([...s.action.connectionBindings, { ...first!, sourceId: "unknown" }]),
      "connection_changed",
      "extra unknown source",
    );
    expectInvalid(
      await verifyBindings([second!, { ...first!, bindingRef: second!.bindingRef }]),
      "connection_changed",
      "action claims a different bindingRef at the same epoch",
    );
    await system.goalSource.update({
      where: { goalId_sourceId: { goalId: s.goalId, sourceId: second!.sourceId } },
      data: { enabled: false },
    });
    expectInvalid(await s.verify(), "connection_changed", "extra disabled source");
  });

  it.each([false, true])("rejects a same-epoch source rebind (effect bound: %s)", async (bound) => {
    const s = await scenario({
      withSecondSource: true,
      effectRequest: bound ? BOUND_REQUEST : undefined,
    });
    expectPermit(await s.verify());
    const replacement = s.action.connectionBindings[0]!.bindingRef;
    await system.$transaction(async (tx) => {
      await lockSpaceForContentCreation(tx, s.session);
      expect(
        await tx.$executeRaw`
        UPDATE "goal_sources" SET "bindingRef" = ${replacement}
        WHERE "goalId" = ${s.goalId} AND "sourceId" = ${s.sourceId} AND "epoch" = 5
      `,
      ).toBe(1);
    });
    expectInvalid(await s.verify(), "connection_changed");
    const connectionBindings = s.action.connectionBindings.map((binding) =>
      binding.sourceId === s.sourceId ? { ...binding, bindingRef: replacement } : binding,
    );
    expectInvalid(
      await s.verify({ action: { connectionBindings } }),
      bound ? "connection_changed" : "inputs_changed",
      "the updated bindings match current sources but differ from the frozen request",
    );
  });

  it("rejects a same-epoch source replacement even when the action names the new source", async () => {
    const s = await scenario({ effectRequest: BOUND_REQUEST });
    expectPermit(await s.verify());
    const sourceId = "replacement-source";
    const connectionBindings = [{ sourceId, bindingRef: s.connectionId }];
    expectInvalid(await s.verify({ action: { connectionBindings } }), "connection_changed");
    await system.$transaction(async (tx) => {
      await lockSpaceForContentCreation(tx, s.session);
      expect(
        await tx.$executeRaw`
        UPDATE "goal_sources" SET "sourceId" = ${sourceId}
        WHERE "goalId" = ${s.goalId} AND "sourceId" = ${s.sourceId} AND "epoch" = 5
      `,
      ).toBe(1);
    });
    expectInvalid(await s.verify(), "connection_changed");
    expectInvalid(await s.verify({ action: { connectionBindings } }), "connection_changed");
  });

  it.each([
    ["missing", () => ({ attachments: ["p1@2"] })],
    [
      "nested only",
      (bindings: Bindings) => ({ ...BOUND_REQUEST, args: { connectionBindings: bindings } }),
    ],
    ["empty", () => ({ ...BOUND_REQUEST, connectionBindings: [] })],
    ["non-array", () => ({ ...BOUND_REQUEST, connectionBindings: {} })],
    [
      "too few",
      (bindings: Bindings) => ({ ...BOUND_REQUEST, connectionBindings: bindings.slice(0, 1) }),
    ],
    [
      "extra",
      (bindings: Bindings) => ({
        ...BOUND_REQUEST,
        connectionBindings: [...bindings, { sourceId: "extra", bindingRef: "another" }],
      }),
    ],
    [
      "duplicate",
      (bindings: Bindings) => ({
        ...BOUND_REQUEST,
        connectionBindings: [bindings[0]!, bindings[0]!],
      }),
    ],
    [
      "malformed",
      (bindings: Bindings) => ({
        ...BOUND_REQUEST,
        connectionBindings: [bindings[0]!, { ...bindings[1], bindingRef: 42 }],
      }),
    ],
  ] as const)("rejects %s bindings in the stored effect request", async (_label, effectRequest) => {
    const s = await scenario({ effectRequest, withSecondSource: true });
    expectInvalid(await s.verify(), "connection_changed");
  });

  it("returns invalidated inputs_changed when the request the bound effect sends is replaced", async () => {
    const s = await scenario({ effectRequest: BOUND_REQUEST });
    const effectId = s.effectId ?? "";
    const replaced: Array<[string, Prisma.InputJsonObject]> = [
      ["the recipient", { ...BOUND_REQUEST, destination: "room-b" }],
      ["the quote", { ...BOUND_REQUEST, quote: { micros: "20", currency: "USD" } }],
      ["the attachment", { ...BOUND_REQUEST, attachments: ["p1@3"] }],
      ["a field nobody approved", { ...BOUND_REQUEST, note: "added" }],
    ];
    for (const [label, request] of replaced) {
      await system.externalEffect.update({
        where: { id: effectId },
        data: { request: { ...request, connectionBindings: s.action.connectionBindings } },
      });
      expectInvalid(await s.verify(), "inputs_changed", label);
    }
    await system.externalEffect.update({
      where: { id: effectId },
      data: { request: { ...BOUND_REQUEST, connectionBindings: s.action.connectionBindings } },
    });
    expectPermit(await s.verify(), "the request put back");
  });

  it("returns invalidated inputs_changed when the bound request lacks a named input revision", async () => {
    const s = await scenario({ effectRequest: BOUND_REQUEST });
    expectInvalid(
      await s.verify({ action: { inputs: ["p1@3"] } }),
      "inputs_changed",
      "a revision the request does not carry",
    );
    expectInvalid(
      await s.verify({ action: { inputs: ["p1@2", "p1@3"] } }),
      "inputs_changed",
      "one revision more than the request carries",
    );
    expectPermit(await s.verify(), "the revision the request carries");
  });

  it("returns invalidated inputs_changed when the claim drops a revision a bound request names", async () => {
    const s = await scenario({
      storedInputs: ["p1@2", "p2@4"],
      effectRequest: { ...BOUND_REQUEST, attachments: ["p1@2", "p2@4"] },
    });
    expectInvalid(
      await s.verify({ action: { inputs: ["p1@2"] } }),
      "inputs_changed",
      "one of the two revisions the request names",
    );
    expectInvalid(
      await s.verify({ action: { inputs: ["p2@4"] } }),
      "inputs_changed",
      "the other revision alone",
    );
    expectInvalid(
      await s.verify({ action: { inputs: ["p1@2", "p1@2"] } }),
      "inputs_changed",
      "a revision claimed twice in place of the missing one",
    );
    expectInvalid(
      await s.verify({ action: { inputs: ["p1@2", "p2@4", "p1@2"] } }),
      "inputs_changed",
      "a revision claimed twice beside the complete set",
    );
    expectPermit(
      await s.verify({ action: { inputs: ["p2@4", "p1@2"] } }),
      "the complete set, in any order",
    );
  });

  it("reads input revisions only from the fields that name inputs", async () => {
    const s = await scenario({
      effectRequest: {
        ...BOUND_REQUEST,
        args: { artifact: "Report Q3.pdf@3" },
        recipients: [{ id: "team-1", label: "Team@2" }],
        body: "Attached report@2",
        reference: "p1@9007199254740992",
      },
    });
    expectInvalid(await s.verify(), "inputs_changed", "the artifact revision the claim drops");
    expectInvalid(
      await s.verify({ action: { inputs: ["p1@2", "Team@2"] } }),
      "inputs_changed",
      "a recipient's label is not an input",
    );
    expectInvalid(
      await s.verify({ action: { inputs: ["p1@2", "report@2"] } }),
      "inputs_changed",
      "free text is not an input",
    );
    expectPermit(
      await s.verify({ action: { inputs: ["Report Q3.pdf@3", "p1@2"] } }),
      "the revisions under attachments and artifact, in any order",
    );
  });

  it("reads an artifact name with an at sign as one revision, as the preview does", async () => {
    const s = await scenario({
      effectRequest: { ...BOUND_REQUEST, artifact: "draft@team@2" },
    });
    expectInvalid(
      await s.verify(),
      "inputs_changed",
      "the artifact revision left out of the claim",
    );
    expectPermit(
      await s.verify({ action: { inputs: ["p1@2", "draft@team@2"] } }),
      "the artifact revision with an at sign in its name",
    );
  });

  it.each([false, true])(
    "refuses a bare content reference outside a group card (bound: %s)",
    async (bound) => {
      const inputs = [`sha256:${sha256("brief")}`];
      const s = await scenario({
        storedInputs: inputs,
        ...(bound && { effectRequest: { inputs } }),
      });
      expectInvalid(await s.verify(), "inputs_changed");
    },
  );

  it("returns invalidated inputs_changed when an input field holds something that is not a revision", async () => {
    const s = await scenario({
      effectRequest: { ...BOUND_REQUEST, attachments: ["p1@2", "draft"] },
    });
    expectInvalid(
      await s.verify({ action: { inputs: ["p1@2", "draft"] } }),
      "inputs_changed",
      "an input that is not a revision",
    );
    expectInvalid(
      await s.verify({ action: { inputs: ["p1@2"] } }),
      "inputs_changed",
      "the revision beside it",
    );

    const beyond = await scenario({
      effectRequest: { ...BOUND_REQUEST, attachments: ["p1@2", "p1@9007199254740992"] },
    });
    expectInvalid(
      await beyond.verify({ action: { inputs: ["p1@2", "p1@9007199254740992"] } }),
      "inputs_changed",
      "an input whose version is past the safe integer range",
    );
  });

  it("returns invalidated inputs_changed when the bound effect is deleted", async () => {
    const s = await scenario({ effectRequest: BOUND_REQUEST });
    await system.externalEffect.delete({ where: { id: s.effectId ?? "" } });
    expect(
      (
        await system.goalAction.findUniqueOrThrow({
          where: { goalId_actionId: { goalId: s.goalId, actionId: s.actionId } },
        })
      ).effectId,
      "the action no longer names an effect",
    ).toBeNull();
    expectInvalid(await s.verify(), "inputs_changed", "no effect carries the frozen request");
  });

  it("holds the bound effect row until the transaction ends", async () => {
    const s = await scenario({ effectRequest: BOUND_REQUEST });
    const entered = deferred();
    const release = deferred();
    const validating = track(
      system.$transaction(
        async (tx) => {
          const verdict = await validateApprovalIn(
            tx,
            s.session,
            s.card,
            s.action,
            async () => new Date(s.expiresAt.getTime() - 1000),
          );
          entered.resolve();
          await release.promise;
          return verdict;
        },
        { timeout: 20_000 },
      ),
    );
    await Promise.race([
      entered.promise,
      validating.then(() => {
        throw new Error("the check ended before it held its locks");
      }),
    ]);
    const probe = await barrierClient("effect lock probe");
    try {
      expect(
        await lockRefused(
          probe,
          'SELECT 1 FROM "external_effects" WHERE "id" = $1 FOR NO KEY UPDATE NOWAIT',
          [s.effectId],
        ),
        "the bound effect row is held",
      ).toBe(true);
    } finally {
      probe.release();
      release.resolve();
    }
    expectPermit(await validating, "after the check ends");
  });

  it("returns invalidated generation_changed when the claim, goal or batch generation differs", async () => {
    const claimed = await scenario();
    expectInvalid(await claimed.verify({ action: { generation: "4" } }), "generation_changed");

    const goal = await scenario();
    await system.goal.update({ where: { id: goal.goalId }, data: { generation: 4n } });
    expectInvalid(await goal.verify(), "generation_changed", "goal generation");

    const batch = await scenario();
    await system.goalBatch.update({
      where: { goalId_batchId: { goalId: batch.goalId, batchId: batch.batchId } },
      data: { generation: 4n },
    });
    expectInvalid(await batch.verify(), "generation_changed", "batch generation");
  });

  it("returns invalidated grant_changed when the claim or the goal's grant epoch differs", async () => {
    const claimed = await scenario();
    expectInvalid(await claimed.verify({ action: { grantEpoch: "5" } }), "grant_changed");

    const goal = await scenario();
    await system.goal.update({ where: { id: goal.goalId }, data: { grantEpoch: 5n } });
    expectInvalid(await goal.verify(), "grant_changed", "goal grant epoch");
  });

  it("rejects an old card after revoke and regrant, while a new action under the new epoch permits", async () => {
    const s = await scenario();
    await system.goal.update({ where: { id: s.goalId }, data: { grantEpoch: 5n } });
    await system.goal.update({ where: { id: s.goalId }, data: { grantEpoch: 6n } });
    expectInvalid(await s.verify(), "grant_changed", "the old card");
    // Even carrying the regranted epoch, the old action is frozen at its own epoch.
    expectInvalid(await s.verify({ action: { grantEpoch: "6" } }), "grant_changed", "relabelled");

    const waitMessageId = `msg-${suffix}-regranted`;
    await system.goalAction.create({
      data: {
        goalId: s.goalId,
        actionId: "a2",
        batchId: s.batchId,
        requestHash: s.requestHash,
        intentRef: PREVIEW,
        grantEpoch: 6n,
        connectionVersion: 5n,
        expiresAt: s.expiresAt,
        waitMessageId,
        state: "pending",
      },
    });
    const verdict = await s.verify({
      card: { messageId: waitMessageId, actionId: "a2" },
      action: { grantEpoch: "6" },
    });
    const permit = expectPermit(verdict);
    expect(permit.grantEpoch).toBe(6n);
    expect(permit.actionId).toBe("a2");
    expect(permit.messageId).toBe(waitMessageId);
  });

  it("returns invalidated connection_changed when the claim, source binding or connection state differs", async () => {
    const claimed = await scenario();
    expectInvalid(
      await claimed.verify({ action: { connectionVersion: "6" } }),
      "connection_changed",
      "claim",
    );

    const rebound = await scenario();
    await system.goalSource.update({
      where: { goalId_sourceId: { goalId: rebound.goalId, sourceId: rebound.sourceId } },
      data: { epoch: 6n },
    });
    expectInvalid(await rebound.verify(), "connection_changed", "source epoch");
    expectInvalid(
      await rebound.verify({ action: { connectionVersion: "6" } }),
      "connection_changed",
      "the action still carries the original connection version",
    );

    const disabled = await scenario();
    await system.goalSource.update({
      where: { goalId_sourceId: { goalId: disabled.goalId, sourceId: disabled.sourceId } },
      data: { enabled: false },
    });
    expectInvalid(await disabled.verify(), "connection_changed", "disabled source");

    const unsourced = await scenario({ withSource: false });
    expectInvalid(await unsourced.verify(), "connection_changed", "no enabled source");

    const offline = await scenario();
    await system.connection.update({
      where: { id: offline.connectionId },
      data: { status: "disconnected" },
    });
    expectInvalid(await offline.verify(), "connection_changed", "disconnected connection");

    const otherMembers = await system.connection.create({
      data: {
        spaceId: space,
        userId: bea.userId,
        connectorId: "mail",
        provider: "imap",
        displayName: "Another member's inbox",
        status: "connected",
      },
      select: { id: true },
    });
    const foreign = await scenario({
      effectRequest: ([binding]) => ({
        ...BOUND_REQUEST,
        connectionBindings: [{ ...binding, bindingRef: otherMembers.id }],
      }),
    });
    await system.goalSource.update({
      where: { goalId_sourceId: { goalId: foreign.goalId, sourceId: foreign.sourceId } },
      data: { bindingRef: otherMembers.id },
    });
    expectInvalid(
      await foreign.verify({
        action: {
          connectionBindings: [{ sourceId: foreign.sourceId, bindingRef: otherMembers.id }],
        },
      }),
      "connection_changed",
      "a connected connection of another member of the Space",
    );
  });

  it("checks every enabled source of the goal", async () => {
    const s = await scenario({ effectRequest: BOUND_REQUEST, withSecondSource: true });
    const [second] = s.action.connectionBindings;
    const key = { goalId_sourceId: { goalId: s.goalId, sourceId: second!.sourceId } };
    expectPermit(await s.verify());

    // A disabled source is not used, whatever its epoch or connection state.
    const inactive = await scenario({
      effectRequest: (bindings) => ({ ...BOUND_REQUEST, connectionBindings: bindings.slice(1) }),
      withSecondSource: true,
    });
    const [inactiveSecond, inactiveFirst] = inactive.action.connectionBindings;
    await system.goalSource.update({
      where: { goalId_sourceId: { goalId: inactive.goalId, sourceId: inactiveSecond!.sourceId } },
      data: { enabled: false, epoch: 6n },
    });
    await system.connection.update({
      where: { id: inactiveSecond!.bindingRef },
      data: { status: "disconnected" },
    });
    expectPermit(
      await inactive.verify({ action: { connectionBindings: [inactiveFirst!] } }),
      "with the second source disabled and omitted from the frozen bindings",
    );

    // An enabled source at another epoch invalidates the claim.
    await system.goalSource.update({ where: key, data: { epoch: 6n } });
    expectInvalid(await s.verify(), "connection_changed", "second source epoch");

    // At the claimed epoch but with a connection no longer connected, it invalidates too.
    await system.goalSource.update({ where: key, data: { epoch: 5n } });
    await system.connection.update({
      where: { id: second!.bindingRef },
      data: { status: "disconnected" },
    });
    expectInvalid(await s.verify(), "connection_changed", "second connection");
  });

  it("returns invalidated batch_changed when the action's batch is no longer open", async () => {
    for (const state of ["closed", "aborted"] as const) {
      const s = await scenario();
      await system.goalBatch.update({
        where: { goalId_batchId: { goalId: s.goalId, batchId: s.batchId } },
        data: { state },
      });
      expectInvalid(await s.verify(), "batch_changed", state);
    }
  });

  it("judges expiry at the deadline, with the millisecond before it still permitting", async () => {
    const s = await scenario();
    const before = new Date(s.expiresAt.getTime() - 1);
    const at = new Date(s.expiresAt.getTime());
    const after = new Date(s.expiresAt.getTime() + 1);

    const permit = expectPermit(await s.verify({ dbNow: async () => before }));
    expect(permit.decidedAt).toEqual(before);
    expectInvalid(await s.verify({ dbNow: async () => at }), "expired", "at the deadline");
    expectInvalid(await s.verify({ dbNow: async () => after }), "expired", "one ms after");
  });

  it("reports the first failed comparison in the documented order", async () => {
    const approve = (s: Scenario) =>
      system.goalAction.update({
        where: { goalId_actionId: { goalId: s.goalId, actionId: s.actionId } },
        data: { state: "approved" },
      });
    const close = (s: Scenario) =>
      system.goalBatch.update({
        where: { goalId_batchId: { goalId: s.goalId, batchId: s.batchId } },
        data: { state: "closed" },
      });
    const cases: Array<{
      label: string;
      reason: ApprovalInvalidReason;
      changed: (s: Scenario) => Promise<VerifyOverrides>;
    }> = [
      {
        label: "card identity before pending",
        reason: "card_mismatch",
        changed: async (s) => {
          await approve(s);
          return { card: { actionId: "a2" } };
        },
      },
      {
        label: "pending before member",
        reason: "not_pending",
        changed: async (s) => {
          await approve(s);
          return { card: { member: bea.membershipId } };
        },
      },
      {
        label: "member before preview",
        reason: "member_changed",
        changed: async () => ({ card: { member: bea.membershipId, previewDigest: "other" } }),
      },
      {
        label: "preview before inputs",
        reason: "preview_changed",
        changed: async () => ({ card: { previewDigest: "other" }, action: { inputs: ["p1@9"] } }),
      },
      {
        label: "inputs before generation",
        reason: "inputs_changed",
        changed: async () => ({ action: { inputs: ["p1@9"], generation: "4" } }),
      },
      {
        label: "generation before grant",
        reason: "generation_changed",
        changed: async () => ({ action: { generation: "4", grantEpoch: "5" } }),
      },
      {
        label: "grant before connection",
        reason: "grant_changed",
        changed: async () => ({ action: { grantEpoch: "5", connectionVersion: "6" } }),
      },
      {
        label: "connection before batch",
        reason: "connection_changed",
        changed: async (s) => {
          await close(s);
          return { action: { connectionVersion: "6" } };
        },
      },
      {
        label: "batch before expiry",
        reason: "batch_changed",
        changed: async (s) => {
          await close(s);
          return { dbNow: async () => new Date(s.expiresAt.getTime() + 1) };
        },
      },
    ];
    for (const { label, reason, changed } of cases) {
      const s = await scenario();
      const overrides = await changed(s);
      const verdict = await s.verify(overrides);
      expectInvalid(verdict, reason, label);
    }
  });

  it("answers another member's session or another Space as not found", async () => {
    const s = await scenario();
    const anotherMember: GoalSession = { userId: bea.userId, spaceId: space };
    await expect(s.verify({ session: anotherMember })).rejects.toBeInstanceOf(IsolationError);
    const anotherSpace: GoalSession = { userId: ada.userId, spaceId: otherSpace };
    await expect(s.verify({ session: anotherSpace })).rejects.toBeInstanceOf(IsolationError);
    expectPermit(await s.verify());
  });

  it("refuses the original member instance after the member leaves and rejoins", async () => {
    const dora = await join(await addUser("dora"));
    const s = await scenario({ member: dora });
    expectPermit(await s.verify());

    await system.spaceMember.delete({ where: { id: dora.membershipId } });
    const rejoined = await system.spaceMember.create({
      data: {
        id: randomUUID(),
        organizationId: organization,
        spaceId: space,
        userId: dora.userId,
        role: "owner",
        createdAt: new Date(),
      },
    });
    expect(rejoined.id).not.toBe(dora.membershipId);
    await expect(s.verify()).rejects.toBeInstanceOf(IsolationError);
  });

  it("passes through a paused or deleting Space refusal", async () => {
    const s = await scenario();
    expectPermit(await s.verify());
    await system.space.update({ where: { id: space }, data: { pausedAt: new Date() } });
    try {
      await expect(s.verify()).rejects.toBeInstanceOf(SpacePausedError);
    } finally {
      await system.space.update({ where: { id: space }, data: { pausedAt: null } });
    }
    await system.space.update({ where: { id: space }, data: { deletingAt: new Date() } });
    try {
      await expect(s.verify()).rejects.toBeInstanceOf(SpaceDeletionInProgressError);
    } finally {
      await system.space.update({ where: { id: space }, data: { deletingAt: null } });
    }
    expectPermit(await s.verify());
  });

  it("rejects a malformed card or claim with a TypeError before touching the database", async () => {
    const s = await scenario();
    const missing = undefined as unknown as string;
    const badCards: Array<[string, Partial<ApprovalCard>]> = [
      ["an empty card member", { member: "" }],
      ["a missing card member", { member: missing }],
      ["a numeric card member", { member: 42 as unknown as string }],
      ["an empty message id", { messageId: "" }],
      ["a missing message id", { messageId: missing }],
      ["a numeric message id", { messageId: 7 as unknown as string }],
      ["an empty action id", { actionId: "" }],
      ["a missing action id", { actionId: missing }],
      ["an empty preview digest", { previewDigest: "" }],
      ["a blank preview digest", { previewDigest: "  " }],
      ["a missing preview digest", { previewDigest: missing }],
    ];
    const badVersions = [
      "0",
      "00",
      "01",
      "1e3",
      "abc",
      "",
      " 1",
      "1 ",
      "-1",
      "+1",
      "1.0",
      "0001",
      "1_000",
      "9223372036854775808",
      "99999999999999999999",
    ];
    const badActions: Array<[string, Partial<ApprovalAction>]> = [
      ["empty inputs", { inputs: [] }],
      ["an empty input entry", { inputs: [""] }],
      ["a blank entry beside a good one", { inputs: ["p1@2", "  "] }],
      ["inputs that are not an array", { inputs: "p1@2" as unknown as string[] }],
      ["a non-string input entry", { inputs: [1] as unknown as string[] }],
      ["missing inputs", { inputs: missing as unknown as string[] }],
      ["a missing generation", { generation: missing }],
      ["a missing grant epoch", { grantEpoch: missing }],
      ["a missing connection version", { connectionVersion: missing }],
      ["a numeric generation", { generation: 3 as unknown as string }],
      ...badVersions.flatMap(
        (value): Array<[string, Partial<ApprovalAction>]> => [
          [`generation ${JSON.stringify(value)}`, { generation: value }],
          [`grant epoch ${JSON.stringify(value)}`, { grantEpoch: value }],
          [`connection version ${JSON.stringify(value)}`, { connectionVersion: value }],
        ],
      ),
    ];
    const touches: string[] = [];
    const recordingTx = new Proxy({} as Record<string, unknown>, {
      get: (_target, key) => {
        touches.push(String(key));
        throw new Error("the check must not reach the database");
      },
    }) as unknown as Prisma.TransactionClient;
    let clockReads = 0;
    const dbNow = async () => {
      clockReads += 1;
      return new Date(EXPIRES.getTime() - 1000);
    };
    for (const [label, patch] of badCards) {
      const failure = await settle(
        validateApprovalIn(recordingTx, s.session, { ...s.card, ...patch }, s.action, dbNow),
      );
      expect(failure, label).toBeInstanceOf(TypeError);
    }
    for (const [label, patch] of badActions) {
      const failure = await settle(
        validateApprovalIn(recordingTx, s.session, s.card, { ...s.action, ...patch }, dbNow),
      );
      expect(failure, label).toBeInstanceOf(TypeError);
    }
    expect(touches).toEqual([]);
    expect(clockReads).toBe(0);
  });

  it("rejects malformed claims without writing any row", async () => {
    const s = await scenario();
    const before = await snapshot(s);
    await system.$transaction(
      async (tx) => {
        const clock = async () => new Date(s.expiresAt.getTime() - 1000);
        await expect(
          validateApprovalIn(tx, s.session, { ...s.card, previewDigest: "" }, s.action, clock),
        ).rejects.toBeInstanceOf(TypeError);
        await expect(
          validateApprovalIn(tx, s.session, s.card, { ...s.action, inputs: [] }, clock),
        ).rejects.toBeInstanceOf(TypeError);
        await expect(
          validateApprovalIn(tx, s.session, s.card, { ...s.action, generation: "01" }, clock),
        ).rejects.toBeInstanceOf(TypeError);
      },
      { timeout: 20_000 },
    );
    expect(await snapshot(s)).toEqual(before);
  });

  it("rejects a database clock that is not a valid date, without reading it earlier", async () => {
    const s = await scenario();
    const clock = async () => new Date(Number.NaN);
    const failure = await settle(
      system.$transaction((tx) => validateApprovalIn(tx, s.session, s.card, s.action, clock), {
        timeout: 20_000,
      }),
    );
    expect(failure).toBeInstanceOf(TypeError);

    let reads = 0;
    const verdict = await s.verify({
      card: { previewDigest: "other" },
      dbNow: async () => {
        reads += 1;
        return new Date(Number.NaN);
      },
    });
    expectInvalid(verdict, "preview_changed");
    expect(reads).toBe(0);
  });

  it("does not write any row, and a rolled-back answer leaves nothing behind", async () => {
    const s = await scenario();
    const clock = async () => new Date(s.expiresAt.getTime() - 1000);
    const before = await snapshot(s);

    // Inside the transaction the rows are the same before and after the check.
    const inside = await system.$transaction(
      async (tx) => {
        const rowsBefore = await snapshotIn(tx, s);
        const verdict = await validateApprovalIn(tx, s.session, s.card, s.action, clock);
        const rowsAfter = await snapshotIn(tx, s);
        return { rowsBefore, verdict, rowsAfter };
      },
      { timeout: 20_000 },
    );
    expectPermit(inside.verdict);
    expect(inside.rowsAfter).toEqual(inside.rowsBefore);
    expectInvalid(await s.verify({ dbNow: async () => s.expiresAt }), "expired");
    expect(await snapshot(s)).toEqual(before);

    // A transaction that answers on the permit and then rolls back leaves the action pending.
    const failure = new Error("roll back the answer");
    const outcome = await settle(
      system.$transaction(
        async (tx) => {
          const verdict = await validateApprovalIn(tx, s.session, s.card, s.action, clock);
          expectPermit(verdict);
          await tx.$executeRaw`
            UPDATE "goal_actions" SET "state" = 'approved'
            WHERE "goalId" = ${s.goalId} AND "actionId" = ${s.actionId}
          `;
          throw failure;
        },
        { timeout: 20_000 },
      ),
    );
    expect(outcome).toBe(failure);
    expect(await snapshot(s)).toEqual(before);
    expectPermit(await s.verify(), "after the rollback");
  });

  it("sees an approved answer committed by an earlier transaction as not_pending", async () => {
    const s = await scenario();
    const first = await system.$transaction(
      async (tx) => {
        const verdict = await validateApprovalIn(
          tx,
          s.session,
          s.card,
          s.action,
          async () => new Date(s.expiresAt.getTime() - 1000),
        );
        expectPermit(verdict);
        await tx.$executeRaw`
          UPDATE "goal_actions" SET "state" = 'approved'
          WHERE "goalId" = ${s.goalId} AND "actionId" = ${s.actionId}
        `;
        return verdict;
      },
      { timeout: 20_000 },
    );
    expect(first.outcome).toBe("permit");
    const stored = await system.goalAction.findUnique({
      where: { goalId_actionId: { goalId: s.goalId, actionId: s.actionId } },
      select: { state: true },
    });
    expect(stored?.state).toBe("approved");
    expectInvalid(await s.verify(), "not_pending");
  });

  it("waits for the action row lock and judges expiry on the clock read after it", async () => {
    // The deadline is derived from the database clock, on a millisecond boundary.
    const [deadline] = await system.$queryRaw<Array<{ at: Date }>>`
      SELECT date_trunc('milliseconds', clock_timestamp()) + interval '700 milliseconds' AS at
    `;
    const at = deadline!.at;
    const s = await scenario({ expiresAt: at });
    const holder = await barrierClient("action row lock");
    try {
      await holder.query("BEGIN");
      await holder.query(
        'SELECT 1 FROM "goal_actions" WHERE "goalId" = $1 AND "actionId" = $2 FOR UPDATE',
        [s.goalId, s.actionId],
      );
      const holderPid = await backendPid(holder);
      const clock = { reads: 0 };
      const validating = track(
        system.$transaction(
          async (tx) => {
            const readClock = databaseNowIn(tx);
            return validateApprovalIn(tx, s.session, s.card, s.action, async () => {
              clock.reads += 1;
              return readClock();
            });
          },
          { timeout: 20_000 },
        ),
      );

      // The check is waiting on the action row, and has not read the clock yet.
      await waitForLockWait(validating, holderPid, "the approval check");
      expect(clock.reads).toBe(0);

      // Hold the row until the database clock has passed the deadline, then release it.
      await vi.waitFor(
        async () => {
          const [row] = await system.$queryRaw<Array<{ passed: boolean }>>`
            SELECT clock_timestamp() >= ${at} AS passed
          `;
          if (!row?.passed) throw new Error("the deadline has not passed yet");
        },
        { interval: 25, timeout: 10_000 },
      );
      expect(clock.reads).toBe(0);
      await holder.query("COMMIT");

      const verdict = await validating;
      expect(clock.reads).toBe(1);
      expectInvalid(verdict, "expired");
    } finally {
      await holder.query("ROLLBACK").catch(() => undefined);
      holder.release();
    }
  });

  it("keeps the goal, batch, action, source, connection and scope rows locked until the transaction ends", async () => {
    const s = await scenario();
    const entered = deferred();
    const release = deferred();
    const validating = track(
      system.$transaction(
        async (tx) => {
          const verdict = await validateApprovalIn(
            tx,
            s.session,
            s.card,
            s.action,
            async () => new Date(s.expiresAt.getTime() - 1000),
          );
          entered.resolve();
          await release.promise;
          return verdict;
        },
        { timeout: 20_000 },
      ),
    );
    // A check that fails ends its transaction, so wait for the lock or for that end.
    await Promise.race([
      entered.promise,
      validating.then(() => {
        throw new Error("the check ended before it held its locks");
      }),
    ]);
    const probe = await barrierClient("lock probe");
    try {
      // KEY SHARE conflicts only with UPDATE. NO KEY UPDATE also detects SHARE, but
      // would succeed if a row were held with only KEY SHARE.
      expect(
        await lockRefused(probe, 'SELECT 1 FROM "goals" WHERE "id" = $1 FOR NO KEY UPDATE NOWAIT', [
          s.goalId,
        ]),
      ).toBe(true);
      expect(
        await lockRefused(
          probe,
          'SELECT 1 FROM "goal_batches" WHERE "goalId" = $1 AND "batchId" = $2 FOR NO KEY UPDATE NOWAIT',
          [s.goalId, s.batchId],
        ),
      ).toBe(true);
      expect(
        await lockRefused(
          probe,
          'SELECT 1 FROM "goal_actions" WHERE "goalId" = $1 AND "actionId" = $2 FOR KEY SHARE NOWAIT',
          [s.goalId, s.actionId],
        ),
      ).toBe(true);
      expect(
        await lockRefused(
          probe,
          'SELECT 1 FROM "goal_sources" WHERE "goalId" = $1 FOR NO KEY UPDATE NOWAIT',
          [s.goalId],
        ),
      ).toBe(true);
      expect(
        await lockRefused(
          probe,
          'SELECT 1 FROM "connections" WHERE "id" = $1 FOR NO KEY UPDATE NOWAIT',
          [s.connectionId],
        ),
      ).toBe(true);
      expect(
        await lockRefused(
          probe,
          'SELECT 1 FROM "space_members" WHERE "id" = $1 FOR KEY SHARE NOWAIT',
          [s.member.membershipId],
        ),
      ).toBe(true);
      expect(
        await lockRefused(probe, 'SELECT 1 FROM "threads" WHERE "id" = $1 FOR KEY SHARE NOWAIT', [
          s.member.threadId,
        ]),
      ).toBe(true);
      const held = await probe.query<{ taken: boolean }>(
        "SELECT pg_try_advisory_xact_lock(hashtextextended($1, 0)) AS taken",
        [space],
      );
      expect(held.rows[0]!.taken).toBe(false);
      release.resolve();
      expectPermit(await validating);
    } finally {
      release.resolve();
      probe.release();
    }

    // Once the transaction has ended, the same locks are free.
    const after = await barrierClient("lock probe after");
    try {
      const taken = await after.query<{ taken: boolean }>(
        "SELECT pg_try_advisory_xact_lock(hashtextextended($1, 0)) AS taken",
        [space],
      );
      expect(taken.rows[0]!.taken).toBe(true);
      expect(
        await lockRefused(
          after,
          'SELECT 1 FROM "goal_actions" WHERE "goalId" = $1 AND "actionId" = $2 FOR UPDATE NOWAIT',
          [s.goalId, s.actionId],
        ),
      ).toBe(false);
    } finally {
      after.release();
    }
  });

  it("locks goal, batch, action and sources in the documented order", async () => {
    const s = await scenario();
    const probe = await barrierClient("lock order probe");
    try {
      // Blocked on the batch row: the goal, member and chat are held; action and sources are not.
      const batchHolder = await barrierClient("batch lock");
      try {
        await batchHolder.query("BEGIN");
        await batchHolder.query(
          'SELECT 1 FROM "goal_batches" WHERE "goalId" = $1 AND "batchId" = $2 FOR UPDATE',
          [s.goalId, s.batchId],
        );
        const pid = await backendPid(batchHolder);
        const validating = track(s.verify());
        await waitForLockWait(validating, pid, "the check at the batch");
        expect(
          await lockRefused(probe, 'SELECT 1 FROM "goals" WHERE "id" = $1 FOR UPDATE NOWAIT', [
            s.goalId,
          ]),
        ).toBe(true);
        expect(
          await lockRefused(
            probe,
            'SELECT 1 FROM "space_members" WHERE "id" = $1 FOR UPDATE NOWAIT',
            [s.member.membershipId],
          ),
        ).toBe(true);
        expect(
          await lockRefused(probe, 'SELECT 1 FROM "threads" WHERE "id" = $1 FOR UPDATE NOWAIT', [
            s.member.threadId,
          ]),
        ).toBe(true);
        expect(
          await lockRefused(
            probe,
            'SELECT 1 FROM "goal_actions" WHERE "goalId" = $1 AND "actionId" = $2 FOR UPDATE NOWAIT',
            [s.goalId, s.actionId],
          ),
        ).toBe(false);
        expect(
          await lockRefused(
            probe,
            'SELECT 1 FROM "goal_sources" WHERE "goalId" = $1 FOR UPDATE NOWAIT',
            [s.goalId],
          ),
        ).toBe(false);
        await batchHolder.query("ROLLBACK");
        expectPermit(await validating, "after the batch lock");
      } finally {
        await batchHolder.query("ROLLBACK").catch(() => undefined);
        batchHolder.release();
      }

      // Blocked on the action row: the batch is held; sources and connections are not.
      const actionHolder = await barrierClient("action lock");
      try {
        await actionHolder.query("BEGIN");
        await actionHolder.query(
          'SELECT 1 FROM "goal_actions" WHERE "goalId" = $1 AND "actionId" = $2 FOR UPDATE',
          [s.goalId, s.actionId],
        );
        const pid = await backendPid(actionHolder);
        const validating = track(s.verify());
        await waitForLockWait(validating, pid, "the check at the action");
        expect(
          await lockRefused(
            probe,
            'SELECT 1 FROM "goal_batches" WHERE "goalId" = $1 AND "batchId" = $2 FOR UPDATE NOWAIT',
            [s.goalId, s.batchId],
          ),
        ).toBe(true);
        expect(
          await lockRefused(
            probe,
            'SELECT 1 FROM "goal_sources" WHERE "goalId" = $1 FOR UPDATE NOWAIT',
            [s.goalId],
          ),
        ).toBe(false);
        expect(
          await lockRefused(
            probe,
            'SELECT 1 FROM "connections" WHERE "id" = $1 FOR UPDATE NOWAIT',
            [s.connectionId],
          ),
        ).toBe(false);
        await actionHolder.query("ROLLBACK");
        expectPermit(await validating, "after the action lock");
      } finally {
        await actionHolder.query("ROLLBACK").catch(() => undefined);
        actionHolder.release();
      }

      // Blocked on the source row: the action is held; connections are not.
      const sourceHolder = await barrierClient("source lock");
      try {
        await sourceHolder.query("BEGIN");
        await sourceHolder.query('SELECT 1 FROM "goal_sources" WHERE "goalId" = $1 FOR UPDATE', [
          s.goalId,
        ]);
        const pid = await backendPid(sourceHolder);
        const clock = vi.fn(async () => new Date(s.expiresAt.getTime() - 1000));
        const validating = track(s.verify({ dbNow: clock }));
        await waitForLockWait(validating, pid, "the check at the source");
        expect(clock).not.toHaveBeenCalled();
        expect(
          await lockRefused(
            probe,
            'SELECT 1 FROM "goal_actions" WHERE "goalId" = $1 AND "actionId" = $2 FOR UPDATE NOWAIT',
            [s.goalId, s.actionId],
          ),
        ).toBe(true);
        expect(
          await lockRefused(
            probe,
            'SELECT 1 FROM "connections" WHERE "id" = $1 FOR UPDATE NOWAIT',
            [s.connectionId],
          ),
        ).toBe(false);
        await sourceHolder.query("ROLLBACK");
        expectPermit(await validating, "after the source lock");
        expect(clock).toHaveBeenCalledOnce();
      } finally {
        await sourceHolder.query("ROLLBACK").catch(() => undefined);
        sourceHolder.release();
      }
    } finally {
      probe.release();
    }
  });
});
