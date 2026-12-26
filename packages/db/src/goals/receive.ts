import { classifyEventDelivery, eventIdentity } from "@rakazo/core/node/goal-event-key";
import { classifyEvent } from "@rakazo/core/node/goal-stream-order";
import type { Prisma } from "../database/client.js";
import { runAsSystemInTransaction } from "../database/row-security.js";
import { IsolationError } from "../database/scope.js";

/** What the inbox holds an event as. */
type InboxState = "gap" | "ready" | "attached" | "applied" | "obsolete" | "held" | "quarantined";

/**
 * The binding an event arrived under, as the server settled it from the sender's signature and
 * its own subscription mapping: the goal, the source and the number of the binding.
 */
export interface EventBinding {
  readonly goalId: string;
  readonly sourceId: string;
  readonly epoch: string;
}

type Stream =
  | { readonly mode: "append" }
  | { readonly mode: "snapshot" | "delta"; readonly sourceVersion: string };

/**
 * The envelope of one source event the protocol boundary verified (the adapters' `Envelope`):
 * identity and stream came from the binding, and the body is named by its digest and store address.
 */
export interface SourceEnvelope {
  readonly goalId: string;
  readonly sourceId: string;
  readonly sourceEpoch: string;
  readonly eventKey: string;
  readonly kind: string;
  readonly receivedAt: string;
  readonly payloadRef: string | null;
  readonly payloadHash: string;
  readonly stream: Stream;
}

/** One event the inbox holds, as every delivery of it reads back. */
export interface Receipt {
  /** `accepted` when this call stored the event; `replayed` when it had arrived with this digest. */
  code: "accepted" | "replayed";
  /** The goal's arrival number of the stored event. Redeliveries name the same one. */
  seq: bigint;
  state: InboxState;
  sourceVersion: bigint | null;
  payloadHash: string;
  /** The one start intent: true only for the call that stored a `ready` event of the current binding. */
  start: boolean;
}

/** The same key, or the same source version, arrived before with another digest. The first stays. */
export interface Conflict {
  code: "conflict";
  seq: bigint;
  state: InboxState;
  sourceVersion: bigint | null;
  /** The digest of the event stored first. The other delivery is not stored. */
  payloadHash: string;
  start: false;
}

/** An event that has no authority over the goal now. Nothing is stored. */
export interface Held {
  code: "held";
  /** `stale_binding`: the source was bound again since; `source_disabled`: the source is off. */
  reason: "stale_binding" | "source_disabled";
  start: false;
}

export type ReceiveResult = Receipt | Conflict | Held;

const MAX_VERSION = 9223372036854775807n;
const WHOLE_NUMBER = /^[1-9][0-9]{0,18}$/;
const MAX_EVENT_KEY_BYTES = 192;

function nameOf(value: unknown, what: string): string {
  if (typeof value !== "string" || value === "")
    throw new TypeError(`Receiving an event needs ${what}`);
  return value;
}

function wholeNumber(value: unknown, what: string): bigint {
  if (typeof value !== "string" || !WHOLE_NUMBER.test(value)) {
    throw new TypeError(`${what} is whole digits from 1`);
  }
  const parsed = BigInt(value);
  if (parsed > MAX_VERSION) throw new TypeError(`${what} fits in a signed 64-bit integer`);
  return parsed;
}

type Stored = { seq: bigint; state: string; sourceVersion: bigint | null; payloadHash: string };
const KEPT = { seq: true, state: true, sourceVersion: true, payloadHash: true } as const;
const receiptOf = (row: Stored): Receipt => ({
  code: "replayed",
  seq: row.seq,
  state: row.state as InboxState,
  sourceVersion: row.sourceVersion,
  payloadHash: row.payloadHash,
  start: false,
});
const conflictOf = (row: Stored): Conflict => ({
  code: "conflict",
  seq: row.seq,
  state: row.state as InboxState,
  sourceVersion: row.sourceVersion,
  payloadHash: row.payloadHash,
  start: false,
});

/**
 * Receives one source event into its goal's inbox, inside the caller's transaction, once per
 * event of a binding. The binding must still be the source's current one: an event delivered
 * under an earlier binding, or for a source that is off, is held and stores nothing, so it can
 * never wake the current target. Otherwise the goal row is locked, the four-part key
 * `(goal, source, epoch, eventKey)` and the source version are looked up, and only a new event
 * is stored: it takes the goal's next arrival number, its state is what `classifyEvent` decides
 * for the source's mode and cursor, and its digest is kept with it. The same key with the same
 * digest hands back the stored event and starts nothing; another digest, or another key on a
 * version a live event already holds, is a conflict that leaves the stored event and its digest
 * as they were.
 *
 * The receipt is for the caller to confirm only after its transaction commits. A caller that
 * rolls back leaves neither the event nor the arrival number behind. Writes run under the system
 * context the inbox's policy needs.
 */
