import { ClientError } from "@rakazo/core";
import type { Prisma } from "../database/client.js";
import { runAsSystemInTransaction } from "../database/row-security.js";
import type { GoalSession } from "./scope.js";
import { requireGoalScope } from "./scope.js";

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
 * spent nor held. Usage in a different currency or belonging to a different Space or user
 * contributes only to excludedCalls. The cap covers the entire goal, and reserveIn enforces
 * it against all payers' reservations.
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

  await requireGoalScope(tx, scope, goalId);

  const [row] = await runAsSystemInTransaction(tx, "read a budget view", async () => {
    try {
      // SUM(bigint) returns numeric. Read it as text so totals keep their full precision.
      return await tx.$queryRaw<BudgetRow[]>`
        WITH window_key AS MATERIALIZED (
          SELECT ${startsAt}::timestamptz AS "startsAt"
        ),
        budget_window AS (
          SELECT w."capMicros", w.currency
          FROM window_key k
          JOIN "goal_budget_windows" w ON w."startsAt" = k."startsAt"
          WHERE w."goalId" = ${goalId}
        ),
        calls AS (
          SELECT r.state, r."upperMicros", r."actualMicros",
                 u.currency AS "usageCurrency", u."spaceId" AS "usageSpaceId",
                 u."userId" AS "usageUserId"
          FROM "goal_reservations" r
          JOIN window_key k ON r."startsAt" = k."startsAt"
          LEFT JOIN "usage_records" u ON u."callId" = r."callId"
          WHERE r."goalId" = ${goalId} AND r."payerRef" = ${payer}
        ),
        in_balance AS (
          SELECT * FROM calls
          WHERE "usageCurrency" IS NULL
             OR (lower("usageCurrency") = lower((SELECT currency FROM budget_window))
                 AND "usageSpaceId" = ${spaceId} AND "usageUserId" = ${userId})
        )
        SELECT w."capMicros", w.currency,
               totals.spent, totals.held, totals."unknownCount",
               totals."settledUpper", totals."excludedCalls"
        FROM window_key
        LEFT JOIN budget_window w ON true
        CROSS JOIN (
          SELECT COALESCE(SUM("actualMicros") FILTER (WHERE state = 'settled'), 0)::text AS spent,
                 COALESCE(SUM("upperMicros") FILTER (WHERE state IN ('held', 'unknown')), 0)::text AS held,
                 COUNT(*) FILTER (WHERE state = 'unknown') AS "unknownCount",
                 COALESCE(SUM("upperMicros") FILTER (WHERE state = 'settled'), 0)::text AS "settledUpper",
                 (SELECT COUNT(*) FROM calls) - COUNT(*) AS "excludedCalls"
          FROM in_balance
        ) totals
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
