import { useLingui } from "@lingui/react/macro";
import type { GoalView } from "@rakazo/contracts";
import { useState, useSyncExternalStore } from "react";
import { Modal, View } from "react-native";
import { SheetBar, SheetBarClose } from "../../components/native/sheet-bar";
import { SettingsGroup, SettingsRow } from "../../components/settings/settings-group";
import { currentApiBase, rpc, selectedSpaceId, subscribeSpaceSelection } from "../api/api";
import { currentSessionAccountGeneration, subscribeSessionGeneration } from "../api/session";
import { useSheetPadding } from "../layout/side-insets";
import { useMobileTokens } from "../native/native";
import { currentForeground, useAppForeground } from "../platform/app-foreground";
import { useMobileGoalSync } from "./sync";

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

/** The Activity entry owns both the authorized projection and its native detail sheet. */
export function GoalActivity({ enabled }: { enabled: boolean }) {
  const { t } = useLingui();
  const tokens = useMobileTokens();
  const sheetPadding = useSheetPadding();
  const account = useSyncExternalStore(subscribeSessionGeneration, currentSessionAccountGeneration);
  const space = useSyncExternalStore(subscribeSpaceSelection, selectedSpaceId);
  const foreground = useAppForeground();
  const [projection, setProjection] = useState<(AuthorizedGoalItems & { server: string }) | null>(
    null,
  );
  const [selection, select] = useState<{ goalId: string; space: string } | null>(null);
  if (!foreground && (projection || selection)) {
    setProjection(null);
    select(null);
  }
  useMobileGoalSync({
    enabled,
    clear: () => {
      setProjection(null);
      select(null);
    },
    read: async ([server, login, readSpace], signal) => {
      const isCurrent = () =>
        !signal.aborted &&
        currentForeground() &&
        server === currentApiBase() &&
        login === String(currentSessionAccountGeneration()) &&
        readSpace === selectedSpaceId();
      try {
        const items: GoalView[] = [];
        let after: string | undefined;
        do {
          if (!isCurrent()) return;
          const page = await rpc(
            "goals/list",
            { limit: 50, after },
            { signal, skipSpaceAuthRecovery: true },
          );
          items.push(...page.items);
          after = page.nextCursor ?? undefined;
        } while (after);
        if (isCurrent()) {
          setProjection({ server, account: Number(login), space: readSpace, items });
          select((current) => (items.some((item) => item.id === current?.goalId) ? current : null));
        }
      } catch {
        // A revoked Space or a server without this RPC leaves the original Activity available.
        if (isCurrent()) {
          setProjection(null);
          select(null);
        }
      }
    },
  });
  const authorizedItems =
    enabled &&
    foreground &&
    projection?.server === currentApiBase() &&
    projection.account === account &&
    projection.space === space
      ? projection
      : null;
  const selectedGoal =
    selection && selection.space === authorizedItems?.space
      ? authorizedItems.items.find((goal) => goal.id === selection.goalId)
      : undefined;
  const close = () => select(null);
  return (
    <>
      <GoalList authorizedItems={authorizedItems} nativeNavigation={{ openGoal: select }} />
      {selectedGoal && (
        <Modal
          visible
          allowSwipeDismissal
          animationType="slide"
          presentationStyle="pageSheet"
          onRequestClose={close}
        >
          <View
            accessibilityViewIsModal
            style={[{ flex: 1, backgroundColor: tokens.background }, sheetPadding]}
          >
            <SheetBar leading={<SheetBarClose label={t`Done`} onPress={close} />} />
            <View style={{ paddingHorizontal: 16 }}>
              <SettingsGroup>
                <SettingsRow title={selectedGoal.title} />
                {selectedGoal.latestResult && (
                  <SettingsRow title={selectedGoal.latestResult.title} />
                )}
              </SettingsGroup>
            </View>
          </View>
        </Modal>
      )}
    </>
  );
}
