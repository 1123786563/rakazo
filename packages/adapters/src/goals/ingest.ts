import type { JobPublisher } from "@rakazo/adapter-kit";
import { goalJobKey } from "@rakazo/adapter-kit";
import type { GoalSession, NoWorkReason, PrismaClient } from "@rakazo/db";
import {
  IsolationError,
  lockGoalForWork,
  runAsSystem,
  runAsSystemInTransaction,
  withTransactionRetry,
} from "@rakazo/db";
import { wakeRun } from "../runs/wakeups/wake-run.js";
import type { PageProtection, PageTransaction, VerifiedPage } from "./fanout.js";
import { createPageAcceptor, PageUnboundError } from "./fanout.js";
import { createReplay } from "./replay.js";
import { createStartBatch } from "./start-batch.js";

/**
 * What takes a target's work over once the page's transaction has committed. A gap re-read and
 * the protection of a running or open batch are two things: when both stand, the batch's takeover
 * carries the page's gap backup beside it instead of replacing it.
 */
export type Takeover =
  /** The run this process woke: its attempt backup covers it. */
  | {
      readonly kind: "run";
      readonly runId: string;
      readonly backupKey: string;
      /** Set while events of the page still wait behind a gap. */
      readonly gap?: { readonly key: string };
    }
  /** A batch of the goal is open and holds the continuation. */
  | {
      readonly kind: "open_batch";
      readonly runId: string;
      /** Set while events of the page still wait behind a gap. */
      readonly gap?: { readonly key: string };
    }
  /** An event of the page waits behind a gap: the page's backup re-reads the source. */
  | { readonly kind: "page_backup"; readonly key: string }
  /** Nothing is to wake: the goal waits or is stopped, or its Space takes no work. */
  | { readonly kind: "none" };

/** One event of the page as a target's inbox keeps it. */
export interface ReceiptEvent {
  readonly eventKey: string;
  /** The target's arrival number of the event, fixed when the target stored it. */
  readonly seq: bigint;
}

/** What one target stored of the page, read back from its inbox rows. */
export interface TargetReceipt {
  readonly goalId: string;
  /** The binding the target stored the page under. */
  readonly epoch: string;
  /** The page's events, in page order. */
  readonly events: readonly ReceiptEvent[];
}

/**
 * The page's receipt: only what its targets stored. The same page sent again under the same
 * bindings returns the same receipt, whatever this or an earlier call did with it.
 */
export interface PageReceipt {
  readonly sourceId: string;
  /** The targets that hold the page, in goal order. */
  readonly targets: readonly TargetReceipt[];
}

/** What one call did for one target of the receipt. */
export interface TargetOutcome {
  readonly goalId: string;
  /**
   * `started` when this call opened the target's batch; `replayed` when the page stored nothing
   * new for it; otherwise why no batch was opened.
   */
  readonly disposition: "started" | "replayed" | NoWorkReason;
  readonly takeover: Takeover;
}

/** The page's receipt, and what this call did with it. */
export interface IngestResult {
  readonly receipt: PageReceipt;
  /** How far every target that holds the page has now received its source without a gap. */
  readonly committed: bigint;
  /** What this call did for each target of the receipt, in goal order. */
  readonly outcomes: readonly TargetOutcome[];
  /** The runs this process woke after the transaction committed. */
  readonly wakeups: readonly string[];
}

/** A target as T1 matched it, before any of its rows are locked. */
interface PageTarget {
  readonly goalId: string;
  readonly epoch: string;
}

/** A server-selected subscription, rechecked under the target's work and goal locks. */
interface Subscription extends PageTarget {
  verifyIn(tx: PageTransaction): Promise<void>;
  storeNewEventsIn?(tx: PageTransaction, events: readonly ReceiptEvent[]): Promise<void>;
}

/** T1 waits for the locks a page needs; a saturated pool frees a connection before it expires. */
const PAGE_TRANSACTION = { maxWait: 10_000, timeout: 20_000 };

/**
 * Takes one verified page of a shared source into every target bound to it, in one transaction:
 * the page is matched to its targets, each target receives the page, and every target that may
 * work has its next batch opened in the same transaction. After the transaction commits, each
 * newly opened run is woken in this process, whether or not a backup consumer is running.
 */
