import type { JobPublisher } from "@rakazo/adapter-kit";
import { goalJobKey, jobDeferral, RetryJobLaterError } from "@rakazo/adapter-kit";
import type { ClosedBatch, GoalSession, Prisma, PrismaClient, ThreadEvents } from "@rakazo/db";
import {
  deliveryWorkId,
  IsolationError,
  publishGoalChangeIn,
  runAsSystem,
  runAsTenant,
  spaceTakesWork,
  THREAD_LOCK_TRANSACTION_OPTIONS,
} from "@rakazo/db";
import {
  bindDeliveryAttemptIn,
  prepareDeliveryDestinationKeys,
} from "@rakazo/db/goal-delivery-attempt-binding";
import { checkGoalDeliveryIn } from "@rakazo/db/goal-delivery-check";
import { recordDeliveryReceiptIn } from "@rakazo/db/goal-delivery-receipt";
import { bestEffort } from "@rakazo/logging";
import {
  lockDeliveryHandle,
  mergeDeliveryStatus,
  peekEarlyDeliveryReceipt,
} from "../messaging/messaging-delivery-status.js";
import type { MessagingOutboundQueue } from "../messaging/messaging-outbound-queue.js";
import { sealRestoredHandoffsIn } from "../messaging/messaging-outbound-records.js";
import { createGoalBackups } from "./backup.js";
import {
  authorizeDeliveryLookupIn,
  createDeliveryClaims,
  readDeliveryDecisionIn,
} from "./send-claim.js";

type ReceiptLookupKey = {
  idempotencyKey: string;
  destination: { id: string; provider: string; address: string; installationId: string | null };
};

/** Supply this port only for channels that can query the exact original send key. */
export type GoalDeliveryReceiptLookup = (
  key: ReceiptLookupKey,
) => Promise<{ providerHandle: string; status: "accepted" | "confirmed" } | undefined>;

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
  probe?: {
    key: ReceiptLookupKey;
    rowId: string;
    attempt: bigint;
    actionAttempt: bigint;
    connectionVersion: bigint;
    updatedAt: Date;
    receipt: NonNullable<Awaited<ReturnType<GoalDeliveryReceiptLookup>>>;
  },
  restoreJobs?: Pick<JobPublisher, "cancelIn">,
) {
  if (!delivery.action) return false;
  const row = await tx.messagingOutbound.findUnique({
    where: { idempotencyKey: `goal-delivery:${delivery.deliveryKey}` },
    select: {
      id: true,
      provider: true,
      providerHandle: true,
      status: true,
      deliveryStatus: true,
      updatedAt: true,
    },
  });
  if (!row) return false;
  const queued = row.status === "pending" || row.status === "retry";
  if (row.status !== "sent" && !(queued && restoreJobs && !probe)) return false;
  const authority = await authorizeDeliveryLookupIn(tx, {
    workId,
    generation: delivery.generation,
    attempt: delivery.attempt,
    actionAttempt: delivery.action.attempt,
    connectionVersion: delivery.action.connectionVersion,
    channelRowId: row.id,
    keys,
    restored: !!restoreJobs,
  });
  if (authority.kind !== "authorized") return false;
  const destination = await tx.messagingIdentity.findUnique({
    where: { id: delivery.recipientKey },
    select: { id: true, provider: true, address: true, installationId: true },
  });
  if (!destination) return false;
  if (queued && restoreJobs) {
    const [sealed] = await sealRestoredHandoffsIn(tx, restoreJobs, row);
    if (!sealed) return false;
    row.updatedAt = sealed.updatedAt;
  }
  const idempotencyKey = `goal-delivery:${delivery.deliveryKey}`;
  let providerHandle = row.providerHandle;
  let status: "accepted" | "confirmed" =
    row.deliveryStatus === "delivered" || row.deliveryStatus === "read" ? "confirmed" : "accepted";
  if (!providerHandle) {
    if (row.provider && row.provider !== destination.provider) return false;
    if (!probe) {
      return {
        key: { destination, idempotencyKey },
        rowId: row.id,
        attempt: delivery.attempt,
        actionAttempt: delivery.action.attempt,
        connectionVersion: delivery.action.connectionVersion,
        updatedAt: row.updatedAt,
      };
    }
    const expected = probe.key.destination;
    if (
      probe.rowId !== row.id ||
      probe.attempt !== delivery.attempt ||
      probe.actionAttempt !== delivery.action.attempt ||
      probe.connectionVersion !== delivery.action.connectionVersion ||
      probe.updatedAt.getTime() !== row.updatedAt.getTime() ||
      probe.key.idempotencyKey !== idempotencyKey ||
      expected.id !== destination.id ||
      expected.provider !== destination.provider ||
      expected.address !== destination.address ||
      expected.installationId !== destination.installationId
    )
      return false;
    providerHandle = probe.receipt.providerHandle;
    status = probe.receipt.status;
    if (!providerHandle.trim() || (status !== "accepted" && status !== "confirmed")) return false;
  } else if (destination.provider !== row.provider) return false;
  const collision = await tx.messagingOutbound.findFirst({
    where: { provider: destination.provider, providerHandle, id: { not: row.id } },
    select: { id: true },
  });
  if (collision) return false;
  if (!row.providerHandle) {
    // A channel confirmation can precede both the lost response and this lookup.
    const early = await peekEarlyDeliveryReceipt(tx, {
      provider: destination.provider,
      handle: providerHandle,
    });
    if (early.status === "failed") return false;
    const deliveryStatus = mergeDeliveryStatus(
      early.deliveryStatus,
      status === "confirmed" ? "delivered" : "accepted",
    );
    const confirmed = deliveryStatus === "delivered" || deliveryStatus === "read";
    if (confirmed) status = "confirmed";
    const written = await tx.messagingOutbound.updateMany({
      where: { id: row.id, status: "sent", providerHandle: null, updatedAt: row.updatedAt },
      data: {
        provider: destination.provider,
        providerHandle,
        claimedAt: null,
        deliveryStatus,
        deliveryTransport: early.deliveryTransport,
        deliveredAt: confirmed ? (early.deliveredAt ?? new Date()) : null,
      },
    });
    if (written.count !== 1) return false;
    if (early.receiptId)
      await tx.messagingDeliveryReceipt.delete({ where: { id: early.receiptId } });
  }
  const result = await recordDeliveryReceiptIn(
    tx,
    row.id,
    { destination, providerHandle, status },
    keys,
  );
  if (result === "refused" && !row.providerHandle)
    throw new RetryJobLaterError(60_000, { held: true });
  if (result === "applied")
    await publishGoalChangeIn(tx, { spaceId: keys.spaceId, memberId: delivery.goal.membershipId });
  return result !== "refused";
}

