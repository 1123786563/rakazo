import { AsyncResource } from "node:async_hooks";
import type { LogBindings } from "@rakazo/logging";
import { getLogContext, getLogger, runWithLogContext } from "@rakazo/logging";

/**
 * Where in a delegated goal run an outcome became known: a fresh claim, a takeover of an expired
 * lease, a conditional write, or registering who carries the work on. Against the real results of
 * `claimRun` (`goal-claim.ts`): claiming a queued goal Run is `claim`, a leased or running Run
 * whose lease expired is `takeover`; a returned lease is `granted`, none is `lost`; a claim
 * that registered its `goal.recover` backup is `cover.covered`, a gap found without one is
 * `cover.missing`; a conditional write that changed its row is `write.applied`, one fenced out
 * is `write.stale`.
 */
export type GoalRuntimeStage = "claim" | "takeover" | "write" | "cover";

/** The result codes each stage can end with. A stage accepts only its own codes. */
const OUTCOMES = {
  claim: ["granted", "lost"],
  takeover: ["granted", "lost"],
  write: ["applied", "stale"],
  cover: ["covered", "missing"],
} as const satisfies Record<GoalRuntimeStage, readonly string[]>;

export type GoalRuntimeOutcome = (typeof OUTCOMES)[GoalRuntimeStage][number];

type StageFact<S extends GoalRuntimeStage> = `${S}.${(typeof OUTCOMES)[S][number]}`;
/** A counted fact: stage and result code. These are the only names a counter ever takes. */
type GoalRuntimeFact = { [S in GoalRuntimeStage]: StageFact<S> }[GoalRuntimeStage];

/**
 * Running totals for every counted fact, zero-filled so a rate keeps its denominator. Version is
 * not a counter key: it grows with every goal revision, so a caller-supplied number would let
 * the set of metric names grow without bound. It rides on the log line as a number instead.
 */
export type GoalRuntimeCounters = Readonly<Record<GoalRuntimeFact, number>>;

function zeroCounters(): Record<GoalRuntimeFact, number> {
  const counts = {} as Record<GoalRuntimeFact, number>;
  for (const [stage, outcomes] of Object.entries(OUTCOMES)) {
    for (const outcome of outcomes) counts[`${stage}.${outcome}` as GoalRuntimeFact] = 0;
  }
  return counts;
}

const totals = zeroCounters();

/** Test-only: forgets every observation counted so far. */
export function resetGoalRuntimeCounters(): void {
  Object.assign(totals, zeroCounters());
}

function isStage(value: unknown): value is GoalRuntimeStage {
  return typeof value === "string" && Object.hasOwn(OUTCOMES, value);
}

function isVersion(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

/**
 * The scope a line is written in. The logger merges the context of the scope it runs in into
 * every line, and blanking the caller's values to undefined is not enough: the logger's redaction
 * keeps a key whose name is built like a secret (`token.*`, `authorization`) as "[Redacted]",
 * name and all. A resource made under a context that is empty and only this scope holds carries
 * no caller context at all, so a line written in its scope has none of the caller's: no goal
 * title, address, token, error body or key name. The installed logger's own bindings are the
 * host's configuration and stay.
 */
function scopeWithoutContext(): AsyncResource | undefined {
  try {
    if (Reflect.ownKeys(getLogContext()).length !== 0) return undefined;
    // The empty context may still be the caller's own object, which the caller can fill later;
    // the context laid over it here is a new object that only this scope holds.
    return runWithLogContext({}, () => new AsyncResource("goal.runtime"));
  } catch {
    return undefined;
  }
}

let outlet = scopeWithoutContext();

/**
 * Writes one line through the installed logger without the caller's log context. A module loaded
 * inside a request context has no such scope at first; it takes one at its first call outside a
 * context and until then counts without writing a line. A logger that is broken or throws never
 * reaches the caller's work; the count has already been kept.
 */
function write(level: "info" | "warn", message: string, labels: LogBindings): void {
  try {
    outlet ??= scopeWithoutContext();
    if (!outlet) return;
    outlet.runInAsyncScope(() => getLogger()[level](message, labels));
  } catch {
    // The observation is counted either way; a logging failure is not the caller's failure.
  }
}

function refuse(field: "stage" | "version" | "outcome"): GoalRuntimeCounters {
  write("warn", "goal.runtime_refused", { field });
  return { ...totals };
}

/**
 * Counts one known outcome of the goal runtime and logs it through the installed logger.
 * Labels outside the closed table are refused rather than passed through, so a goal title, an
 * address, a token or an error body can never become a label; a refusal counts nothing, only
 * names the refused field, and reports the counters as they stand.
 */
export function observeGoalRuntime<S extends GoalRuntimeStage>(
  stage: S,
  version: number,
  outcome: (typeof OUTCOMES)[S][number],
): GoalRuntimeCounters {
  if (!isStage(stage)) return refuse("stage");
  if (!isVersion(version)) return refuse("version");
  const allowed: readonly string[] = OUTCOMES[stage];
  if (typeof outcome !== "string" || !allowed.includes(outcome)) return refuse("outcome");
  totals[`${stage}.${outcome}` as GoalRuntimeFact] += 1;
  write("info", "goal.runtime", { stage, version, outcome });
  return { ...totals };
}