export function createPageIngest(
  prisma: PrismaClient,
  jobs: Pick<JobPublisher, "enqueue" | "enqueueIn" | "cancelIn">,
  protection: PageProtection,
  now: () => Date = () => new Date(),
): { ingest(verifiedPage: VerifiedPage, subscription?: Subscription): Promise<IngestResult> } {
  const acceptor = createPageAcceptor(jobs, protection, now);
  const startBatch = createStartBatch(jobs, now);

  /** The batch already open for a goal, read without opening or changing anything. */
  const openBatchOf = async (tx: PageTransaction, goalId: string): Promise<Takeover> => {
    const open = await runAsSystemInTransaction(tx, "read a goal's open batch", () =>
      tx.goalBatch.findFirst({
        where: { goalId, state: "open" },
        select: { runId: true },
      }),
    );
    return open?.runId ? { kind: "open_batch", runId: open.runId } : { kind: "none" };
  };

  const pageKeyOf = (goalId: string, generation: string) => ({
    key: goalJobKey({ stage: protection.stage, workId: goalId, generation }).key,
  });
  /** The page's own backup for a gap, as it stands beside the protection of a batch. */
  const pageGapOf = (goalId: string, generation: string, gapped: boolean) =>
    gapped ? { gap: pageKeyOf(goalId, generation) } : {};

  /**
   * What takes a target's work over when this call woke no run: its open batch with the page's
   * own gap backup beside it, or that gap backup alone; nothing else is to wake. It is read from
   * what stands, not inferred from why a batch was not opened: a paused Space stops the opening
   * before the open batch or the gap rows are looked at.
   */
  const takeoverOf = async (
    tx: PageTransaction,
    goalId: string,
    generation: string,
    gapped: boolean,
  ): Promise<Takeover> => {
    const open = await openBatchOf(tx, goalId);
    if (open.kind === "open_batch") return { ...open, ...pageGapOf(goalId, generation, gapped) };
    return gapped ? { kind: "page_backup", ...pageKeyOf(goalId, generation) } : { kind: "none" };
  };

  /**
   * The page's events as a target's inbox keeps them: the stored part of its receipt, and whether
   * any of them still waits behind a gap.
   */
  const storedEventsOf = async (
    tx: PageTransaction,
    target: PageTarget,
    sourceId: string,
    events: VerifiedPage["events"],
  ): Promise<{ events: ReceiptEvent[]; gapped: boolean }> => {
    const stored = await runAsSystemInTransaction(tx, "read a source page's receipt", () =>
      tx.goalInbox.findMany({
        where: {
          goalId: target.goalId,
          sourceId,
          epoch: BigInt(target.epoch),
          eventKey: { in: events.map((event) => event.eventKey) },
        },
        select: { eventKey: true, seq: true, state: true },
      }),
    );
    const rowOf = new Map(stored.map((row) => [row.eventKey, row]));
    const kept: ReceiptEvent[] = [];
    for (const event of events) {
      // A target that holds the page stored every event of it: a missing row is no receipt.
      const row = rowOf.get(event.eventKey);
      if (!row) throw new IsolationError();
      kept.push({ eventKey: event.eventKey, seq: row.seq });
    }
    return { events: kept, gapped: stored.some((row) => row.state === "gap") };
  };

  return {
    async ingest(verifiedPage: VerifiedPage, subscription?: Subscription): Promise<IngestResult> {
      const opened = await withTransactionRetry(() =>
        prisma.$transaction(async (tx: PageTransaction) => {
          const targets: PageTarget[] = subscription
            ? [subscription]
            : (
                await runAsSystemInTransaction(tx, "match a source page's targets", () =>
                  tx.goalSource.findMany({
                    where: { sourceId: verifiedPage.sourceId, enabled: true },
                    orderBy: { goalId: "asc" },
                    select: { goalId: true, epoch: true },
                  }),
                )
              ).map((row) => ({ goalId: row.goalId, epoch: String(row.epoch) }));
          if (targets.length === 0) throw new PageUnboundError();
          const ids = targets.map((target) => target.goalId);

          // Each target's work locks come before the first goal row, in target order.
          for (const target of targets) {
            const chat = await lockGoalForWork(tx, target.goalId);
            if (subscription && !chat) throw new IsolationError();
          }

          // The goal rows follow, in the order acceptPageIn takes them. A sequence number read
          // here is the one the page starts from: no other transaction writes the row until commit.
          const locked = await runAsSystemInTransaction(
            tx,
            "lock a source page's targets",
            () =>
              tx.$queryRaw<Array<{ id: string; nextSeq: bigint }>>`
              SELECT "id", "nextSeq" FROM "goals" WHERE "id" = ANY(${ids}::text[])
              ORDER BY "id" FOR UPDATE`,
          );
          if (subscription) {
            await runAsSystemInTransaction(tx, "recheck a single subscription", () =>
              subscription.verifyIn(tx),
            );
          }
          const before = new Map(locked.map((row) => [row.id, row.nextSeq]));

          const bindings = targets.map((target) => ({
            goalId: target.goalId,
            sourceId: verifiedPage.sourceId,
            epoch: target.epoch,
          }));
          const committed = await acceptor.acceptPageIn(tx, verifiedPage, bindings);

          const reread = await runAsSystemInTransaction(tx, "reread a source page's targets", () =>
            tx.goal.findMany({
              where: { id: { in: ids } },
              select: { id: true, generation: true, nextSeq: true },
            }),
          );
          const current = new Map(reread.map((row) => [row.id, row]));
          // acceptPageIn passes over a binding that is off or was bound again since T1 matched it:
          // that goal holds nothing of the page and gets no batch from it.
          const bindingsNow = await runAsSystemInTransaction(
            tx,
            "reread a source page's bindings",
            () =>
              tx.goalSource.findMany({
                where: { sourceId: verifiedPage.sourceId, goalId: { in: ids } },
                select: { goalId: true, epoch: true, mode: true, enabled: true },
              }),
          );
          const sources = new Map(bindingsNow.map((row) => [row.goalId, row]));

          // acceptPageIn refused a page without events, so the page has its last event.
          const lastEvent = verifiedPage.events[verifiedPage.events.length - 1];
          if (!lastEvent) throw new TypeError("A source page carries at least one event");

          const receipts: TargetReceipt[] = [];
          const outcomes: TargetOutcome[] = [];
          const wakeups: string[] = [];
          for (const target of targets) {
            // The same binding acceptPageIn received the page under: on, the matched epoch and mode.
            const source = sources.get(target.goalId);
            if (!source?.enabled || String(source.epoch) !== target.epoch) continue;
            if (!verifiedPage.events.every((event) => event.stream.mode === source.mode)) continue;
            const goal = current.get(target.goalId);
            const previous = before.get(target.goalId);
            if (!goal || previous === undefined) throw new IsolationError();
            const generation = String(goal.generation);
            // The receipt is what the target stored, read back here and never what this call did.
            const stored = await storedEventsOf(
              tx,
              target,
              verifiedPage.sourceId,
              verifiedPage.events,
            );
            receipts.push({ goalId: target.goalId, epoch: target.epoch, events: stored.events });
            if (goal.nextSeq === previous) {
              // A redelivery stored nothing for this target. No batch is opened and nothing is
              // woken; what stands takes the target's work over.
              const takeover = await takeoverOf(tx, target.goalId, generation, stored.gapped);
              outcomes.push({
                goalId: target.goalId,
                disposition: takeover.kind === "open_batch" ? "batch_open" : "replayed",
                takeover,
              });
              continue;
            }
            const storeNewEventsIn = subscription?.storeNewEventsIn;
            if (storeNewEventsIn) {
              await runAsSystemInTransaction(tx, "seal newly received quote snapshots", () =>
                storeNewEventsIn(
                  tx,
                  stored.events.filter((event) => event.seq >= previous),
                ),
              );
            }
            const started = await startBatch.startBatchIn(tx, {
              goalId: target.goalId,
              eventKey: lastEvent.eventKey,
              generation,
              stage: "attempt",
            });
            if ("code" in started) {
              outcomes.push({
                goalId: target.goalId,
                disposition: started.reason,
                takeover: await takeoverOf(tx, target.goalId, generation, stored.gapped),
              });
              continue;
            }
            outcomes.push({
              goalId: target.goalId,
              disposition: "started",
              takeover: {
                kind: "run",
                runId: started.runId,
                backupKey: started.backupKey,
                ...pageGapOf(target.goalId, generation, stored.gapped),
              },
            });
            wakeups.push(started.runId);
          }
          return { receipts, outcomes, committed, wakeups };
        }, PAGE_TRANSACTION),
      );

      for (const runId of opened.wakeups) await wakeRun(jobs, runId);
      return {
        receipt: { sourceId: verifiedPage.sourceId, targets: opened.receipts },
        committed: opened.committed,
        outcomes: opened.outcomes,
        wakeups: opened.wakeups,
      };
    },
  };
}

