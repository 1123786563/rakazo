import type { GoalView } from "@rakazo/contracts";

type ReadBudget = {
  readonly currency: string;
  readonly cap: bigint;
  readonly held: bigint;
  readonly spent: bigint;
  readonly unknownCount: number;
};

/**
 * What of a GoalView a result detail is built from: the stored result, how far its delivery is
 * known to have got, and the cost so far.
 */
export type GoalResultView = Pick<GoalView, "latestResult" | "delivery"> & {
  readonly budget: GoalView["budget"] | ReadBudget;
};

/**
 * What the server grants this viewer on the result. Reading it, opening its artifact and
 * downloading are each authorized on their own, so a grant never covers more than it names.
 */
export type GoalResultAccess = {
  /** The viewer may open the result's private artifact now. */
  readonly canRead?: boolean;
};

/**
 * How far the result is known to have got. `saved` is a stored result whose delivery is not
 * accepted: not sent, silent, still on its way, failed, cancelled or never recorded, since a
 * failed send leaves the result in place. `unknown` cannot be proved either way. Only `confirmed`
 * reads as delivered.
 */
export type GoalResultState = "saved" | "accepted" | "confirmed" | "unknown";

/** An entry the server authorizes again when it is used. Each names the version it is for. */
export type GoalResultAction =
  | { readonly kind: "open"; readonly version: string; readonly artifactRef: string }
  | { readonly kind: "verify"; readonly version: string };

export type GoalResultDisplay = {
  readonly version: string;
  readonly title: string;
  readonly state: GoalResultState;
  readonly cost: GoalView["budget"];
  readonly actions: readonly GoalResultAction[];
};

export function goalResultState(delivery: GoalView["delivery"]): GoalResultState {
  if (delivery === "accepted" || delivery === "confirmed") return delivery;
  return delivery === "uncertain" ? "unknown" : "saved";
}

export function projectGoalResult(
  view: GoalResultView | null | undefined,
  access: GoalResultAccess | null | undefined,
): GoalResultDisplay | null {
  const result = view?.latestResult;
  if (!view || !result) return null;
  const state = goalResultState(view.delivery);
  const actions: GoalResultAction[] = [];
  if (access?.canRead === true && result.artifactRef !== null)
    actions.push({ kind: "open", version: result.version, artifactRef: result.artifactRef });
  // An unknown send is checked against the channel; it is never resent blindly.
  if (state === "unknown") actions.push({ kind: "verify", version: result.version });
  const { budget } = view;
  const cost =
    "currency" in budget
      ? {
          unit: budget.currency,
          cap: budget.cap.toString(),
          held: budget.held.toString(),
          spent: budget.spent.toString(),
          unknownCalls: budget.unknownCount,
        }
      : budget;
  return { version: result.version, title: result.title, state, cost, actions };
}
