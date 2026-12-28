import { ClientError } from "@rakazo/core";
import { Prisma } from "../database/client.js";
import type { GoalSession } from "./scope.js";
import { requireGoalScope } from "./scope.js";

/** Where a history page starts: the journal key of the last row the reader already has. */
export interface GoalHistoryCursor {
  readonly revision: bigint;
  readonly commandKey: string;
}

/** One decided command as a reader may see it: the decision, not the request that caused it. */
export interface GoalHistoryRow {
  /** The goal revision the command landed on, beside `order` a position key. */
  readonly revision: bigint;
  /** The row's 1-based place in the goal's whole history, stable across pages. */
  readonly order: number;
  /** The phase the decision chose. */
  readonly op: string;
  /** When the decision was recorded. */
  readonly at: Date;
  /** Who decided: `"member"` or `"system"`. */
  readonly actor: string;
  /** Why, as the writer recorded it. */
  readonly reason: string | null;
  /** The rule version the decision ran under, when one applies. */
  readonly ruleVersion: string | null;
  /** The visible reference the command carried. */
  readonly reference: string | null;
}

/** A page of history, and the cursor to the next page when one may follow. */
export interface GoalHistoryPage {
  readonly rows: readonly GoalHistoryRow[];
  readonly nextCursor: GoalHistoryCursor | null;
}

/**
 * Reads a goal's journal as `scope` may see it, oldest command first.
 *
 * The session's scope is proven as readGoal does, so a former owner or another member gets the
 * same not-found refusal here as everywhere else. The input digest and the command key stay
 * internal: a row carries the decision, never the request behind it, and only the cursor form
 * of the key comes back. Paging walks the journal's own (revision, commandKey) order, so a
 * cursor never skips or repeats a row; `order` counts the whole history, so a reader can show
 * a row's place without the pages before it.
 */
export async function readGoalHistory(
  tx: Prisma.TransactionClient,
  scope: GoalSession,
  goalId: string,
  after: GoalHistoryCursor | null,
  limit: number,
): Promise<GoalHistoryPage> {
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
    throw new ClientError(
      "BAD_REQUEST",
      "The page limit must be between 1 and 100.",
      "invalid_limit",
    );
  }

  await requireGoalScope(tx, scope, goalId);

  // Ranking runs before the cursor narrows the page, so a row keeps its place across pages.
  const later = after
    ? Prisma.sql` WHERE ("revision", "commandKey") > (${after.revision}, ${after.commandKey})`
    : Prisma.empty;
  // One row past the page tells whether a next cursor exists.
  const rows = await tx.$queryRaw<
    Array<{
      revision: bigint;
      commandKey: string;
      disposition: string;
      createdAt: Date;
      actorKind: string;
      reason: string | null;
      ruleVersion: string | null;
      subjectRef: string | null;
      position: bigint;
    }>
  >`
    WITH ranked AS (
      SELECT "revision", "commandKey", "disposition", "createdAt", "actorKind",
             "reason", "ruleVersion", "subjectRef",
             ROW_NUMBER() OVER (ORDER BY "revision", "commandKey") AS "position"
      FROM "goal_journal"
      WHERE "goalId" = ${goalId} AND "disposition" <> 'read-command'
    )
    SELECT "revision", "commandKey", "disposition", "createdAt", "actorKind",
           "reason", "ruleVersion", "subjectRef", "position"
    FROM ranked${later}
    ORDER BY "revision", "commandKey"
    LIMIT ${limit + 1}
  `;

  const hasSuccessor = rows.length > limit;
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  return {
    rows: page.map((row) => ({
      revision: row.revision,
      order: Number(row.position),
      op: row.disposition,
      at: row.createdAt,
      actor: row.actorKind,
      reason: row.reason,
      ruleVersion: row.ruleVersion,
      reference: row.subjectRef,
    })),
    nextCursor:
      hasSuccessor && last ? { revision: last.revision, commandKey: last.commandKey } : null,
  };
}
