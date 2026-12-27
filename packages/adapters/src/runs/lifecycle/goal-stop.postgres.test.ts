import { randomUUID } from "node:crypto";
import type { SandboxProvider } from "@rakazo/adapter-kit";
import type { PrismaClient, ThreadEvents } from "@rakazo/db";
import {
  asSystem,
  createDb,
  provisionMessagingIdentity,
  runAsSystem,
  runAsTenant,
  THREAD_LOCK_TRANSACTION_OPTIONS,
} from "@rakazo/db";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cancelThreadRuns, STOPPED_BY_MESSAGE_NOTE, stopThreadRuns } from "./thread-stop.js";

const url = process.env.DATABASE_URL;
const describePostgres = process.env.VERIFY_DATABASE === "1" && url ? describe : describe.skip;

describePostgres("Stop on a chat that also runs a delegated goal (PostgreSQL)", () => {
  let db: ReturnType<typeof createDb>;
  let prisma: PrismaClient;
  let system: PrismaClient;
  let reader: ReturnType<typeof createDb> | undefined;
  /** A second connection: it sees only what committed. */
  let readback: PrismaClient;
  let space: { spaceId: string; userId: string };
  let chat: { botId: string; threadId: string };
  let peer: { botId: string; threadId: string };
  let addressOwner: { userId: string; spaceId: string } | undefined;
  const address = `goal-stop-${randomUUID()}@rakazo.test`;

  beforeAll(async () => {
    db = createDb(url!);
    prisma = db.prisma;
    system = asSystem(db.prisma);
    reader = createDb(url!, { poolMax: 1, applicationName: "goal-stop-readback" });
    readback = asSystem(reader.prisma);
    const found = await runAsSystem("goal stop fixture", () =>
      provisionMessagingIdentity(prisma, { provider: "email", address }),
    );
    space = { spaceId: found.spaceId, userId: found.userId };
    addressOwner = space;
    chat = { botId: found.botId, threadId: found.threadId };
    // Another private chat of the same owner: a Stop in one chat never reaches it.
    const peerBot = await system.bot.create({
      data: { ...space, name: "Peer", color: "blue" },
    });
    const peerThread = await system.thread.create({ data: { ...space, botId: peerBot.id } });
    peer = { botId: peerBot.id, threadId: peerThread.id };
  });

  afterAll(async () => {
    try {
      if (addressOwner) {
        await system.messagingIdentity.deleteMany({ where: { address } });
        await system.organization.deleteMany({ where: { id: addressOwner.spaceId } });
        await system.user.deleteMany({ where: { id: addressOwner.userId } });
      }
    } finally {
      if (reader) {
        await reader.prisma.$disconnect();
        await reader.pool.end();
      }
      await db?.prisma.$disconnect();
      await db?.pool.end();
    }
  });

  beforeEach(async () => {
    await system.run.updateMany({
      where: { spaceId: space.spaceId, status: { notIn: ["completed", "failed", "cancelled"] } },
      data: { status: "cancelled", completedAt: new Date() },
    });
  });

  /** A run at work in `chat` or the `peer` chat, leased by its worker, or already finished. */
  async function seedRun(
    which: "chat" | "peer",
    data: {
      trigger: string;
      status: "running" | "completed";
      leaseOwner?: string;
      leaseFence?: number;
    },
  ) {
    const owner = which === "chat" ? chat : peer;
    const task = await system.task.create({
      data: { ...space, ...owner, prompt: `${data.trigger} ${data.status}`, status: data.status },
    });
    return system.run.create({
      data: {
        ...space,
        ...owner,
        taskId: task.id,
        ...data,
        ...(data.status === "completed"
          ? { completedAt: new Date() }
          : {
              startedAt: new Date(),
              leaseOwner: data.leaseOwner ?? "chat-worker",
              leaseFence: data.leaseFence ?? 1,
              leaseExpiresAt: new Date(Date.now() + 60_000),
            }),
      },
    });
  }

  const row = (id: string) => readback.run.findUniqueOrThrow({ where: { id } });
  const cancelledEventRunIds = (...runIds: string[]) =>
    readback.event
      .findMany({
        where: { type: "run.cancelled", runId: { in: runIds } },
        select: { runId: true },
      })
      .then((events) => events.map((event) => event.runId));
  const stopIn = <T>(stop: () => Promise<T>) => runAsTenant(space, stop);
  /** Notes Stop leaves in this chat, as system messages. */
  const systemNotes = async () => {
    const notes = await readback.message.findMany({
      where: { threadId: chat.threadId, role: "system" },
      select: { blocks: true },
    });
    return JSON.stringify(notes);
  };
  const fakeEvents = () =>
    ({
      notify: vi.fn(async () => {}),
      publishSpaceChange: vi.fn(async () => {}),
    }) as unknown as ThreadEvents;

  it("stops only the chat's ordinary run and leaves the goal, the finished run and the other chat as they were", async () => {
    const ordinary = await seedRun("chat", { trigger: "user", status: "running", leaseFence: 2 });
    const goal = await seedRun("chat", {
      trigger: "goal",
      status: "running",
      leaseOwner: "goal-worker",
      leaseFence: 7,
    });
    const finished = await seedRun("chat", { trigger: "user", status: "completed" });
    const other = await seedRun("peer", { trigger: "user", status: "running", leaseFence: 3 });
    const events = fakeEvents();

    await stopIn(() =>
      stopThreadRuns(
        { prisma, sandbox: {} as SandboxProvider, events },
        { ...space, email: "goal-stop@rakazo.test", isDeploymentOwner: false },
        { kind: "bot", ...chat },
      ),
    );

    expect(await row(ordinary.id)).toMatchObject({ status: "cancelled" });
    expect(await row(goal.id)).toEqual(goal);
    expect(await row(finished.id)).toEqual(finished);
    expect(await row(other.id)).toEqual(other);
    expect(await cancelledEventRunIds(ordinary.id, goal.id, finished.id, other.id)).toEqual([
      ordinary.id,
    ]);
  });

  it("cancels nothing on a second Stop and reaches no goal through a helper or routine scope", async () => {
    const ordinary = await seedRun("chat", { trigger: "user", status: "running" });
    const goal = await seedRun("chat", { trigger: "goal", status: "running" });
    const target = { kind: "bot" as const, ...chat };
    const stop = (scope?: Parameters<typeof cancelThreadRuns>[3]) =>
      stopIn(() =>
        prisma.$transaction(
          cancelThreadRuns(space, target, undefined, scope),
          THREAD_LOCK_TRANSACTION_OPTIONS,
        ),
      );

    expect((await stop()).runIds).toEqual([ordinary.id]);
    expect(await stop()).toMatchObject({ runIds: [], eventSeq: null });
    expect((await stop({ routineId: "no-such-routine", runId: goal.id })).runIds).toEqual([]);
    expect((await stop("no-such-helper-message")).runIds).toEqual([]);
    expect(await row(goal.id)).toEqual(goal);
    expect(await cancelledEventRunIds(ordinary.id, goal.id)).toEqual([ordinary.id]);
  });

  it("leaves nothing behind when the Stop rolls back, and signals nothing", async () => {
    const ordinary = await seedRun("chat", { trigger: "user", status: "running", leaseFence: 4 });
    const goal = await seedRun("chat", { trigger: "goal", status: "running" });
    const notesBefore = await systemNotes();

    await expect(
      stopIn(() =>
        prisma.$transaction(async (tx) => {
          const stop = await cancelThreadRuns(
            space,
            { kind: "bot", ...chat },
            { botId: chat.botId },
          )(tx);
          expect(stop.runIds).toEqual([ordinary.id]);
          throw new Error("caller failed before commit");
        }, THREAD_LOCK_TRANSACTION_OPTIONS),
      ),
    ).rejects.toThrow("caller failed before commit");

    expect(await row(ordinary.id)).toEqual(ordinary);
    expect(await row(goal.id)).toEqual(goal);
    expect(await cancelledEventRunIds(ordinary.id, goal.id)).toEqual([]);
    expect(await systemNotes()).toBe(notesBefore);
  });

  it("lets a Stop sent as text note the chat while the goal keeps running", async () => {
    const ordinary = await seedRun("chat", { trigger: "user", status: "running" });
    const goal = await seedRun("chat", { trigger: "goal", status: "running" });

    const stop = await stopIn(() =>
      prisma.$transaction(
        cancelThreadRuns(space, { kind: "bot", ...chat }, { botId: chat.botId }),
        THREAD_LOCK_TRANSACTION_OPTIONS,
      ),
    );

    expect(stop.runIds).toEqual([ordinary.id]);
    expect(await row(goal.id)).toEqual(goal);
    expect(await systemNotes()).toContain(STOPPED_BY_MESSAGE_NOTE);
  });
});
