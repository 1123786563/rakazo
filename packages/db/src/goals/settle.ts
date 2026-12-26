import { ClientError } from "@rakazo/core";
import type { MeasuredUsageAttribution } from "../billing/usage.js";
import { recordUsageIn } from "../billing/usage.js";
import type { Prisma } from "../database/client.js";
import { runAsSystemInTransaction } from "../database/row-security.js";

import {
  SpaceDeletionInProgressError,
  SpacePausedError,
  spaceTakesWork,
} from "../spaces/spaces.js";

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

type GoalPlacement = { spaceId: string; organizationId: string; ownerId: string };
type WindowKey = { goalId: string; startsAt: string };
type WindowRow = { currency: string; capMicros: bigint; spentMicros: bigint; heldMicros: bigint };
export interface ReservationBinding {
  readonly callId: string;
  readonly goalId: string;
  readonly payerRef: string;
  readonly priceVersion: string;
  readonly upperMicros: bigint;
}

type ReservationRow = WindowKey &
  Omit<ReservationBinding, "callId" | "goalId"> &
  (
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

async function readVisibleReservation(tx: Prisma.TransactionClient, callId: string) {
  const [visible] = await tx.$queryRaw<Array<WindowKey & GoalPlacement>>`
    SELECT r."goalId", g."spaceId", g."ownerId", s."organizationId",
      to_char(r."startsAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "startsAt"
    FROM "goal_reservations" r
    JOIN "goals" g ON g."id" = r."goalId"
    JOIN "spaces" s ON s."id" = g."spaceId"
    WHERE r."callId" = ${callId}
  `;
  if (!visible) throw reservationNotFound();
  return visible;
}

export async function withLockedReservation<T>(
  tx: Prisma.TransactionClient,
  callId: string,
  work: (reservation: ReservationRow & GoalPlacement, window: WindowRow) => Promise<T>,
  dispatch = false,
): Promise<T> {
  const placed = await readVisibleReservation(tx, callId);
  const { goalId, startsAt } = placed;

  await runAsSystemInTransaction(tx, "lock a goal and its payer for a reservation", async () => {
    await spaceTakesWork(tx, placed.spaceId);
    const [space] = await tx.$queryRaw<Array<{ deletingAt: Date | null; pausedAt: Date | null }>>`
      SELECT "deletingAt", "pausedAt" FROM "spaces" WHERE "id" = ${placed.spaceId} FOR SHARE
    `;
    if (!space) throw reservationNotFound();
    if (dispatch && space.deletingAt) throw new SpaceDeletionInProgressError();
    if (dispatch && space.pausedAt) throw new SpacePausedError();

    await tx.$queryRaw`
      SELECT "organizationId" FROM "model_credit_accounts"
      WHERE "organizationId" = ${placed.organizationId} FOR UPDATE
    `;
    const [goal] = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT "id" FROM "goals" WHERE "id" = ${goalId} FOR UPDATE
    `;
    if (!goal) throw reservationNotFound();
  });

  const visible = await readVisibleReservation(tx, callId);
  if (
    visible.goalId !== goalId ||
    visible.startsAt !== startsAt ||
    visible.spaceId !== placed.spaceId ||
    visible.organizationId !== placed.organizationId ||
    visible.ownerId !== placed.ownerId
  ) {
    throw new StaleSettlementGoalError();
  }

  return runAsSystemInTransaction(
    tx,
    "write a goal reservation or its original window",
    async () => {
      const [window] = await tx.$queryRaw<WindowRow[]>`
      SELECT "currency", "capMicros", "spentMicros", "heldMicros"
      FROM "goal_budget_windows"
      WHERE "goalId" = ${goalId} AND "startsAt" = ${startsAt}::timestamptz
      FOR UPDATE
    `;
      if (!window) throw reservationNotFound();

      const [reservation] = await tx.$queryRaw<ReservationRow[]>`
      SELECT "goalId",
        to_char("startsAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "startsAt",
        "payerRef", "priceVersion", "upperMicros", "state", "actualMicros"
      FROM "goal_reservations" WHERE "callId" = ${callId} FOR UPDATE
    `;
      if (!reservation) throw reservationNotFound();
      if (reservation.goalId !== goalId || reservation.startsAt !== startsAt) {
        throw new SettlementConflictError();
      }
      return work({ ...visible, ...reservation }, window);
    },
  );
}

/** Applies an already verified receipt to its original window. Retry the whole transaction on 40001. */
export async function settleIn(
  tx: Prisma.TransactionClient,
  callId: string,
  verifiedUsage?: VerifiedUsage,
): Promise<Unknown | Settled> {
  if (typeof callId !== "string" || !TOKEN.test(callId)) throw new InvalidSettlementError();
  const actualMicros = readActualMicros(verifiedUsage);

  return withLockedReservation(tx, callId, async (reservation, window) => {
    if (reservation.state === "released") throw new SettlementConflictError();
    const { goalId, startsAt } = reservation;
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

    const updatedReservation = await tx.$executeRaw`
      UPDATE "goal_reservations" SET "state" = 'settled', "actualMicros" = ${actualMicros}
      WHERE "callId" = ${callId} AND "state" IN ('held', 'unknown')
    `;
    if (updatedReservation !== 1) throw new SettlementConflictError();

    const updatedWindow = await tx.$executeRaw`
      UPDATE "goal_budget_windows"
      SET "heldMicros" = "heldMicros" - ${upperMicros},
        "spentMicros" = "spentMicros" + ${actualMicros}
      WHERE "goalId" = ${goalId} AND "startsAt" = ${startsAt}::timestamptz
        AND "heldMicros" >= ${upperMicros}
    `;
    if (updatedWindow !== 1) throw new SettlementConflictError();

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

/** A true result authorizes dispatch only after the caller commits. */
export async function consumeReservationIn(
  tx: Prisma.TransactionClient,
  binding: ReservationBinding,
): Promise<boolean> {
  const { callId, goalId, payerRef, priceVersion, upperMicros } = binding;
  return withLockedReservation(
    tx,
    callId,
    async () => {
      const updated = await tx.$queryRaw<Array<{ consumed: number }>>`
      UPDATE "goal_reservations" SET "state" = 'unknown'
      WHERE "callId" = ${callId} AND "state" = 'held'
        AND "goalId" = ${goalId} AND "payerRef" = ${payerRef}
        AND "priceVersion" = ${priceVersion} AND "upperMicros" = ${upperMicros}
      RETURNING 1 AS consumed
    `;
      return updated.length === 1;
    },
    true,
  );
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