/** A trusted reader fetches one verified page outside the transaction, under the named binding. */
export type GoalReplayReader = (source: {
  goalId: string;
  sourceId: string;
  bindingRef: string;
  epoch: bigint;
  mode: "delta" | "snapshot";
  cursorVersion: bigint;
  spaceId: string;
  userId: string;
}) => Promise<{ page: VerifiedPage; until: string } | null>;

export function createResumeReplay(
  prisma: PrismaClient,
  jobs: Pick<JobPublisher, "enqueue" | "enqueueIn" | "cancelIn">,
  read: GoalReplayReader,
) {
  const replay = createReplay(jobs, { stage: "attempt", timeoutSeconds: 300, marginSeconds: 30 });
  const batches = createStartBatch(jobs);
  return async (session: GoalSession, goalId: string, revision: bigint) => {
    const { spaceId, userId } = session;
    const sources = await runAsSystem(
      "match a resumed goal to its versioned sources",
      () =>
        prisma.$queryRaw<
          Array<{
            sourceId: string;
            bindingRef: string;
            epoch: bigint;
            mode: "delta" | "snapshot";
            cursorVersion: bigint;
            generation: bigint;
            expired: boolean;
          }>
        >`
        SELECT s."sourceId", s."bindingRef", s."epoch", s.mode, s."cursorVersion", g.generation,
               (s."replayUntil" IS NOT NULL AND s."replayUntil" <= (clock_timestamp() AT TIME ZONE 'UTC')) AS expired
        FROM goals g JOIN goal_sources s ON s."goalId"=g.id
        JOIN space_members m ON m.id=g."membershipId" AND m."userId"=g."ownerId" AND m."spaceId"=g."spaceId"
        JOIN connections c ON c.id=s."bindingRef" AND c."spaceId"=g."spaceId"
          AND (c."userId" IS NULL OR c."userId"=g."ownerId") AND c.status='connected'
        WHERE g.id=${goalId} AND g."spaceId"=${spaceId} AND g."ownerId"=${userId}
          AND (g."endsAt" IS NULL OR g."endsAt" > (clock_timestamp() AT TIME ZONE 'UTC'))
          AND g.revision=${revision} AND g.phase IN ('idle','ready','running')
          AND s.enabled AND s.mode IN ('delta','snapshot')
        ORDER BY s."sourceId"`,
    );
    for (const { generation, expired, ...source } of sources) {
      const { sourceId, bindingRef, epoch, mode, cursorVersion } = source;
      const response = expired ? null : await read({ ...source, goalId, spaceId, userId });
      if (!expired && !response) continue;
      const runId = await withTransactionRetry(() =>
        prisma.$transaction(async (tx) => {
          if (!(await lockGoalForWork(tx, goalId))) return;
          return runAsSystemInTransaction(tx, "recheck resumed page before catch-up", async () => {
            const [current] = await tx.$queryRaw<Array<{ id: string }>>`
            WITH locked AS MATERIALIZED (
            SELECT g.id,g."endsAt" FROM goals g JOIN goal_sources s ON s."goalId"=g.id
            JOIN connections c ON c.id=s."bindingRef" AND c."spaceId"=g."spaceId"
              AND (c."userId" IS NULL OR c."userId"=g."ownerId") AND c.status='connected'
            WHERE g.id=${goalId} AND g."spaceId"=${spaceId} AND g."ownerId"=${userId}
              AND g.revision=${revision} AND g.generation=${generation} AND g.phase IN ('idle','ready','running')
              AND s.enabled AND s."sourceId"=${sourceId} AND s."bindingRef"=${bindingRef}
              AND s.mode=${mode} AND s.epoch=${epoch}
            FOR UPDATE OF g FOR SHARE OF c
            ) SELECT id FROM locked WHERE "endsAt" IS NULL OR "endsAt" > (clock_timestamp() AT TIME ZONE 'UTC')`;
            if (!current) return;
            if (!response) {
              // Without permission to fetch a high-water mark, only the next position needs
              // verification. Never narrow a known gap or mark a replacement binding.
              await tx.$executeRaw`
                UPDATE goal_sources SET "replayThrough" = "cursorVersion" + 1
                WHERE "goalId" = ${goalId} AND "sourceId" = ${sourceId}
                  AND enabled AND epoch = ${epoch} AND "bindingRef" = ${bindingRef} AND mode = ${mode}
                  AND "replayUntil" <= (clock_timestamp() AT TIME ZONE 'UTC')
                  AND "replayThrough" IS NULL AND "cursorVersion" = ${cursorVersion}
                  AND "cursorVersion" < 9223372036854775807
              `;
              return;
            }
            const { page, until } = response;
            const result = await replay.catchUpIn(
              tx,
              { goalId, sourceId, epoch: String(epoch) },
              String(cursorVersion),
              until,
              page,
            );
            // A partial page may still have released a contiguous prefix.
            if (result.code === "baseline") return;
            if (result.code === "gap" ? result.from <= cursorVersion + 1n : !result.ready.length)
              return;
            const batch = await batches.startBatchIn(tx, {
              goalId,
              generation: String(generation),
              stage: "attempt",
              eventKey: page.events[0]!.eventKey,
            });
            return "runId" in batch ? batch.runId : undefined;
          });
        }, PAGE_TRANSACTION),
      );
      if (runId) await wakeRun(jobs, runId);
    }
  };
}
