import type { JobPublisher, MessagingOutboundStatus } from "@rakazo/adapter-kit";
import type { Prisma, PrismaClient } from "@rakazo/db";
import {
  contentEncryptionOf,
  currentDbContext,
  deliveryWorkId,
  isUniqueViolation,
  publishGoalChangeIn,
} from "@rakazo/db";
import {
  prepareDeliveryDestinationKeys,
  readDeliveryAttemptBindingIn,
} from "@rakazo/db/goal-delivery-attempt-binding";
import { recordDeliveryReceiptIn } from "@rakazo/db/goal-delivery-receipt";
import { createGoalBackups } from "../goals/backup.js";

/**
 * Distinct delivery lifecycle states stored separately from outbox queue status:
 * `accepted` marks the vendor's HTTP acceptance; `sent` / `delivered` / `read` / `failed`
 * come from signed provider callbacks.
 */
type MessagingDeliveryState = "accepted" | "sent" | "delivered" | "read" | "failed";

const PROGRESS_RANK: Readonly<Record<Exclude<MessagingDeliveryState, "failed">, number>> = {
  accepted: 1,
  sent: 2,
  delivered: 3,
  read: 4,
};

const RECEIPT_RETENTION_MS = 24 * 60 * 60 * 1000;

/** Normalizes a provider status token onto the delivery lifecycle; unknown tokens return null. */
export function normalizeDeliveryStatus(
  status: string,
): Exclude<MessagingDeliveryState, "accepted"> | null {
  const upper = status.trim().toUpperCase();
  if (upper === "ERROR" || upper === "DECLINED" || upper === "FAILED") return "failed";
  if (upper === "SENT") return "sent";
  if (upper === "DELIVERED") return "delivered";
  if (upper === "READ") return "read";
  return null;
}

/**
 * How a delivery stands once the channel has spoken: it took the delivery (`accepted`), confirmed
 * it reached the recipient (`confirmed`), is known not to have delivered it (`failed`), or left
 * the outcome unknown (`uncertain`, such as a timeout).
 */
export type DeliveryOutcome = "accepted" | "confirmed" | "failed" | "uncertain";

/** The record kept for one delivery key: who it is for, which attempt it is on, how it stands and what the member has read. */
export interface DeliveryRecord {
  /** The business delivery key of the goal's result for one recipient and channel. */
  readonly key: string;
  readonly recipient: string;
  /** The number of the send attempt the record is on, as a decimal string. */
  readonly attempt: string;
  /** Null until a receipt says how the channel answered. */
  readonly state: DeliveryOutcome | null;
  /** The result version the member has read. A receipt never moves it. */
  readonly readVersion: string | null;
}

/** A receipt the caller verified with the channel: the delivery, recipient and attempt it speaks for, and what it says. */
export interface VerifiedDeliveryReceipt {
  readonly key: string;
  readonly recipient: string;
  readonly attempt: string;
  readonly state: DeliveryOutcome;
}

/** What one verified receipt left: the record as it stands, whether a confirmation notice is due, and why nothing changed. */
export interface MergedDeliveryStatus {
  readonly record: DeliveryRecord;
  /** True only for the receipt that first confirms the delivery: one notice for it, never a second. */
  readonly notify: boolean;
  /** Set when the receipt changed nothing: another delivery, recipient or attempt, or an outcome the record already passed. */
  readonly ignored: "key" | "recipient" | "attempt" | "state" | null;
}

/**
 * Monotonic merge so out-of-order or duplicate callbacks never downgrade a newer delivery state.
 * `failed` is terminal over `accepted` and `sent`, while confirmed handset `delivered` and `read`
 * are never overwritten by a delayed failure callback.
 */
export function mergeDeliveryStatus(
  current: string | null | undefined,
  incoming: MessagingDeliveryState,
): MessagingDeliveryState;
/**
 * Merges a receipt the caller has verified with the channel into the record kept for its
 * delivery. The receipt counts only for the delivery, recipient and attempt it names, so one
 * for another recipient or a forged older attempt changes nothing, and a late trusted receipt
 * never overwrites a newer attempt. A confirmation ends the matter and is noticed once; an
 * acceptance is never the member's read and never undoes a confirmation; an unknown answer
 * (a timeout) never turns a delivery into a failure. The read position stays as it is.
 */
