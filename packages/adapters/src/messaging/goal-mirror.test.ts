import { deliveryKey } from "@rakazo/core";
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

const key = deliveryKey("g1", "1", "mi-1", "external");
const handoff = {
  goalId: "g1",
  version: "1",
  recipientKey: "mi-1",
  provider: "sendblue",
  deliveryKey: key,
};
const dm = { identityId: "mi-1" };

function run(id: string, goal = false, status = "completed") {
  return {
    id,
    status,
    trigger: goal ? "goal" : "messaging",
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

function setup(runs: ReturnType<typeof run>[], reply = "Here is the reply.", evidence = [handoff]) {
  const tx = {
    $queryRaw: vi.fn().mockResolvedValue([{ now: new Date(0) }]),
    messagingOutbound: { findMany: vi.fn().mockResolvedValue([]) },
  };
  const prisma = {
    $queryRaw: vi.fn(async (_parts: TemplateStringsArray, providers: string[]) =>
      evidence.filter(({ provider }) => providers.includes(provider)),
    ),
    run: {
      findUnique: vi.fn(
        async ({ where }: { where: { id: string } }) =>
          runs.find(({ id }) => id === where.id) ?? null,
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
  const messaging: Pick<MessagingDeliveryDeps["messaging"], "platforms" | "resolvePlatforms"> = {
    platforms: () => [
      { provider: "sendblue", capabilities: { direct: true, groups: true, receipt: "typing" } },
    ],
  };
  const delivery = new MirrorProbe({
    prisma: prisma as unknown as MessagingDeliveryDeps["prisma"],
    messaging: messaging as MessagingDeliveryDeps["messaging"],
    jobs,
    events: { sendUserMessage: vi.fn(), notify: vi.fn() },
    artifacts: { get: vi.fn() },
  });
  return { delivery, prisma, jobs, messaging };
}

function expectNoMirror({ delivery, prisma, jobs }: ReturnType<typeof setup>) {
  expect(delivery.recorded).not.toHaveBeenCalled();
  expect(delivery.sent).not.toHaveBeenCalled();
  expect(prisma.run.updateMany).not.toHaveBeenCalled();
  expect(jobs.cancel).not.toHaveBeenCalled();
}

it("uses committed handoff evidence on normal completion and retry", async () => {
  const fixture = setup([run("r1", true), run("r2")]);
  await fixture.delivery.deliverRun("r1");
  await fixture.delivery.deliverRun("r1");
  expectNoMirror(fixture);
  await fixture.delivery.deliverRun("r2");
  expect(fixture.delivery.recorded.mock.calls).toEqual([[dm, ["msg:reply-r2"]]]);
});

it.each([
  ["missing", []],
  ["wrong result key", [{ ...handoff, deliveryKey: deliveryKey("g1", "2", "mi-1", "external") }]],
  ["disabled provider", [{ ...handoff, provider: "disabled" }]],
] as const)("preserves the ordinary mirror with %s evidence", async (_label, evidence) => {
  const fixture = setup([run("r1", true)], undefined, [...evidence]);
  await fixture.delivery.deliverRun("r1");
  expect(fixture.delivery.sent.mock.calls).toEqual([[[]]]);
});

it("does not query committed handoff evidence for a progress call", async () => {
  const fixture = setup([run("r1", true)]);
  await fixture.delivery.deliverRun("r1", { progress: true });
  expect(fixture.prisma.$queryRaw).not.toHaveBeenCalled();
});

it("uses current deployment settings even if the provider cache is stale", async () => {
  const { delivery, messaging } = setup([run("r1", true)]);
  const enabled = messaging.platforms();
  messaging.resolvePlatforms = async () => [];
  await delivery.deliverRun("r1");
  expect(delivery.sent).toHaveBeenCalledTimes(1);
  messaging.platforms = () => [];
  messaging.resolvePlatforms = async () => enabled;
  await delivery.deliverRun("r1");
  expect(delivery.sent).toHaveBeenCalledTimes(1);
});
