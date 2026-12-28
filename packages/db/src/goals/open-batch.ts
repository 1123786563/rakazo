import { selectBatch } from "@rakazo/core";
import { Prisma } from "../database/client.js";
import { runAsSystemInTransaction } from "../database/row-security.js";
import { IsolationError } from "../database/scope.js";
import { TransactionConflictError } from "../database/transaction-retry.js";
import { spaceTakesWork } from "../spaces/spaces.js";

/**
 * How many events one batch binds at most. No production size is set yet; a bound keeps one
 * Run's work finite, and what is left stays ready for the next batch.
 */
export const BATCH_EVENT_LIMIT = 32;

/** The batch one call opened, for the caller to act on only after its transaction commits. */
export interface OpenBatch {
  readonly code: "batch";
  /** The batch carries the id of its run. */
  readonly batchId: string;
  readonly runId: string;
  readonly taskId: string;
  /** The delegation generation the batch was opened in. */
  readonly generation: bigint;
  /** The arrival numbers of the events bound to the batch, in arrival order. */
  readonly events: readonly bigint[];
}

/**
 * Why no batch was opened. `stale_generation`: the goal is in another generation than the one
 * the caller named. `batch_open`: a batch of the goal is open and holds the continuation.
 * `not_idle`: the goal waits, is paused or stopped. `unauthorized`: the Space takes no work, or
 * the goal's member, chat or bot is gone. `nothing_ready`: no event of the goal may run yet.
 */
export type NoWorkReason =
  | "stale_generation"
  | "batch_open"
  | "not_idle"
  | "unauthorized"
  | "nothing_ready";

export interface NoWork {
  readonly code: "noWork";
  readonly reason: NoWorkReason;
}

export type OpenBatchResult = OpenBatch | NoWork;

const MAX_GENERATION = 9223372036854775807n;
const WHOLE_NUMBER = /^[1-9][0-9]{0,18}$/;

/** What the task of a goal batch carries as its prompt: the goal it works for, by reference. */
const taskPrompt = (goalId: string) => `goal:${goalId}`;

function goalIdOf(value: unknown): string {
  if (typeof value !== "string" || value === "") {
    throw new TypeError("Opening a batch needs a goal id");
  }
  return value;
}

/** Where the work of a goal is placed: the bot it is bound to, and the chat that bot has there. */
interface Anchor {
  readonly id: string;
  readonly botId: string;
}

/** The member a goal was created under: the row its `membershipId` names, in its Space and owner. */
const MEMBER_OF_GOAL = Prisma.sql`
  ON m."id" = g."membershipId" AND m."spaceId" = g."spaceId" AND m."userId" = g."ownerId"
`;

/**
 * The member's private chat with the goal's bot, which the goal's runs are placed in. Null once
 * the member the goal was created under is gone from the Space, or the chat or the bot is gone.
 * With `hold`, the member, then the chat are locked shared until the transaction ends: the
 * lock order of the database, one statement for each.
 */
async function anchorOf(
  tx: Prisma.TransactionClient,
  goalId: string,
  hold: boolean,
): Promise<Anchor | null> {
  if (hold) {
    await tx.$queryRaw`
      SELECT m."id"
      FROM "goals" g
      JOIN "space_members" m
        ${MEMBER_OF_GOAL}
      WHERE g."id" = ${goalId}
      FOR SHARE OF m
    `;
  }
  const [anchor] = await tx.$queryRaw<Array<Anchor>>`
    SELECT t."id", t."memberBotId" AS "botId"
    FROM "goals" g
    JOIN "space_members" m
      ${MEMBER_OF_GOAL}
    JOIN "threads" t
      ON t."id" = g."threadId" AND t."spaceId" = g."spaceId"
      AND t."memberUserId" = g."ownerId" AND t."memberBotId" = g."botId"
    WHERE g."id" = ${goalId}
    ${hold ? Prisma.sql`FOR SHARE OF t` : Prisma.empty}
  `;
  return anchor ?? null;
}

/**
 * Takes, before any row of the goal is locked, what work on the goal needs: the Space's work
 * lock, then shared the member the goal was created under, then shared their private chat with
 * its bot. A transaction that receives, advances and opens for one goal calls it first: every
 * one of them locks the goal row, and a chat the transaction then waits for while holding it
 * could be the chat a command of the goal waits for the row with. `openBatchIn` takes the same
 * locks again, which a transaction holding them does not wait for.
 *
 * The package root exports it for a caller outside this package that receives, advances and
 * opens in one transaction: one that skipped it here would wait for the chat while holding
 * the goal row.
 *
 * Answers with the id of the chat it holds, or null when the goal may not work here: its Space
 * is paused or being deleted, or the member, the chat or the bot is gone. A goal that does not
 * exist is not found.
 */
