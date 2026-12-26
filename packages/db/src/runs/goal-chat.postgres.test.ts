import { randomUUID } from "node:crypto";
import { ACTIVE_RUN_STATUSES, QUEUE_HOLDING_RUN_STATUSES } from "@rakazo/core";
import { afterAll, assert, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { PrismaClient } from "../database/client.js";
import { createDb } from "../database/client.js";
import { asSystem, runAsSystem } from "../database/row-security.js";
import { provisionMessagingIdentity } from "../messaging/messaging.js";
import type { SendUserMessageInput } from "../threads/events.js";
import { SendClaimLostError, sendUserMessage } from "../threads/events.js";
import { HOLDS_CHAT, runHoldsChat } from "./chat-holding-runs.js";

const databaseUrl = process.env.DATABASE_URL;
const describePostgres =
  process.env.VERIFY_DATABASE === "1" && databaseUrl ? describe : describe.skip;

/** The Space, thread and bot an assertion names. */
interface ChatScope {
  spaceId: string;
  threadId: string;
  botId: string;
}

const HOLD_CASES: Array<{ label: string; trigger: string; inChat?: boolean; holds: boolean }> = [
  { label: "a delegated goal", trigger: "goal", holds: false },
  { label: "a routine that runs on time", trigger: "routine", inChat: false, holds: false },
  { label: "a person's turn", trigger: "user", holds: true },
  { label: "a routine that runs in the chat", trigger: "routine", inChat: true, holds: true },
  { label: "a webhook delivery", trigger: "webhook", holds: true },
];

const ORDINARY_STATUSES: Array<{ status: "running" | "waiting_takeover" }> = [
  { status: "running" },
  { status: "waiting_takeover" },
];

describePostgres("a chat beside a delegated goal (PostgreSQL)", () => {
  let prisma: PrismaClient;
  let system: PrismaClient;
  let close: () => Promise<void>;
  let provisioned = false;
  let userId: string;
  let chat: ChatScope;
  let readback: PrismaClient;
  let closeReadback: () => Promise<void>;
  const address = `+1555${Math.floor(Math.random() * 9_000_000 + 1_000_000)}`;

  beforeAll(async () => {
    const db = createDb(databaseUrl!);
    prisma = db.prisma;
    system = asSystem(db.prisma);
    close = async () => {
      try {
        await db.prisma.$disconnect();
      } finally {
        await db.pool.end();
      }
    };
    // A second connection sees what committed, not what a sender's transaction held.
    const other = createDb(databaseUrl!, { poolMax: 1, applicationName: "goal-chat-readback" });
    readback = asSystem(other.prisma);
    closeReadback = async () => {
      try {
        await other.prisma.$disconnect();
      } finally {
        await other.pool.end();
      }
    };
    const identity = await runAsSystem("test fixture", () =>
      provisionMessagingIdentity(prisma, { provider: "sendblue", address }),
    );
    userId = identity.userId;
    chat = { spaceId: identity.spaceId, threadId: identity.threadId, botId: identity.botId };
    provisioned = true;
  });

  afterAll(async () => {
    try {
      if (prisma && provisioned) {
        await system.messagingIdentity.deleteMany({ where: { provider: "sendblue", address } });
        await system.organization.deleteMany({ where: { id: chat.spaceId } });
        await system.user.deleteMany({ where: { id: userId } });
      }
    } finally {
      await closeReadback?.();
      await close?.();
    }
  });

  beforeEach(async () => {
    await system.run.updateMany({
      where: { spaceId: chat.spaceId, status: { in: [...ACTIVE_RUN_STATUSES] } },
      data: { status: "cancelled" },
    });
  });

  const routine = (inChat: boolean) =>
    system.routine.create({
      data: {
        ...chat,
        userId,
        name: "Digest",
        prompt: "Summarize today",
        crons: ["0 8 * * *"],
        inChat,
      },
    });

  /** A real run already at work, as the dispatcher would have leased it. */
  async function startRun(
    scope: ChatScope,
    trigger: string,
    options: { routineId?: string; status?: "running" | "waiting_takeover" } = {},
  ) {
    const status = options.status ?? "running";
    const task = await system.task.create({
      data: { ...scope, userId, prompt: `${trigger} work`, status },
    });
    return system.run.create({
      data: {
        ...scope,
        taskId: task.id,
        userId,
        trigger,
        status,
        startedAt: new Date(),
        leaseOwner: "worker-1",
        leaseFence: 1,
        ...(options.routineId ? { routineId: options.routineId } : {}),
      },
    });
  }

  async function startConfigured(trigger: string, inChat?: boolean) {
    const routineId = inChat === undefined ? undefined : (await routine(inChat)).id;
    return startRun(chat, trigger, { routineId });
  }

  const send = (text: string, extra: Pick<SendUserMessageInput, "clientNonce" | "claim"> = {}) =>
    runAsSystem("chat send", () =>
      sendUserMessage(prisma, {
        ...chat,
        userId,
        blocks: [{ kind: "text", text }],
        prompt: text,
        trigger: "user",
        ...extra,
      }),
    );

  /** Who the next message in `scope` waits for, by the query the send path spreads HOLDS_CHAT into. */
  async function holdersByQuery(scope: ChatScope) {
    const runs = await readback.run.findMany({
      where: { ...scope, status: { in: [...QUEUE_HOLDING_RUN_STATUSES] }, ...HOLDS_CHAT },
      select: { id: true },
      orderBy: { createdAt: "asc" },
    });
    return runs.map((run) => run.id);
  }

  /** The same answer from runs a caller has already read, through the in-memory rule. */
  async function holdersByMemory(scope: ChatScope) {
    const runs = await readback.run.findMany({
      where: { ...scope, status: { in: [...QUEUE_HOLDING_RUN_STATUSES] } },
      include: { routine: { select: { inChat: true } } },
      orderBy: { createdAt: "asc" },
    });
    return runs.filter(runHoldsChat).map((run) => run.id);
  }

  it.each(HOLD_CASES)(
    "the query and the in-memory rule both answer $holds for $label",
    async ({ trigger, inChat, holds }) => {
      const run = await startConfigured(trigger, inChat);
      const expected = holds ? [run.id] : [];
      expect(await holdersByQuery(chat)).toEqual(expected);
      expect(await holdersByMemory(chat)).toEqual(expected);
    },
  );

  it("starts a chat beside a running goal and keeps only the chat in the foreground", async () => {
    const goal = await startRun(chat, "goal");
    // A goal in a neighbouring chat of the same Space is nobody's foreground here.
    const peerBot = await system.bot.create({
      data: { spaceId: chat.spaceId, userId, name: "Peer", color: "blue" },
    });
    const otherThread = await system.thread.create({
      data: { spaceId: chat.spaceId, botId: peerBot.id, userId },
    });
    const otherChat: ChatScope = {
      spaceId: chat.spaceId,
      threadId: otherThread.id,
      botId: peerBot.id,
    };
    await startRun(otherChat, "goal");

    const first = await send("What is on my plate?");
    assert(first.runId, "the chat starts a run of its own");
    const started = await readback.run.findUniqueOrThrow({ where: { id: first.runId } });
    expect(started).toMatchObject({
      trigger: "user",
      status: "queued",
      ...chat,
      taskId: first.taskId,
      sourceMessageId: first.messageId,
    });
    expect(
      await readback.steeringMessage.findMany({ where: { messageId: first.messageId } }),
    ).toEqual([]);

    // The goal keeps its lease and is not what either entry calls the foreground owner.
    expect(await readback.run.findUniqueOrThrow({ where: { id: goal.id } })).toMatchObject({
      status: "running",
      leaseOwner: "worker-1",
      leaseFence: 1,
    });
    expect(await holdersByQuery(chat)).toEqual([started.id]);
    expect(await holdersByMemory(chat)).toEqual([started.id]);
    expect(await holdersByQuery(otherChat)).toEqual([]);
    expect(await holdersByMemory(otherChat)).toEqual([]);

    // A second chat waits behind the first chat's run as before, never behind the goal.
    const second = await send("And tomorrow?");
    expect(second).toMatchObject({ runId: started.id, taskId: null });
    expect(
      await readback.steeringMessage.findMany({ where: { messageId: second.messageId } }),
    ).toMatchObject([{ runId: started.id }]);
    expect(
      await readback.message.findUniqueOrThrow({ where: { id: second.messageId } }),
    ).toMatchObject({ runId: started.id });
    expect(
      (
        await readback.run.findMany({
          where: { threadId: chat.threadId, status: { in: [...ACTIVE_RUN_STATUSES] } },
          orderBy: { createdAt: "asc" },
        })
      ).map((run) => [run.id, run.status, run.trigger]),
    ).toEqual([
      [goal.id, "running", "goal"],
      [started.id, "queued", "user"],
    ]);
  });

  it.each(ORDINARY_STATUSES)(
    "keeps two chats waiting behind an ordinary run that is $status",
    async ({ status }) => {
      const ordinary = await startRun(chat, "user", { status });
      const first = await send("First chat");
      const second = await send("Second chat");
      // Neither starts a run of its own: both join the conversation already under way.
      expect([first, second].map((sent) => [sent.runId, sent.taskId])).toEqual([
        [ordinary.id, null],
        [ordinary.id, null],
      ]);
      for (const messageId of [first.messageId, second.messageId]) {
        expect(await readback.steeringMessage.findMany({ where: { messageId } })).toMatchObject([
          { runId: ordinary.id },
        ]);
      }
      expect(
        await readback.run.findMany({
          where: { threadId: chat.threadId, status: { in: [...ACTIVE_RUN_STATUSES] } },
        }),
      ).toMatchObject([{ id: ordinary.id, status }]);
    },
  );

  it.each([
    { label: "a webhook delivery", trigger: "webhook", inChat: undefined },
    { label: "a routine that runs in the chat", trigger: "routine", inChat: true },
  ])("still makes a chat wait for $label", async ({ trigger, inChat }) => {
    const holder = await startConfigured(trigger, inChat);
    const sent = await send("Any news?");
    expect(sent).toMatchObject({ runId: holder.id, taskId: null });
    // It waits for that run instead of joining it: nothing steers a turn that is not the chat.
    expect(
      await readback.steeringMessage.findMany({ where: { messageId: sent.messageId } }),
    ).toMatchObject([{ runId: null }]);
  });

  it("still lets a chat start beside a routine that runs on time", async () => {
    const routineRun = await startConfigured("routine", false);
    const sent = await send("Any news?");
    assert(sent.runId, "the chat starts a run of its own");
    expect(sent.runId).not.toBe(routineRun.id);
    expect(sent.taskId).not.toBeNull();
  });

  it("leaves nothing behind when the send rolls back beside a running goal", async () => {
    const goal = await startRun(chat, "goal");
    const rows = async () => [
      await readback.message.count({ where: { threadId: chat.threadId } }),
      await readback.task.count({ where: { threadId: chat.threadId } }),
      await readback.run.count({ where: { threadId: chat.threadId } }),
      await readback.event.count({ where: { threadId: chat.threadId } }),
      await readback.steeringMessage.count({ where: { botId: chat.botId } }),
    ];
    const before = await rows();
    await expect(
      send("Discard me", { clientNonce: `goal-chat-${randomUUID()}`, claim: async () => false }),
    ).rejects.toBeInstanceOf(SendClaimLostError);
    expect(await rows()).toEqual(before);
    expect(await readback.run.findUniqueOrThrow({ where: { id: goal.id } })).toMatchObject({
      status: "running",
    });
  });
});
