import { randomUUID } from "node:crypto";
import type { BackgroundJobHandlers } from "@rakazo/adapter-kit";
import type { PrismaClient } from "@rakazo/db";
import { asSystem, createDb, provisionMessagingIdentity, runAsSystem } from "@rakazo/db";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { InMemoryRealtimeFanout } from "../../notifications/realtime.js";
import type { ExecutorDeps } from "../executor/executor-deps.js";
import { claimRun } from "../lifecycle/run-lifecycle.js";
import { laneScanWhere, RunStarter, RunWorkerHost } from "./run-wakeup.js";

const url = process.env.DATABASE_URL;
const describePostgres = process.env.VERIFY_DATABASE === "1" && url ? describe : describe.skip;

describePostgres("the generic takeover scan beside goal runs (PostgreSQL)", () => {
  let db: ReturnType<typeof createDb>;
  let system: PrismaClient;
  let reader: ReturnType<typeof createDb> | undefined;
  /** A second connection: it sees the claims that committed, not what the worker still holds. */
  let readback: PrismaClient;
  let identity: { userId: string; spaceId: string; botId: string; threadId: string } | undefined;
  const address = `goal-lanes-${randomUUID()}@rakazo.test`;

  beforeAll(async () => {
    db = createDb(url!);
    system = asSystem(db.prisma);
    reader = createDb(url!, { poolMax: 1, applicationName: "goal-lanes-readback" });
    readback = asSystem(reader.prisma);
    const found = await runAsSystem("goal lanes fixture", () =>
      provisionMessagingIdentity(db.prisma, { provider: "email", address }),
    );
    identity = {
      userId: found.userId,
      spaceId: found.spaceId,
      botId: found.botId,
      threadId: found.threadId,
    };
  });

  afterAll(async () => {
    try {
      if (identity) {
        await system.messagingIdentity.deleteMany({ where: { address } });
        await system.organization.deleteMany({ where: { id: identity.spaceId } });
        await system.user.deleteMany({ where: { id: identity.userId } });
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
      where: {
        spaceId: identity!.spaceId,
        status: { notIn: ["completed", "failed", "cancelled"] },
      },
      data: { status: "cancelled" },
    });
  });

  /** A run as a worker that lost its lease left it, or as a fresh queue entry. */
  async function createRun(
    trigger: string,
    data: {
      status?: string;
      leaseOwner?: string;
      leaseFence?: number;
      leaseExpiresAt?: Date;
      wakeAt?: Date;
    } = {},
  ) {
    const status = data.status ?? "queued";
    const task = await system.task.create({
      data: { ...identity!, prompt: `${trigger} work`, status },
    });
    return system.run.create({ data: { ...identity!, taskId: task.id, trigger, status, ...data } });
  }

  /**
   * Runs a worker that knows only the generic scan until it has claimed `runId`, then drains it.
   * `offered` is what the scan handed over; `claimed` is what its claim moved.
   */
  async function scanWithGenericWorker(runId: string) {
    const realtime = new InMemoryRealtimeFanout();
    const host = new RunWorkerHost(db.prisma, realtime, new RunStarter(realtime), {
      intervalMs: 20,
    });
    const offered: string[] = [];
    const claimed: string[] = [];
    const claimDeps = { prisma: system } as unknown as ExecutorDeps;
    const handlers = {
      "run.continue": async ({ runId }: { runId: string }) => {
        offered.push(runId);
        const row = await system.run.findUnique({ where: { id: runId } });
        if (row && (await claimRun(claimDeps, row, "legacy-worker"))) claimed.push(runId);
      },
    } as BackgroundJobHandlers;
    await host.start(handlers);
    try {
      await vi.waitFor(() => expect(claimed).toContain(runId), { timeout: 5_000, interval: 20 });
    } finally {
      await host.stop();
    }
    return { offered: [...new Set(offered)], claimed: [...new Set(claimed)] };
  }

  const laneReturns = async (lane: "interactive" | "background") =>
    (
      await readback.run.findMany({
        where: laneScanWhere(lane, new Date()),
        select: { id: true },
        orderBy: { createdAt: "asc" },
      })
    ).map((run) => run.id);

  it("keeps handing an ordinary run with an expired lease to a generic worker", async () => {
    const ordinary = await createRun("user", {
      status: "running",
      leaseOwner: "lost-worker",
      leaseFence: 3,
      leaseExpiresAt: new Date(0),
    });
    expect(await laneReturns("interactive")).toEqual([ordinary.id]);
    const { offered, claimed } = await scanWithGenericWorker(ordinary.id);
    expect(offered).toEqual([ordinary.id]);
    expect(claimed).toEqual([ordinary.id]);
    expect(await readback.run.findUniqueOrThrow({ where: { id: ordinary.id } })).toMatchObject({
      status: "running",
      leaseOwner: "legacy-worker",
      leaseFence: 4,
    });
  });

  it("offers no goal run to a generic worker, whatever made it due", async () => {
    const ordinary = await createRun("user", {
      status: "running",
      leaseOwner: "lost-worker",
      leaseFence: 1,
      leaseExpiresAt: new Date(0),
    });
    // A run stores neither its batch nor its generation yet, so each goal below is one without
    // them, due through each way the scan can find a run.
    const goals = [
      await createRun("goal", {
        status: "running",
        leaseOwner: "goal-worker",
        leaseFence: 5,
        leaseExpiresAt: new Date(0),
      }),
      await createRun("goal", {
        status: "leased",
        leaseOwner: "goal-worker",
        leaseFence: 1,
        leaseExpiresAt: new Date(0),
      }),
      await createRun("goal", { status: "queued" }),
      await createRun("goal", {
        status: "waiting_input",
        leaseOwner: "goal-worker",
        leaseFence: 2,
        wakeAt: new Date(0),
      }),
    ];
    expect(await laneReturns("interactive")).toEqual([ordinary.id]);
    expect(await laneReturns("background")).toEqual([]);

    const { offered, claimed } = await scanWithGenericWorker(ordinary.id);
    expect(offered).toEqual([ordinary.id]);
    expect(claimed).toEqual([ordinary.id]);
    for (const goal of goals) {
      // Nothing was written: the takeover that names the batch still finds the run as it was.
      expect(await readback.run.findUniqueOrThrow({ where: { id: goal.id } })).toEqual(goal);
    }
  });

  it("still leaves routine and reaction runs to the background lane alone", async () => {
    const routine = await createRun("routine", { status: "queued" });
    const reaction = await createRun("reaction", { status: "queued" });
    const chat = await createRun("user", { status: "queued" });
    expect(new Set(await laneReturns("background"))).toEqual(new Set([routine.id, reaction.id]));
    expect(await laneReturns("interactive")).toEqual([chat.id]);
  });
});
