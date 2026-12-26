import { useLingui } from "@lingui/react/macro";
import type { GoalView } from "@rakazo/contracts";
import { useSyncExternalStore } from "react";
import { SettingsGroup, SettingsRow } from "../../components/settings/settings-group";
import { currentSessionAccountGeneration, subscribeSessionGeneration } from "../api/session";

/** Native navigation the host supplies. The detail opens above this list, so system Back returns to the same Space. */
export type GoalListNavigation = {
  openGoal: (target: { goalId: string; space: string }) => void;
};

/** Goals the server authorized for one signed-in account in one Space. */
export type AuthorizedGoalItems = {
  /** Value of currentSessionAccountGeneration() when these projections were read. */
  account: number;
  space: string;
  items: readonly GoalView[];
};

export type GoalListProps = {
  nativeNavigation: GoalListNavigation;
  /** Absent when the server gave no goal projections; an old client then keeps its home. */
  authorizedItems?: AuthorizedGoalItems | null;
};

/** The user's next move on a goal: what it waits on first, then its phase. */
export type GoalNextAction =
  | "approve"
  | "answer"
  | "check"
  | "review"
  | "needs-you"
  | "waiting"
  | "paused"
  | "budget"
  | "stopped"
  | "running";

export function goalNextAction(goal: GoalView): GoalNextAction | null {
  const waiting = goal.waiting;
  if (waiting.some((item) => item.kind === "approval")) return "approve";
  if (waiting.some((item) => item.kind === "clarify")) return "answer";
  if (waiting.some((item) => item.kind === "uncertain")) return "check";
  switch (goal.phase) {
    case "review":
      return "review";
    case "waiting_input":
      return "needs-you";
    case "waiting_resource":
      return "waiting";
    case "paused":
      return "paused";
    case "budget":
      return "budget";
    case "stopped":
      return "stopped";
    case "ready":
    case "running":
      return "running";
    case "idle":
      return null;
  }
}

export function GoalList({ nativeNavigation, authorizedItems }: GoalListProps) {
  const { t } = useLingui();
  const account = useSyncExternalStore(subscribeSessionGeneration, currentSessionAccountGeneration);
  if (
    authorizedItems === undefined ||
    authorizedItems === null ||
    authorizedItems.account !== account ||
    authorizedItems.items.length === 0
  ) {
    return null;
  }
  const { space, items } = authorizedItems;
  const labels: Record<GoalNextAction, string> = {
    approve: t`Approve`,
    answer: t`Answer`,
    check: t`Check`,
    review: t`Review`,
    "needs-you": t`Needs you`,
    waiting: t`Waiting`,
    paused: t`Paused`,
    budget: t`Budget reached`,
    stopped: t`Stopped`,
    running: t`Running`,
  };
  return (
    <SettingsGroup label={t`Goals`}>
      {items.map((goal) => {
        const action = goalNextAction(goal);
        return (
          <SettingsRow
            key={goal.id}
            title={goal.title}
            value={action === null ? undefined : labels[action]}
            chevron="right"
            onPress={() => nativeNavigation.openGoal({ goalId: goal.id, space })}
          />
        );
      })}
    </SettingsGroup>
  );
}
