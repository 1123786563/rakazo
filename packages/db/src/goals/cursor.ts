import type { Prisma } from "../database/client.js";
import { runAsSystemInTransaction } from "../database/row-security.js";
import { IsolationError } from "../database/scope.js";
import type { EventBinding } from "./receive.js";

/** An event the call leaves ready to consume: its arrival number and its source version. */
export interface ReadyEvent {
  readonly seq: bigint;
  readonly sourceVersion: bigint;
}

/** The versions a replayable re-read has to fetch, `from` and `to` included. */
export interface CursorGap {
  readonly from: bigint;
  readonly to: bigint;
}

/** What one call took in, for the caller to act on only after its transaction commits. */
export interface CursorAdvance {
  /** How far the source has been received without a gap once this call is committed. */
  readonly cursor: bigint;
  /** The ready events of the range this call took in, in source order. */
  readonly ready: readonly ReadyEvent[];
  /** The versions still missing under an event that arrived past a gap, or null. */
  readonly gap: CursorGap | null;
}

/** The binding with its number the way the inbox stores it. */
type Binding = { readonly goalId: string; readonly sourceId: string; readonly epoch: bigint };

const MAX_VERSION = 9223372036854775807n;
const WHOLE_NUMBER = /^[1-9][0-9]{0,18}$/;

