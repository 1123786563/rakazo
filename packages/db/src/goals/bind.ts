import { ClientError } from "@rakazo/core";
import type { Prisma } from "../database/client.js";
import { isForeignKeyViolation, isUniqueViolation } from "../database/prisma-errors.js";
import { IsolationError } from "../database/scope.js";

/** How a bound source feeds its goal: independent facts, a full replacement, or a strict continuation. */
export type SourceMode = "append" | "snapshot" | "delta";

/** One source a goal is to read. */
export interface SourceSelection {
  /**
   * A connection of the goal's Space, or a routine of that Space when `connection` is also
   * named. It is the stable id the binding is stored and bound again under.
   */
  readonly ref: string;
  readonly mode: SourceMode;
  /** The connection of the goal's Space that a routine source reads. */
  readonly connection?: string;
}

/**
 * The goal the caller checked (see `requireGoalScope`), the parts of that check to read again
 * under the goal's lock, and the binding number a removal left behind.
 */
export interface BindScope {
  readonly goalId: string;
  readonly memberId?: string;
  readonly threadId?: string;
  readonly botId?: string;
  /**
   * The number of the binding last seen for this goal's sources, kept when one was removed.
   * It is the floor for the call: every binding written takes the number after both it and
   * any stored binding, so the events of an earlier binding never look like those of the new.
   */
  readonly priorEpoch?: string;
}

/** A stored binding as the call returns it and a later read finds it. */
export interface GoalSourceBinding {
  readonly goalId: string;
  readonly sourceId: string;
  readonly bindingRef: string;
  readonly routineId: string | null;
  readonly epoch: bigint;
  readonly mode: SourceMode;
  readonly cursorVersion: bigint;
  readonly cursorRef: string | null;
  readonly enabled: boolean;
}

/** A routine is held by another goal's source, or by another source of this goal. */
export class GoalSourceConflictError extends ClientError {
  constructor(message = "The routine is already bound to another goal or another source") {
    super("CONFLICT", message);
    this.name = "GoalSourceConflictError";
  }
}

type Checked = {
  readonly sourceId: string;
  readonly bindingRef: string;
  readonly routineId: string | null;
  readonly mode: SourceMode;
};

const MODES: ReadonlySet<string> = new Set(["append", "snapshot", "delta"]);
const MAX_EPOCH = 9223372036854775807n;
const WHOLE_NUMBER = /^[1-9][0-9]{0,18}$/;

function idOf(value: unknown, what: string): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new TypeError(`Binding a source needs ${what}`);
  }
  return value;
}

function priorOf(value: unknown): bigint {
  if (value === undefined) return 0n;
  if (typeof value !== "string" || !WHOLE_NUMBER.test(value)) {
    throw new TypeError("A prior binding number is whole digits from 1");
  }
  const prior = BigInt(value);
  if (prior > MAX_EPOCH) throw new TypeError("A prior binding number fits in 64 bits");
  return prior;
}

function checkSelections(selections: unknown): Checked[] {
  if (!Array.isArray(selections)) throw new TypeError("Binding sources needs a list of selections");
  const checked: Checked[] = [];
  const seen = new Set<string>();
  for (const selection of selections) {
    if (typeof selection !== "object" || selection === null || Array.isArray(selection)) {
      throw new TypeError("A source selection is an object");
    }
    const { ref, mode, connection } = selection as Record<string, unknown>;
    const sourceId = idOf(ref, "a source or routine id");
    if (typeof mode !== "string" || !MODES.has(mode)) {
      throw new TypeError("A source selection is bound as append, snapshot or delta");
    }
    if (seen.has(sourceId)) throw new TypeError("A source is selected once");
    seen.add(sourceId);
    checked.push(
      connection === undefined
        ? { sourceId, bindingRef: sourceId, routineId: null, mode: mode as SourceMode }
        : {
            sourceId,
            bindingRef: idOf(connection, "the connection a routine reads"),
            routineId: sourceId,
            mode: mode as SourceMode,
          },
    );
  }
  return checked.sort((a, b) => (a.sourceId < b.sourceId ? -1 : a.sourceId > b.sourceId ? 1 : 0));
}

/**
 * Persists which sources a goal reads, and binds again the ones it names again. Call it in the
 * caller's transaction, under the system context that may write sources, after `requireGoalScope`
 * took the Space, the member and the chat. Lock order from there: the goal, the connections
 * (shared, so a Space move waits), the stored routine claims, then the goal's own binding rows,
 * each in id order. Every selection is checked before the first write, so a refusal leaves
 * nothing behind even if the caller keeps the transaction.
 *
 * A binding new to the goal takes the first number; a source bound again takes the next one
 * after both its stored number and `priorEpoch`, with an empty cursor and enabled, as a fresh
 * grant. A connection must lie in the goal's Space; a routine must be the goal owner's own
 * there and held by no other goal's source. Routine rows are not locked here: the writer of a
 * routine takes its row before the chat thread, the reverse of this call's order, so a lock on
 * it would deadlock. The foreign key takes the routine's key share at write time instead, and
 * the unique index on the claim arbitrates a routine bound by two goals at once.
 */
