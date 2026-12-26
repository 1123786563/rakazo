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

type GoalPlacement = { spaceId: string; organizationId: string };

type WindowRow = {
  startsAt: string;
  capMicros: bigint;
  spentMicros: bigint;
  heldMicros: bigint;
};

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
): Promise<Held | Blocked> {
  if (
    ![goalId, callId, payer].every((value) => typeof value === "string" && TOKEN.test(value)) ||
    typeof upperMicros !== "bigint" ||
    upperMicros < 1n ||
    upperMicros > MAX_MICROS
  ) {
    throw new InvalidReservationError();
  }

  return runAsSystemInTransaction<Held | Blocked>(tx, "reserve a goal call", async () => {
    // Match budget-window.ts so opening a window and reserving against it cannot invert locks.
    const [placed] = await tx.$queryRaw<GoalPlacement[]>`
      SELECT g."spaceId", s."organizationId"
      FROM "goals" g JOIN "spaces" s ON s."id" = g."spaceId"
      WHERE g."id" = ${goalId}
    `;
    if (!placed) throw new ClientError("NOT_FOUND", "Goal not found.", "not_found");
    if (!(await spaceTakesWork(tx, placed.spaceId))) {
      const space = await tx.space.findUnique({
        where: { id: placed.spaceId },
        select: { deletingAt: true },
      });
      if (space?.deletingAt) throw new SpaceDeletionInProgressError();
      throw new SpacePausedError();
    }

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

    // Sample once after the goal lock. A concurrent hold changes the window row itself,
    // so a fixed snapshot that predates it fails at FOR UPDATE instead of reusing the balance.
    const [window] = await tx.$queryRaw<WindowRow[]>`
      WITH instant AS (SELECT clock_timestamp() AS t)
      SELECT to_char(w."startsAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "startsAt",
        w."capMicros", w."spentMicros", w."heldMicros"
      FROM "goal_budget_windows" w CROSS JOIN instant
      WHERE w."goalId" = ${goalId} AND w."startsAt" <= t AND t < w."endsAt"
      FOR UPDATE OF w
    `;
    if (!window) return { code: "blocked", reason: "no_window", availableMicros: 0n };

    const { startsAt, capMicros, spentMicros, heldMicros } = window;
    const [prior] = await tx.$queryRaw<Array<{ matches: boolean }>>`
      SELECT "goalId" = ${goalId}
        AND "startsAt" = ${startsAt}::timestamptz
        AND "payerRef" = ${payer}
        AND "upperMicros" = ${upperMicros} AND "state" = 'held' AS matches
      FROM "goal_reservations" WHERE "callId" = ${callId} FOR UPDATE
    `;
    if (prior && !prior.matches) throw new ReservationConflictError();

    // Actual spend can exceed the cap. Subtract as bigints so even an overrun fits.
    const remaining = capMicros - spentMicros - heldMicros;
    const availableMicros = remaining > 0n ? remaining : 0n;
    const hold = { code: "held", callId, goalId, payerRef: payer, startsAt, upperMicros } as const;
    if (prior) return { ...hold, heldMicros, availableMicros };
    if (upperMicros > availableMicros) {
      return { code: "blocked", reason: "insufficient_budget", availableMicros };
    }

    // Different organizations share no row lock. Claim the global key before changing
    // the balance, so even a caller catching the conflict cannot commit a stray hold.
    const inserted = await tx.$executeRaw`
      INSERT INTO "goal_reservations" ("callId", "goalId", "startsAt", "payerRef", "upperMicros", "state")
      VALUES (${callId}, ${goalId}, ${startsAt}::timestamptz, ${payer}, ${upperMicros}, 'held')
      ON CONFLICT ("callId") DO NOTHING
    `;
    if (!inserted) throw new ReservationConflictError();
    await tx.$executeRaw`
      UPDATE "goal_budget_windows" SET "heldMicros" = "heldMicros" + ${upperMicros}
      WHERE "goalId" = ${goalId} AND "startsAt" = ${startsAt}::timestamptz
    `;
    return {
      ...hold,
      heldMicros: heldMicros + upperMicros,
      availableMicros: availableMicros - upperMicros,
    };
  });
}