function nameOf(value: unknown, what: string): string {
  if (typeof value !== "string" || value === "")
    throw new TypeError(`Advancing a cursor needs ${what}`);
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

/** The versions past the cursor that have a live row which is not held, oldest first. */
async function storedVersions(
  tx: Prisma.TransactionClient,
  binding: Binding,
  cursor: bigint,
): Promise<bigint[]> {
  const rows = await tx.$queryRaw<Array<{ sourceVersion: bigint }>>`
    SELECT "sourceVersion" FROM "goal_inbox"
    WHERE "goalId" = ${binding.goalId} AND "sourceId" = ${binding.sourceId}
      AND "epoch" = ${binding.epoch} AND "sourceVersion" > ${cursor}
      AND "state" NOT IN ('held', 'quarantined', 'obsolete')
    ORDER BY "sourceVersion"
  `;
  return rows.map((row) => row.sourceVersion);
}

/** The end of the run `cursor + 1, cursor + 2, …` in the stored versions. */
function contiguousFrom(versions: readonly bigint[], cursor: bigint): bigint {
  let boundary = cursor;
  for (const version of versions) {
    if (version !== boundary + 1n) break;
    boundary = version;
  }
  return boundary;
}

/** The newest stored version past the cursor: a snapshot replaces the one before it. */
function newestOf(versions: readonly bigint[], cursor: bigint): bigint {
  return versions.at(-1) ?? cursor;
}

/**
 * Takes in `(cursor, boundary]`: its `gap` rows become `ready`, the cursor is written, and the
 * ready rows of the range are read back in source order.
 */
async function takeIn(
  tx: Prisma.TransactionClient,
  binding: Binding,
  cursor: bigint,
  boundary: bigint,
): Promise<ReadyEvent[]> {
  const range = { goalId: binding.goalId, sourceId: binding.sourceId, epoch: binding.epoch };
  await tx.goalInbox.updateMany({
    where: { ...range, sourceVersion: { gt: cursor, lte: boundary }, state: "gap" },
    data: { state: "ready" },
  });
  const ready = await tx.$queryRaw<ReadyEvent[]>`
    SELECT "seq", "sourceVersion" FROM "goal_inbox"
    WHERE "goalId" = ${binding.goalId} AND "sourceId" = ${binding.sourceId}
      AND "epoch" = ${binding.epoch}
      AND "sourceVersion" > ${cursor} AND "sourceVersion" <= ${boundary}
      AND "state" = 'ready'
    ORDER BY "sourceVersion"
  `;
  await tx.goalSource.update({
    where: { goalId_sourceId: { goalId: binding.goalId, sourceId: binding.sourceId } },
    data: { cursorVersion: boundary },
  });
  return ready;
}

/**
 * The re-read an event behind a missing version asks for. The next version must have no stored
 * row at all (a held or quarantined one asks for nothing), and an event that is still live must
 * be stored above the boundary, whatever its state: it arrived past the missing versions. The
 * re-read stops before the first stored row of the binding in any state.
 */
async function reReadOf(
  tx: Prisma.TransactionClient,
  binding: Binding,
  boundary: bigint,
  replayThrough: bigint | null,
): Promise<CursorGap | null> {
  const [waiting] = await tx.$queryRaw<Array<{ first: bigint | null; waits: boolean }>>`
    SELECT min("sourceVersion")::bigint AS "first",
      coalesce(bool_or("state" NOT IN ('quarantined', 'obsolete')), false) AS "waits"
    FROM "goal_inbox"
    WHERE "goalId" = ${binding.goalId} AND "sourceId" = ${binding.sourceId}
      AND "epoch" = ${binding.epoch} AND "sourceVersion" > ${boundary}
  `;
  const next = boundary + 1n;
  if (waiting?.first == null) {
    return replayThrough !== null && replayThrough >= next
      ? { from: next, to: replayThrough }
      : null;
  }
  if (!waiting.waits) return null;
  return waiting.first > next ? { from: next, to: waiting.first - 1n } : null;
}

/**
 * Writes how far a source has been received without a gap onto its row, and releases the events
 * that arrived past a gap once their predecessors are in. It is called after `receiveIn`, in the
 * caller's transaction.
 *
 * The goal row is locked, then the source row, as `receiveIn` and `bindSourceIn` lock them. Every
 * writer of a goal's inbox takes the goal row first, so the rows read here cannot change under
 * the call. A source that is off, that was bound again since, or that appends without versions,
 * has nothing to advance: the stored cursor comes back and nothing is written. Otherwise the
 * stored events of the binding decide the new boundary: a delta source reaches the end of the run
 * `cursor + 1, cursor + 2, …` whose every version is stored, live and not held; a snapshot source
 * reaches its newest such version past the cursor. Every `gap` row in `(cursor, boundary]`
 * becomes `ready` and the cursor moves, in this transaction; `ready` names the ready rows of that
 * range, the ones that were ready already included. When an event that is still live waits
 * behind versions nothing has stored, `gap` names them for a re-read.
 *
 * `received` names the source versions that transaction received under the binding. They are
 * checked and then left alone: the stored events decide the boundary, so a redelivered or stale
 * version cannot move the cursor back.
 *
 * The result is for the caller to act on only after its transaction commits. A caller that rolls
 * back leaves the cursor and the inbox as they were.
 */
export async function advanceCursorIn(
  tx: Prisma.TransactionClient,
  binding: EventBinding,
  received: readonly string[],
): Promise<CursorAdvance> {
  const goalId = nameOf(binding.goalId, "a goal id");
  const sourceId = nameOf(binding.sourceId, "a source id");
  const epoch = wholeNumber(binding.epoch, "A binding number");
  if (!Array.isArray(received)) {
    throw new TypeError("Advancing a cursor needs a list of received versions");
  }
  for (const version of received) wholeNumber(version, "A received version");

  return runAsSystemInTransaction(tx, "advance a goal source cursor", async () => {
    // The goal row is the target lock; the source row comes after it, the order of receiveIn.
    const [goal] = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT "id" FROM "goals" WHERE "id" = ${goalId} FOR UPDATE
    `;
    if (!goal) throw new IsolationError();
    const [source] = await tx.$queryRaw<
      Array<{
        epoch: bigint;
        mode: string;
        cursorVersion: bigint;
        replayThrough: bigint | null;
        enabled: boolean;
      }>
    >`
      SELECT "epoch", "mode", "cursorVersion", "replayThrough", "enabled" FROM "goal_sources"
      WHERE "goalId" = ${goalId} AND "sourceId" = ${sourceId} FOR UPDATE
    `;
    if (!source) throw new IsolationError();
    const cursor = source.cursorVersion;
    if (!source.enabled || source.epoch !== epoch || source.mode === "append") {
      return { cursor, ready: [], gap: null };
    }

    const settled: Binding = { goalId, sourceId, epoch };
    const versions = await storedVersions(tx, settled, cursor);
    const boundary =
      source.mode === "snapshot" ? newestOf(versions, cursor) : contiguousFrom(versions, cursor);
    const ready = boundary > cursor ? await takeIn(tx, settled, cursor, boundary) : [];
    return {
      cursor: boundary,
      ready,
      gap: await reReadOf(tx, settled, boundary, source.replayThrough),
    };
  });
}