export async function receiveIn(
  tx: Prisma.TransactionClient,
  binding: EventBinding,
  envelope: SourceEnvelope,
): Promise<ReceiveResult> {
  const goalId = nameOf(binding.goalId, "a goal id");
  const sourceId = nameOf(binding.sourceId, "a source id");
  const epoch = wholeNumber(binding.epoch, "A binding number");
  const eventKey = nameOf(envelope.eventKey, "an event key");
  const payloadHash = nameOf(envelope.payloadHash, "a payload digest");
  if (
    envelope.goalId !== goalId ||
    envelope.sourceId !== sourceId ||
    envelope.sourceEpoch !== binding.epoch
  ) {
    throw new TypeError("An envelope is received under the binding it was built from");
  }
  if (Buffer.byteLength(eventKey, "utf8") > MAX_EVENT_KEY_BYTES) {
    throw new TypeError("An event key is at most 192 bytes");
  }
  const receivedAt = new Date(envelope.receivedAt);
  if (Number.isNaN(receivedAt.getTime())) {
    throw new TypeError("An envelope is stamped with a valid receipt time");
  }
  const stream = envelope.stream;
  const sourceVersion =
    stream.mode === "append" ? null : wholeNumber(stream.sourceVersion, "A source version");

  return runAsSystemInTransaction(tx, "receive a goal event", async () => {
    // The goal row is the target lock: deliveries of every source of this goal pass through it.
    const [goal] = await tx.$queryRaw<Array<{ generation: bigint }>>`
      SELECT "generation" FROM "goals" WHERE "id" = ${goalId} FOR UPDATE
    `;
    if (!goal) throw new IsolationError();
    const [source] = await tx.$queryRaw<
      Array<{ epoch: bigint; mode: string; cursorVersion: bigint; enabled: boolean }>
    >`
      SELECT "epoch", "mode", "cursorVersion", "enabled" FROM "goal_sources"
      WHERE "goalId" = ${goalId} AND "sourceId" = ${sourceId} FOR UPDATE
    `;
    if (!source) throw new IsolationError();
    if (!source.enabled) return { code: "held", reason: "source_disabled", start: false };
    if (source.epoch !== epoch || source.mode !== stream.mode) {
      return { code: "held", reason: "stale_binding", start: false };
    }

    const first = await tx.goalInbox.findUnique({
      where: { goalId_sourceId_epoch_eventKey: { goalId, sourceId, epoch, eventKey } },
      select: KEPT,
    });
    if (first) {
      // The stored event was found by the key both deliveries carry; the digest decides.
      const key = eventIdentity(goalId, sourceId, binding.epoch, eventKey);
      const delivery = classifyEventDelivery(
        { key, payloadHash },
        { key, payloadHash: first.payloadHash },
      );
      return delivery === "replay" ? receiptOf(first) : conflictOf(first);
    }
    if (sourceVersion !== null) {
      // A live event of this binding already holds the source version: the stream has one event
      // per version, whatever key the source gave this one.
      const holder = await tx.goalInbox.findFirst({
        where: {
          goalId,
          sourceId,
          epoch,
          sourceVersion,
          state: { notIn: ["quarantined", "obsolete"] },
        },
        select: KEPT,
      });
      if (holder) return conflictOf(holder);
    }

    const state: InboxState =
      stream.mode === "append"
        ? "ready"
        : classifyEvent(stream.mode, source.cursorVersion.toString(), stream.sourceVersion);
    const advanced = await tx.goal.update({
      where: { id: goalId },
      data: { nextSeq: { increment: 1 } },
      select: { nextSeq: true },
    });
    const seq = advanced.nextSeq - 1n;
    await tx.goalInbox.create({
      data: {
        goalId,
        seq,
        sourceId,
        epoch,
        generation: goal.generation,
        eventKey,
        kind: envelope.kind,
        inputRef: envelope.payloadRef,
        payloadHash,
        sourceVersion,
        receivedAt,
        state,
        batchId: null,
      },
    });
    return {
      code: "accepted",
      seq,
      state,
      sourceVersion,
      payloadHash,
      start: state === "ready",
    };
  });
}