/** Query an existing attempt for its owner. No delivery claim, queue or producer is available here. */
export function createOwnerReceiptCheck(
  prisma: PrismaClient,
  jobs: Pick<JobPublisher, "enqueueIn" | "cancelIn">,
  spaceId: string,
  lookup: GoalDeliveryReceiptLookup,
) {
  const backups = createGoalBackups(jobs);
  return async (
    session: GoalSession,
    input: Parameters<typeof checkGoalDeliveryIn>[2],
    keys: Parameters<typeof checkGoalDeliveryIn>[3],
  ) => {
    if (session.spaceId !== spaceId || keys.spaceId !== spaceId) throw new IsolationError();
    type Reply = NonNullable<Parameters<typeof reconcileIn>[4]> & {
      workId: string;
      generation: string;
    };
    const inspect = (reply?: Reply) =>
      runAsTenant(session, () =>
        prisma.$transaction(async (tx) => {
          if (reply)
            await lockDeliveryHandle(
              tx,
              reply.key.destination.provider,
              reply.receipt.providerHandle,
            );
          return checkGoalDeliveryIn(tx, session, input, keys, async (workId, generation) => {
            if (reply && (reply.workId !== workId || reply.generation !== generation)) return;
            const row = await deliveryFor(tx, workId, generation);
            if (row?.channel !== "external" || row.goal.spaceId !== spaceId) return;
            const result = await reconcileIn(tx, workId, row, keys, reply);
            if (result === true) {
              // Answer from the settlement transaction. A later edit may already have a new revision.
              const settled = await deliveryFor(tx, workId, generation);
              if (settled?.state !== "accepted" && settled?.state !== "confirmed")
                throw new RetryJobLaterError(60_000, { held: true });
              await backups.releaseIn(tx, "delivery", workId, generation);
              return settled.state;
            }
            if (result) return { ...result, workId, generation };
          });
        }, THREAD_LOCK_TRANSACTION_OPTIONS),
      );
    const next = await inspect();
    if (typeof next === "string" || !next) return next;
    // Channel I/O runs between transactions. A failed read leaves the original backup intact.
    let receipt: Awaited<ReturnType<GoalDeliveryReceiptLookup>>;
    try {
      receipt = await lookup(next.key);
    } catch {
      return;
    }
    if (!receipt?.providerHandle.trim()) return;
    try {
      const settled = await inspect({ ...next, receipt });
      if (typeof settled === "string") return settled;
    } catch (error) {
      if (jobDeferral(error) !== "held") throw error;
    }
  };
}

/** Called after the staging transaction commits and by the same generation's backup.
 * The queue and its immutable attempt binding commit together, before any network I/O. */