export function mergeDeliveryStatus(
  current: DeliveryRecord | null | undefined,
  receipt: VerifiedDeliveryReceipt,
): MergedDeliveryStatus;
export function mergeDeliveryStatus(
  current: string | DeliveryRecord | null | undefined,
  incoming: MessagingDeliveryState | VerifiedDeliveryReceipt,
): MessagingDeliveryState | MergedDeliveryStatus {
  if (typeof incoming === "string") {
    return mergeChannelStatus(current as string | null | undefined, incoming);
  }
  return mergeVerifiedReceipt(current as DeliveryRecord | null | undefined, incoming);
}

function mergeChannelStatus(
  current: string | null | undefined,
  incoming: MessagingDeliveryState,
): MessagingDeliveryState {
  if (!current || !isDeliveryState(current)) return incoming;
  if (current === incoming) return current;
  if (current === "failed") return "failed";
  if (incoming === "failed") {
    return current === "delivered" || current === "read" ? current : "failed";
  }
  return PROGRESS_RANK[incoming] >= PROGRESS_RANK[current] ? incoming : current;
}

const ATTEMPT_NUMBER = /^(0|[1-9][0-9]{0,18})$/;
const MAX_ATTEMPT = 9223372036854775807n;

function isOutcome(value: unknown): value is DeliveryOutcome {
  return (
    value === "accepted" || value === "confirmed" || value === "failed" || value === "uncertain"
  );
}

function checkedText(value: unknown, name: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new TypeError(`A delivery ${name} is a non-empty string`);
  }
  return value;
}

