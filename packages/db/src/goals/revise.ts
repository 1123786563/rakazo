import { createHash } from "node:crypto";
import type { Prisma } from "../database/client.js";
import { currentDbContext, runAsSystemInTransaction } from "../database/row-security.js";
import { IsolationError } from "../database/scope.js";
import { contentEncryptionOf, sealGoalDisplayTitle } from "../encryption/content-encryption.js";
import { cancelOpenGoalRunIn } from "../runs/cancel-runs.js";
import type { SourceMode, SourceSelection } from "./bind.js";
import { bindSourceIn } from "./bind.js";
import { IdempotencyConflictError, StaleRevisionError } from "./journal.js";
import type { GoalScope, GoalSession } from "./scope.js";
import { requireGoalScope } from "./scope.js";

/** A display preference of a goal: its title, or null to clear it. */
interface GoalDisplayPreference {
  readonly title?: string | null;
}

/**
 * The fields a revise changes. Omitted keys leave the goal as it is; clearing is explicit with
 * null. Instruction, policy and budget changes are unsupported.
 */
interface ReviseGoalPatch {
  /** A string selects an append source. An empty list removes all sources. */
  readonly sourceSelections?: readonly (string | SourceSelection)[];
  /** Only null is accepted: it clears the goal's schedule. Setting a new one is not yet supported. */
  readonly schedule?: null;
  /** A display preference only: it changes no work, approval or timer. */
  readonly display?: GoalDisplayPreference;
}

/** A revise as a request sends it: the goal it names, its command key, the revision it read and the patch. */
export interface ReviseGoalCommand {
  readonly goalId: string;
  readonly commandId: string;
  readonly expectedRevision: bigint;
  readonly patch: ReviseGoalPatch;
}

/** The receipt a revise returns: the revision it landed on and the sources it removed, added or rebound. */
export interface ReviseResult {
  /** Whether this call wrote the revision or returned a receipt already recorded. */
  readonly code: "applied" | "replayed";
  readonly revision: bigint;
  readonly changedSources: readonly string[];
}

/** A patch as checked: every field is either absent or holds a value this draft can apply. */
interface CheckedPatch {
  readonly sourceSelections?: readonly SourceSelection[];
  readonly scheduleCleared: boolean;
  readonly display?: GoalDisplayPreference;
}

interface CheckedCommand extends Omit<ReviseGoalCommand, "patch"> {
  readonly patch: CheckedPatch;
}

const MODES: ReadonlySet<string> = new Set(["append", "snapshot", "delta"]);
const PATCH_FIELDS = new Set(["sourceSelections", "schedule", "display"]);
const SELECTION_FIELDS: ReadonlySet<string> = new Set(["ref", "mode", "connection"]);
const DISPLAY_FIELDS: ReadonlySet<string> = new Set(["title"]);

function byText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function text(value: unknown, what: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new TypeError(`Revising a goal needs ${what}`);
  }
  return value;
}

function plain(value: unknown, what: string): Record<string, unknown> {
  if (
    typeof value !== "object" ||
    value === null ||
    Array.isArray(value) ||
    (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)
  ) {
    throw new TypeError(`${what} is an object`);
  }
  return value as Record<string, unknown>;
}

function checkSelections(value: unknown): readonly SourceSelection[] {
  if (!Array.isArray(value)) throw new TypeError("Revising sources needs a list of selections");
  const seen = new Set<string>();
  const checked: SourceSelection[] = [];
  for (const entry of value) {
    const selection: Record<string, unknown> =
      typeof entry === "string"
        ? { ref: entry, mode: "append" }
        : plain(entry, "A source selection");
    for (const key of Object.keys(selection)) {
      if (!SELECTION_FIELDS.has(key)) {
        throw new TypeError(`Unknown source selection field "${key}"`);
      }
    }
    const ref = text(selection.ref, "a source or routine id");
    if (typeof selection.mode !== "string" || !MODES.has(selection.mode)) {
      throw new TypeError("A source selection is bound as append, snapshot or delta");
    }
    if (seen.has(ref)) throw new TypeError("A source is selected once");
    seen.add(ref);
    const mode = selection.mode as SourceMode;
    if (selection.connection === undefined) {
      checked.push({ ref, mode });
    } else {
      checked.push({
        ref,
        mode,
        connection: text(selection.connection, "the connection a routine reads"),
      });
    }
  }
  return checked.sort((a, b) => byText(a.ref, b.ref));
}

