import { createHash, randomUUID } from "node:crypto";
import { stableJsonValue } from "@rakazo/core/node/approval-effect-key";
import { deferred } from "@rakazo/core/test-async";
import type { Prisma } from "@rakazo/db";
import { asSystem, createDb, IsolationError, runAsSystem, runAsTenant } from "@rakazo/db";
import type { PoolClient } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { ActionClaim, DispatchPolicy, DispatchRefusalReason } from "./dispatch-permission.js";
import { claimActionIn } from "./dispatch-permission.js";

// Needs DATABASE_URL as the runtime login, as `pnpm test:integration` provides after `pnpm db:migrate`.
const databaseUrl = process.env.DATABASE_URL;
const describePostgres = process.env.VERIFY_DATABASE && databaseUrl ? describe : describe.skip;

type Member = { userId: string; membershipId: string; threadId: string };
type Scene = {
  goalId: string;
  actionId: string;
  batchId: string;
  effectId: string;
  cardId: string | null;
};

const REQUEST = {
  recipient: "u1",
  attachment: "f1@2",
  devices: ["d1"],
  quoteMicros: 250_000,
  args: { units: 1 },
};
const LIVE = new Date("2100-01-15T12:00:00.000Z");
const PAST = new Date("2000-01-15T12:00:00.000Z");
const ALLOW_DENY = [
  { id: "allow", label: "Allow" },
  { id: "deny", label: "Deny" },
];

const digestOf = (request: Prisma.InputJsonValue) =>
  createHash("sha256").update(stableJsonValue(request)).digest("hex");
const DIGEST = digestOf(REQUEST);
const POLICY: DispatchPolicy = {
  grantEpoch: 4n,
  connectionVersion: 3n,
  recipient: "u1",
  attachment: "f1@2",
  devices: ["d1"],
  quoteMicros: 250_000n,
  remainingMicros: 1_000_000n,
};

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