function checkedAttempt(value: unknown): string {
  if (typeof value !== "string" || !ATTEMPT_NUMBER.test(value) || BigInt(value) > MAX_ATTEMPT) {
    throw new TypeError("A delivery attempt is a decimal string within a signed 64-bit integer");
  }
  return value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function checkedRecord(value: unknown): DeliveryRecord {
  if (!isRecord(value)) throw new TypeError("A delivery record is an object");
  const { state, readVersion } = value;
  if (state !== null && !isOutcome(state)) {
    throw new TypeError("A delivery record's state is an outcome or null");
  }
  if (readVersion !== null && typeof readVersion !== "string") {
    throw new TypeError("A delivery record's read version is a string or null");
  }
  return {
    key: checkedText(value.key, "key"),
    recipient: checkedText(value.recipient, "recipient"),
    attempt: checkedAttempt(value.attempt),
    state,
    readVersion,
  };
}

function checkedReceipt(value: unknown): VerifiedDeliveryReceipt {
  if (!isRecord(value)) throw new TypeError("A verified receipt is an object");
  if (!isOutcome(value.state)) {
    throw new TypeError("A verified receipt's state is accepted, confirmed, failed or uncertain");
  }
  return {
    key: checkedText(value.key, "key"),
    recipient: checkedText(value.recipient, "recipient"),
    attempt: checkedAttempt(value.attempt),
    state: value.state,
  };
}

// What a verified outcome leaves a delivery at. A confirmation ends the matter; an unknown
// answer never undoes a known one; a known failure stands against a later acceptance.
function nextOutcome(current: DeliveryOutcome, incoming: DeliveryOutcome): DeliveryOutcome {
  if (current === "confirmed" || incoming === "confirmed") return "confirmed";
  if (incoming === "uncertain") return current;
  if (current === "uncertain") return incoming;
  return current === "failed" ? "failed" : incoming;
}

function mergeVerifiedReceipt(
  current: DeliveryRecord | null | undefined,
  incoming: VerifiedDeliveryReceipt,
): MergedDeliveryStatus {
  const receipt = checkedReceipt(incoming);
  if (current === null || current === undefined) {
    return {
      record: { ...receipt, readVersion: null },
      notify: receipt.state === "confirmed",
      ignored: null,
    };
  }
  const record = checkedRecord(current);
  for (const field of ["key", "recipient", "attempt"] as const) {
    if (record[field] !== receipt[field]) {
      return { record, notify: false, ignored: field };
    }
  }
  if (record.state === receipt.state) return { record, notify: false, ignored: "state" };
  const state = record.state === null ? receipt.state : nextOutcome(record.state, receipt.state);
  if (state === record.state) return { record, notify: false, ignored: "state" };
  return {
    record: { ...record, state },
    notify: state === "confirmed",
    ignored: null,
  };
}

function isDeliveryState(value: string): value is MessagingDeliveryState {
  return (
    value === "accepted" ||
    value === "sent" ||
    value === "delivered" ||
    value === "read" ||
    value === "failed"
  );
}

/** Outbound row status corresponding to a delivery state (`failed` fails the outbox row). */
function outboxStatusForDelivery(state: MessagingDeliveryState): "sent" | "failed" {
  return state === "failed" ? "failed" : "sent";
}

function deliveredTimestamp(
  existing: Date | null | undefined,
  state: MessagingDeliveryState,
  now: Date,
): Date | null {
  if (existing) return existing;
  return state === "delivered" || state === "read" ? now : null;
}

/**
 * Serializes delivery-status callbacks and outbox `finish()` writes for one `(provider, handle)`
 * pair so concurrent callbacks or early-receipt races cannot lose or regress delivery state.
 */
export async function lockDeliveryHandle(
  tx: Prisma.TransactionClient,
  provider: string,
  handle: string,
): Promise<void> {
  if (typeof tx.$executeRaw !== "function") return;
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`messaging_delivery:${provider}:${handle}`}, 0))`;
}

async function prepareGoalReceiptIn(
  tx: Prisma.TransactionClient,
  row: { id: string; threadId: string | null; idempotencyKey: string } | undefined,
  provider: string,
  handle: string,
  goalStatus: "accepted" | "confirmed" | null,
  keys: Awaited<ReturnType<typeof prepareDeliveryDestinationKeys>> | undefined,
  checkGoal: unknown,
  jobs?: Pick<JobPublisher, "enqueueIn" | "cancelIn">,
) {
  const binding =
    checkGoal && row?.idempotencyKey?.startsWith("goal-delivery:")
      ? await readDeliveryAttemptBindingIn(tx, row.id)
      : undefined;
  // Lock the goal before the channel row, matching the receipt writer's lock order.
  const [goal] = binding
    ? await tx.$queryRaw<{ spaceId: string; membershipId: string }[]>`
          SELECT "spaceId", "membershipId" FROM goals WHERE id = ${binding.goalId} FOR UPDATE
        `
    : [];
  if (goal && keys?.spaceId !== goal.spaceId) return goal.spaceId;

  return async () => {
    if (row && binding && goal && keys && goalStatus) {
      const identity = await tx.messagingIdentity.findUnique({
        where: { id: binding.recipientKey },
        select: { id: true, provider: true, address: true, installationId: true },
      });
      if (identity && identity.provider === provider) {
        const result = await recordDeliveryReceiptIn(
          tx,
          row.id,
          {
            destination: { ...identity, ...(row.threadId ? { threadId: row.threadId } : {}) },
            providerHandle: handle,
            status: goalStatus,
          },
          keys,
        );
        if (jobs && result !== "refused")
          await createGoalBackups(jobs).releaseIn(
            tx,
            "delivery",
            deliveryWorkId(binding.goalId, binding.deliveryKey),
            String(binding.generation),
          );
        if (result === "applied" && (goalStatus === "confirmed" || jobs)) {
          await publishGoalChangeIn(tx, { spaceId: goal.spaceId, memberId: goal.membershipId });
        }
      }
    }
  };
}

/**
 * Applies a signed provider delivery-status callback, scoped to `event.provider` and `event.handle`.
 * If the callback arrives before the send response commits `providerHandle`, it is buffered in
 * `messaging_delivery_receipts` and reconciled when `finish()` records the handle.
 */
export async function applyMessagingOutboundStatus(
  prisma: PrismaClient,
  event: MessagingOutboundStatus,
): Promise<void> {
  const incoming = normalizeDeliveryStatus(event.status);
  if (!incoming || !event.provider || !event.handle) return;
  const now = new Date();
  const goalStatus = incoming === "sent" ? "accepted" : incoming === "failed" ? null : "confirmed";
  const checkGoal =
    goalStatus && currentDbContext()?.kind === "system" && contentEncryptionOf(prisma);
  let keys: Awaited<ReturnType<typeof prepareDeliveryDestinationKeys>> | undefined;
  const apply = () =>
    prisma.$transaction(async (tx) => {
      await lockDeliveryHandle(tx, event.provider, event.handle);
      const rows = await findProviderOutboundRows(tx, event.provider, event.handle);
      if (rows.length > 0) {
        const row = rows.length === 1 ? rows[0] : undefined;
        const commitReceipt = await prepareGoalReceiptIn(
          tx,
          row,
          event.provider,
          event.handle,
          goalStatus,
          keys,
          checkGoal,
        );
        if (typeof commitReceipt === "string") return commitReceipt;
        for (const row of rows) {
          const nextDelivery = mergeDeliveryStatus(row.deliveryStatus, incoming);
          const nextStatus = outboxStatusForDelivery(nextDelivery);
          const acceptedIncoming = nextDelivery === incoming;
          await tx.messagingOutbound.update({
            where: { id: row.id },
            data: {
              status: nextStatus,
              deliveryStatus: nextDelivery,
              ...(acceptedIncoming && event.transport
                ? { deliveryTransport: event.transport }
                : {}),
              ...(acceptedIncoming && nextDelivery === "failed" && event.errorCode
                ? { deliveryErrorCode: event.errorCode }
                : {}),
              deliveredAt: deliveredTimestamp(row.deliveredAt, nextDelivery, now),
            },
          });
        }
        await commitReceipt();
        return;
      }
      const existing = await tx.messagingDeliveryReceipt.findUnique({
        where: { provider_handle: { provider: event.provider, handle: event.handle } },
      });
      if (existing) {
        const merged = mergeDeliveryStatus(existing.status, incoming);
        const acceptedIncoming = merged === incoming;
        const alreadyDelivered = existing.status === "delivered" || existing.status === "read";
        const nextOccurredAt = alreadyDelivered
          ? existing.occurredAt
          : merged === "delivered" || merged === "read"
            ? now
            : existing.occurredAt;
        await tx.messagingDeliveryReceipt.update({
          where: { id: existing.id },
          data: {
            status: merged,
            ...(acceptedIncoming && event.transport ? { transport: event.transport } : {}),
            ...(acceptedIncoming && merged === "failed" && event.errorCode
              ? { errorCode: event.errorCode }
              : {}),
            occurredAt: nextOccurredAt,
          },
        });
        return;
      }
      await tx.messagingDeliveryReceipt.create({
        data: {
          provider: event.provider,
          handle: event.handle,
          status: incoming,
          transport: event.transport ?? null,
          errorCode: incoming === "failed" ? (event.errorCode ?? null) : null,
          occurredAt: now,
        },
      });
    });
  async function applyWithKeys() {
    let spaceId = await apply();
    while (spaceId) {
      // Key lookup may use its own connection. Release all locks first and recheck on reentry.
      keys = await prepareDeliveryDestinationKeys(prisma, spaceId);
      spaceId = await apply();
    }
  }

  try {
    await applyWithKeys();
  } catch (error) {
    // Two early webhooks for the same handle raced on create; retry once to merge monotonically.
    if (!isUniqueViolation(error)) throw error;
    await applyWithKeys();
  }
}

/**
 * Peeks any buffered early receipt for `(provider, handle)` without deleting it yet, so `finish()`
 * can confirm it still owns the send claim before deleting the receipt.
 */
export async function peekEarlyDeliveryReceipt(
  tx: Prisma.TransactionClient,
  input: { provider: string; handle: string; transport?: string | null },
): Promise<{
  receiptId: string | null;
  status: "sent" | "failed";
  deliveryStatus: MessagingDeliveryState;
  deliveryTransport: string | null;
  deliveryErrorCode: string | null;
  deliveredAt: Date | null;
}> {
  const receipt = input.handle
    ? await tx.messagingDeliveryReceipt.findUnique({
        where: { provider_handle: { provider: input.provider, handle: input.handle } },
      })
    : null;
  if (!receipt) {
    return {
      receiptId: null,
      status: "sent",
      deliveryStatus: "accepted",
      deliveryTransport: input.transport ?? null,
      deliveryErrorCode: null,
      deliveredAt: null,
    };
  }
  const normalized = normalizeDeliveryStatus(receipt.status);
  const deliveryStatus = normalized ? mergeDeliveryStatus("accepted", normalized) : "accepted";
  return {
    receiptId: receipt.id,
    status: outboxStatusForDelivery(deliveryStatus),
    deliveryStatus,
    deliveryTransport: receipt.transport ?? input.transport ?? null,
    deliveryErrorCode: deliveryStatus === "failed" ? receipt.errorCode : null,
    deliveredAt:
      deliveryStatus === "delivered" || deliveryStatus === "read" ? receipt.occurredAt : null,
  };
}

/**
 * Reconciles a send's API acceptance with any early signed receipt that arrived before `finish()`
 * persisted `providerHandle`, deleting the consumed receipt.
 */
export async function consumeEarlyDeliveryReceipt(
  tx: Prisma.TransactionClient,
  input: { provider: string; handle: string; transport?: string | null },
): Promise<{
  status: "sent" | "failed";
  deliveryStatus: MessagingDeliveryState;
  deliveryTransport: string | null;
  deliveryErrorCode: string | null;
  deliveredAt: Date | null;
}> {
  const { receiptId, ...merged } = await peekEarlyDeliveryReceipt(tx, input);
  if (receiptId) {
    await tx.messagingDeliveryReceipt.delete({ where: { id: receiptId } });
  }
  return merged;
}

/** Deletes orphaned early receipts whose sends never matched within the retention window. */
export async function pruneStaleDeliveryReceipts(
  prisma: PrismaClient,
  now = new Date(),
): Promise<void> {
  const cutoff = new Date(now.getTime() - RECEIPT_RETENTION_MS);
  await prisma.messagingDeliveryReceipt.deleteMany({
    where: { updatedAt: { lt: cutoff } },
  });
}

function findProviderOutboundRows(tx: Prisma.TransactionClient, provider: string, handle: string) {
  return tx.messagingOutbound.findMany({
    where: { provider, providerHandle: handle },
    select: {
      id: true,
      deliveryStatus: true,
      deliveredAt: true,
      idempotencyKey: true,
      threadId: true,
    },
  });
}

type DeliveryKeys = Awaited<ReturnType<typeof prepareDeliveryDestinationKeys>>;

export async function withGoalReceiptKeys<T>(
  prisma: PrismaClient,
  settle: (keys?: DeliveryKeys) => Promise<T | string>,
): Promise<T> {
  const initial = await settle();
  if (typeof initial !== "string") return initial;
  const result = await settle(await prepareDeliveryDestinationKeys(prisma, initial));
  if (typeof result === "string") throw new Error("Delivery scope changed");
  return result;
}

export async function prepareBufferedGoalReceiptIn(
  tx: Prisma.TransactionClient,
  prisma: PrismaClient,
  row: NonNullable<Parameters<typeof prepareGoalReceiptIn>[1]>,
  provider: string | null,
  handle: string,
  receipt: { receiptId: string | null; deliveryStatus: string },
  keys?: DeliveryKeys,
  jobs?: Pick<JobPublisher, "enqueueIn" | "cancelIn">,
) {
  if (
    !handle ||
    (!receipt.receiptId && !jobs) ||
    !provider ||
    !row.idempotencyKey.startsWith("goal-delivery:") ||
    currentDbContext()?.kind !== "system" ||
    !contentEncryptionOf(prisma)
  )
    return;
  const status = receipt.deliveryStatus;
  const goalStatus =
    status === "sent" || status === "accepted"
      ? "accepted"
      : status === "delivered" || status === "read"
        ? "confirmed"
        : null;
  if (!goalStatus) return;
  // The caller holds the same handle advisory lock used by other sends and callbacks.
  const collision = await tx.messagingOutbound.findFirst({
    where: { provider, providerHandle: handle, id: { not: row.id } },
    select: { id: true },
  });
  if (!collision)
    return prepareGoalReceiptIn(tx, row, provider, handle, goalStatus, keys, true, jobs);
}

/** One conversation's queue: a person's direct messages, or one provider thread. */
export type OutboundLane = { identityId: string } | { identityId: null; threadId: string };

/**
 * Every writer and sender of one conversation serializes here: on the person's messaging
 * identity or the group's channel row, which the previous release locks too, and on an advisory
 * lock for threads with no such row (team chat). Always in that order.
 */
export async function lockLane(tx: Prisma.TransactionClient, lane: OutboundLane): Promise<Date> {
  if (lane.identityId === null)
    await tx.$queryRaw`SELECT id FROM messaging_channels WHERE "threadId" = ${lane.threadId} FOR UPDATE`;
  else
    await tx.$queryRaw`SELECT id FROM messaging_identities WHERE id = ${lane.identityId} FOR UPDATE`;
  // Stop receipts must use the same clock as inbound arrivals, even across different hosts.
  const [{ now }] = await tx.$queryRaw<[{ now: Date }]>`SELECT clock_timestamp() AS "now"
    FROM pg_advisory_xact_lock(hashtextextended(${`messaging_outbound:${laneKey(lane)}`}, 0))`;
  return now;
}

export function laneKey(lane: OutboundLane): string {
  return lane.identityId === null ? `thread:${lane.threadId}` : `dm:${lane.identityId}`;
}

export function laneWhere(lane: OutboundLane): Prisma.MessagingOutboundWhereInput {
  return lane.identityId === null
    ? { identityId: null, threadId: lane.threadId }
    : { identityId: lane.identityId };
}
