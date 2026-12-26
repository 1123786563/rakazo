import type { GoalJobStage, JobPublisher, JobTransaction } from "@rakazo/adapter-kit";
import { ClientError } from "@rakazo/core";
import type { EventBinding, Prisma, SourceEnvelope } from "@rakazo/db";
import { advanceCursorIn, IsolationError, receiveIn, runAsSystemInTransaction } from "@rakazo/db";
import { createGoalBackups } from "./backup.js";

/** One event of a source page as the protocol boundary verified it, before a goal is bound to it. */
export type PageEvent = Omit<SourceEnvelope, "goalId" | "sourceId" | "sourceEpoch">;

/** A small page of one source's events that the protocol boundary verified. */
export interface VerifiedPage {
  readonly sourceId: string;
  readonly events: readonly PageEvent[];
}

/**
 * How the backup of a target is covered: the goal recovery stage whose re-read takes the page
 * over, and how long after `now` that backup is due. The job registry has no stage for a source
 * page, so the composition root names the stage whose re-read it wires.
 */
export interface PageProtection {
  readonly stage: GoalJobStage;
  readonly timeoutSeconds: number;
  readonly marginSeconds: number;
}

/** A transaction a page's receipts, backups and cursors are written in. */
export type PageTransaction = Prisma.TransactionClient & JobTransaction;

/** The most receipts one page may store in a transaction. A larger page is refused unread. */
export const MAX_PAGE_RECEIPTS = 100;

/** A target already holds an event of the page under another digest. Its first record stays. */
export class PageConflictError extends ClientError {
  constructor() {
    super(
      "CONFLICT",
      "A target already holds an event of this page with another digest",
      "page_conflict",
    );
    this.name = "PageConflictError";
  }
}

/** The page needs more receipts than one transaction takes. Nothing was stored; it can be sent again. */
export class PageTooLargeError extends ClientError {
  constructor() {
    super(
      "SERVICE_UNAVAILABLE",
      "This page has more receipts than one transaction takes. Send it again in smaller pages",
      "page_too_large",
      { details: { limit: MAX_PAGE_RECEIPTS } },
    );
    this.name = "PageTooLargeError";
  }
}

/** No target of the page holds a current binding to its source, so nothing was stored. */
export class PageUnboundError extends ClientError {
  constructor() {
    super(
      "CONFLICT",
      "No target of this page holds a current binding to its source",
      "page_unbound",
    );
    this.name = "PageUnboundError";
  }
}

function nameOf(value: unknown, what: string): string {
  if (typeof value !== "string" || value === "") throw new TypeError(`A source page needs ${what}`);
  return value;
}

function pageOf(value: unknown): VerifiedPage {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new TypeError("A source page is an object with a source and its events");
  }
  const { sourceId, events } = value as Record<string, unknown>;
  if (!Array.isArray(events) || events.length === 0) {
    throw new TypeError("A source page carries at least one event");
  }
  // A binding holds every event of another stream mode, so a page that mixed modes could leave a
  // target with the receipts that came before the first event it holds.
  const { stream } = events[0] as PageEvent;
  const mode = stream?.mode;
  if (mode !== "append" && mode !== "snapshot" && mode !== "delta") {
    throw new TypeError("The events of a source page are appended, snapshots or deltas");
  }
  if (events.some((event) => (event as PageEvent).stream?.mode !== mode)) {
    throw new TypeError("The events of a source page share one stream mode");
  }
  return { sourceId: nameOf(sourceId, "a source id"), events };
}

/** The page's targets in target order, each named once and all bound to the page's source. */
function targetsOf(value: unknown, sourceId: string): EventBinding[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new TypeError("A source page is accepted for its targets");
  }
  const ordered = value
    .map((target): EventBinding => {
      if (typeof target !== "object" || target === null || Array.isArray(target)) {
        throw new TypeError("A target is the binding of a goal to the page's source");
      }
      const { goalId, sourceId: bound, epoch } = target as Record<string, unknown>;
      if (bound !== sourceId) {
        throw new TypeError("A target of a source page is bound to the page's source");
      }
      return {
        goalId: nameOf(goalId, "a goal id"),
        sourceId,
        epoch: nameOf(epoch, "a binding number"),
      };
    })
    .sort((first, second) =>
      first.goalId < second.goalId ? -1 : first.goalId > second.goalId ? 1 : 0,
    );
  if (ordered.some((target, index) => index > 0 && ordered[index - 1]?.goalId === target.goalId)) {
    throw new TypeError("A source page names each target once");
  }
  return ordered;
}

