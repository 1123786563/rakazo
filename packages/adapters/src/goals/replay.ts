import type { JobPublisher } from "@rakazo/adapter-kit";
import type { EventBinding, ReadyEvent } from "@rakazo/db";
import { IsolationError, runAsSystemInTransaction } from "@rakazo/db";
import type { PageEvent, PageProtection, PageTransaction, VerifiedPage } from "./fanout.js";
import { createPageAcceptor, MAX_PAGE_RECEIPTS, PageTooLargeError } from "./fanout.js";

export type CatchUpResult = CatchUpPage | CatchUpGap | CatchUpBaseline;

/** The page covered (previousCursor, until]: the events were received as one page under the binding. */
export interface CatchUpPage {
  readonly code: "page";
  /** How far the source has been received without a gap once this transaction commits. */
  readonly cursor: bigint;
  /** The ready events of the binding in source order after this call (inbox rows that are now ready). */
  readonly ready: readonly ReadyEvent[];
}

/** The range (from..to, inclusive) that could not be proven: wait for a re-read / review, cursor not moved past it. */
export interface CatchUpGap {
  readonly code: "gap";
  readonly from: bigint;
  readonly to: bigint;
}

/** The source was bound again since the caller's binding: a new baseline must be established first. */
export interface CatchUpBaseline {
  readonly code: "baseline";
  /** The binding epoch the source has now. */
  readonly epoch: bigint;
}

const MAX_VERSION = 9223372036854775807n;
const WHOLE_NUMBER = /^[1-9][0-9]{0,18}$/;
// The inbox's own limit on an event key.
const MAX_EVENT_KEY_BYTES = 192;
const CURSOR_NUMBER = /^(?:0|[1-9][0-9]{0,18})$/;

function nameOf(value: unknown, what: string): string {
  if (typeof value !== "string" || value === "") throw new TypeError(`Catching up needs ${what}`);
  return value;
}

function versionOf(value: unknown, what: string): bigint {
  if (typeof value !== "string" || !WHOLE_NUMBER.test(value)) {
    throw new TypeError(`${what} is whole digits from 1`);
  }
  const parsed = BigInt(value);
  if (parsed > MAX_VERSION) throw new TypeError(`${what} fits in a signed 64-bit integer`);
  return parsed;
}

function cursorOf(value: unknown): bigint {
  if (typeof value !== "string" || !CURSOR_NUMBER.test(value)) {
    throw new TypeError("A previous cursor is whole digits from 0");
  }
  const parsed = BigInt(value);
  if (parsed > MAX_VERSION) {
    throw new TypeError("A previous cursor fits in a signed 64-bit integer");
  }
  return parsed;
}

/** The binding as the inbox takes it, checked before the first read. */
function bindingOf(value: unknown): { binding: EventBinding; epoch: bigint } {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new TypeError("Catching up needs a binding of a goal to a source");
  }
  const { goalId, sourceId, epoch } = value as Record<string, unknown>;
  const parsed = versionOf(epoch, "A binding number");
  return {
    binding: {
      goalId: nameOf(goalId, "a goal id"),
      sourceId: nameOf(sourceId, "a source id"),
      epoch: String(parsed),
    },
    epoch: parsed,
  };
}

/**
 * The page's shape as the acceptor checks it before storing any receipt. The acceptor checks it
 * again when it takes the page; reading it here first keeps a bad argument from reaching SQL.
 */
function pageOf(value: unknown): VerifiedPage {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new TypeError("A source page is an object with a source and its events");
  }
  const { sourceId, events } = value as Record<string, unknown>;
  if (typeof sourceId !== "string" || sourceId === "") {
    throw new TypeError("A source page needs a source id");
  }
  if (!Array.isArray(events) || events.length === 0) {
    throw new TypeError("A source page carries at least one event");
  }
  const mode = (events[0] as PageEvent | undefined)?.stream?.mode;
  if (mode !== "append" && mode !== "snapshot" && mode !== "delta") {
    throw new TypeError("The events of a source page are appended, snapshots or deltas");
  }
  // A for...of visits holes of a sparse array as undefined, so a hole is refused here too, before
  // the inbox would meet it after SQL has started.
  for (const event of events) eventOf(event, mode);
  return value as VerifiedPage;
}

/**
 * An event as the inbox takes it. The inbox checks these again when it stores the event; checking
 * them here first keeps a bad event of a page from reaching the transaction.
 */
function eventOf(value: unknown, mode: PageEvent["stream"]["mode"]): void {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new TypeError("An event of a source page is an object");
  }
  const { eventKey, receivedAt, payloadHash, stream } = value as Record<string, unknown>;
  if (
    typeof eventKey !== "string" ||
    eventKey === "" ||
    Buffer.byteLength(eventKey, "utf8") > MAX_EVENT_KEY_BYTES
  ) {
    throw new TypeError("An event of a source page names an event key of at most 192 bytes");
  }
  if (typeof payloadHash !== "string" || payloadHash === "") {
    throw new TypeError("An event of a source page names a payload digest");
  }
  // The body reference (payloadRef) is deliberately not read here: an event the current binding
  // never takes in must not open the body it points at, so only the inbox reads it.
  // The inbox reads the stamp with the Date constructor: what it cannot read is refused here.
  if (Number.isNaN(new Date(receivedAt as string).getTime())) {
    throw new TypeError("An event of a source page is stamped with a valid receipt time");
  }
  const { mode: eventMode, sourceVersion } = (stream ?? {}) as Record<string, unknown>;
  if (eventMode !== mode) {
    throw new TypeError("The events of a source page share one stream mode");
  }
  if (mode !== "append") versionOf(sourceVersion, "A source version");
}

