import { randomUUID } from "node:crypto";
import type { RealtimeFanout } from "@rakazo/adapter-kit";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Prisma, PrismaClient } from "../database/client.js";
import { createDb } from "../database/client.js";
import {
  asSystem,
  runAsSystem,
  runAsSystemInTransaction,
  runAsTenant,
} from "../database/row-security.js";
import { threadTopic } from "./event-stream.js";
import type { PauseRunForInput } from "./thread-ask.js";
import { pauseRunForInput } from "./thread-ask.js";

// Needs DATABASE_URL as the runtime login and DATABASE_MIGRATION_URL as the table owner,
// as `pnpm test:integration` provides after `pnpm db:migrate`.
const runtimeUrl = process.env.DATABASE_URL;
const migrationUrl = process.env.DATABASE_MIGRATION_URL;
const describePostgres =
  process.env.VERIFY_DATABASE && runtimeUrl && migrationUrl && runtimeUrl !== migrationUrl
    ? describe
    : describe.skip;

/** A running claim of a goal batch, which worker-1 may pause under fence 3. */
type Claim = {
  goalId: string;
  actionId: string;
  batchId: string;
  runId: string;
  attemptId: string;
};

const cardColumns = {
  threadId: true,
  role: true,
  botId: true,
  runId: true,
  blocks: true,
} as const;
const readCard = (db: Pick<Prisma.TransactionClient, "message">, id: string) =>
  db.message.findUnique({ where: { id }, select: cardColumns });
type Card = Awaited<ReturnType<typeof readCard>>;

const PAUSED = ["thread.message.created", "run.waiting_input"];