export async function bindSourceIn(
  tx: Prisma.TransactionClient,
  scope: BindScope,
  selections: readonly SourceSelection[],
): Promise<GoalSourceBinding[]> {
  const goalId = idOf(scope.goalId, "a goal id");
  const priorEpoch = priorOf(scope.priorEpoch);
  const checked = checkSelections(selections);

  const [goal] = await tx.$queryRaw<
    Array<{
      id: string;
      spaceId: string;
      ownerId: string;
      memberId: string;
      threadId: string | null;
      botId: string | null;
    }>
  >`
    SELECT "id", "spaceId", "ownerId", "membershipId" AS "memberId", "threadId", "botId"
    FROM "goals" WHERE "id" = ${goalId} FOR UPDATE
  `;
  if (!goal?.threadId || !goal.botId) throw new IsolationError();
  if (scope.memberId !== undefined && scope.memberId !== goal.memberId) throw new IsolationError();
  if (scope.threadId !== undefined && scope.threadId !== goal.threadId) throw new IsolationError();
  if (scope.botId !== undefined && scope.botId !== goal.botId) throw new IsolationError();
  if (checked.length === 0) return [];

  const connectionIds = [...new Set(checked.map((entry) => entry.bindingRef))].sort();
  const connections = await tx.$queryRaw<Array<{ id: string; spaceId: string | null }>>`
    SELECT "id", "spaceId" FROM "connections"
    WHERE "id" = ANY(${connectionIds}::text[])
    ORDER BY "id" FOR SHARE
  `;
  const spaceOf = new Map(connections.map((connection) => [connection.id, connection.spaceId]));
  for (const id of connectionIds) {
    if (spaceOf.get(id) !== goal.spaceId) throw new IsolationError();
  }

  const routineIds = checked
    .filter((entry) => entry.routineId !== null)
    .map((entry) => entry.routineId as string);
  const claims: Array<{ routineId: string; goalId: string; sourceId: string }> =
    routineIds.length === 0
      ? []
      : await tx.$queryRaw<Array<{ routineId: string; goalId: string; sourceId: string }>>`
          SELECT "routineId", "goalId", "sourceId" FROM "goal_sources"
          WHERE "routineId" = ANY(${routineIds}::text[])
          ORDER BY "routineId" FOR UPDATE
        `;
  for (const claim of claims) {
    if (claim.goalId !== goal.id || claim.sourceId !== claim.routineId) {
      throw new GoalSourceConflictError();
    }
  }

  const sourceIds = checked.map((entry) => entry.sourceId);
  const existing = await tx.$queryRaw<Array<{ sourceId: string; epoch: bigint }>>`
    SELECT "sourceId", "epoch" FROM "goal_sources"
    WHERE "goalId" = ${goal.id} AND "sourceId" = ANY(${sourceIds}::text[])
    ORDER BY "sourceId" FOR UPDATE
  `;
  const storedEpoch = new Map(existing.map((row) => [row.sourceId, row.epoch]));

  if (routineIds.length > 0) {
    const routines = await tx.$queryRaw<
      Array<{ id: string; spaceId: string; userId: string; memberUserId: string | null }>
    >`
      SELECT "id", "spaceId", "userId", "memberUserId" FROM "routines"
      WHERE "id" = ANY(${routineIds}::text[]) ORDER BY "id"
    `;
    const found = new Map(routines.map((routine) => [routine.id, routine]));
    for (const routineId of routineIds) {
      const routine = found.get(routineId);
      const own =
        routine !== undefined &&
        routine.spaceId === goal.spaceId &&
        routine.userId === goal.ownerId &&
        (routine.memberUserId === null || routine.memberUserId === goal.ownerId);
      if (!own) throw new IsolationError();
    }
  }

  try {
    for (const { sourceId, bindingRef, routineId, mode } of checked) {
      const stored = storedEpoch.get(sourceId);
      const epoch = (stored === undefined || priorEpoch > stored ? priorEpoch : stored) + 1n;
      const binding = {
        bindingRef,
        routineId,
        mode,
        epoch,
        cursorVersion: 0n,
        cursorRef: null,
        enabled: true,
      };
      if (stored === undefined) {
        await tx.goalSource.create({ data: { goalId: goal.id, sourceId, ...binding } });
      } else {
        await tx.goalSource.update({
          where: { goalId_sourceId: { goalId: goal.id, sourceId } },
          data: binding,
        });
      }
    }
  } catch (error) {
    if (isUniqueViolation(error)) throw new GoalSourceConflictError();
    if (isForeignKeyViolation(error)) throw new IsolationError();
    throw error;
  }

  const rows = await tx.goalSource.findMany({
    where: { goalId: goal.id, sourceId: { in: sourceIds } },
    select: {
      goalId: true,
      sourceId: true,
      bindingRef: true,
      routineId: true,
      epoch: true,
      mode: true,
      cursorVersion: true,
      cursorRef: true,
      enabled: true,
    },
  });
  return rows
    .map((row) => ({ ...row, mode: row.mode as SourceMode }))
    .sort((a, b) => (a.sourceId < b.sourceId ? -1 : a.sourceId > b.sourceId ? 1 : 0));
}
