import { ClientError } from "@rakazo/core";
import type { Prisma } from "../database/client.js";
import { runAsSystemInTransaction } from "../database/row-security.js";

/** The window to open: [startsAt, endsAt) and the most it may hold, in whole micros. */
export interface BudgetWindowInterval {
  readonly startsAt: Date;
  readonly endsAt: Date;
  readonly capMicros: bigint;
}

/** A stored budget window of a goal, for the caller to act on only after its transaction commits. */
export interface BudgetWindow {
  readonly goalId: string;
  readonly startsAt: Date;
  readonly endsAt: Date;
  readonly currency: string;
  readonly capMicros: bigint;
  readonly heldMicros: bigint;
  readonly spentMicros: bigint;
}

export class InvalidBudgetWindowError extends ClientError {
  constructor() {
    super("BAD_REQUEST", "The budget window request is invalid.", "invalid_budget_window");
    this.name = "InvalidBudgetWindowError";
  }
}

export class BudgetWindowOverlapError extends ClientError {
  constructor() {
    super(
      "CONFLICT",
      "The goal already has a budget window that overlaps this one.",
      "budget_window_overlap",
    );
    this.name = "BudgetWindowOverlapError";
  }
}

export class BudgetWindowCurrencyError extends ClientError {
  constructor() {
    super(
      "CONFLICT",
      "The goal's budget windows keep one currency and never merge balances of another.",
      "budget_window_currency",
    );
    this.name = "BudgetWindowCurrencyError";
  }
}

const MAX_MICROS = 9223372036854775807n;
// A token is 1..N characters, none of them whitespace or a control character.
const GOAL_ID = /^[^\s\p{Cc}]{1,256}$/u;
// A currency is the three-letter uppercase code the goal grants carry.
const CURRENCY = /^[A-Z]{3}$/;
const INTERVAL_KEYS = ["startsAt", "endsAt", "capMicros"] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isInstant(value: unknown): value is Date {
  return value instanceof Date && Number.isFinite(value.getTime());
}

function assertInputs(goal: unknown, interval: unknown, currency: unknown): void {
  if (typeof goal !== "string" || !GOAL_ID.test(goal)) throw new InvalidBudgetWindowError();
  if (!isRecord(interval) || Reflect.ownKeys(interval).length !== INTERVAL_KEYS.length) {
    throw new InvalidBudgetWindowError();
  }
  const { startsAt, endsAt, capMicros } = interval;
  if (!isInstant(startsAt) || !isInstant(endsAt) || endsAt.getTime() <= startsAt.getTime()) {
    throw new InvalidBudgetWindowError();
  }
  if (typeof capMicros !== "bigint" || capMicros < 0n || capMicros > MAX_MICROS) {
    throw new InvalidBudgetWindowError();
  }
  if (typeof currency !== "string" || !CURRENCY.test(currency)) {
    throw new InvalidBudgetWindowError();
  }
}

/**
 * Opens a budget window [startsAt, endsAt) for a goal in the caller's transaction, with no holds
 * and no spend yet. A goal's windows never overlap and share one currency: a window that overlaps
 * another is refused with `BudgetWindowOverlapError` and one in another currency with
 * `BudgetWindowCurrencyError`, writing nothing.
 *
 * Lock order: the payer's wallet (the organization's `model_credit_accounts` row, when it has
 * one), then the goal row. The wallet lock is the existing account lock of budget changes; the
 * goal row is the mutex of the goal's windows. Both stay locked until the transaction ends, so a
 * second writer of the same goal waits for the first to commit.
 *
 * Isolation: READ COMMITTED is safe as it stands. Once the locks are granted, every check below
 * runs in a fresh statement, so it reads the windows the writer ahead committed while this one
 * waited; the bounds are compared in SQL, to the microsecond, never as JavaScript Dates. At
 * REPEATABLE READ or SERIALIZABLE a fresh statement still reads the transaction's snapshot from
 * before that commit, which cannot see the new window. Opening a window therefore writes a new
 * version of the goal row (its `updatedAt` keeps its value). A transaction whose snapshot predates
 * that commit then fails at the goal lock with a serialization error (SQLSTATE 40001) instead of
 * checking its stale snapshot, so two overlapping windows never both commit. Callers at those
 * levels retry the whole transaction on 40001, as `withTransactionRetry` does.
 */
export async function openBudgetWindowIn(
  tx: Prisma.TransactionClient,
  goal: string,
  interval: BudgetWindowInterval,
  currency: string,
): Promise<BudgetWindow> {
  assertInputs(goal, interval, currency);
  const { startsAt, endsAt, capMicros } = interval;

  return runAsSystemInTransaction(tx, "open a budget window", async () => {
    // Lock order: the payer's wallet, then the goal row.
    const [placed] = await tx.$queryRaw<Array<{ organizationId: string }>>`
      SELECT s."organizationId"
      FROM "goals" g JOIN "spaces" s ON s."id" = g."spaceId"
      WHERE g."id" = ${goal}
    `;
    if (!placed) throw new ClientError("NOT_FOUND", "Goal not found.", "not_found");
    await tx.$queryRaw`
      SELECT "organizationId" FROM "model_credit_accounts"
      WHERE "organizationId" = ${placed.organizationId} FOR UPDATE
    `;
    const [locked] = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT "id" FROM "goals" WHERE "id" = ${goal} FOR UPDATE
    `;
    if (!locked) throw new ClientError("NOT_FOUND", "Goal not found.", "not_found");

    // Read under the locks. The overlap test stays in SQL: a timestamptz keeps microseconds and a
    // Date would cut them off. Overlap is refused before the currency, as the migration's trigger
    // also orders them.
    const [taken] = await tx.$queryRaw<Array<{ overlap: boolean; otherCurrency: boolean }>>`
      SELECT
        EXISTS (
          SELECT 1 FROM "goal_budget_windows"
          WHERE "goalId" = ${goal}
            AND "startsAt" < ${endsAt}::timestamptz
            AND "endsAt" > ${startsAt}::timestamptz
        ) AS "overlap",
        EXISTS (
          SELECT 1 FROM "goal_budget_windows"
          WHERE "goalId" = ${goal} AND "currency" <> ${currency}
        ) AS "otherCurrency"
    `;
    if (taken!.overlap) throw new BudgetWindowOverlapError();
    if (taken!.otherCurrency) throw new BudgetWindowCurrencyError();

    const window = await tx.goalBudgetWindow.create({
      data: { goalId: goal, startsAt, endsAt, currency, capMicros },
      select: {
        goalId: true,
        startsAt: true,
        endsAt: true,
        currency: true,
        capMicros: true,
        heldMicros: true,
        spentMicros: true,
      },
    });

    // A new version of the goal row, so a waiter at REPEATABLE READ or SERIALIZABLE on an older
    // snapshot fails there on 40001 instead of inserting against the windows it cannot see.
    await tx.$executeRaw`UPDATE "goals" SET "updatedAt" = "updatedAt" WHERE "id" = ${goal}`;
    return window;
  });
}
