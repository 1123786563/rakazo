import { ClientError } from "@rakazo/core";
import type { Prisma } from "../database/client.js";
import { runAsSystemInTransaction } from "../database/row-security.js";
import {
  SpaceDeletionInProgressError,
  SpacePausedError,
  spaceTakesWork,
} from "../spaces/spaces.js";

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

export class StaleBudgetWindowGoalError extends ClientError {
  constructor() {
    super("CONFLICT", "The goal changed while its budget window was opened.", "stale");
    this.name = "StaleBudgetWindowGoalError";
  }
}

type Placement = { spaceId: string; organizationId: string };

const MAX_MICROS = 9223372036854775807n;
// A token is 1..N characters, none of them whitespace or a control character.
const GOAL_ID = /^[^\s\p{Cc}]{1,256}$/u;
// A currency is the three-letter uppercase code the goal grants carry.
const CURRENCY = /^[A-Z]{3}$/;
const INTERVAL_KEYS = ["startsAt", "endsAt", "capMicros"] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const MIN_INSTANT_MS = Date.parse("0001-01-01T00:00:00.000Z");
const MAX_INSTANT_MS = Date.parse("9999-12-31T23:59:59.999Z");

/**
 * The instant a Date names, read once through the built-in method and returned as a fresh Date:
 * another object wearing Date's prototype or a subclass's overridden methods never speak for it,
 * and a caller changing its Date afterwards cannot move what was checked. The driver and
 * PostgreSQL read back four-digit years unchanged; instants outside 0001-01-01 through
 * 9999-12-31 UTC would commit but fail to serialize, so they are refused before SQL.
 */
function instantOf(value: unknown): Date {
  let ms: number;
  try {
    ms = Date.prototype.getTime.call(value);
  } catch {
    throw new InvalidBudgetWindowError();
  }
  if (!Number.isFinite(ms) || ms < MIN_INSTANT_MS || ms > MAX_INSTANT_MS) {
    throw new InvalidBudgetWindowError();
  }
  return new Date(ms);
}

function assertInputs(
  goal: unknown,
  interval: unknown,
  currency: unknown,
): { startsAt: Date; endsAt: Date; capMicros: bigint } {
  if (typeof goal !== "string" || !GOAL_ID.test(goal)) throw new InvalidBudgetWindowError();
  if (
    !isRecord(interval) ||
    Reflect.ownKeys(interval).length !== INTERVAL_KEYS.length ||
    !INTERVAL_KEYS.every((key) => Object.hasOwn(interval, key))
  ) {
    throw new InvalidBudgetWindowError();
  }
  const startsAt = instantOf(interval.startsAt);
  const endsAt = instantOf(interval.endsAt);
  if (endsAt.getTime() <= startsAt.getTime()) throw new InvalidBudgetWindowError();
  const { capMicros } = interval;
  if (typeof capMicros !== "bigint" || capMicros < 0n || capMicros > MAX_MICROS) {
    throw new InvalidBudgetWindowError();
  }
  if (typeof currency !== "string" || !CURRENCY.test(currency)) {
    throw new InvalidBudgetWindowError();
  }
  return { startsAt, endsAt, capMicros };
}

/**
 * Opens a budget window [startsAt, endsAt) for a goal in the caller's transaction, with no holds
 * and no spend yet. A goal's windows never overlap and share one currency: a window that overlaps
 * another is refused with `BudgetWindowOverlapError` and one in another currency with
 * `BudgetWindowCurrencyError`, writing nothing.
 *
 * The caller is checked under its own database context before anything is bypassed, and again
 * once the goal row is locked. Row security shows a goal only to the member instance that owns
 * it, in its own Space: another organization, another Space of the same organization, another
 * person of the same Space or a connection without a context sees none and is refused as not
 * found. Locks and the window write alone run in a system context, which the window's policy
 * and trigger admit.
 *
 * Lock order starts with the goal's Space shared work lock (`spaceTakesWork` rejects paused
 * Spaces and Spaces being deleted), then the payer's wallet (the organization's
 * `model_credit_accounts` row, skipped if absent), then the goal row. The Space deletion claim
 * holds the exclusive lock on the same advisory key. Deletion cascades to the goals before
 * cascading to the organization and wallet.
 *
 * Isolation: READ COMMITTED is safe as it stands. Once the locks are granted, every check below
 * runs in a fresh statement, so it reads the windows the writer ahead committed while this one
 * waited. New window endpoints are limited to whole milliseconds by JavaScript Date precision,
 * and stored bounds are compared in SQL at microsecond precision. At
 * REPEATABLE READ or SERIALIZABLE a fresh statement still reads the transaction's snapshot from
 * before that commit, which cannot see the new window. Opening a window therefore writes a new
 * version of the goal row (its `updatedAt` keeps its value). A transaction whose snapshot predates
 * that commit then fails at the goal lock with a serialization error (SQLSTATE 40001) instead of
 * checking its stale snapshot, so two overlapping windows never both commit. Callers at those
 * levels retry the whole transaction on 40001, as `withTransactionRetry` does.
 * The 40001 guarantee requires all writers of the goal's windows to use this function so each
 * leaves a new version of the goal row. An earlier writer using only the migration trigger
 * leaves no new goal version, so a later REPEATABLE READ or SERIALIZABLE writer with an older
 * snapshot may still miss that window.
 */
