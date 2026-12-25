import type { LogBindings } from "@rakazo/logging";
import { getLogContext, getLogger, runWithLogContext } from "@rakazo/logging";

/**
 * Where in a delegated goal run an outcome became known: a fresh claim, a takeover of an expired
 * lease, a conditional write, or registering who carries the work on.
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
export type GoalRuntimeFact = { [S in GoalRuntimeStage]: StageFact<S> }[GoalRuntimeStage];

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
 * Writes one line through the installed logger without the caller's log context. That context can
 * hold a goal title, an address, a token or an error body; this outlet reports bounded labels only.
 * Every own key of the context, symbols and own `__proto__` keys included, is blanked to undefined
 * (`fromEntries` makes data properties, so even those names cannot keep a value), which the
 * logger's redaction turns into its constant placeholder where a key demands one. A logger that
 * is broken or throws never reaches the caller's work; the count has already been kept.
 */
function write(level: "info" | "warn", message: string, labels: LogBindings): void {
  try {
    const context = getLogContext();
    const blanked: LogBindings = Object.fromEntries(
      [...Object.keys(context), ...Object.getOwnPropertySymbols(context)].map((key) => [
        key,
        undefined,
      ]),
    );
    runWithLogContext(blanked, () => getLogger()[level](message, labels));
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
