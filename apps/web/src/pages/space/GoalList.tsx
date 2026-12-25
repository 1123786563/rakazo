import type { MessageDescriptor } from "@lingui/core";
import { i18n } from "@lingui/core";
import { msg, t } from "@lingui/core/macro";
import type { GoalNotFound, GoalView } from "@rakazo/contracts";
import type { ReactElement } from "react";
import { useEffect, useState } from "react";

const goalStatusMessages = {
  idle: msg`Idle`,
  ready: msg`Ready`,
  running: msg`Running`,
  waiting_input: msg`Needs your answer`,
  waiting_resource: msg`Waiting for a device`,
  paused: msg`Paused`,
  budget: msg`Budget limit reached`,
  review: msg`Waiting for a check`,
  stopped: msg`Stopped`,
} satisfies Record<GoalView["phase"], MessageDescriptor>;

/** A goal's phase as a short label, in the app's language. */
export function goalStatusLabel(phase: GoalView["phase"]): string {
  const message = goalStatusMessages[phase];
  return i18n.locale ? i18n._(message) : (message.message ?? message.id);
}

function isGoalView(item: GoalView | GoalNotFound): item is GoalView {
  return !("code" in item);
}

export type GoalListProps = {
  items: readonly (GoalView | GoalNotFound)[];
  capabilities: { readonly goals: boolean };
  onSelect?: (goal: GoalView | null) => void;
};

/** A space's goals in the server's order. One row can be selected; no row carries an action yet. */
export function GoalList({ items, capabilities, onSelect }: GoalListProps): ReactElement | null {
  const visible = items.filter(isGoalView);
  const [selected, setSelected] = useState<GoalView | null>(null);
  // A refreshed projection keeps the selection: the same row first, else the same goal.
  const selectedIndex =
    selected === null
      ? -1
      : Math.max(
          visible.indexOf(selected),
          visible.findIndex((goal) => goal.id === selected.id),
        );

  useEffect(() => {
    if (capabilities.goals !== true || selected === null || selectedIndex !== -1) return;
    setSelected(null);
    onSelect?.(null);
  }, [capabilities.goals, onSelect, selected, selectedIndex]);

  if (capabilities.goals !== true || visible.length === 0) return null;

  const occurrences = new Map<string, number>();
  return (
    <ul aria-label={t`Goals`} className="flex flex-col gap-0.5">
      {visible.map((goal, index) => {
        const occurrence = occurrences.get(goal.id) ?? 0;
        occurrences.set(goal.id, occurrence + 1);
        return (
          <li key={`${goal.id}:${occurrence}`}>
            <button
              type="button"
              aria-current={index === selectedIndex ? "true" : undefined}
              className="flex w-full items-center justify-between gap-3 rounded-lg px-2.5 py-2 text-start text-body text-foreground outline-none transition-colors hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50"
              onClick={() => {
                setSelected(goal);
                onSelect?.(goal);
              }}
            >
              <span className="min-w-0 truncate">{goal.title}</span>{" "}
              <span className="shrink-0 text-body-sm text-muted-foreground">
                {goalStatusLabel(goal.phase)}
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}