export async function lockGoalForWork(
  tx: Prisma.TransactionClient,
  goalId: string,
): Promise<string | null> {
  const id = goalIdOf(goalId);
  return runAsSystemInTransaction(tx, "lock a goal for work", async () => {
    const [placed] = await tx.$queryRaw<Array<{ spaceId: string }>>`
      SELECT "spaceId" FROM "goals" WHERE "id" = ${id}
    `;
    if (!placed) throw new IsolationError();
    // A Space that is paused or being deleted starts no work; its lock holds to the end.
    if (!(await spaceTakesWork(tx, placed.spaceId))) return null;
    return (await anchorOf(tx, id, true))?.id ?? null;
  });
}

/** The finalizer must retry selection, then leave the Run to its backup. */
export class GoalHandoffConflictError extends TransactionConflictError {
  constructor() {
    super("A goal connection changed during handoff.");
    this.name = "GoalHandoffConflictError";
  }
}

/** Taking the goal lock serializes source binding changes. A disconnect
 * locks only the connection, so hold the two bindings the handoff uses. */
async function lockHandoffSources(
  tx: Prisma.TransactionClient,
  goalId: string,
  spaceId: string,
  generation: bigint,
  batchId: string,
  first: bigint,
) {
  const locked = await tx.$queryRaw<Array<{ original: boolean; successor: boolean }>>`
    SELECT needed.original, needed.successor
    FROM (
      SELECT "sourceId", epoch, bool_or(state = 'applied') AS original,
             bool_or(state = 'ready') AS successor
      FROM goal_inbox
      WHERE "goalId" = ${goalId} AND generation = ${generation}
        AND ((state = 'ready' AND seq = ${first}) OR (state = 'applied' AND "batchId" = ${batchId}))
      GROUP BY "sourceId", epoch
    ) needed
    JOIN goal_sources s ON s."goalId" = ${goalId} AND s."sourceId" = needed."sourceId"
      AND s.epoch = needed.epoch AND s.enabled
    JOIN connections c ON c.id = s."bindingRef" AND c."spaceId" = ${spaceId} AND c.status = 'connected'
    ORDER BY c.id, s."sourceId" FOR SHARE OF s, c SKIP LOCKED
  `;
  // Both batches read one binding each. A busy or changed binding means
  // finalizeRun must recheck the original batch and reselect before writing.
  if (!locked.some((row) => row.original) || !locked.some((row) => row.successor)) {
    throw new GoalHandoffConflictError();
  }
}

/**
 * Opens the next batch of a goal in the caller's transaction: one Task, one queued Run of the
 * goal's own private chat and one open batch, with the events the batch consists of bound to it.
 * Call it once the goal may work: after an event was received, or when a goal resumes. In a
 * transaction that locked the goal row before, `lockGoalForWork` has to have come first: a
 * transaction that receives and opens for one goal calls `lockGoalForWork`, then `receiveIn`,
 * then `openBatchIn`. All three are exported from the package root.
 *
 * Under the goal row the call reads the goal again and answers `noWork`, writing nothing, when
 * the caller names another generation, a batch is open, the goal is not idle, the Space takes no
 * work, or the member, chat or bot the goal is bound to is gone. A goal that is gone by then is
 * not found. Otherwise the events that may run are the ready rows of the
 * goal's live bindings: a source that is off or
 * was bound again neither runs nor blocks. A gap holds back later versions of its source. Nothing
 * picked is `noWork` as well; otherwise the Task, the Run, the batch and the binding of exactly
 * the picked arrival numbers are written together, and the goal passes from idle to ready.
 *
 * The result is for the caller to act on only after its transaction commits. A caller that rolls
 * back leaves the task, the run, the batch, the events and the goal's phase as they were.
 */
