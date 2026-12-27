import type { Prisma } from "@rakazo/db";
import { expect, it, vi } from "vitest";
import { MessagingDelivery } from "./messaging-delivery.js";
import type {
  MessagingDeliveryDeps,
  OutboundLane,
  OutboundRow,
} from "./messaging-outbound-queue.js";

class MirrorProbe extends MessagingDelivery {
  readonly recorded = vi.fn<(lane: OutboundLane, keys: string[]) => void>();
  readonly sent = vi.fn<(lanes: OutboundLane[]) => void>();

  override async recordIn(_tx: Prisma.TransactionClient, lane: OutboundLane, rows: OutboundRow[]) {
    this.recorded(
      lane,
      rows.map((row) => row.idempotencyKey),
    );
    return [];
  }

  override async send(lanes: OutboundLane[]) {
    this.sent(lanes);
  }
}

const batch = { batchId: "b1" };
const channelOpen = { channelEnabled: true };
const dm = { identityId: "mi-1" };

function run(id: string, ownership: typeof batch | null = null, status = "completed") {
  return {
    id,
    batch: ownership,
    status,
    trigger: "messaging",
    botId: "bot-1",
    userId: "user-1",
    spaceId: "space-1",
    threadId: "thread-1",
    bot: { name: "Bot", conversationMode: "private" },
    thread: { memberUserId: "user-1", externalConversation: null },
    sourceMessage: null,
    externalMessage: null,
    messagingMirroredAt: null,
  };
}

