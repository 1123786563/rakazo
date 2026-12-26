import { ClientError } from "@rakazo/core";
import type { MeasuredUsageAttribution } from "../billing/usage.js";
import { recordUsageIn } from "../billing/usage.js";
import type { Prisma } from "../database/client.js";
import { runAsSystemInTransaction } from "../database/row-security.js";

import { SpaceDeletionInProgressError, spaceTakesWork } from "../spaces/spaces.js";

export interface VerifiedUsage {
  readonly actualMicros: bigint;
}

interface SettlementBalance {
  readonly callId: string;
  readonly goalId: string;
  /** UTC with six fractional digits. A Date would truncate the window key. */
  readonly startsAt: string;
  readonly payerRef: string;
  readonly upperMicros: bigint;
  readonly heldMicros: bigint;
  readonly availableMicros: bigint;
}

export interface Unknown extends SettlementBalance {
  readonly code: "unknown";
}

export interface Settled extends SettlementBalance {
  readonly code: "settled";
  readonly actualMicros: bigint;
  readonly spentMicros: bigint;
}

export class InvalidSettlementError extends ClientError {
  constructor() {
    super("BAD_REQUEST", "The settlement request is invalid.", "invalid_settlement");
    this.name = "InvalidSettlementError";
  }
}

export class SettlementConflictError extends ClientError {
  constructor() {
    super("CONFLICT", "This call cannot reuse the settlement.", "idempotency_conflict");
    this.name = "SettlementConflictError";
  }
}

export class StaleSettlementGoalError extends ClientError {
  constructor() {
    super("CONFLICT", "The goal changed while its usage was settled.", "stale");
    this.name = "StaleSettlementGoalError";
  }
}

const MAX_MICROS = 9223372036854775807n;
const TOKEN = /^[^\s\p{Cc}\p{Cs}]{1,256}$/u;

type GoalPlacement = { spaceId: string; organizationId: string };
type WindowKey = { goalId: string; startsAt: string };
type WindowRow = { capMicros: bigint; spentMicros: bigint; heldMicros: bigint };
type ReservationRow = WindowKey & {
  payerRef: string;
  upperMicros: bigint;
} & (
    | { state: "settled"; actualMicros: bigint }
    | { state: "held" | "unknown" | "released"; actualMicros: null }
  );

function readActualMicros(usage: VerifiedUsage | undefined): bigint | undefined {
  if (usage === undefined) return undefined;
  if (
    typeof usage !== "object" ||
    usage === null ||
    Reflect.ownKeys(usage).length !== 1 ||
    !Object.hasOwn(usage, "actualMicros")
  ) {
    throw new InvalidSettlementError();
  }
  const { actualMicros } = usage;
  if (typeof actualMicros !== "bigint" || actualMicros < 0n || actualMicros > MAX_MICROS) {
    throw new InvalidSettlementError();
  }
  return actualMicros;
}

function reservationNotFound(): ClientError {
  return new ClientError("NOT_FOUND", "Reservation not found.", "not_found");
}

function availableMicros(capMicros: bigint, spentMicros: bigint, heldMicros: bigint): bigint {
  const remaining = capMicros - spentMicros - heldMicros;
  return remaining > 0n ? remaining : 0n;
}

/**
 * Never releases a reservation. Settles verified usage in its original window.
 * The caller retries the whole transaction on SQLSTATE 40001.
 */