function checkDisplay(value: unknown): GoalDisplayPreference {
  const settings = plain(value, "A display preference");
  for (const key of Object.keys(settings)) {
    if (!DISPLAY_FIELDS.has(key)) throw new TypeError(`Unknown display preference "${key}"`);
  }
  if (settings.title === undefined) return {};
  return { title: settings.title === null ? null : text(settings.title, "a display title") };
}

function checkPatch(patch: unknown): CheckedPatch {
  const raw = plain(patch, "A revise patch");
  for (const key of Object.keys(raw)) {
    if (!PATCH_FIELDS.has(key)) throw new TypeError(`Unknown revise field "${key}"`);
  }
  const sourceSelections =
    raw.sourceSelections === undefined ? undefined : checkSelections(raw.sourceSelections);
  if (raw.schedule !== undefined && raw.schedule !== null) {
    throw new TypeError("Only clearing the schedule with null is supported");
  }
  const scheduleCleared = raw.schedule === null;
  const display = raw.display === undefined ? undefined : checkDisplay(raw.display);
  if (sourceSelections === undefined && !scheduleCleared && display === undefined) {
    throw new TypeError("A revise needs at least one change");
  }
  return { sourceSelections, scheduleCleared, display };
}

function checkCommand(command: unknown): CheckedCommand {
  const raw = plain(command, "A revise command");
  for (const key of Object.keys(raw)) {
    if (!["goalId", "commandId", "expectedRevision", "patch"].includes(key)) {
      throw new TypeError(`Unknown revise command field "${key}"`);
    }
  }
  const goalId = text(raw.goalId, "the goal it revises");
  const commandId = text(raw.commandId, "a command key");
  if (typeof raw.expectedRevision !== "bigint") {
    throw new TypeError("A revise names the revision it read as a whole number");
  }
  return {
    goalId,
    commandId,
    expectedRevision: raw.expectedRevision,
    patch: checkPatch(raw.patch),
  };
}

function checkSession(scope: unknown): GoalSession {
  const raw = plain(scope, "A goal session");
  return {
    spaceId: text(raw.spaceId, "the session's Space"),
    userId: text(raw.userId, "the session's member"),
  };
}

