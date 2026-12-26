import type { RoutineEventFilter, StoredRoutineWatchState, WatchBinding } from "@rakazo/contracts";
import { StoredRoutineWatchStateSchema, WatchBindingSchema } from "@rakazo/contracts";
import type { PrismaClient } from "@rakazo/db";
import { runAsSystemInTransaction } from "@rakazo/db";
import { TRANSFERRED_WATCH_ERROR, transferredToolWatch } from "./routine-watch-binding.js";
import { RoutineWatchError, RoutineWatchToolFailure } from "./routine-watch-errors.js";
import type { Reading } from "./routine-watch-reading.js";
import { compareReading } from "./routine-watch-reading.js";

/** A valid reading of an authorized watch: the digest of what it read and the binding it came through. */
export type WatchVersion = Pick<Reading, "fingerprint"> & WatchBinding;

/** What one authorized check saw: content it could read, or the fault that kept it from reading. */
export type WatchObservation = WatchVersion | { fault: string };

/**
 * `unchanged` only advances the check position; `candidate` offers the new version once to the
 * watch's recipient; `unavailable` leaves the last valid version as it was.
 */
export type WatchVerdict =
  | { kind: "unchanged"; version: WatchVersion }
  | { kind: "candidate"; version: WatchVersion }
  | { kind: "unavailable"; fault: string };

/** A reading through another binding than the last valid one is the read-side "no longer available". */
export const REBOUND_WATCH_ERROR = "The original integration is no longer available.";

function watchVersion(value: unknown, which: string): WatchVersion {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError(`A watch ${which} is a reading digest with its binding`);
  }
  const { fingerprint, ...binding } = value as Record<string, unknown>;
  if (typeof fingerprint !== "string" || fingerprint.length === 0) {
    throw new TypeError(`A watch ${which} needs the non-empty digest of what was read`);
  }
  const parsed = WatchBindingSchema.safeParse(binding);
  if (!parsed.success) throw new TypeError(`A watch ${which} carries a valid binding`);
  const { installId, installName, routeKey } = parsed.data;
  return {
    fingerprint,
    ...(installId === undefined ? {} : { installId }),
    ...(installName === undefined ? {} : { installName }),
    ...(routeKey === undefined ? {} : { routeKey }),
  };
}

/**
 * Decides one check of a watch that is authorized to read. A fault is told apart from content
 * first, so a refusal or an unreadable source is never equal to the last reading and never clears
 * the last valid version. A reading is a candidate only when its digest differs from the last
 * valid version read through the same binding. The first reading and an equal reading only set
 * the check position; a reading through another binding, or through a route transferred to a new
 * owner, is unavailable until the owner re-authorizes the watch or replaces the trigger.
 */
export function observeWatch(
  lastValidVersion: WatchVersion | null,
  observation: WatchObservation,
): WatchVerdict {
  const last = lastValidVersion === null ? null : watchVersion(lastValidVersion, "version");
  if (
    observation !== null &&
    typeof observation === "object" &&
    !Array.isArray(observation) &&
    "fault" in observation
  ) {
    const { fault } = observation as { fault: unknown };
    if (typeof fault !== "string" || fault.length === 0) {
      throw new TypeError("A watch fault says what kept the check from reading");
    }
    return { kind: "unavailable", fault };
  }
  const seen = watchVersion(observation, "observation");
  if (transferredToolWatch(seen)) return { kind: "unavailable", fault: TRANSFERRED_WATCH_ERROR };
  if (!last) return { kind: "unchanged", version: seen };
  if (last.routeKey !== seen.routeKey || last.installId !== seen.installId) {
    return { kind: "unavailable", fault: REBOUND_WATCH_ERROR };
  }
  return seen.fingerprint === last.fingerprint
    ? { kind: "unchanged", version: seen }
    : { kind: "candidate", version: seen };
}

function lastValidVersion(previous: StoredRoutineWatchState | null): WatchVersion | null {
  if (!previous?.fingerprint) return null;
  const { fingerprint, installId, installName, routeKey } = previous;
  return {
    fingerprint,
    ...(installId === undefined ? {} : { installId }),
    ...(installName === undefined ? {} : { installName }),
    ...(routeKey === undefined ? {} : { routeKey }),
  };
}

/** Fill in the binding omitted by older saved readings. */
export function withWatchBinding(watchState: unknown, binding: WatchBinding): unknown {
  const saved = StoredRoutineWatchStateSchema.safeParse(watchState).data;
  return saved ? { ...binding, ...saved } : watchState;
}

type WatchCheckReading = Reading & WatchBinding & { onQuiet?: () => Promise<void> };

type WatchOutcome = { changed: boolean; state: StoredRoutineWatchState };

/** One check of a change trigger through `observeWatch`. A failed read is offered as a fault, never
 * equal to the last reading, and thrown again so the check keeps its own failure handling. A valid
 * reading gets a verdict first: a rebound or transferred binding is refused before any comparison.
 * Only then does the condition in `compareReading` decide whether the routine runs, and it also
 * records the state to save.
 */
export async function judgeRoutineWatch(
  watchState: unknown,
  now: Date,
  filter: RoutineEventFilter | undefined,
  read: () => Promise<WatchCheckReading>,
): Promise<{ outcome: WatchOutcome; reading: WatchCheckReading }> {
  const previous = StoredRoutineWatchStateSchema.safeParse(watchState).data ?? null;
  const lastValid = lastValidVersion(previous);
  let reading: WatchCheckReading;
  try {
    reading = await read();
  } catch (error) {
    const fault = (error instanceof Error ? error.message : String(error)) || "Watch read failed";
    if (observeWatch(lastValid, { fault }).kind === "unavailable") throw error;
    throw new Error("A watch fault must be unavailable");
  }
  // Older tool readings have a digest but no binding. The successful read has already
  // resolved, authorized and pinned the route when the watch is scheduled.
  const baseline =
    lastValid && !lastValid.installId && !lastValid.routeKey
      ? { ...lastValid, installId: reading.installId, routeKey: reading.routeKey }
      : lastValid;
  const verdict = observeWatch(baseline, reading);
  if (verdict.kind === "unavailable") {
    if (verdict.fault === REBOUND_WATCH_ERROR) throw new RoutineWatchToolFailure(verdict.fault);
    throw new RoutineWatchError(verdict.fault);
  }
  return { outcome: compareReading(previous, reading, now, filter), reading };
}

export async function isGoalWatch(prisma: PrismaClient, routineId: string): Promise<boolean> {
  return prisma.$transaction((tx) =>
    runAsSystemInTransaction(tx, "check whether a routine feeds a goal", async () => {
      const [binding] = await tx.$queryRaw<Array<{ bound: boolean }>>`
        SELECT EXISTS (SELECT 1 FROM "goal_sources" WHERE "routineId" = ${routineId} AND "enabled") AS bound
      `;
      return binding?.bound === true;
    }),
  );
}