function setup(
  runs: ReturnType<typeof run>[],
  reply = "Here is the reply.",
  hasCommittedGoalHandoff = async (runId: string, batchId: string) =>
    runs.some((candidate) => candidate.id === runId && candidate.batch?.batchId === batchId),
) {
  const tx = {
    $queryRaw: vi.fn().mockResolvedValue([{ now: new Date(0) }]),
    messagingOutbound: { findMany: vi.fn().mockResolvedValue([]) },
  };
  const prisma = {
    run: {
      findUnique: vi.fn(
        async ({ where, include }: { where: { id: string }; include: { batch?: unknown } }) => {
          const found = runs.find(({ id }) => id === where.id);
          if (!found) return null;
          const { batch, ...fields } = found;
          return include.batch ? { ...fields, batch } : fields;
        },
      ),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    messagingIdentity: {
      findUnique: vi.fn().mockResolvedValue({
        id: dm.identityId,
        provider: "sendblue",
        botId: "bot-1",
        userId: "user-1",
        spaceId: "space-1",
      }),
    },
    message: {
      findMany: vi.fn(async ({ where }: { where: { runId: string } }) => [
        {
          id: `reply-${where.runId}`,
          role: "bot",
          seq: 1,
          clientNonce: null,
          blocks: [{ kind: "text", text: reply }],
        },
      ]),
    },
    event: { findMany: vi.fn().mockResolvedValue([]) },
    space: { findUnique: vi.fn().mockResolvedValue(null) },
    $transaction: vi.fn(async (callback: (transaction: typeof tx) => Promise<unknown>) =>
      callback(tx),
    ),
  };
  const jobs = {
    cancel: vi.fn(),
    cancelIn: vi.fn(),
    enqueue: vi.fn(),
    enqueueIn: vi.fn(),
  };
  const messaging: Pick<MessagingDeliveryDeps["messaging"], "platforms"> = {
    platforms: () => [
      { provider: "sendblue", capabilities: { direct: true, groups: true, receipt: "typing" } },
    ],
  };
  const delivery = new MirrorProbe(
    {
      prisma: prisma as unknown as MessagingDeliveryDeps["prisma"],
      messaging: messaging as MessagingDeliveryDeps["messaging"],
      jobs,
      events: { sendUserMessage: vi.fn(), notify: vi.fn() },
      artifacts: { get: vi.fn() },
    },
    hasCommittedGoalHandoff,
  );
  return { delivery, prisma, jobs };
}

function expectNoMirror({ delivery, prisma, jobs }: ReturnType<typeof setup>) {
  expect(delivery.recorded).not.toHaveBeenCalled();
  expect(delivery.sent).not.toHaveBeenCalled();
  expect(prisma.run.updateMany).not.toHaveBeenCalled();
  expect(jobs.cancel).not.toHaveBeenCalled();
}

it("keeps a completed goal run dedicated on the initial call and retry", async () => {
  const fixture = setup([run("r1", batch)]);
  const first = await fixture.delivery.deliverRun("r1", channelOpen);
  const retry = await fixture.delivery.deliverRun("r1", channelOpen);
  expect([first, retry]).toEqual(["dedicated", "dedicated"]);
  expectNoMirror(fixture);
});

it("records and sends one DM row for an ordinary completed run", async () => {
  const { delivery } = setup([run("r1")]);
  const route = await delivery.deliverRun("r1", channelOpen);
  expect(delivery.recorded.mock.calls).toEqual([[dm, ["msg:reply-r1"]]]);
  expect(delivery.sent.mock.calls).toEqual([[[dm]]]);
  expect(route).toBe("ordinary");
});

it("mirrors only the ordinary run in the two-run sample", async () => {
  const { delivery } = setup([run("r1", batch), run("r2")]);
  const first = await delivery.deliverRun("r1", channelOpen);
  const second = await delivery.deliverRun("r2", channelOpen);
  expect([first, second]).toEqual(["dedicated", "ordinary"]);
  expect(delivery.recorded).toHaveBeenCalledTimes(1);
});

it("keeps waiting progress and running goal runs ordinary", async () => {
  const { delivery } = setup([
    run("waiting", batch, "waiting_input"),
    run("running", batch, "running"),
  ]);
  const waiting = await delivery.deliverRun("waiting", { progress: true, channelEnabled: true });
  const running = await delivery.deliverRun("running", channelOpen);
  expect([waiting, running]).toEqual(["ordinary", "ordinary"]);
});

it("mirrors completed goal runs when the channel is disabled or unspecified", async () => {
  const { delivery } = setup([run("disabled", batch), run("unspecified", batch)]);
  const disabled = await delivery.deliverRun("disabled", { channelEnabled: false });
  expect(delivery.recorded).toHaveBeenCalledTimes(1);
  const unspecified = await delivery.deliverRun("unspecified", {});
  expect(delivery.recorded).toHaveBeenCalledTimes(2);
  expect([disabled, unspecified]).toEqual(["ordinary", "ordinary"]);
});

it("uses persisted ownership even when a reply claims it finished a goal", async () => {
  const fixture = setup([run("r1")], "I finished goal g1.");
  expect(await fixture.delivery.deliverRun("r1", channelOpen)).toBe("ordinary");
  expect(fixture.delivery.recorded).toHaveBeenCalledTimes(1);
});

it("routes failed and cancelled goal runs to dedicated delivery", async () => {
  const fixture = setup([run("failed", batch, "failed"), run("cancelled", batch, "cancelled")]);
  const failed = await fixture.delivery.deliverRun("failed", channelOpen);
  const cancelled = await fixture.delivery.deliverRun("cancelled", channelOpen);
  expect([failed, cancelled]).toEqual(["dedicated", "dedicated"]);
  expectNoMirror(fixture);
});

it("returns ordinary for a missing run without mirroring it", async () => {
  const fixture = setup([]);
  expect(await fixture.delivery.deliverRun("missing", channelOpen)).toBe("ordinary");
  expectNoMirror(fixture);
});

it("needs ownership, an ended run, the open channel and a non-progress call together", async () => {
  const cases: [ReturnType<typeof run>, { progress?: boolean; channelEnabled?: boolean }][] = [
    [run("all", batch), channelOpen],
    [run("unowned"), channelOpen],
    [run("running", batch, "running"), channelOpen],
    [run("closed", batch), { channelEnabled: false }],
    [run("progress", batch), { ...channelOpen, progress: true }],
  ];
  const routes: string[] = [];
  for (const [candidate, routing] of cases) {
    const { delivery } = setup([candidate]);
    routes.push(await delivery.deliverRun(candidate.id, routing));
  }
  expect(routes).toEqual(["dedicated", "ordinary", "ordinary", "ordinary", "ordinary"]);
});

it("does not suppress an ordinary mirror on a caller flag without durable channel evidence", async () => {
  const lookup = vi.fn(async () => false);
  const fixture = setup([run("r1", batch)], undefined, lookup);
  const route = await fixture.delivery.deliverRun("r1", { channelEnabled: true });
  expect(route).toBe("ordinary");
  expect(lookup).toHaveBeenCalledExactlyOnceWith("r1", "b1");
  expect(fixture.delivery.recorded.mock.calls).toEqual([[dm, ["msg:reply-r1"]]]);
});