describePostgres("claimActionIn (PostgreSQL)", () => {
  const suffix = randomUUID();
  const organization = `goal-dispatch-org-${suffix}`;
  const space = `goal-dispatch-space-${suffix}`;
  const otherSpace = `goal-dispatch-other-${suffix}`;
  const reason = "goal dispatch test";
  // Sixteen connections: two claimants, a holder and the read-back may all be open at once.
  const applicationName = `claim-${suffix}`;
  const db = createDb(databaseUrl!, { poolMax: 16, applicationName });
  const system = asSystem(db.prisma);
  const reader = createDb(databaseUrl!);
  const readSystem = asSystem(reader.prisma);
  const userIds: string[] = [];
  const tasks = new Map<string, string>();
  let ada: Member;
  let bea: Member;
  let botId = "";
  let seq = 0;
  let messageSeq = 0;
  let receiver = { calls: 0 };
  const tag = (name: string) => `${name}-${++seq}-${suffix}`;

  const ask = (effectId: string, status: "pending" | "answered" = "answered") => ({
    kind: "ask",
    text: "Send to u1?",
    approvalEffectId: effectId,
    status,
    answer: "allow",
    actions: ALLOW_DENY,
  });

  const addUser = async (name: string) => {
    const userId = `goal-dispatch-${name}-${suffix}`;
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
  const membershipData = (userId: string) => ({
    id: randomUUID(),
    organizationId: organization,
    spaceId: space,
    userId,
    role: "owner",
    createdAt: new Date(),
  });
  // A rejoin replaces only the membership. The private chat is unique per bot and user.
  const join = async (userId: string): Promise<Member> => {
    const membership = await system.spaceMember.create({ data: membershipData(userId) });
    const thread = await system.thread.create({
      data: { spaceId: space, userId, memberBotId: botId, memberUserId: userId },
    });
    return { userId, membershipId: membership.id, threadId: thread.id };
  };
  // One task per thread, shared by the runs of that thread.
  const taskOf = async (threadId: string, userId: string) => {
    let taskId = tasks.get(threadId);
    if (!taskId) {
      taskId = (
        await system.task.create({
          data: {
            spaceId: space,
            botId,
            threadId,
            userId,
            prompt: `Task in ${threadId}`,
            status: "queued",
          },
          select: { id: true },
        })
      ).id;
      tasks.set(threadId, taskId);
    }
    return taskId;
  };
  const addRun = async (id: string, { threadId, userId }: Member) => {
    await system.run.create({
      data: {
        id,
        spaceId: space,
        botId,
        threadId,
        taskId: await taskOf(threadId, userId),
        userId,
        status: "running",
        trigger: "user",
      },
    });
    return id;
  };

  type SceneOptions = {
    owner?: Member;
    request?: Prisma.InputJsonValue;
    effectStatus?: string;
    state?: string;
    attempt?: bigint;
    waitCard?: boolean;
    cardThreadId?: string;
    expiresAt?: Date;
    /** A deadline this many milliseconds ahead of the database clock when the action is written. */
    deadlineMs?: number;
    phase?: string;
    actionId?: string;
    batchId?: string;
  };

  // One goal with its open batch, its approved effect, its answered card and its approved action.
  const scene = async (name: string, options: SceneOptions = {}): Promise<Scene> => {
    const owner = options.owner ?? ada;
    const id = tag(name);
    const goalId = `goal-${id}`;
    const batchId = options.batchId ?? `batch-${id}`;
    const runId = `run-${id}`;
    const effectId = `effect-${id}`;
    const actionId = options.actionId ?? `action-${id}`;
    const cardId = `card-${id}`;
    const request = options.request ?? REQUEST;
    await system.goal.create({
      data: {
        id: goalId,
        spaceId: space,
        ownerId: owner.userId,
        membershipId: owner.membershipId,
        botId,
        threadId: owner.threadId,
        creationKey: `k-${goalId}`,
        creationHash: `hash-${goalId}`,
        instructionRef: `instruction-${goalId}`,
        policyRef: `policy-${goalId}`,
        phase: options.phase ?? "ready",
        generation: 1n,
        grantEpoch: 4n,
      },
    });
    await addRun(runId, owner);
    await system.goalBatch.create({
      data: { goalId, batchId, runId, generation: 1n, state: "open" },
    });
    await system.externalEffect.create({
      data: {
        id: effectId,
        spaceId: space,
        runId,
        kind: "send",
        idempotencyKey: `idem-${id}`,
        status: options.effectStatus ?? "approved",
        request,
      },
    });
    let cardIdUsed: string | null = null;
    if (options.waitCard !== false) {
      await system.message.create({
        data: {
          id: cardId,
          threadId: options.cardThreadId ?? owner.threadId,
          botId,
          runId,
          seq: ++messageSeq,
          role: "bot",
          blocks: [ask(effectId)],
        },
      });
      cardIdUsed = cardId;
    }
    const expiresAt =
      options.expiresAt ??
      (options.deadlineMs === undefined
        ? LIVE
        : new Date((await databaseClock()).getTime() + options.deadlineMs));
    await system.goalAction.create({
      data: {
        goalId,
        actionId,
        batchId,
        effectId,
        requestHash: digestOf(request),
        intentRef: `preview-${actionId}`,
        grantEpoch: 4n,
        connectionVersion: 3n,
        expiresAt,
        waitMessageId: cardIdUsed,
        state: options.state ?? "approved",
        attempt: options.attempt ?? 0n,
        receiptRef: options.state === "confirmed" ? `receipt-${id}` : null,
      },
    });
    return { goalId, actionId, batchId, effectId, cardId: cardIdUsed };
  };

  // Only a committed permit reaches the receiver, including on the tenant path.
  const receive = async (transaction: Promise<ActionClaim>) => {
    const outcome = await transaction;
    if (outcome.decision === "permit") receiver.calls += 1;
    return outcome;
  };

  const deliver = (actionId: string, policy: DispatchPolicy = POLICY, frozenDigest = DIGEST) =>
    receive(
      system.$transaction((tx) => claimActionIn(tx, actionId, frozenDigest, policy), {
        maxWait: 10_000,
        timeout: 20_000,
      }),
    );

  const tenantDelivery = (userId: string, actionId: string) =>
    receive(
      runAsTenant({ spaceId: space, userId }, () =>
        db.prisma.$transaction((tx) => claimActionIn(tx, actionId, DIGEST, POLICY), {
          timeout: 20_000,
        }),
      ),
    );

  const permit = (s: Scene, attempt = 1n) => ({
    decision: "permit",
    goalId: s.goalId,
    actionId: s.actionId,
    effectId: s.effectId,
    attempt,
  });
  const untouched = { state: "approved", attempt: 0n, effect: "approved" };
  const sent = { state: "sending", attempt: 1n, effect: "executing" };
  const expectOneWinner = async (s: Scene, outcomes: ActionClaim[]) => {
    expect(outcomes).toHaveLength(2);
    expect(outcomes).toContainEqual(permit(s));
    expect(outcomes).toContainEqual({ decision: "refused", reason: "already_claimed" });
    expect(receiver.calls).toBe(1);
    expect(await stored(s)).toEqual(sent);
  };

  // Both whole rows: a refusal leaves a side column such as receiptRef as it found it.
  const rows = async (s: Scene) =>
    readSystem.$queryRaw`
      SELECT to_jsonb(a) AS row FROM "goal_actions" a
      WHERE "goalId" = ${s.goalId} AND "actionId" = ${s.actionId}
      UNION ALL SELECT to_jsonb(e) FROM "external_effects" e WHERE "id" = ${s.effectId}
    `;

  const refuses = async (
    s: Scene,
    reasonCode: DispatchRefusalReason,
    policy: DispatchPolicy = POLICY,
    frozenDigest = DIGEST,
  ) => {
    const before = await stored(s);
    const beforeRows = await rows(s);
    expect(await deliver(s.actionId, policy, frozenDigest)).toEqual({
      decision: "refused",
      reason: reasonCode,
    });
    expect(await stored(s)).toEqual(before);
    expect(await rows(s)).toEqual(beforeRows);
    expect(receiver.calls).toBe(0);
  };

  // Read through a separate pool so the caller’s uncommitted updates cannot be observed.
  const stored = async (s: Scene) => {
    const action = await readSystem.goalAction.findUniqueOrThrow({
      where: { goalId_actionId: { goalId: s.goalId, actionId: s.actionId } },
      select: { state: true, attempt: true, effectId: true },
    });
    const effect =
      action.effectId === null
        ? null
        : await readSystem.externalEffect.findUniqueOrThrow({
            where: { id: action.effectId },
            select: { status: true },
          });
    return { state: action.state, attempt: action.attempt, effect: effect?.status ?? null };
  };

  // Hold the transaction open only while the observer is checking the lock or the wait.
  const held = async <T>(
    work: (tx: Prisma.TransactionClient) => Promise<T>,
    observe: () => Promise<void>,
    tenant?: Member,
  ) => {
    const ready = deferred<void>();
    const release = deferred<void>();
    const body = async (tx: Prisma.TransactionClient) => {
      const result = await work(tx);
      ready.resolve();
      await release.promise;
      return result;
    };
    const transaction = tenant
      ? runAsTenant({ spaceId: space, userId: tenant.userId }, () =>
          db.prisma.$transaction(body, { timeout: 20_000 }),
        )
      : system.$transaction(body, { timeout: 20_000 });
    try {
      await Promise.race([ready.promise, transaction]);
      await observe();
    } finally {
      release.resolve();
      await transaction;
    }
    return transaction;
  };

  // Whether a row is held by an open claim: a probe under the system bypass asks with NOWAIT.
  const lockedNow = async (sql: string, values: string[]): Promise<boolean> => {
    const client: PoolClient = await runAsSystem(reason, () => db.pool.connect());
    try {
      const result = await client.query(sql, values);
      expect(result.rowCount).toBe(1);
      return false;
    } catch (error) {
      if ((error as { code?: string }).code === "55P03") return true;
      throw error;
    } finally {
      client.release();
    }
  };

  const checkLocks = async (
    s: Scene,
    probes: Array<[string, string, string[]]>,
    tenant?: Member,
  ) => {
    const committed = held(
      (tx) => claimActionIn(tx, s.actionId, DIGEST, POLICY),
      async () => {
        for (const [name, sql, values] of probes)
          expect(await lockedNow(sql, values), name).toBe(true);
        expect(await stored(s)).toEqual(untouched);
        expect(receiver.calls).toBe(0);
      },
      tenant,
    );
    expect(await receive(committed)).toEqual(permit(s));
    for (const [name, sql, values] of probes)
      expect(await lockedNow(sql, values), name).toBe(false);
    expect(await stored(s)).toEqual(sent);
    expect(receiver.calls).toBe(1);
  };

  const databaseClock = async () => {
    const [row] = await system.$queryRaw<Array<{ now: Date }>>`SELECT clock_timestamp() AS "now"`;
    if (!row) throw new Error("the database returned no clock");
    return row.now;
  };

  // Count only lock waits from this suite, even when the database is shared.
  const untilWaiters = async (count: number) => {
    const deadline = Date.now() + 8_000;
    for (;;) {
      const [row] = await system.$queryRaw<Array<{ waiting: number }>>`
        SELECT count(*)::int AS "waiting" FROM pg_stat_activity
        WHERE "datname" = current_database() AND "wait_event_type" = 'Lock'
          AND "application_name" = ${applicationName}
      `;
      if ((row?.waiting ?? 0) >= count) return;
      if (Date.now() >= deadline) {
        throw new Error(`only ${row?.waiting ?? 0} of ${count} claimants waited for the lock`);
      }
      await sleep(25);
    }
  };

  const lockGoal = (s: Scene) => async (tx: Prisma.TransactionClient) => {
    const rows = await tx.$queryRaw<
      unknown[]
    >`SELECT 1 FROM "goals" WHERE "id" = ${s.goalId} FOR UPDATE`;
    expect(rows).toHaveLength(1);
  };

  const claimBehind = async (
    s: Scene,
    writer: (tx: Prisma.TransactionClient) => Promise<unknown>,
    whileWaiting?: () => Promise<void>,
  ) => {
    let waiting!: Promise<ActionClaim>;
    await held(writer, async () => {
      waiting = deliver(s.actionId);
      await untilWaiters(1);
      await whileWaiting?.();
    });
    return waiting;
  };

  beforeAll(async () => {
    await system.organization.create({
      data: { id: organization, name: "Goal dispatch", slug: organization, createdAt: new Date() },
    });
    await system.space.create({ data: { id: space, organizationId: organization, name: "Goals" } });
    await system.space.create({
      data: { id: otherSpace, organizationId: organization, name: "Other" },
    });
    const adaUserId = await addUser("ada");
    botId = (
      await system.bot.create({
        data: { spaceId: space, userId: adaUserId, name: "Planner", color: "blue" },
        select: { id: true },
      })
    ).id;
    ada = await join(adaUserId);
    bea = await join(await addUser("bea"));
  });

  afterAll(async () => {
    try {
      await system.goal.deleteMany({ where: { spaceId: { in: [space, otherSpace] } } });
      await system.organization.deleteMany({ where: { id: organization } });
      await system.user.deleteMany({ where: { id: { in: userIds } } });
    } finally {
      await Promise.all([
        db.prisma.$disconnect(),
        db.pool.end(),
        reader.prisma.$disconnect(),
        reader.pool.end(),
      ]);
    }
  });

  beforeEach(() => {
    receiver = { calls: 0 };
  });

  it("permits one approved action, writes the claim and reads it back on another connection", async () => {
    const s = await scene("permit");
    // The card is sealed at rest: the claim can only pass by opening approvalEffectId through Prisma.
    const [raw] = await system.$queryRaw<Array<{ blocks: unknown }>>`
      SELECT "blocks" FROM "messages" WHERE "id" = ${s.cardId}
    `;
    expect(raw?.blocks).toBeTruthy();
    expect(JSON.stringify(raw?.blocks)).not.toContain("approvalEffectId");
    const outcome = await deliver(s.actionId);
    expect(outcome).toEqual(permit(s));
    expect(receiver.calls).toBe(1);
    expect(await stored(s)).toEqual(sent);
  });

  it("ignores duplicate devices and order, and accepts a budget equal to the quote", async () => {
    const request = { ...REQUEST, devices: ["d1", "d1", "d2"] };
    const s = await scene("ordered", { request, phase: "running" });
    const outcome = await deliver(
      s.actionId,
      { ...POLICY, devices: ["d2", "d1", "d2", "d2"], remainingMicros: 250_000n },
      digestOf(request),
    );
    expect(outcome).toEqual(permit(s));
    expect(receiver.calls).toBe(1);
    expect(await stored(s)).toEqual(sent);
  });

  it("refuses each binding changed after approval, never calls the receiver, then lets the restored scope claim once", async () => {
    const s = await scene("binding");
    await refuses(s, "destination_changed", { ...POLICY, recipient: "u2" });
    await refuses(s, "attachment_changed", { ...POLICY, attachment: "f1@3" });
    await refuses(s, "device_changed", { ...POLICY, devices: ["d2"] });
    await refuses(s, "device_changed", { ...POLICY, devices: [] });
    await refuses(s, "device_changed", { ...POLICY, devices: ["d1", "d2"] });
    await refuses(s, "authorization_changed", { ...POLICY, connectionVersion: 4n });
    await refuses(s, "quote_changed", { ...POLICY, quoteMicros: 300_000n });
    await refuses(s, "budget_exhausted", { ...POLICY, remainingMicros: 249_999n });

    // Revoked: the goal's grant epoch rises and the server re-reads the new epoch.
    await system.goal.update({ where: { id: s.goalId }, data: { grantEpoch: 5n } });
    await refuses(s, "authorization_changed", { ...POLICY, grantEpoch: 5n });
    await refuses(s, "authorization_changed"); // The caller still has the original epoch.
    // Regranted: the epoch rises again; the approval given under the old epoch never comes back.
    await system.goal.update({ where: { id: s.goalId }, data: { grantEpoch: 6n } });
    await refuses(s, "authorization_changed", { ...POLICY, grantEpoch: 6n });
    await system.goal.update({ where: { id: s.goalId }, data: { grantEpoch: 4n } });
    // A caller-side epoch that is not the stored one is refused as well.
    await refuses(s, "authorization_changed", { ...POLICY, grantEpoch: 5n });

    // Restore the approved scope and race two claimants once.
    const outcomes = await Promise.all([deliver(s.actionId), deliver(s.actionId)]);
    await expectOneWinner(s, outcomes);
  });

  it("refuses a frozen digest or a stored request that changed after approval", async () => {
    const s = await scene("request");
    await refuses(s, "request_changed", POLICY, "");
    await refuses(s, "request_changed", POLICY, digestOf({ ...REQUEST, args: { units: 2 } }));

    // The stored request changed after approval, even with the approved digest presented.
    await system.externalEffect.update({
      where: { id: s.effectId },
      data: { request: { ...REQUEST, args: { units: 2 } } },
    });
    await refuses(s, "request_changed");
  });

  it("rejects malformed frozen bindings even when both digests match the stored request", async () => {
    // Each immutable action hash must cover its own invalid input or the digest check masks it.
    for (const [name, request] of [
      ["scalar", "not an object"],
      ["missing-devices", { recipient: "u1", attachment: "f1@2", quoteMicros: 250_000 }],
      ["blank-recipient", { ...REQUEST, recipient: "  " }],
      ["blank-attachment", { ...REQUEST, attachment: " " }],
      ["blank-device", { ...REQUEST, devices: ["d1", " "] }],
      ["negative", { ...REQUEST, quoteMicros: -1 }],
      ["fractional", { ...REQUEST, quoteMicros: 1.5 }],
      ["unsafe", { ...REQUEST, quoteMicros: Number.MAX_SAFE_INTEGER + 1 }],
    ] as const) {
      const s = await scene(name, { request });
      await refuses(s, "request_changed", POLICY, digestOf(request));
    }
  });

  it("refuses an action without its original approval evidence", async () => {
    for (const state of ["pending", "denied", "expired", "invalidated"]) {
      await refuses(await scene(`state-${state}`, { state }), "not_approved");
    }
    const missing = await scene("deleted-effect");
    await system.externalEffect.delete({ where: { id: missing.effectId } });
    expect(await stored(missing)).toEqual({ ...untouched, effect: null });
    await refuses(missing, "not_approved");
    for (const effectStatus of ["intended", "denied", "completed", "uncertain", "failed"]) {
      await refuses(await scene(`effect-${effectStatus}`, { effectStatus }), "not_approved");
    }

    const lost = await scene("card-lost");
    await system.message.delete({ where: { id: lost.cardId! } });
    await refuses(lost, "not_approved");

    const card = await scene("card-blocks");
    const answer = ask(card.effectId);
    for (const blocks of [
      answer,
      [{ ...answer, kind: "text" }],
      [ask(card.effectId, "pending")],
      [ask("another-effect")],
      [ask(card.effectId, "pending"), ask("another-effect")],
    ]) {
      await system.message.update({ where: { id: card.cardId! }, data: { blocks } });
      await refuses(card, "not_approved");
    }

    const otherThread = await scene("card-other-thread", { cardThreadId: bea.threadId });
    await refuses(otherThread, "not_approved");

    const userCard = await scene("card-user-role");
    await system.message.update({ where: { id: userCard.cardId! }, data: { role: "user" } });
    await refuses(userCard, "not_approved");

    await system.message.update({
      where: { id: card.cardId! },
      data: { blocks: [ask("another-effect"), answer] },
    });
    expect(await deliver(card.actionId)).toEqual(permit(card));
    expect(await stored(card)).toEqual(sent);
    expect(receiver.calls).toBe(1);
  });

  it("answers an action that already left approved without opening its card, and never permits on a card it cannot open", async () => {
    // Flip the tail of the sealed ciphertext: the card still looks sealed, but opening it throws.
    const corrupt = (s: Scene) =>
      system.$executeRaw`
        UPDATE "messages" SET "blocks" = jsonb_set("blocks", '{0,$sealed}',
          to_jsonb(overlay("blocks" -> 0 ->> '$sealed' PLACING 'AAAA'
            FROM char_length("blocks" -> 0 ->> '$sealed') - 3)))
        WHERE "id" = ${s.cardId}
      `;
    const sentAction = await scene("sealed-claimed", {
      state: "sending",
      effectStatus: "executing",
    });
    await corrupt(sentAction);
    expect(await deliver(sentAction.actionId)).toEqual({
      decision: "refused",
      reason: "already_claimed",
    });
    const running = await scene("sealed-executing", { effectStatus: "executing" });
    await corrupt(running);
    expect(await deliver(running.actionId)).toEqual({
      decision: "refused",
      reason: "already_claimed",
    });

    const approved = await scene("sealed-approved");
    await corrupt(approved);
    await expect(deliver(approved.actionId)).rejects.toThrow();
    expect(await stored(approved)).toEqual(untouched);
    expect(receiver.calls).toBe(0);
  });

  it("allows an approved action that never required a card", async () => {
    const direct = await scene("direct", { waitCard: false, phase: "waiting_input" });
    expect(await deliver(direct.actionId)).toEqual(permit(direct));
    expect(await stored(direct)).toEqual(sent);
    expect(receiver.calls).toBe(1);
  });

  it("reports an action that already left approved, or an effect already executing, as claimed", async () => {
    for (const state of ["sending", "confirmed", "uncertain", "failed"]) {
      const s = await scene(`claimed-${state}`, { state });
      await refuses(s, "already_claimed");
    }
    const executing = await scene("effect-executing", { effectStatus: "executing" });
    await refuses(executing, "already_claimed");
  });

  it("refuses an action number that names no single action", async () => {
    expect(await deliver("")).toEqual({ decision: "refused", reason: "unknown_action" });
    expect(await deliver(`missing-${suffix}`)).toEqual({
      decision: "refused",
      reason: "unknown_action",
    });
    const first = await scene("twin-a");
    const twin = await scene("twin-b", { actionId: first.actionId });
    expect(await deliver(first.actionId)).toEqual({
      decision: "refused",
      reason: "unknown_action",
    });
    expect(await stored(first)).toEqual(untouched);
    expect(await stored(twin)).toEqual(untouched);
    expect(receiver.calls).toBe(0);
  });

  it("judges the deadline with the database clock read after the locks", async () => {
    await refuses(await scene("past", { expiresAt: PAST }), "expired");

    // Waiting on the last lock catches a clock read after the goal but before the effect.
    for (const row of ["goal", "effect"]) {
      // The window opens as the action row is written, so a slow fixture cannot spend it. The
      // deadline is frozen with the action, so it is read back rather than updated.
      const late = await scene(`late-${row}`, { deadlineMs: 4_000 });
      const deadline = (
        await readSystem.goalAction.findUniqueOrThrow({
          where: { goalId_actionId: { goalId: late.goalId, actionId: late.actionId } },
          select: { expiresAt: true },
        })
      ).expiresAt;
      const lockEffect = async (tx: Prisma.TransactionClient) => {
        const rows = await tx.$queryRaw<unknown[]>`
          SELECT 1 FROM "external_effects" WHERE id = ${late.effectId} FOR UPDATE
        `;
        expect(rows).toHaveLength(1);
      };
      const expired = await claimBehind(
        late,
        row === "goal" ? lockGoal(late) : lockEffect,
        async () => {
          expect((await databaseClock()).getTime()).toBeLessThan(deadline.getTime());
          while ((await databaseClock()) < deadline) await sleep(25);
        },
      );
      expect(expired).toEqual({ decision: "refused", reason: "expired" });
      expect(receiver.calls).toBe(0);
      expect(await stored(late)).toEqual(untouched);
    }

    const patient = await scene("patient");
    expect(await claimBehind(patient, lockGoal(patient))).toEqual(permit(patient));
    expect(receiver.calls).toBe(1);
    expect(await stored(patient)).toEqual(sent);
  });

  it("locks the original member before the goal and refuses a replacement joining during the wait", async () => {
    const owner = await join(await addUser("waiting-member"));
    const s = await scene("member-wait", { owner });
    const outcome = await claimBehind(
      s,
      async (tx) => {
        await tx.spaceMember.delete({ where: { id: owner.membershipId } });
        await tx.spaceMember.create({ data: membershipData(owner.userId) });
      },
      async () => {
        expect(
          await lockedNow('SELECT "id" FROM "goals" WHERE "id" = $1 FOR UPDATE NOWAIT', [s.goalId]),
        ).toBe(false);
      },
    );
    expect(outcome).toEqual({ decision: "refused", reason: "authorization_changed" });
    expect(receiver.calls).toBe(0);
    expect(await stored(s)).toEqual(untouched);
  });

  it("rejects a goal rebound to another live member while waiting for the goal lock", async () => {
    // No card can mask the rebind with a thread mismatch.
    const s = await scene("rebound", { waitCard: false });
    const outcome = await claimBehind(
      s,
      (tx) =>
        tx.goal.update({
          where: { id: s.goalId },
          data: { ownerId: bea.userId, membershipId: bea.membershipId, threadId: bea.threadId },
        }),
      async () => {
        expect(
          await lockedNow('SELECT "id" FROM "space_members" WHERE "id" = $1 FOR UPDATE NOWAIT', [
            ada.membershipId,
          ]),
        ).toBe(true);
      },
    );
    expect(outcome).toEqual({ decision: "refused", reason: "authorization_changed" });
    expect(receiver.calls).toBe(0);
    expect(await stored(s)).toEqual(untouched);
  });

  it("refuses an unknown action when its batch and action disappear before the goal lock", async () => {
    const s = await scene("deleted-batch");
    const outcome = await claimBehind(s, async (tx) => {
      await lockGoal(s)(tx);
      await tx.goalBatch.delete({
        where: { goalId_batchId: { goalId: s.goalId, batchId: s.batchId } },
      });
    });
    expect(outcome).toEqual({ decision: "refused", reason: "unknown_action" });
    expect(receiver.calls).toBe(0);
    expect(await readSystem.goalAction.count({ where: { goalId: s.goalId } })).toBe(0);
    expect(
      (await readSystem.externalEffect.findUniqueOrThrow({ where: { id: s.effectId } })).status,
    ).toBe("approved");
  });

  it("uses the first failing check when several bindings have changed", async () => {
    const stale = await scene("stale", { expiresAt: PAST, phase: "paused" });
    await refuses(
      await scene("no-approval", { effectStatus: "denied" }),
      "not_approved",
      POLICY,
      "",
    );
    await refuses(
      await scene("already-sent", { state: "sending", effectStatus: "denied" }),
      "already_claimed",
    );
    await refuses(stale, "request_changed", POLICY, "");
    await refuses(stale, "expired");
    const s = await scene("priority");
    const changed = {
      ...POLICY,
      recipient: "u2",
      attachment: "f1@3",
      devices: [],
      quoteMicros: 1n,
      remainingMicros: 0n,
    };
    await refuses(s, "authorization_changed", { ...changed, grantEpoch: 5n });
    await refuses(s, "destination_changed", changed);
    await refuses(s, "attachment_changed", { ...changed, recipient: POLICY.recipient });
    await refuses(s, "device_changed", { ...POLICY, devices: [], quoteMicros: 1n });
    await refuses(s, "quote_changed", { ...POLICY, quoteMicros: 1n, remainingMicros: 0n });
  });

  it("refuses when the goal, its member, batch, run binding or chat authorization changed", async () => {
    const paused = await scene("paused");
    await system.goal.update({ where: { id: paused.goalId }, data: { phase: "paused" } });
    await refuses(paused, "authorization_changed");

    const stopped = await scene("stopped");
    await system.goal.update({ where: { id: stopped.goalId }, data: { phase: "stopped" } });
    await refuses(stopped, "authorization_changed");

    const moved = await scene("generation");
    await system.goal.update({ where: { id: moved.goalId }, data: { generation: 2n } });
    await refuses(moved, "authorization_changed");

    const closed = await scene("batch-closed");
    await system.goalBatch.update({
      where: { goalId_batchId: { goalId: closed.goalId, batchId: closed.batchId } },
      data: { state: "closed" },
    });
    await refuses(closed, "authorization_changed");

    const unbound = await scene("batch-run");
    await system.goalBatch.update({
      where: { goalId_batchId: { goalId: unbound.goalId, batchId: unbound.batchId } },
      data: { runId: null },
    });
    await refuses(unbound, "authorization_changed");

    const movedEffect = await scene("effect-space");
    await system.externalEffect.update({
      where: { id: movedEffect.effectId },
      data: { spaceId: otherSpace },
    });
    await refuses(movedEffect, "authorization_changed");

    const orphan = await scene("effect-run");
    const otherRun = await addRun(tag("other-run"), ada);
    await system.externalEffect.update({
      where: { id: orphan.effectId },
      data: { runId: otherRun },
    });
    await refuses(orphan, "authorization_changed");

    const lostChat = await scene("lost-chat", { waitCard: false });
    await system.goal.update({ where: { id: lostChat.goalId }, data: { threadId: null } });
    await refuses(lostChat, "authorization_changed");

    const lostBot = await scene("lost-bot", { waitCard: false });
    await system.goal.update({ where: { id: lostBot.goalId }, data: { botId: null } });
    await refuses(lostBot, "authorization_changed");

    // A member instance that left, then rejoined under a new membership row: the old goal
    // still names the old instance, which no longer exists.
    const leaverId = await addUser("leaver");
    const first = await join(leaverId);
    const left = await scene("member-left", { owner: first });
    const departure = await claimBehind(left, async (tx) => {
      await tx.spaceMember.delete({ where: { id: first.membershipId } });
      await lockGoal(left)(tx);
    });
    expect(departure).toEqual({ decision: "refused", reason: "authorization_changed" });
    expect(await stored(left)).toEqual(untouched);
    expect(receiver.calls).toBe(0);
    await refuses(left, "authorization_changed");
    const second = await system.spaceMember.create({ data: membershipData(leaverId) });
    expect(second.id).not.toBe(first.membershipId);
    await refuses(left, "authorization_changed");
  });

  it("claims only inside the tenant member's own goal", async () => {
    const own = await scene("tenant-own");
    const other = await scene("tenant-other");
    expect(await tenantDelivery(bea.userId, other.actionId)).toEqual({
      decision: "refused",
      reason: "unknown_action",
    });
    expect(await stored(other)).toEqual(untouched);
    expect(receiver.calls).toBe(0);

    // The tenant can see the action but cannot write it, even after a successful claim.
    const committed = runAsTenant({ spaceId: space, userId: ada.userId }, () =>
      db.prisma.$transaction(
        async (tx) => {
          const outcome = await claimActionIn(tx, own.actionId, DIGEST, POLICY);
          expect(
            await tx.$executeRaw`UPDATE "goal_actions" SET "attempt" = "attempt" + 1 WHERE "goalId" = ${own.goalId}`,
          ).toBe(0);
          return outcome;
        },
        { timeout: 20_000 },
      ),
    );
    expect(await receive(committed)).toEqual(permit(own));
    expect(await stored(own)).toEqual(sent);
    expect(receiver.calls).toBe(1);
  });

  it("refuses a member who left and rejoined under a new member instance in a tenant context", async () => {
    const userId = await addUser("tenant-leaver");
    const first = await join(userId);
    const s = await scene("tenant-rejoined", { owner: first });
    await system.spaceMember.delete({ where: { id: first.membershipId } });
    const second = await system.spaceMember.create({ data: membershipData(userId) });
    expect(second.id).not.toBe(first.membershipId);
    expect(await tenantDelivery(userId, s.actionId)).toEqual({
      decision: "refused",
      reason: "unknown_action",
    });
    expect(await stored(s)).toEqual(untouched);
    expect(receiver.calls).toBe(0);
  });

  it("propagates a tenant scope failure if the member leaves after action lookup", async () => {
    const owner = await join(await addUser("tenant-wait"));
    const s = await scene("tenant-wait", { owner });
    let rejected!: Promise<void>;
    await held(
      (tx) => tx.spaceMember.delete({ where: { id: owner.membershipId } }),
      async () => {
        rejected = expect(tenantDelivery(owner.userId, s.actionId)).rejects.toBeInstanceOf(
          IsolationError,
        );
        await untilWaiters(1);
      },
    );
    await rejected;
    expect(await stored(s)).toEqual(untouched);
    expect(receiver.calls).toBe(0);
  });

  it("leaves no permit behind when the claiming transaction rolls back", async () => {
    const s = await scene("rollback");
    await expect(
      receive(
        system.$transaction(
          async (tx) => {
            const outcome = await claimActionIn(tx, s.actionId, DIGEST, POLICY);
            expect(outcome).toEqual(permit(s));
            throw new Error("crash before commit");
          },
          { timeout: 20_000 },
        ),
      ),
    ).rejects.toThrow("crash before commit");
    expect(receiver.calls).toBe(0);
    expect(await stored(s)).toEqual(untouched);

    expect(await deliver(s.actionId)).toEqual(permit(s));
    expect(receiver.calls).toBe(1);
    expect(await stored(s)).toEqual(sent);
  });

  it("lets a waiting claimant claim when the earlier claim rolls back", async () => {
    const s = await scene("handover");
    const claimed = deferred<void>();
    const release = deferred<void>();
    const first = system.$transaction(
      async (tx) => {
        const outcome = await claimActionIn(tx, s.actionId, DIGEST, POLICY);
        expect(outcome).toEqual(permit(s));
        claimed.resolve();
        await release.promise;
        throw new Error("first attempt rolls back");
      },
      { timeout: 20_000 },
    );
    await Promise.race([claimed.promise, first]);
    const second = deliver(s.actionId);
    try {
      await untilWaiters(1);
    } finally {
      release.resolve();
    }
    await expect(first).rejects.toThrow("rolls back");
    expect(await second).toEqual(permit(s));
    expect(receiver.calls).toBe(1);
    expect(await stored(s)).toEqual(sent);
  });

  it("gives one of two claimants waiting on the same goal the only permit", async () => {
    const s = await scene("two-claimants");
    let outcomes!: Promise<ActionClaim[]>;
    await held(lockGoal(s), async () => {
      outcomes = Promise.all([deliver(s.actionId), deliver(s.actionId)]);
      await untilWaiters(2);
    });
    await expectOneWinner(s, await outcomes);
  });

  it("raises the send generation from the action's attempt", async () => {
    const s = await scene("attempt", { attempt: 1n });
    expect(await deliver(s.actionId)).toEqual(permit(s, 2n));
    expect(receiver.calls).toBe(1);
    expect(await stored(s)).toEqual({ state: "sending", attempt: 2n, effect: "executing" });

    // Past 2^53 an attempt routed through a number would come back rounded.
    const large = await scene("attempt-large", { attempt: 9_007_199_254_740_992n });
    expect(await deliver(large.actionId)).toEqual(permit(large, 9_007_199_254_740_993n));
    expect(await stored(large)).toEqual({
      state: "sending",
      attempt: 9_007_199_254_740_993n,
      effect: "executing",
    });
  });

  it("takes the action before the batch, and the batch before the effect", async () => {
    // Waiting for a batch lock, the claim already owns the action and has not reached the effect.
    const atBatch = await scene("order-batch");
    expect(
      await claimBehind(
        atBatch,
        (tx) =>
          tx.$queryRaw`SELECT 1 FROM "goal_batches" WHERE "goalId" = ${atBatch.goalId} AND "batchId" = ${atBatch.batchId} FOR UPDATE`,
        async () => {
          expect(
            await lockedNow(
              'SELECT 1 FROM "goal_actions" WHERE "goalId" = $1 AND "actionId" = $2 FOR KEY SHARE NOWAIT',
              [atBatch.goalId, atBatch.actionId],
            ),
          ).toBe(true);
          expect(
            await lockedNow('SELECT 1 FROM "external_effects" WHERE "id" = $1 FOR UPDATE NOWAIT', [
              atBatch.effectId,
            ]),
          ).toBe(false);
        },
      ),
    ).toEqual(permit(atBatch));

    // Waiting for the action, it holds neither the batch nor the effect.
    const atAction = await scene("order-action");
    expect(
      await claimBehind(
        atAction,
        (tx) =>
          tx.$queryRaw`SELECT 1 FROM "goal_actions" WHERE "goalId" = ${atAction.goalId} AND "actionId" = ${atAction.actionId} FOR UPDATE`,
        async () => {
          expect(
            await lockedNow(
              'SELECT 1 FROM "goal_batches" WHERE "goalId" = $1 AND "batchId" = $2 FOR UPDATE NOWAIT',
              [atAction.goalId, atAction.batchId],
            ),
          ).toBe(false);
          expect(
            await lockedNow('SELECT 1 FROM "external_effects" WHERE "id" = $1 FOR UPDATE NOWAIT', [
              atAction.effectId,
            ]),
          ).toBe(false);
        },
      ),
    ).toEqual(permit(atAction));
    expect(await stored(atBatch)).toEqual(sent);
    expect(await stored(atAction)).toEqual(sent);
    expect(receiver.calls).toBe(2);
  });

  it("waits for a writer of the member instance before it claims", async () => {
    // A share waits behind a plain row update; a key share would not.
    const s = await scene("member-writer");
    const outcome = await claimBehind(s, async (tx) => {
      const rows = await tx.$queryRaw<unknown[]>`
        SELECT 1 FROM "space_members" WHERE "id" = ${ada.membershipId} FOR NO KEY UPDATE
      `;
      expect(rows).toHaveLength(1);
    });
    expect(outcome).toEqual(permit(s));
    expect(await stored(s)).toEqual(sent);
    expect(receiver.calls).toBe(1);
  });

  it("reads the named action and the batch of its own goal, not another row with the same number", async () => {
    // A batch number repeats across goals. The other goal's closed row is written first.
    const other = await scene("twin-batch-other");
    const batchId = `batch-twin-${suffix}`;
    await system.goalBatch.create({
      data: {
        goalId: other.goalId,
        batchId,
        runId: await addRun(tag("twin-batch-run"), ada),
        generation: 1n,
        state: "closed",
      },
    });
    const own = await scene("twin-batch-own", { batchId });
    expect(await deliver(own.actionId)).toEqual(permit(own));
    expect(await stored(own)).toEqual(sent);

    // Two approved actions in one goal: only the named one is read, locked and claimed.
    const goal = await scene("two-actions");
    const actionId = tag("second-action");
    const effectId = `effect-${actionId}`;
    const cardId = `card-${actionId}`;
    const { runId } = await system.goalBatch.findUniqueOrThrow({
      where: { goalId_batchId: { goalId: goal.goalId, batchId: goal.batchId } },
    });
    await system.externalEffect.create({
      data: {
        id: effectId,
        spaceId: space,
        runId: runId!,
        kind: "send",
        idempotencyKey: `idem-${actionId}`,
        status: "approved",
        request: REQUEST,
      },
    });
    await system.message.create({
      data: {
        id: cardId,
        threadId: ada.threadId,
        botId,
        runId: runId!,
        seq: ++messageSeq,
        role: "bot",
        blocks: [ask(effectId)],
      },
    });
    await system.goalAction.create({
      data: {
        goalId: goal.goalId,
        actionId,
        batchId: goal.batchId,
        effectId,
        requestHash: DIGEST,
        intentRef: `preview-${actionId}`,
        grantEpoch: 4n,
        connectionVersion: 3n,
        expiresAt: LIVE,
        waitMessageId: cardId,
        state: "approved",
        attempt: 0n,
        receiptRef: null,
      },
    });
    const second: Scene = {
      goalId: goal.goalId,
      actionId,
      batchId: goal.batchId,
      effectId,
      cardId,
    };
    expect(await deliver(actionId)).toEqual(permit(second));
    expect(await stored(second)).toEqual(sent);
    expect(await stored(goal)).toEqual(untouched);
    expect(receiver.calls).toBe(2);
  });

  it("holds the member, goal, action, batch and effect rows until the claiming transaction ends", async () => {
    const s = await scene("locks");
    const probes: Array<[string, string, string[]]> = [
      [
        "member",
        'SELECT "id" FROM "space_members" WHERE "id" = $1 FOR UPDATE NOWAIT',
        [ada.membershipId],
      ],
      ["goal", 'SELECT "id" FROM "goals" WHERE "id" = $1 FOR KEY SHARE NOWAIT', [s.goalId]],
      [
        "action",
        'SELECT "goalId" FROM "goal_actions" WHERE "goalId" = $1 AND "actionId" = $2 FOR UPDATE NOWAIT',
        [s.goalId, s.actionId],
      ],
      [
        "action locked before writing",
        'SELECT "goalId" FROM "goal_actions" WHERE "goalId" = $1 AND "actionId" = $2 FOR KEY SHARE NOWAIT',
        [s.goalId, s.actionId],
      ],
      [
        "batch",
        'SELECT "goalId" FROM "goal_batches" WHERE "goalId" = $1 AND "batchId" = $2 FOR UPDATE NOWAIT',
        [s.goalId, s.batchId],
      ],
      [
        "effect",
        'SELECT "id" FROM "external_effects" WHERE "id" = $1 FOR UPDATE NOWAIT',
        [s.effectId],
      ],
      [
        "effect locked before writing",
        'SELECT "id" FROM "external_effects" WHERE "id" = $1 FOR KEY SHARE NOWAIT',
        [s.effectId],
      ],
    ];
    await checkLocks(s, probes);
  });

  it("holds the member instance and the chat exclusively while a tenant member's claim is open", async () => {
    const s = await scene("tenant-locks");
    // A share does not wait behind the claim's own share of the member row: only the exclusive
    // lock requireGoalScope takes, and the chat's, refuse it.
    const probes: Array<[string, string, string[]]> = [
      [
        "member",
        'SELECT "id" FROM "space_members" WHERE "id" = $1 FOR SHARE NOWAIT',
        [ada.membershipId],
      ],
      ["chat", 'SELECT "id" FROM "threads" WHERE "id" = $1 FOR SHARE NOWAIT', [ada.threadId]],
      ["goal", 'SELECT "id" FROM "goals" WHERE "id" = $1 FOR KEY SHARE NOWAIT', [s.goalId]],
    ];
    await checkLocks(s, probes, ada);
  });
});