/** The event as the inbox of `binding` takes it. */
function envelopeOf(binding: EventBinding, event: PageEvent): SourceEnvelope {
  return {
    ...event,
    goalId: binding.goalId,
    sourceId: binding.sourceId,
    sourceEpoch: binding.epoch,
  };
}

/** The goal rows of the targets, locked in target order. */
async function lockGoals(tx: PageTransaction, targets: readonly EventBinding[]) {
  return runAsSystemInTransaction(tx, "lock the targets of a source page", async () => {
    const rows = await tx.$queryRaw<Array<{ id: string; generation: bigint }>>`
      SELECT "id", "generation" FROM "goals"
      WHERE "id" = ANY(${targets.map((target) => target.goalId)}::text[])
      ORDER BY "id" FOR UPDATE
    `;
    return new Map(rows.map((row) => [row.id, row.generation]));
  });
}

/**
 * Page writes bound once to `jobs`, the protection and a clock. `acceptPageIn` writes inside the
 * caller's transaction; what it returns is for the caller to confirm only after that commits.
 */
export function createPageAcceptor(
  jobs: Pick<JobPublisher, "enqueueIn" | "cancelIn">,
  protection: PageProtection,
  now: () => Date = () => new Date(),
) {
  const backups = createGoalBackups(jobs, now);
  return {
    /**
     * Takes one verified page of a shared source into every target's inbox, inside the caller's
     * transaction, and returns how far every target that holds the page has received its source
     * without a gap once this transaction commits.
     *
     * The targets are the bindings the server settled for the page, each read under a lock in
     * target order before the first receipt, so a page never waits on another page that names the
     * same goals in another order. A page past `MAX_PAGE_RECEIPTS` is refused before anything is
     * written. Each target is then received in turn: a binding that is off or was bound again
     * since holds nothing and is passed over, and an event a target already holds under another
     * digest refuses the whole page. A target the page stored an event for gets its takeover
     * backup, keyed by the goal and its generation. Only when every receipt and backup is in
     * place does the page move the cursor of each target that holds it; a target that is behind
     * keeps its cursor and its event stays a gap for a re-read.
     *
     * A caller that rolls back leaves no receipt, no backup and no cursor step behind. A page
     * sent again stores nothing new: its events are replays and the cursors do not move twice.
     * When no target holds the page, nothing is stored and `PageUnboundError` says so.
     */
    async acceptPageIn(
      tx: PageTransaction,
      verifiedPage: VerifiedPage,
      targets: readonly EventBinding[],
    ): Promise<bigint> {
      const page = pageOf(verifiedPage);
      const ordered = targetsOf(targets, page.sourceId);
      if (ordered.length * page.events.length > MAX_PAGE_RECEIPTS) throw new PageTooLargeError();
      const locked = await lockGoals(tx, ordered);
      if (locked.size !== ordered.length) throw new IsolationError();

      const matched: EventBinding[] = [];
      for (const binding of ordered) {
        let stored = false;
        let held = false;
        for (const event of page.events) {
          const delivery = await receiveIn(tx, binding, envelopeOf(binding, event));
          if (delivery.code === "conflict") throw new PageConflictError();
          if (delivery.code === "held") {
            held = true;
            break;
          }
          stored ||= delivery.code === "accepted";
        }
        if (held) continue;
        if (stored) {
          await backups.coverIn(
            tx,
            protection.stage,
            binding.goalId,
            String(locked.get(binding.goalId)),
            protection.timeoutSeconds,
            protection.marginSeconds,
          );
        }
        matched.push(binding);
      }

      const received = page.events.flatMap((event) =>
        event.stream.mode === "append" ? [] : [event.stream.sourceVersion],
      );
      // Every receipt and backup is in place: only now does the page move the cursors it may
      // confirm. The position shared by the targets is the lowest of them.
      let committed: bigint | null = null;
      for (const binding of matched) {
        const { cursor } = await advanceCursorIn(tx, binding, received);
        if (committed === null || cursor < committed) committed = cursor;
      }
      if (committed === null) throw new PageUnboundError();
      return committed;
    },
  };
}
