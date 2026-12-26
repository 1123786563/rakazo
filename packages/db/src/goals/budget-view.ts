import { ClientError } from "@rakazo/core";
import type { Prisma } from "../database/client.js";
import { runAsSystemInTransaction } from "../database/row-security.js";
import type { GoalSession } from "./scope.js";

export interface BudgetViewScope extends GoalSession {
  goalId: string;
}

export interface BudgetViewWindow {
  /** The window key reported by reserveIn and settleIn, with microsecond precision. */
  startsAt: string;
}

export interface BudgetView {
  /** The window's currency as stored. */
  readonly currency: string;
  readonly startsAt: string;
  readonly cap: bigint;
  readonly spent: bigint;
  readonly held: bigint;
  readonly unknownCount: number;
  readonly available: bigint;
  readonly settledUpper: bigint;
  readonly estimateDifference: bigint;
  readonly excludedCalls: number;
}

export class InvalidBudgetViewError extends ClientError {
  constructor() {
    super("BAD_REQUEST", "The budget view request is invalid.", "invalid_budget_view");
    this.name = "InvalidBudgetViewError";
  }
}

const TOKEN = /^[^\s\p{Cc}\p{Cs}]{1,256}$/u;
const STARTS_AT = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d{1,6})?)?(Z|[+-]\d{2}(:?\d{2})?)$/u;

type BudgetRow = {
  capMicros: bigint | null;
  currency: string | null;
  startsAt: string;
  spent: string;
  held: string;
  unknownCount: bigint;
  settledUpper: string;
  excludedCalls: bigint;
};

function isInvalidTimestamp(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const { code, meta } = error as {
    code?: unknown;
    meta?: { code?: unknown; driverAdapterError?: { cause?: { originalCode?: unknown } } };
  };
  const sqlState = meta?.driverAdapterError?.cause?.originalCode ?? meta?.code ?? code;
  return sqlState === "22007" || sqlState === "22008";
}

/**
 * Spent, held and unknownCount cover only the selected payer. Held includes unknown calls'
 * upper bounds, and unknownCount adds no charge to the balance. Released calls add neither
 * spent nor held. Window counters cover the entire goal, so subtract excluded reservations
 * to project the selected payer's balance. Both tables key the join by unique call ID.
 */
export async function readBudgetView(
  tx: Prisma.TransactionClient,
  scope: BudgetViewScope,
  window: BudgetViewWindow,
  payer: string,
): Promise<BudgetView> {
  const { goalId, spaceId, userId } = scope;
  const { startsAt } = window;
  if (
    ![goalId, spaceId, userId, payer].every(
      (value) => typeof value === "string" && TOKEN.test(value),
    ) ||
    typeof startsAt !== "string" ||
    startsAt.length > 64 ||
    /\p{Cc}/u.test(startsAt) ||
    !STARTS_AT.test(startsAt)
  ) {
    throw new InvalidBudgetViewError();
  }

  const [visible] = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM "goals"
    WHERE id = ${goalId} AND "spaceId" = ${spaceId} AND "ownerId" = ${userId}
  `;
  if (!visible) throw new ClientError("NOT_FOUND", "Goal not found.", "not_found");

  const [row] = await runAsSystemInTransaction(tx, "read a budget view", async () => {
    try {
      // SUM(bigint) returns numeric. Read it as text so totals keep their full precision.
      return await tx.$queryRaw<BudgetRow[]>`
        SELECT w."capMicros", w.currency,
               to_char(w."startsAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "startsAt",
               (w."spentMicros" - totals."excludedSpent")::text AS spent,
               (w."heldMicros" - totals."excludedHeld")::text AS held,
               totals."unknownCount", totals."settledUpper", totals."excludedCalls"
        FROM "goal_budget_windows" w
        JOIN "goals" g ON g.id = w."goalId"
        CROSS JOIN LATERAL (
          SELECT
            COALESCE(SUM(r."actualMicros") FILTER (WHERE NOT included), 0) AS "excludedSpent",
            COALESCE(SUM(r."upperMicros") FILTER (
              WHERE NOT included AND r.state IN ('held', 'unknown')
            ), 0) AS "excludedHeld",
            COUNT(*) FILTER (WHERE included AND r.state = 'unknown') AS "unknownCount",
            COALESCE(SUM(r."upperMicros") FILTER (
              WHERE included AND r.state = 'settled'
            ), 0)::text AS "settledUpper",
            COUNT(*) FILTER (WHERE NOT included) AS "excludedCalls"
          FROM "goal_reservations" r
          LEFT JOIN "usage_records" u ON u."callId" = r."callId"
          CROSS JOIN LATERAL (
            SELECT r."payerRef" = ${payer} AND (
              u."callId" IS NULL OR (
                lower(u.currency) = lower(w.currency)
                AND u."spaceId" = ${spaceId} AND u."userId" = ${userId}
              )
            ) AS included
          ) attribution
          WHERE r."goalId" = w."goalId" AND r."startsAt" = w."startsAt"
        ) totals
        WHERE w."goalId" = ${goalId} AND w."startsAt" = ${startsAt}::timestamptz
          AND g."spaceId" = ${spaceId} AND g."ownerId" = ${userId}
      `;
    } catch (error) {
      if (isInvalidTimestamp(error)) throw new InvalidBudgetViewError();
      throw error;
    }
  });
  if (!row || row.capMicros === null || row.currency === null) {
    throw new ClientError("NOT_FOUND", "Budget window not found.", "not_found");
  }

  const cap = row.capMicros;
  const spent = BigInt(row.spent);
  const held = BigInt(row.held);
  const settledUpper = BigInt(row.settledUpper);
  const available = cap - spent - held;
  return {
    currency: row.currency,
    startsAt: row.startsAt,
    cap,
    spent,
    held,
    unknownCount: Number(row.unknownCount),
    available: available < 0n ? 0n : available,
    settledUpper,
    estimateDifference: spent - settledUpper,
    excludedCalls: Number(row.excludedCalls),
  };
}