/**
 * Safe catch-up of one goal's source after a pause or a re-authorization, bound once to `jobs`,
 * the protection of a page's backup and a clock.
 *
 * A page fetched under the binding is taken in only when the source still has that binding, is
 * enabled and can prove the range from where the source was last received: a delta source moves
 * its cursor only over its contiguous stored versions, a snapshot source over the newest stored
 * version. A stale epoch never changes the binding. An unproven range on the current binding
 * retains its upper bound for the next read without opening the body or moving the cursor;
 * an accepted page that stops short of `until` leaves its uncovered tail as a gap and the cursor
 * moves only over the proven contiguous prefix.
 */
export function createReplay(
  jobs: Pick<JobPublisher, "enqueueIn" | "cancelIn">,
  protection: PageProtection,
  now?: () => Date,
): {
  catchUpIn(
    tx: PageTransaction,
    binding: EventBinding,
    previousCursor: string,
    until: string,
    page: VerifiedPage,
  ): Promise<CatchUpResult>;
} {
  const acceptor = createPageAcceptor(jobs, protection, now);
  return {
    async catchUpIn(tx, binding, previousCursor, until, page) {
      const { binding: bound, epoch } = bindingOf(binding);
      const prev = cursorOf(previousCursor);
      const want = versionOf(until, "An until version");
      if (want < prev) throw new TypeError("Catching up reaches at least the previous cursor");
      const verified = pageOf(page);
      if (verified.sourceId !== bound.sourceId) {
        throw new TypeError("A target of a source page is bound to the page's source");
      }
      if (verified.events.length > MAX_PAGE_RECEIPTS) throw new PageTooLargeError();
      // Every event of the page shares one stream mode, checked above.
      const pageMode = (verified.events[0] as PageEvent).stream.mode;

      return runAsSystemInTransaction<CatchUpResult>(tx, "catch up a goal source", async () => {
        // The goal row is the target lock; the source row comes after it, the order of receiveIn.
        const [goal] = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT "id" FROM "goals" WHERE "id" = ${bound.goalId} FOR UPDATE
        `;
        if (!goal) throw new IsolationError();
        // replayUntil is stored as UTC wall-clock, so the window compares it with the UTC wall-clock
        // of database time: the session's time zone cannot widen or shorten the window.
        const [source] = await tx.$queryRaw<
          Array<{
            epoch: bigint;
            mode: string;
            cursorVersion: bigint;
            enabled: boolean;
            replayable: boolean;
          }>
        >`
          WITH locked AS MATERIALIZED (
            SELECT s."epoch", s."mode", s."cursorVersion", s."enabled", s."replayUntil",g."endsAt"
            FROM goal_sources s JOIN goals g ON g.id=s."goalId"
            WHERE s."goalId"=${bound.goalId} AND s."sourceId"=${bound.sourceId} FOR UPDATE OF s
          )
          SELECT *, ("replayUntil" IS NULL OR "replayUntil" > (clock_timestamp() AT TIME ZONE 'UTC'))
            AND ("endsAt" IS NULL OR "endsAt" > (clock_timestamp() AT TIME ZONE 'UTC')) AS replayable
          FROM locked
        `;
        if (!source) throw new IsolationError();

        const confirmed = source.cursorVersion;
        if (source.epoch !== epoch) return { code: "baseline", epoch: source.epoch };
        async function gap(cursor: bigint): Promise<CatchUpGap> {
          await tx.$executeRaw`
            UPDATE "goal_sources" SET "replayThrough" = ${want}
            WHERE "goalId" = ${bound.goalId} AND "sourceId" = ${bound.sourceId}
              AND "epoch" = ${epoch}
              AND ("replayThrough" IS NULL OR "replayThrough" < ${want})
          `;
          return { code: "gap", from: cursor + 1n, to: want };
        }
        if (prev > confirmed) return gap(confirmed);
        if (want <= prev || want <= confirmed) {
          return { code: "page", cursor: confirmed, ready: [] };
        }
        if (
          !source.enabled ||
          source.mode === "append" ||
          !source.replayable ||
          // A page of another stream mode than the source's is the stale-page case again: the
          // source cannot take it in, so only the gap is reported and the page is never opened.
          source.mode !== pageMode
        ) {
          return gap(confirmed);
        }

        const cursor = await acceptor.acceptPageIn(tx, verified, [bound]);
        // The acceptor's cursor advance moved the cursor already; its ready rows are read back here.
        const ready = await tx.$queryRaw<ReadyEvent[]>`
          SELECT "seq", "sourceVersion" FROM "goal_inbox"
          WHERE "goalId" = ${bound.goalId} AND "sourceId" = ${bound.sourceId}
            AND "epoch" = ${epoch} AND "state" = 'ready'
            AND "sourceVersion" > ${confirmed} AND "sourceVersion" <= ${cursor}
          ORDER BY "sourceVersion"
        `;
        if (cursor >= want) return { code: "page", cursor, ready };
        return gap(cursor);
      });
    },
  };
}