export async function settleIn(
  tx: Prisma.TransactionClient,
  callId: string,
  verifiedUsage?: VerifiedUsage,
): Promise<Unknown | Settled> {
  if (typeof callId !== "string" || !TOKEN.test(callId)) throw new InvalidSettlementError();
  const actualMicros = readActualMicros(verifiedUsage);

  return runAsSystemInTransaction<Unknown | Settled>(tx, "settle a goal call", async () => {
    const [prior] = await tx.$queryRaw<WindowKey[]>`
      SELECT "goalId",
        to_char("startsAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "startsAt"
      FROM "goal_reservations" WHERE "callId" = ${callId}
    `;
    if (!prior) throw reservationNotFound();
    const { goalId, startsAt } = prior;

    const [placed] = await tx.$queryRaw<GoalPlacement[]>`
      SELECT g."spaceId", s."organizationId"
      FROM "goals" g JOIN "spaces" s ON s."id" = g."spaceId"
      WHERE g."id" = ${goalId}
    `;
    if (!placed) throw reservationNotFound();
    if (!(await spaceTakesWork(tx, placed.spaceId))) {
      const space = await tx.space.findUnique({
        where: { id: placed.spaceId },
        select: { deletingAt: true },
      });
      if (space?.deletingAt) throw new SpaceDeletionInProgressError();
    }

    const [locked] = await tx.$queryRaw<GoalPlacement[]>`
      SELECT g."spaceId", s."organizationId"
      FROM "goals" g JOIN "spaces" s ON s."id" = g."spaceId"
      WHERE g."id" = ${goalId} FOR UPDATE OF g
    `;
    if (!locked) throw reservationNotFound();
    if (locked.spaceId !== placed.spaceId || locked.organizationId !== placed.organizationId) {
      throw new StaleSettlementGoalError();
    }

    const [window] = await tx.$queryRaw<WindowRow[]>`
      SELECT "capMicros", "spentMicros", "heldMicros"
      FROM "goal_budget_windows"
      WHERE "goalId" = ${goalId} AND "startsAt" = ${startsAt}::timestamptz
      FOR UPDATE
    `;
    if (!window) throw reservationNotFound();

    const [reservation] = await tx.$queryRaw<ReservationRow[]>`
      SELECT "goalId",
        to_char("startsAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "startsAt",
        "payerRef", "upperMicros", "state", "actualMicros"
      FROM "goal_reservations" WHERE "callId" = ${callId} FOR UPDATE
    `;
    if (!reservation) throw reservationNotFound();
    if (
      reservation.goalId !== goalId ||
      reservation.startsAt !== startsAt ||
      reservation.state === "released"
    ) {
      throw new SettlementConflictError();
    }

    const { payerRef, upperMicros, state } = reservation;
    const { capMicros, spentMicros, heldMicros } = window;
    const balance = {
      callId,
      goalId,
      startsAt,
      payerRef,
      upperMicros,
      heldMicros,
      availableMicros: availableMicros(capMicros, spentMicros, heldMicros),
    };
    if (state === "settled") {
      if (actualMicros !== undefined && actualMicros !== reservation.actualMicros) {
        throw new SettlementConflictError();
      }
      return { ...balance, code: "settled", actualMicros: reservation.actualMicros, spentMicros };
    }

    if (actualMicros === undefined) {
      if (state === "held") {
        const updated = await tx.$executeRaw`
          UPDATE "goal_reservations" SET "state" = 'unknown'
          WHERE "callId" = ${callId} AND "state" = 'held'
        `;
        if (updated !== 1) throw new SettlementConflictError();
      }
      return { ...balance, code: "unknown" };
    }

    const nextSpent = spentMicros + actualMicros;
    if (nextSpent > MAX_MICROS) throw new InvalidSettlementError();

    const updatedWindow = await tx.$executeRaw`
      UPDATE "goal_budget_windows"
      SET "heldMicros" = "heldMicros" - ${upperMicros},
        "spentMicros" = "spentMicros" + ${actualMicros}
      WHERE "goalId" = ${goalId} AND "startsAt" = ${startsAt}::timestamptz
    `;
    if (updatedWindow !== 1) throw reservationNotFound();

    const updatedReservation = await tx.$executeRaw`
      UPDATE "goal_reservations" SET "state" = 'settled', "actualMicros" = ${actualMicros}
      WHERE "callId" = ${callId} AND "state" IN ('held', 'unknown')
    `;
    if (updatedReservation !== 1) throw new SettlementConflictError();

    const nextHeld = heldMicros - upperMicros;
    return {
      ...balance,
      code: "settled",
      actualMicros,
      heldMicros: nextHeld,
      spentMicros: nextSpent,
      availableMicros: availableMicros(capMicros, nextSpent, nextHeld),
    };
  });
}

/** Records usage and settles it in one transaction, with idempotent replay on redelivery. */
export async function settleUsageIn(
  tx: Prisma.TransactionClient,
  callId: string,
  attribution: MeasuredUsageAttribution,
  actualMicros: bigint,
): Promise<Settled> {
  await recordUsageIn(tx, callId, attribution, actualMicros);
  const result = await settleIn(tx, callId, { actualMicros });
  if (result.code !== "settled") throw new InvalidSettlementError();
  return result;
}