// The digest a command key is bound to: the goal, the revision it read and the patch as checked.
// Selections are ordered and absent keys stay out, so one content written another way matches.
function inputHashOf(command: CheckedCommand): string {
  const parts: unknown[] = ["revise", command.goalId, command.expectedRevision.toString()];
  const { sourceSelections, scheduleCleared, display } = command.patch;
  if (sourceSelections !== undefined) {
    parts.push([
      "sourceSelections",
      sourceSelections.map((entry) => [entry.ref, entry.mode, entry.connection ?? null]),
    ]);
  }
  if (scheduleCleared) parts.push(["schedule", null]);
  if (display !== undefined) parts.push(["display", display]);
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

// Only changed bindings get fresh epochs. A retained binding keeps its cursor, even when
// another source is removed from the same goal.
async function replaceSourcesIn(
  tx: Prisma.TransactionClient,
  scope: GoalScope,
  selections: readonly SourceSelection[],
): Promise<string[]> {
  const existing = await tx.goalSource.findMany({
    where: { goalId: scope.goalId },
    select: {
      sourceId: true,
      enabled: true,
      epoch: true,
      bindingRef: true,
      routineId: true,
      mode: true,
    },
  });
  const byId = new Map(existing.map((row) => [row.sourceId, row]));
  const selected = new Set(selections.map((entry) => entry.ref));
  const removed = existing
    .filter((row) => row.enabled && !selected.has(row.sourceId))
    .map((row) => row.sourceId);
  const changed = selections.filter(({ ref, mode, connection }) => {
    const row = byId.get(ref);
    return (
      !row?.enabled ||
      row.mode !== mode ||
      row.bindingRef !== (connection ?? ref) ||
      row.routineId !== (connection === undefined ? null : ref)
    );
  });
  if (changed.length > 0) {
    let largest = 0n;
    for (const { epoch } of existing) {
      if (epoch > largest) largest = epoch;
    }
    // Bind first so a rejected selection leaves no writes even if the caller catches the error.
    await bindSourceIn(
      tx,
      {
        ...scope,
        ...(largest > 0n ? { priorEpoch: largest.toString() } : {}),
      },
      changed,
    );
  }
  if (removed.length > 0) {
    await tx.goalSource.updateMany({
      where: { goalId: scope.goalId, sourceId: { in: removed }, enabled: true },
      data: { enabled: false },
    });
  }
  return [...removed, ...changed.map((entry) => entry.ref)].sort(byText);
}

/**
 * Apply a revision under the member, chat and goal locks. Check the original receipt before
 * the revision so retries survive later edits. Only a change in scope withdraws approvals.
 * A display edit changes just the revision and receipt, with no title text in history.
 */
export async function reviseGoalIn(
  tx: Prisma.TransactionClient,
  scope: GoalSession,
  command: ReviseGoalCommand,
): Promise<ReviseResult> {
  const session = checkSession(scope);
  const checked = checkCommand(command);
  const inputHash = inputHashOf(checked);
  const context = currentDbContext();
  if (
    !context ||
    (context.kind === "tenant" &&
      (context.userId !== session.userId || context.spaceId !== session.spaceId))
  ) {
    throw new IsolationError();
  }
  const underTenant = context.kind === "tenant";
  const member = await requireGoalScope(tx, session, checked.goalId);
  // The request role may read a goal but not change it, its sources, its timers or its actions.
  // The write runs as the system, on the caller's own connection and transaction, after the check.
  const write = <T>(fn: () => Promise<T>) =>
    underTenant ? runAsSystemInTransaction(tx, "revise a goal", fn) : fn();
  return write(async () => {
    // Recheck the binding after waiting for the goal lock.
    const [goal] = await tx.$queryRaw<Array<{ id: string; revision: bigint; phase: string }>>`
      SELECT "id", "revision",phase FROM "goals"
      WHERE "id" = ${checked.goalId} AND "spaceId" = ${session.spaceId}
        AND "ownerId" = ${session.userId} AND "membershipId" = ${member.memberId}
        AND "threadId" = ${member.threadId} AND "botId" = ${member.botId}
      FOR UPDATE
    `;
    if (!goal) throw new IsolationError();

    const recorded = await tx.goalJournal.findUnique({
      where: { goalId_commandKey: { goalId: goal.id, commandKey: checked.commandId } },
      select: { revision: true, inputHash: true, subjectRef: true },
    });
    if (recorded) {
      if (recorded.inputHash !== inputHash) throw new IdempotencyConflictError();
      const changedSources: string[] = recorded.subjectRef
        ? JSON.parse(recorded.subjectRef).changedSources
        : [];
      return { code: "replayed", revision: recorded.revision, changedSources };
    }
    if (checked.expectedRevision !== goal.revision) throw new StaleRevisionError();

    const { patch } = checked;
    let displayTitleCiphertext: string | null | undefined;
    const title = patch.display?.title;
    if (title === null) {
      displayTitleCiphertext = null;
    } else if (title !== undefined) {
      const encryption = contentEncryptionOf(tx);
      if (!encryption) throw new Error("Goal display title requires content encryption");
      displayTitleCiphertext = await sealGoalDisplayTitle(
        { goalId: goal.id, spaceId: session.spaceId, ownerId: session.userId, encryption },
        title,
      );
    }
    const changedSources =
      patch.sourceSelections === undefined
        ? []
        : await replaceSourcesIn(tx, member, patch.sourceSelections);
    const sourceChange = changedSources.length > 0;
    const cancelled = patch.scheduleCleared
      ? await tx.goalTimer.updateMany({
          where: { goalId: goal.id, state: "armed" },
          data: { state: "cancelled" },
        })
      : undefined;
    if (sourceChange) {
      await tx.goalAction.updateMany({
        where: { goalId: goal.id, state: { in: ["pending", "approved"] } },
        data: { state: "invalidated" },
      });
    }

    const changedWork = sourceChange || !!cancelled?.count;
    const retired = changedWork && (await cancelOpenGoalRunIn(tx, goal.id));
    const revision = goal.revision + 1n;
    await tx.goal.update({
      where: { id: goal.id },
      data: {
        revision,
        ...(displayTitleCiphertext === undefined ? {} : { displayTitleCiphertext }),
        ...(retired &&
        ["ready", "running", "waiting_input", "waiting_resource"].includes(goal.phase)
          ? { phase: "idle" }
          : {}),
        ...(changedWork ? { generation: { increment: 1n } } : {}),
        ...(sourceChange ? { grantEpoch: { increment: 1n } } : {}),
      },
    });
    // recordDecisionIn sets the phase and cannot store the source list in its immutable receipt.
    await tx.goalJournal.create({
      data: {
        goalId: goal.id,
        commandKey: checked.commandId,
        revision,
        inputHash,
        actorKind: underTenant ? "member" : "system",
        disposition: "revise",
        subjectRef: JSON.stringify({ changedSources }),
      },
    });
    return { code: "applied", revision, changedSources };
  });
}
