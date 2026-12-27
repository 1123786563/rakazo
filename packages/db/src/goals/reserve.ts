import { ClientError } from "@rakazo/core";
import type { Prisma } from "../database/client.js";
import { runAsSystemInTransaction } from "../database/row-security.js";

import {
  SpaceDeletionInProgressError,
  SpacePausedError,
  spaceTakesWork,
} from "../spaces/spaces.js";

export interface Held {
  readonly code: "held";
  readonly callId: string;
  readonly goalId: string;
  readonly payerRef: string;
  readonly priceVersion: string;
  readonly state: "held" | "unknown";
  /** Only an initial hold may enter dispatch authorization after commit. */
  readonly replayed: boolean;
  /** UTC with six fractional digits. A Date would truncate the window key. */
  readonly startsAt: string;
  readonly upperMicros: bigint;
  readonly heldMicros: bigint;
  readonly availableMicros: bigint;
}

export interface Blocked {
  readonly code: "blocked";
  readonly reason: "no_window" | "insufficient_budget";
  readonly availableMicros: bigint;
}

export class InvalidReservationError extends ClientError {
  constructor() {
    super("BAD_REQUEST", "The reservation request is invalid.", "invalid_reservation");
    this.name = "InvalidReservationError";
  }
}

export class ReservationConflictError extends ClientError {
  constructor() {
    super("CONFLICT", "This call cannot reuse the reservation.", "idempotency_conflict");
    this.name = "ReservationConflictError";
  }
}

export class StaleReservationGoalError extends ClientError {
  constructor() {
    super("CONFLICT", "The goal changed while its budget was reserved.", "stale");
    this.name = "StaleReservationGoalError";
  }
}

const MAX_MICROS = 9223372036854775807n;
const TOKEN = /^[^\s\p{Cc}\p{Cs}]{1,256}$/u;

type ReservationRow = Pick<
  Held,
  "callId" | "goalId" | "startsAt" | "payerRef" | "priceVersion" | "upperMicros"
> & {
  state: Held["state"] | "settled" | "released";
};

type GoalPlacement = { spaceId: string; organizationId: string };

type WindowRow = {
  startsAt: string;
  capMicros: bigint;
  spentMicros: bigint;
  heldMicros: bigint;
};

/** The goal is locked. A late receipt changes its original window, so also
 * lock older windows before authorizing a hold or its first dispatch. */
export async function lockBudgetForDispatchIn(tx: Prisma.TransactionClient, goalId: string) {
  const [budget] = await tx.$queryRaw<[{ exceeded: boolean }]>`
    WITH locked AS MATERIALIZED (
      SELECT "spentMicros", "capMicros" FROM "goal_budget_windows"
      WHERE "goalId" = ${goalId} ORDER BY "startsAt" FOR UPDATE
    )
    SELECT COALESCE(bool_or("spentMicros" > "capMicros"), false) OR EXISTS (
      SELECT 1 FROM "goal_reservations"
      WHERE "goalId" = ${goalId} AND state = 'settled' AND "actualMicros" > "upperMicros"
    ) AS exceeded
    FROM locked
  `;
  return budget.exceeded;
}

/**
 * A hold is usable only after the caller commits, for a single dispatch of this call.
 * Replays report the current balance. Retry the whole transaction on SQLSTATE 40001.
 */
