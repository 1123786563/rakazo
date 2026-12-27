import type { JobPublisher } from "@rakazo/adapter-kit";
import { goalJobKey, RetryJobLaterError } from "@rakazo/adapter-kit";
import type { ClosedBatch, Prisma, PrismaClient, ThreadEvents } from "@rakazo/db";
import { deliveryWorkId, publishGoalChangeIn, runAsSystem, spaceTakesWork } from "@rakazo/db";
import {
  bindDeliveryAttemptIn,
  prepareDeliveryDestinationKeys,
} from "@rakazo/db/goal-delivery-attempt-binding";
import { recordDeliveryReceiptIn } from "@rakazo/db/goal-delivery-receipt";
import { bestEffort } from "@rakazo/logging";
import type { MessagingOutboundQueue } from "../messaging/messaging-outbound-queue.js";
import { createGoalBackups } from "./backup.js";
import {
  authorizeDeliveryLookupIn,
  createDeliveryClaims,
  readDeliveryDecisionIn,
} from "./send-claim.js";

type StartDelivery = (workId: string, generation: string) => Promise<void>;

async function deliveryFor(tx: Prisma.TransactionClient, workId: string, generation: string) {
  const [goalId] = workId.split("/");
  if (!goalId) return;
  const rows = await tx.goalOutbox.findMany({
    where: { goalId, generation: BigInt(generation) },
    select: {
      goalId: true,
      deliveryKey: true,
      recipientKey: true,
      channel: true,
      state: true,
      generation: true,
      attempt: true,
      goal: { select: { spaceId: true, membershipId: true, generation: true } },
      action: { select: { attempt: true, connectionVersion: true } },
    },
  });
  const matches = rows.filter((row) => deliveryWorkId(goalId, row.deliveryKey) === workId);
  return matches.length === 1 ? matches[0] : undefined;
}

/** Only look up the original channel record. An unresolved attempt is never another first send. */
async function reconcileIn(
  tx: Prisma.TransactionClient,
  workId: string,
  delivery: NonNullable<Awaited<ReturnType<typeof deliveryFor>>>,
  keys: Awaited<ReturnType<typeof prepareDeliveryDestinationKeys>>,
) {
  if (!delivery.action) return false;
  const row = await tx.messagingOutbound.findUnique({
    where: { idempotencyKey: `goal-delivery:${delivery.deliveryKey}` },
    select: { id: true, provider: true, providerHandle: true, status: true, deliveryStatus: true },
  });
  if (!row?.providerHandle || !row.provider || row.status !== "sent") return false;
  const authority = await authorizeDeliveryLookupIn(tx, {
    workId,
    generation: delivery.generation,
    attempt: delivery.attempt,
    actionAttempt: delivery.action.attempt,
    connectionVersion: delivery.action.connectionVersion,
    channelRowId: row.id,
  });
  if (authority.kind !== "authorized") return false;
  const collision = await tx.messagingOutbound.findFirst({
    where: { provider: row.provider, providerHandle: row.providerHandle, id: { not: row.id } },
    select: { id: true },
  });
  if (collision) return false;
  const destination = await tx.messagingIdentity.findUnique({
    where: { id: delivery.recipientKey },
    select: { id: true, provider: true, address: true, installationId: true },
  });
  if (!destination || destination.provider !== row.provider) return false;
  const status =
    row.deliveryStatus === "delivered" || row.deliveryStatus === "read" ? "confirmed" : "accepted";
  const result = await recordDeliveryReceiptIn(
    tx,
    row.id,
    { destination, providerHandle: row.providerHandle, status },
    keys,
  );
  if (result === "applied")
    await publishGoalChangeIn(tx, { spaceId: keys.spaceId, memberId: delivery.goal.membershipId });
  return result !== "refused";
}

/** Called after the staging transaction commits and by the same generation's backup.
 * The queue and its immutable attempt binding commit together, before any network I/O. */