export async function openBudgetWindowIn(
  tx: Prisma.TransactionClient,
  goal: string,
  interval: BudgetWindowInterval,
  currency: string,
): Promise<BudgetWindow> {
  const { startsAt, endsAt, capMicros } = assertInputs(goal, interval, currency);
  // Instants travel as UTC ISO text with an explicit zone. A Date parameter reaches PostgreSQL as
  // a bare timestamp and the session's own TimeZone would shift it; these strings mean the same
  // instant in every session.
  const startsIso = startsAt.toISOString();
  const endsIso = endsAt.toISOString();

  const readPlacement = async (): Promise<Placement> => {
    const [placed] = await tx.$queryRaw<Placement[]>`
      SELECT g."spaceId", s."organizationId"
      FROM "goals" g JOIN "spaces" s ON s."id" = g."spaceId"
      WHERE g."id" = ${goal}
    `;
    if (!placed) throw new ClientError("NOT_FOUND", "Goal not found.", "not_found");
    return placed;
  };
  const placed = await readPlacement();

  await runAsSystemInTransaction(tx, "lock a goal and its payer for a budget window", async () => {
    // Lock order: the goal's Space, then the payer's wallet, then the goal row.
    // A paused Space, or one being deleted, takes no new budget. Its shared lock comes before
    // every row lock: deleting a Space locks its goals and, with its organization, the wallet,
    // so a writer holding the wallet could otherwise wait for a goal the deletion holds.
    if (!(await spaceTakesWork(tx, placed.spaceId))) {
      const [space] = await tx.$queryRaw<Array<{ deletingAt: Date | null }>>`
        SELECT "deletingAt" FROM "spaces" WHERE "id" = ${placed.spaceId}
      `;
      if (space?.deletingAt) throw new SpaceDeletionInProgressError();
      throw new SpacePausedError();
    }
    // spaceTakesWork reads the Space in a fresh statement, which READ COMMITTED gives. Under
    // REPEATABLE READ or SERIALIZABLE a transaction that waited on the Space's lock still reads
    // its old snapshot there: the row lock finds the committed pause or deletion instead, as a
    // serialization error on that older snapshot, so no window opens against a paused Space.
    const [open] = await tx.$queryRaw<Array<{ deletingAt: Date | null; pausedAt: Date | null }>>`
      SELECT "deletingAt", "pausedAt" FROM "spaces" WHERE "id" = ${placed.spaceId} FOR SHARE
    `;
    if (!open) throw new ClientError("NOT_FOUND", "Goal not found.", "not_found");
    if (open.deletingAt) throw new SpaceDeletionInProgressError();
    if (open.pausedAt) throw new SpacePausedError();
    await tx.$queryRaw`
      SELECT "organizationId" FROM "model_credit_accounts"
      WHERE "organizationId" = ${placed.organizationId} FOR UPDATE
    `;
    const [locked] = await tx.$queryRaw<Placement[]>`
      SELECT g."spaceId", s."organizationId"
      FROM "goals" g JOIN "spaces" s ON s."id" = g."spaceId"
      WHERE g."id" = ${goal} FOR UPDATE OF g
    `;
    if (!locked) throw new ClientError("NOT_FOUND", "Goal not found.", "not_found");
    // The payer was chosen before the locks. A goal rebound to another Space while this call
    // waited is not opened against the wallet this transaction holds.
    if (locked.spaceId !== placed.spaceId || locked.organizationId !== placed.organizationId) {
      throw new StaleBudgetWindowGoalError();
    }
  });

  await readPlacement();

  return runAsSystemInTransaction(tx, "open a budget window", async () => {
    // Read under the locks. The overlap test stays in SQL: a timestamptz keeps microseconds and a
    // Date would cut them off. Overlap is refused before the currency, as the migration's trigger
    // also orders them.
    const [taken] = await tx.$queryRaw<Array<{ overlap: boolean; otherCurrency: boolean }>>`
      SELECT
        EXISTS (
          SELECT 1 FROM "goal_budget_windows"
          WHERE "goalId" = ${goal}
            AND "startsAt" < ${endsIso}::timestamptz
            AND "endsAt" > ${startsIso}::timestamptz
        ) AS "overlap",
        EXISTS (
          SELECT 1 FROM "goal_budget_windows"
          WHERE "goalId" = ${goal} AND "currency" <> ${currency}
        ) AS "otherCurrency"
    `;
    if (taken!.overlap) throw new BudgetWindowOverlapError();
    if (taken!.otherCurrency) throw new BudgetWindowCurrencyError();

    const [row] = await tx.$queryRaw<
      Array<Omit<BudgetWindow, "startsAt" | "endsAt"> & { startsAt: string; endsAt: string }>
    >`
      INSERT INTO "goal_budget_windows" ("goalId", "startsAt", "endsAt", "currency", "capMicros")
      VALUES (${goal}, ${startsIso}::timestamptz, ${endsIso}::timestamptz, ${currency}, ${capMicros})
      RETURNING "goalId", "currency", "capMicros", "heldMicros", "spentMicros",
        to_char("startsAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "startsAt",
        to_char("endsAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "endsAt"
    `;
    if (!row) throw new TypeError("INSERT RETURNING produced no budget window");
    // The instants come back as UTC text: through a session in another zone a timestamptz is
    // sent as that zone's wall time and the driver would take it for UTC.
    const window: BudgetWindow = {
      ...row,
      startsAt: new Date(row.startsAt),
      endsAt: new Date(row.endsAt),
    };

    // A new version of the goal row, so a waiter at REPEATABLE READ or SERIALIZABLE on an older
    // snapshot fails there on 40001 instead of inserting against the windows it cannot see.
    await tx.$executeRaw`UPDATE "goals" SET "updatedAt" = "updatedAt" WHERE "id" = ${goal}`;
    return window;
  });
}