export async function reserveIn(
  tx: Prisma.TransactionClient,
  goalId: string,
  callId: string,
  payer: string,
  upperMicros: bigint,
  priceVersion: string,
): Promise<Held | Blocked> {
  if (
    ![goalId, callId, payer, priceVersion].every(
      (value) => typeof value === "string" && TOKEN.test(value),
    ) ||
    typeof upperMicros !== "bigint" ||
    upperMicros < 1n ||
    upperMicros > MAX_MICROS
  ) {
    throw new InvalidReservationError();
  }

  const readPlacement = async () => {
    const [placed] = await tx.$queryRaw<GoalPlacement[]>`
      SELECT g."spaceId", s."organizationId"
      FROM "goals" g JOIN "spaces" s ON s."id" = g."spaceId"
      WHERE g."id" = ${goalId}
    `;
    if (!placed) throw new ClientError("NOT_FOUND", "Goal not found.", "not_found");
    return placed;
  };
  const placed = await readPlacement();

  await runAsSystemInTransaction(tx, "lock a goal and its payer for a reservation", async () => {
    // Keep the lock order of openBudgetWindowIn. FOR SHARE observes a concurrent
    // pause after waiting, or raises 40001 if the snapshot predates that update.
    if (!(await spaceTakesWork(tx, placed.spaceId))) {
      const [space] = await tx.$queryRaw<Array<{ deletingAt: Date | null }>>`
        SELECT "deletingAt" FROM "spaces" WHERE "id" = ${placed.spaceId}
      `;
      if (space?.deletingAt) throw new SpaceDeletionInProgressError();
      throw new SpacePausedError();
    }

    const [space] = await tx.$queryRaw<Array<{ deletingAt: Date | null; pausedAt: Date | null }>>`
      SELECT "deletingAt", "pausedAt" FROM "spaces" WHERE "id" = ${placed.spaceId} FOR SHARE
    `;
    if (!space) throw new ClientError("NOT_FOUND", "Goal not found.", "not_found");
    if (space.deletingAt) throw new SpaceDeletionInProgressError();
    if (space.pausedAt) throw new SpacePausedError();

    await tx.$queryRaw`
      SELECT "organizationId" FROM "model_credit_accounts"
      WHERE "organizationId" = ${placed.organizationId} FOR UPDATE
    `;
    const [locked] = await tx.$queryRaw<GoalPlacement[]>`
      SELECT g."spaceId", s."organizationId"
      FROM "goals" g JOIN "spaces" s ON s."id" = g."spaceId"
      WHERE g."id" = ${goalId} FOR UPDATE OF g
    `;
    if (!locked) throw new ClientError("NOT_FOUND", "Goal not found.", "not_found");

    if (locked.spaceId !== placed.spaceId || locked.organizationId !== placed.organizationId) {
      throw new StaleReservationGoalError();
    }
  });
  await readPlacement();

  return runAsSystemInTransaction<Held | Blocked>(tx, "reserve a goal call", async () => {
    // Lock every window of the goal, then the call id's earlier row, before reading the clock:
    // a window that ends, or a replay that commits, while this transaction waits for their
    // rows must be judged as it stands after the wait. A concurrent hold changes the window
    // row itself, so a fixed snapshot that predates it fails at FOR UPDATE instead of reusing
    // the balance.
    const exceeded = await lockBudgetForDispatchIn(tx, goalId);
    const [prior] = await tx.$queryRaw<ReservationRow[]>`
      SELECT "callId", "goalId", "payerRef", "priceVersion", "upperMicros", "state",
        to_char("startsAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "startsAt"
      FROM "goal_reservations" WHERE "callId" = ${callId} FOR UPDATE
    `;
    // The clock is read in its own statement once those locks are held, and the interval is
    // compared in the database at its native precision rather than on millisecond Dates.
    const [window] = await tx.$queryRaw<WindowRow[]>`
      WITH instant AS (SELECT clock_timestamp() AS t)
      SELECT to_char(w."startsAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "startsAt",
        w."capMicros", w."spentMicros", w."heldMicros"
      FROM "goal_budget_windows" w CROSS JOIN instant
      WHERE w."goalId" = ${goalId} AND w."startsAt" <= instant.t AND instant.t < w."endsAt"
    `;
    if (
      prior &&
      (prior.goalId !== goalId ||
        prior.startsAt !== window?.startsAt ||
        prior.payerRef !== payer ||
        prior.priceVersion !== priceVersion ||
        prior.upperMicros !== upperMicros)
    ) {
      throw new ReservationConflictError();
    }
    if (!window) return { code: "blocked", reason: "no_window", availableMicros: 0n };

    const { startsAt, capMicros, spentMicros, heldMicros } = window;
    // Actual spend can exceed the cap. Subtract as bigints so even an overrun fits.
    const remaining = capMicros - spentMicros - heldMicros;
    const availableMicros = !exceeded && remaining > 0n ? remaining : 0n;
    if (prior) {
      const { state } = prior;
      if (state !== "held" && state !== "unknown") throw new ReservationConflictError();
      return {
        ...prior,
        state,
        code: "held",
        replayed: true,
        heldMicros,
        availableMicros,
      };
    }
    if (upperMicros > availableMicros) {
      return { code: "blocked", reason: "insufficient_budget", availableMicros };
    }

    // Different organizations share no row lock. Claim the global key before changing
    // the balance, so even a caller catching the conflict cannot commit a stray hold.
    const inserted = await tx.$executeRaw`
      INSERT INTO "goal_reservations" ("callId", "goalId", "startsAt", "payerRef", "priceVersion", "upperMicros", "state")
      VALUES (${callId}, ${goalId}, ${startsAt}::timestamptz, ${payer}, ${priceVersion}, ${upperMicros}, 'held')
      ON CONFLICT ("callId") DO NOTHING
    `;
    if (!inserted) throw new ReservationConflictError();
    await tx.$executeRaw`
      UPDATE "goal_budget_windows" SET "heldMicros" = "heldMicros" + ${upperMicros}
      WHERE "goalId" = ${goalId} AND "startsAt" = ${startsAt}::timestamptz
    `;
    return {
      code: "held",
      callId,
      goalId,
      payerRef: payer,
      startsAt,
      priceVersion,
      state: "held",
      replayed: false,
      upperMicros,
      heldMicros: heldMicros + upperMicros,
      availableMicros: availableMicros - upperMicros,
    };
  });
}