export async function openBatchIn(
  tx: Prisma.TransactionClient,
  goalId: string,
  generation: string,
  options?: { separateQuotes: boolean; singleReadAfter?: string },
): Promise<OpenBatchResult> {
  const id = goalIdOf(goalId);
  if (typeof generation !== "string" || !WHOLE_NUMBER.test(generation)) {
    throw new TypeError("A delegation generation is whole digits from 1");
  }
  const current = BigInt(generation);
  if (current > MAX_GENERATION) {
    throw new TypeError("A delegation generation fits in a signed 64-bit integer");
  }
  const noWork = (reason: NoWorkReason): NoWork => ({ code: "noWork", reason });

  return runAsSystemInTransaction(tx, "open a goal batch", async () => {
    const chatId = await lockGoalForWork(tx, id);
    if (!chatId) return noWork("unauthorized");

    const [goal] = await tx.$queryRaw<
      Array<{
        spaceId: string;
        ownerId: string;
        phase: string;
        generation: bigint;
        endsAt: Date | null;
      }>
    >`
      SELECT "spaceId", "ownerId", "phase", "generation", "endsAt"
      FROM "goals" WHERE "id" = ${id} FOR UPDATE
    `;
    if (!goal) throw new IsolationError();
    // The goal was read again under its row: it may have lost its member, chat or bot, or have
    // been bound to another chat, while this call waited for the row. The member and the chat
    // found first are held to the end, so they did not change.
    const anchor = await anchorOf(tx, id, false);
    if (anchor?.id !== chatId) return noWork("unauthorized");
    if (goal.generation !== current) return noWork("stale_generation");
    const open = await tx.goalBatch.findFirst({
      where: { goalId: id, state: "open" },
      select: { batchId: true },
    });
    if (open) return noWork("batch_open");
    if (goal.phase !== "idle") return noWork("not_idle");

    if (goal.endsAt) {
      const [{ now }] = await tx.$queryRaw<
        [{ now: Date }]
      >`SELECT clock_timestamp() AT TIME ZONE 'UTC' AS now`;
      if (goal.endsAt <= now) return noWork("unauthorized");
    }

    // A delta is eligible only once every earlier version is available. Its place across
    // streams is the arrival of the last prerequisite, with version order breaking ties.
    // Bound the rows returned even when a single source has a large backlog.
    const singleReadAfter = options?.singleReadAfter;
    const waiting = await tx.$queryRaw<Array<{ seq: bigint; sourceId: string; quote: boolean }>>`
      WITH positions AS (
        SELECT i.seq, i."sourceId", i.state,
               CASE WHEN s.mode='delta' THEN coalesce(i."sourceVersion",i.seq) ELSE i.seq END AS position
        FROM goal_inbox i
        JOIN goal_sources s ON s."goalId"=i."goalId" AND s."sourceId"=i."sourceId"
          AND s.enabled AND s.epoch=i.epoch
        ${
          singleReadAfter === undefined
            ? Prisma.empty
            : Prisma.sql`
          JOIN connections c ON c.id = s."bindingRef" AND c."spaceId" = ${goal.spaceId}
            AND c.status = 'connected'`
        }
        WHERE i."goalId"=${id} AND i.generation=${current} AND i.state IN ('ready','gap')
      ), streams AS (
        SELECT *, bool_or(state='gap') OVER source AS blocked, max(seq) OVER source AS available
        FROM positions WINDOW source AS (PARTITION BY "sourceId" ORDER BY position,seq)
      ), prefix AS (
        SELECT * FROM streams WHERE NOT blocked
        ORDER BY available,position,seq LIMIT ${BATCH_EVENT_LIMIT}
      )
      SELECT p.seq,p."sourceId",q.seq IS NOT NULL AS quote
      FROM prefix p LEFT JOIN goal_inbox_quote_snapshots q ON q."goalId"=${id} AND q.seq=p.seq
      ORDER BY p.available,p.position,p.seq
    `;
    // A single-read executor can confirm only one private quote. Other consumers
    // can checkpoint several quotes in the same batch and resume at the next receipt.
    const quote = options?.separateQuotes ? waiting.findIndex((row) => row.quote) : -1;
    const prefix = quote < 0 ? waiting : waiting.slice(0, Math.max(1, quote));
    // One read can claim just one binding. End at the first different live
    // source so later inputs from the first source cannot jump the queue.
    const otherSource =
      singleReadAfter === undefined
        ? -1
        : prefix.findIndex((row) => row.sourceId !== prefix[0]?.sourceId);
    const batch = otherSource < 0 ? prefix : prefix.slice(0, otherSource);
    const { selected } = selectBatch(
      batch.map((row) => ({
        seq: row.seq.toString(),
        source: row.sourceId,
        generation,
        state: "ready",
        authorized: true,
      })),
      generation,
      BATCH_EVENT_LIMIT,
    );
    if (selected.length === 0) return noWork("nothing_ready");
    const events = selected.map((event) => BigInt(event.seq));
    if (singleReadAfter !== undefined) {
      await lockHandoffSources(tx, id, goal.spaceId, current, singleReadAfter, events[0]!);
    }

    const task = await tx.task.create({
      data: {
        spaceId: goal.spaceId,
        botId: anchor.botId,
        threadId: chatId,
        userId: goal.ownerId,
        prompt: taskPrompt(id),
        status: "queued",
      },
      select: { id: true },
    });
    const run = await tx.run.create({
      data: {
        spaceId: goal.spaceId,
        botId: anchor.botId,
        threadId: chatId,
        taskId: task.id,
        userId: goal.ownerId,
        status: "queued",
        trigger: "goal",
      },
      select: { id: true },
    });
    await tx.goalBatch.create({
      data: { goalId: id, batchId: run.id, runId: run.id, generation: current, state: "open" },
    });
    await tx.goalInbox.updateMany({
      where: { goalId: id, seq: { in: events }, state: "ready" },
      data: { state: "attached", batchId: run.id },
    });
    await tx.goal.update({ where: { id }, data: { phase: "ready" } });
    return {
      code: "batch",
      batchId: run.id,
      runId: run.id,
      taskId: task.id,
      generation: current,
      events,
    };
  });
}