export function createStartDelivery(
  prisma: PrismaClient,
  jobs: Pick<JobPublisher, "enqueueIn" | "cancelIn">,
  spaceId: string,
  queue?: Pick<MessagingOutboundQueue, "handoffIn" | "send"> | "reconcile-only",
  lookupReceipt?: GoalDeliveryReceiptLookup,
): StartDelivery {
  const claims = createDeliveryClaims({ jobs, readDecisionIn: readDeliveryDecisionIn });
  const backups = createGoalBackups(jobs);
  const restoreJobs = queue === "reconcile-only" ? jobs : undefined;
  const held = (cause?: unknown) => new RetryJobLaterError(60_000, { held: true, cause });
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
      if (!queue && mode === "write") {
        // A receipt-only host cannot claim the outbox. It can retire a superseded
        // wake without opening destination keys or touching the current backup.
        return prisma.$transaction(async (tx) => {
          if (!(await spaceTakesWork(tx, spaceId))) throw held();
          const [stale] = await tx.$queryRaw<{ goalId: string }[]>`
            SELECT o."goalId" FROM goals g JOIN goal_outbox o ON o."goalId" = g.id
             WHERE g.id = ${initial.goalId} AND g."spaceId" = ${spaceId}
               AND o."deliveryKey" = ${initial.deliveryKey} AND o.generation = ${initial.generation}
               AND o.channel = 'external' AND g.generation > o.generation
             FOR UPDATE OF g, o
          `;
          if (!stale) throw held();
          await backups.releaseIn(tx, "delivery", workId, generation);
        });
      }
      const keys = await prepareDeliveryDestinationKeys(prisma, spaceId, mode);
      const next = await prisma
        .$transaction(async (tx) => {
          if (!(await spaceTakesWork(tx, spaceId))) throw held();
          const row = await deliveryFor(tx, workId, generation);
          if (row?.channel !== "external" || row.goal.spaceId !== spaceId) throw held();
          const reconcile = async (delivery: typeof row) => {
            const recovery = await reconcileIn(tx, workId, delivery, keys, undefined, restoreJobs);
            if (recovery === true) {
              await backups.releaseIn(tx, "delivery", workId, generation);
              return;
            }
            return recovery && lookupReceipt ? recovery : ("held" as const);
          };
          const restore = queue === "reconcile-only";
          const claim = await claims.claimDeliveryIn(
            tx,
            workId,
            generation,
            restore ? "reconcile-only" : "send",
          );
          if (claim.kind === "cancelled" || row.goal.generation > row.generation) {
            await backups.releaseIn(tx, "delivery", workId, generation);
            return;
          }
          if (claim.kind === "deferred") {
            if (claim.reason === "quiet") return;
            if (claim.reason === "reconcile") return reconcile(row);
            return "held";
          }
          if (
            !queue ||
            restore !== (claim.kind === "reconciling") ||
            !claim.destination ||
            !(await claims.ownsDeliveryIn(tx, claim))
          )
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
            async () => {
              if (!restore) return queue.handoffIn(tx, claim.deliveryKey, { ...channel, body: "" });
              // The snapshot predates the channel handoff. Keep the original key in the same
              // non-retryable state as a lost response, without scheduling a channel send.
              const original = await tx.messagingOutbound.create({
                data: {
                  ...channel,
                  idempotencyKey: `goal-delivery:${claim.deliveryKey}`,
                  body: "",
                  status: "sent",
                },
                select: { id: true },
              });
              return original.id;
            },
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
          if (binding !== "bound") return "held";
          if (restore) {
            const original = await deliveryFor(tx, workId, generation);
            if (!original) throw held();
            return reconcile(original);
          }
          return { identityId: claim.recipientKey };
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
      if (next && "key" in next) {
        let receipt: Awaited<ReturnType<GoalDeliveryReceiptLookup>>;
        try {
          receipt = await lookupReceipt?.(next.key);
        } catch (cause) {
          if (queue !== "reconcile-only") throw cause;
          throw held(cause);
        }
        if (!receipt?.providerHandle.trim()) throw held();
        await prisma.$transaction(async (tx) => {
          // Follow the same lock order as send completion and delivery callbacks.
          await lockDeliveryHandle(tx, next.key.destination.provider, receipt.providerHandle);
          const row = await deliveryFor(tx, workId, generation);
          if (row?.channel !== "external" || row.goal.spaceId !== spaceId) throw held();
          if (
            (await reconcileIn(tx, workId, row, keys, { ...next, receipt }, restoreJobs)) !== true
          )
            throw held();
          await backups.releaseIn(tx, "delivery", workId, generation);
        });
      } else if (next && queue && queue !== "reconcile-only") await queue.send([next]);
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