describePostgres("pausing a run for input (PostgreSQL)", () => {
  const suffix = randomUUID();
  const organization = `goal-pause-org-${suffix}`;
  const space = `goal-pause-space-${suffix}`;
  const userId = `goal-pause-user-${suffix}`;
  const reason = "goal pause test";
  const askBlocks: PauseRunForInput["blocks"] = [
    { kind: "ask", text: "Approve the transfer?", status: "pending" },
  ];
  let runtime: ReturnType<typeof createDb>;
  let owner: ReturnType<typeof createDb>;
  let system: PrismaClient;
  let botId: string;
  let threadId: string;
  let membershipId: string;

  const claim = async (name: string): Promise<Claim> => {
    const goalId = `goal-pause-${name}-${suffix}`;
    const batchId = `batch-${name}`;
    const actionId = `action-${name}`;
    const task = await system.task.create({
      data: { spaceId: space, botId, threadId, userId, prompt: `Pay ${name}`, status: "running" },
      select: { id: true },
    });
    const run = await system.run.create({
      data: {
        spaceId: space,
        botId,
        threadId,
        taskId: task.id,
        userId,
        status: "running",
        trigger: "user",
        startedAt: new Date(),
        leaseOwner: "worker-1",
        leaseFence: 3,
        leaseExpiresAt: new Date(Date.now() + 60_000),
      },
      select: { id: true },
    });
    const attempt = await system.attempt.create({
      data: { runId: run.id, fence: 3, status: "running" },
      select: { id: true },
    });
    await system.goal.create({
      data: {
        id: goalId,
        spaceId: space,
        ownerId: userId,
        membershipId,
        botId,
        threadId,
        creationKey: `key-${name}`,
        creationHash: `hash-${name}`,
        instructionRef: `instruction-${name}`,
        policyRef: `policy-${name}`,
      },
    });
    await system.goalBatch.create({
      data: { goalId, batchId, runId: run.id, generation: 1n, state: "open" },
    });
    return { goalId, actionId, batchId, runId: run.id, attemptId: attempt.id };
  };

  const ask = (c: Claim, extra: Partial<PauseRunForInput> = {}): PauseRunForInput => ({
    spaceId: space,
    threadId,
    botId,
    runId: c.runId,
    attemptId: c.attemptId,
    leaseOwner: "worker-1",
    leaseFence: 3,
    blocks: askBlocks,
    ...extra,
  });
  const pause = (input: PauseRunForInput, fanout: RealtimeFanout) =>
    runAsTenant({ spaceId: space, userId }, () => pauseRunForInput(runtime.prisma, input, fanout));
  const fanoutWith = () => {
    const publish = vi.fn<(topic: string, payload: string) => Promise<void>>();
    return { publish, fanout: { publish } as unknown as RealtimeFanout };
  };
  // The binding the goal path makes once it knows its card: a pending action naming it.
  const bind = (tx: Prisma.TransactionClient, c: Claim, waitMessageId: string) =>
    runAsSystemInTransaction(tx, "bind the action to its wait card", () =>
      tx.goalAction.create({
        data: {
          goalId: c.goalId,
          actionId: c.actionId,
          batchId: c.batchId,
          requestHash: `hash-${c.actionId}`,
          intentRef: `preview-${c.actionId}`,
          grantEpoch: 1n,
          connectionVersion: 1n,
          expiresAt: new Date(Date.now() + 3_600_000),
          waitMessageId,
          state: "pending",
        },
        select: { waitMessageId: true, state: true },
      }),
    );

  // Every read-back after a pause comes from the table owner, on a second pool.
  const committed = <T>(read: () => Promise<T>) => runAsSystem(reason, read);
  const runRow = (runId: string) =>
    committed(() => owner.prisma.run.findUniqueOrThrow({ where: { id: runId } }));
  const attemptRow = (attemptId: string) =>
    committed(() => owner.prisma.attempt.findUniqueOrThrow({ where: { id: attemptId } }));
  const cardCount = () => committed(() => owner.prisma.message.count({ where: { threadId } }));
  const cardWithRunId = (runId: string) =>
    committed(() =>
      owner.prisma.message.findFirst({ where: { threadId, runId }, select: cardColumns }),
    );
  const runEventTypes = async (runId: string) =>
    (
      await committed(() =>
        owner.prisma.event.findMany({
          where: { runId },
          orderBy: { seq: "asc" },
          select: { seq: true, type: true },
        }),
      )
    ).map((event) => event.type);
  const actionRow = (c: Claim) =>
    committed(() =>
      owner.prisma.goalAction.findUnique({
        where: { goalId_actionId: { goalId: c.goalId, actionId: c.actionId } },
        select: { batchId: true, waitMessageId: true, state: true },
      }),
    );

  beforeAll(async () => {
    runtime = createDb(runtimeUrl!);
    owner = createDb(migrationUrl!);
    system = asSystem(runtime.prisma);
    await system.organization.create({
      data: { id: organization, name: "Goal pause", slug: organization, createdAt: new Date() },
    });
    await system.space.create({ data: { id: space, organizationId: organization, name: "Goals" } });
    await system.user.create({
      data: { id: userId, name: "Owner", email: `${userId}@example.test`, emailVerified: false },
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
      select: { id: true },
    });
    botId = (
      await system.bot.create({
        data: { spaceId: space, userId, name: "Planner", color: "blue" },
        select: { id: true },
      })
    ).id;
    const thread = await system.thread.create({
      data: { spaceId: space, userId, memberBotId: botId, memberUserId: userId },
      select: { id: true },
    });
    threadId = thread.id;
    membershipId = membership.id;
  });

  afterAll(async () => {
    if (!runtime) return;
    try {
      await system.goal.deleteMany({ where: { spaceId: space } });
      await system.organization.deleteMany({ where: { id: organization } });
      await system.user.deleteMany({ where: { id: userId } });
    } finally {
      await runtime.prisma.$disconnect();
      await runtime.pool.end();
      await owner.prisma.$disconnect();
      await owner.pool.end();
    }
  });

  it("binds the goal action to the card inside the pause's transaction, before the commit", async () => {
    const c = await claim("commit");
    const seen: {
      card: Card;
      run: { status: string } | null;
      cardOnOwnerPool: { id: string } | null;
      runGiven: object | undefined;
    } = {
      card: null,
      run: null,
      cardOnOwnerPool: null,
      runGiven: undefined,
    };
    const cardIds: string[] = [];
    const { publish, fanout } = fanoutWith();

    const paused = await pause(
      ask(c, {
        async afterMessageInsert(tx, card, run) {
          cardIds.push(card.messageId);
          seen.card = await readCard(tx, card.messageId);
          seen.run = await tx.run.findUnique({
            where: { id: run.runId },
            select: { status: true },
          });
          seen.cardOnOwnerPool = await committed(() =>
            owner.prisma.message.findUnique({
              where: { id: card.messageId },
              select: { id: true },
            }),
          );
          seen.runGiven = { ...run };
          await bind(tx, c, card.messageId);
        },
      }),
      fanout,
    );

    // The hook ran once, on the transaction that holds the card and the waiting run.
    expect(cardIds).toHaveLength(1);
    const cardId = cardIds[0]!;
    expect(seen.card).toMatchObject({
      threadId,
      role: "bot",
      botId,
      runId: c.runId,
      blocks: askBlocks,
    });
    expect(seen.run).toEqual({ status: "waiting_input" });
    expect(seen.cardOnOwnerPool).toBeNull();
    expect(seen.runGiven).toEqual({ runId: c.runId, attemptId: c.attemptId, leaseFence: 3 });
    expect(await paused).toEqual({ continuationRunId: null });

    // Committed: the card, its binding, the waiting run and both events.
    expect(
      await committed(() =>
        owner.prisma.message.findUniqueOrThrow({ where: { id: cardId }, select: cardColumns }),
      ),
    ).toMatchObject({ threadId, role: "bot", botId, runId: c.runId });
    expect(await actionRow(c)).toEqual({
      batchId: c.batchId,
      waitMessageId: cardId,
      state: "pending",
    });
    expect(await runRow(c.runId)).toMatchObject({ status: "waiting_input", leaseOwner: null });
    expect(await attemptRow(c.attemptId)).toMatchObject({ status: "waiting_input" });
    expect(await runEventTypes(c.runId)).toEqual(PAUSED);
    const waiting = await committed(() =>
      owner.prisma.event.findFirstOrThrow({
        where: { runId: c.runId, type: "run.waiting_input" },
        select: { seq: true },
      }),
    );
    expect(publish.mock.calls.filter(([topic]) => topic === threadTopic(threadId))).toEqual([
      [threadTopic(threadId), JSON.stringify({ cursor: waiting.seq })],
    ]);
  });

  it("keeps onPaused ahead of the card for an ordinary question that gives no hook", async () => {
    const c = await claim("plain");
    const cardsBefore = await cardCount();
    const calls: string[] = [];
    const seen: { cards: number | null; runStatus: string | null } = {
      cards: null,
      runStatus: null,
    };
    const { fanout } = fanoutWith();

    const paused = await pause(
      ask(c, {
        async onPaused(tx) {
          calls.push("onPaused");
          seen.cards = await tx.message.count({ where: { threadId } });
          seen.runStatus = (await tx.run.findUniqueOrThrow({ where: { id: c.runId } })).status;
        },
      }),
      fanout,
    );

    expect(calls).toEqual(["onPaused"]);
    expect(seen).toEqual({ cards: cardsBefore, runStatus: "waiting_input" });
    expect(await paused).toEqual({ continuationRunId: null });
    expect(await cardCount()).toBe(cardsBefore + 1);
    expect(await cardWithRunId(c.runId)).toMatchObject({ role: "bot", botId, blocks: askBlocks });
  });

  it("calls onPaused once and then the hook once when a pause gives both", async () => {
    const c = await claim("both");
    const calls: string[] = [];
    const { fanout } = fanoutWith();

    const paused = await pause(
      ask(c, {
        async onPaused() {
          calls.push("onPaused");
        },
        async afterMessageInsert() {
          calls.push("afterMessageInsert");
        },
      }),
      fanout,
    );

    expect(calls).toEqual(["onPaused", "afterMessageInsert"]);
    expect(await paused).toEqual({ continuationRunId: null });
  });

  it("rolls back the card, the waiting state and the binding when the hook throws, and stays pausable", async () => {
    const c = await claim("throwing");
    const runBefore = await runRow(c.runId);
    const cardsBefore = await cardCount();
    const failure = new Error("binding failed");
    const seen: { card: Card; run: { status: string } | null; bound: unknown } = {
      card: null,
      run: null,
      bound: undefined,
    };
    const cardIds: string[] = [];
    const { publish, fanout } = fanoutWith();

    const paused = pause(
      ask(c, {
        async afterMessageInsert(tx, card) {
          cardIds.push(card.messageId);
          seen.card = await readCard(tx, card.messageId);
          seen.run = await tx.run.findUnique({
            where: { id: c.runId },
            select: { status: true },
          });
          seen.bound = await bind(tx, c, card.messageId);
          throw failure;
        },
      }),
      fanout,
    );
    await expect(paused).rejects.toBe(failure);

    // The hook read the card and the waiting run and bound the action before it threw.
    expect(cardIds).toHaveLength(1);
    const cardId = cardIds[0]!;
    expect(seen.card).toMatchObject({ threadId, role: "bot", botId, runId: c.runId });
    expect(seen.run).toEqual({ status: "waiting_input" });
    expect(seen.bound).toEqual({ waitMessageId: cardId, state: "pending" });

    // Nothing of that pause is left: no card, no binding, no events, no signal.
    expect(
      await committed(() => owner.prisma.message.findUnique({ where: { id: cardId } })),
    ).toBeNull();
    expect(await cardCount()).toBe(cardsBefore);
    expect(await runRow(c.runId)).toMatchObject({
      status: "running",
      leaseOwner: "worker-1",
      leaseFence: 3,
      leaseExpiresAt: runBefore.leaseExpiresAt,
    });
    expect(await attemptRow(c.attemptId)).toMatchObject({ status: "running", finishedAt: null });
    expect(await runEventTypes(c.runId)).toEqual([]);
    expect(await actionRow(c)).toBeNull();
    expect(publish).not.toHaveBeenCalled();

    // The rollback left the same claim free to pause again.
    const again = fanoutWith();
    await expect(pause(ask(c), again.fanout)).resolves.toEqual({ continuationRunId: null });
    expect(await runRow(c.runId)).toMatchObject({ status: "waiting_input", leaseOwner: null });
    expect(await cardCount()).toBe(cardsBefore + 1);
    expect(again.publish.mock.calls.map(([topic]) => topic)).toContain(threadTopic(threadId));
  });

  it("never calls the hook for a claim that was already lost", async () => {
    const c = await claim("lost");
    const cardsBefore = await cardCount();
    const hook = vi.fn();
    const { fanout } = fanoutWith();

    await expect(pause(ask(c, { leaseFence: 2, afterMessageInsert: hook }), fanout)).resolves.toBe(
      false,
    );

    expect(hook).not.toHaveBeenCalled();
    expect(await cardCount()).toBe(cardsBefore);
    expect(await actionRow(c)).toBeNull();
  });
});