export function createStartDelivery(
  prisma: PrismaClient,
  jobs: Pick<JobPublisher, "enqueueIn" | "cancelIn">,
  spaceId: string,
  queue?: Pick<MessagingOutboundQueue, "handoffIn" | "send">,
): StartDelivery {
  const claims = createDeliveryClaims({ jobs, readDecisionIn: readDeliveryDecisionIn });
  const backups = createGoalBackups(jobs);
  const held = () => new RetryJobLaterError(60_000, { held: true });
  return (workId, generation) =>
    runAsSystem("start or reconcile a committed goal result", async () => {
      goalJobKey({ stage: "delivery", workId, generation });
      const initial = await deliveryFor(prisma, workId, generation);
      if (!initial || initial.goal.spaceId !== spaceId) throw held();
      if (initial.channel === "inbox") {
        // Staging already committed the owner's local copy. It has no channel to contact.
        return prisma.$transaction(async (tx) => {
          if (!(await spaceTakesWork(tx, spaceId))) throw held();
          const [copy] = await tx.$queryRaw<{ goalId: string }[]>`
            SELECT o."goalId" FROM goals g JOIN goal_outbox o ON o."goalId" = g.id
             WHERE g.id = ${initial.goalId} AND g."spaceId" = ${spaceId}
               AND o."deliveryKey" = ${initial.deliveryKey} AND o.generation = ${initial.generation}
               AND o.channel = 'inbox' AND o."recipientKey" = g."ownerId" AND o."actionId" IS NULL
             FOR UPDATE OF g, o
          `;
          if (!copy) throw held();
          await backups.releaseIn(tx, "delivery", workId, generation);
        });
      }
      if (initial.channel !== "external") throw held();
      const mode = initial.state === "pending" || initial.state === "deferred" ? "write" : "read";
      if (!queue && mode === "write") throw held();
      const keys = await prepareDeliveryDestinationKeys(prisma, spaceId, mode);
      const next = await prisma
        .$transaction(async (tx) => {
          if (!(await spaceTakesWork(tx, spaceId))) throw held();
          const row = await deliveryFor(tx, workId, generation);
          if (row?.channel !== "external" || row.goal.spaceId !== spaceId) throw held();
          const claim = await claims.claimDeliveryIn(tx, workId, generation);
          if (claim.kind === "cancelled" || row.goal.generation > row.generation) {
            await backups.releaseIn(tx, "delivery", workId, generation);
            return;
          }
          if (claim.kind === "deferred") {
            if (claim.reason === "quiet") return;
            if (claim.reason === "reconcile" && (await reconcileIn(tx, workId, row, keys))) {
              await backups.releaseIn(tx, "delivery", workId, generation);
              return;
            }
            return "held";
          }
          if (!queue || !claim.destination || !(await claims.ownsDeliveryIn(tx, claim)))
            throw held();
          const channel = { kind: "dm", identityId: claim.recipientKey } as const;
          const collision = await tx.messagingOutbound.findUnique({
            where: { idempotencyKey: `goal-delivery:${claim.deliveryKey}` },
            select: { id: true },
          });
          if (collision) throw held();
          const binding = await bindDeliveryAttemptIn(
            tx,
            claim,
            channel,
            claim.destination,
            () => queue.handoffIn(tx, claim.deliveryKey, { ...channel, body: "" }),
            keys,
          );
          if (binding === "conflict") throw held();
          const updated = await tx.goalOutbox.updateMany({
            where: {
              goalId: claim.goalId,
              deliveryKey: claim.deliveryKey,
              recipientKey: claim.recipientKey,
              channel: claim.channel,
              generation: claim.generation,
              attempt: claim.attempt,
              state: "sending",
            },
            data: { state: "uncertain", leaseUntil: null },
          });
          if (updated.count !== 1) throw held();
          return binding === "bound" ? { identityId: claim.recipientKey } : "held";
        })
        .catch(async (error) => {
          if (!(error instanceof RetryJobLaterError)) {
            // A failed handoff transaction cannot have sent. Do not replace a successor's backup.
            await prisma.$transaction(async (tx) => {
              const row = await deliveryFor(tx, workId, generation);
              if (row?.goal.spaceId !== spaceId) return;
              const [pending] = await tx.$queryRaw<{ now: Date }[]>`
                SELECT clock_timestamp() AT TIME ZONE 'UTC' AS now FROM goal_outbox
                WHERE "goalId"=${row.goalId} AND "deliveryKey"=${row.deliveryKey}
                  AND generation=${row.generation} AND state='pending' FOR UPDATE
              `;
              if (pending)
                await createGoalBackups(jobs, () => pending.now).dueNowIn(
                  tx,
                  "delivery",
                  workId,
                  generation,
                );
            });
          }
          throw error;
        });
      if (next === "held") throw held();
      if (next && queue) await queue.send([next]);
    });
}

/** Reuse the finish transaction's staging and start only after its durable commit. */
export function startGoalDeliveriesAfterFinalize(
  finalize: ThreadEvents["finalizeRun"],
  start: StartDelivery,
): ThreadEvents["finalizeRun"] {
  return async (input) => {
    let deliveries: ClosedBatch["deliveries"];
    const result = await finalize({
      ...input,
      async onGoalClosedIn(tx, closed) {
        await input.onGoalClosedIn?.(tx, closed);
        deliveries = closed.deliveries;
      },
    });
    if (result && deliveries?.length) {
      await Promise.all(
        deliveries
          .filter((delivery) => delivery.code === "staged" && delivery.channel === "external")
          .map((delivery) =>
            bestEffort(
              "start committed goal delivery",
              start(delivery.workId, String(delivery.generation)).catch((error) => {
                if (!(error instanceof RetryJobLaterError)) throw error;
              }),
            ),
          ),
      );
    }
    return result;
  };
}
