import { useLingui } from "@lingui/react/macro";
import { useLatestGate } from "@rakazo/chat-ui/hooks";
import type { GoalView } from "@rakazo/contracts";
import type { ClientScope, PendingClientCommand } from "@rakazo/core";
import { readGoalPages } from "@rakazo/core";
import { goalDetailLines } from "@rakazo/i18n/goal-detail";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Alert, Modal, Platform, ScrollView, View } from "react-native";
import { SheetBar, SheetBarClose } from "../../components/native/sheet-bar";
import { SettingsGroup, SettingsRow } from "../../components/settings/settings-group";
import {
  captureApiRequestContext,
  currentApiBase,
  currentSpaceSelectionGeneration,
  rpc,
  selectedSpaceId,
  subscribeSpaceSelection,
} from "../api/api";
import { useGoalSignals } from "../api/roster-signals";
import { currentSessionAccountGeneration, subscribeSessionGeneration } from "../api/session";
import { useSheetPadding } from "../layout/side-insets";
import { showIOSActionSheet } from "../native/ios-action-sheet";
import { useMobileTokens } from "../native/native";
import { currentForeground, useAppForeground } from "../platform/app-foreground";
import { GoalControls } from "./GoalControls";
import { GoalDetailActions } from "./GoalDetailActions";
import { NativeCreateGoal } from "./NativeCreateGoal";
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
export function GoalActivity({
  enabled,
  chats = [],
  inboxSpace,
}: {
  enabled: boolean;
  inboxSpace?: string;
  chats?: readonly {
    id: string;
    name: string;
    threadId: string;
    conversationMode?: string;
    archivedAt?: string | null;
    spaceId?: string;
  }[];
}) {
  const { t } = useLingui();
  const account = useSyncExternalStore(subscribeSessionGeneration, currentSessionAccountGeneration);
  const space = useSyncExternalStore(subscribeSpaceSelection, selectedSpaceId);
  const foreground = useAppForeground();
  const [projection, setProjection] = useState<
    (AuthorizedGoalItems & { server: string; canCreateDraft?: boolean }) | null
  >(null);
  const [selection, select] = useState<{ goalId: string; space: string; scope: string } | null>(
    null,
  );
  if (!foreground && projection) setProjection(null);
  const [creating, setCreating] = useState<{
    scope: string;
    botId?: string;
    threadId?: string;
  } | null>(null);
  const scopeKey = JSON.stringify([
    currentApiBase(),
    account,
    space,
    currentSpaceSelectionGeneration(),
  ]);
  if (selection && (selection.scope !== scopeKey || !enabled)) select(null);
  const choices =
    space && inboxSpace === space
      ? chats.filter(
          (bot) =>
            bot.conversationMode === "private" &&
            !bot.archivedAt &&
            (!bot.spaceId || bot.spaceId === space) &&
            bot.threadId &&
            bot.name.trim() &&
            bot.name !== bot.id,
        )
      : [];
  const editing =
    creating &&
    choices.find((bot) => bot.id === creating.botId && bot.threadId === creating.threadId);
  if (creating && (!enabled || creating.scope !== scopeKey || (creating.botId && !editing)))
    setCreating(null);
  const reads = useLatestGate();
  function holdsScope([server, login, readSpace]: ClientScope) {
    return (
      currentForeground() &&
      server === currentApiBase() &&
      login === String(currentSessionAccountGeneration()) &&
      readSpace === selectedSpaceId()
    );
  }
  async function read(scope: ClientScope, signal: AbortSignal) {
    const [server, login, readSpace] = scope;
    const latest = reads.begin();
    const isCurrent = () => latest() && !signal.aborted && holdsScope(scope);
    try {
      const { items, canCreateDraft } = await readGoalPages(
        (input) => rpc("goals/list", input, { signal, skipSpaceAuthRecovery: true }),
        isCurrent,
      );
      if (isCurrent()) {
        setProjection({
          server,
          account: Number(login),
          space: readSpace,
          items,
          canCreateDraft: !!canCreateDraft,
        });
        select((current) => (items.some((item) => item.id === current?.goalId) ? current : null));
      }
    } catch {
      if (isCurrent()) {
        setProjection(null);
        select(null);
      }
    }
  }
  const pending = useRef<PendingClientCommand | null>(null);
  const busy = useRef(false);
  const [controlling, setControlling] = useState(false);
  useMobileGoalSync({
    enabled,
    clear: () => {
      reads.invalidate();
      pending.current = null;
      setProjection(null);
    },
    read,
  });
  const authorizedItems =
    enabled &&
    foreground &&
    projection?.server === currentApiBase() &&
    projection.account === account &&
    projection.space === space
      ? projection
      : null;
  const summary =
    selection?.scope === scopeKey && selection.space === authorizedItems?.space
      ? authorizedItems.items.find((goal) => goal.id === selection.goalId)
      : undefined;
  const selectedGoal = useGoalDetail(summary?.id, summary);
  const current = useRef({ goal: selectedGoal, account });
  current.current = { goal: selectedGoal, account };
  async function openControls() {
    if (busy.current || !selectedGoal || !authorizedItems) return;
    const scope: ClientScope = [authorizedItems.server, String(account), authorizedItems.space];
    const selectionGeneration = currentSpaceSelectionGeneration();
    const mayAct = () =>
      holdsScope(scope) && selectionGeneration === currentSpaceSelectionGeneration();
    const goalId = selectedGoal.id;
    const title = selectedGoal.title;
    const stored = pending.current;
    const retry =
      stored?.scope.every((value, index) => value === scope[index]) &&
      stored.request.goalId === goalId
        ? stored
        : null;
    busy.current = true;
    setControlling(true);
    const controller = new AbortController();
    try {
      const plan = await GoalControls(
        {
          open: (entries) =>
            new Promise((resolve) => {
              if (Platform.OS === "ios") {
                const destructiveButtonIndex = entries.findIndex((entry) => entry.destructive);
                showIOSActionSheet(
                  {
                    title,
                    options: [...entries.map((entry) => entry.title), t`Cancel`],
                    cancelButtonIndex: entries.length,
                    ...(destructiveButtonIndex >= 0 ? { destructiveButtonIndex } : {}),
                  },
                  (index) => resolve(entries[index]?.id ?? null),
                );
              } else {
                const actions = entries.map((entry) => ({
                  text: entry.title,
                  onPress: () => resolve(entry.id),
                }));
                Alert.alert(
                  title,
                  undefined,
                  actions.length < 3
                    ? [
                        ...actions,
                        { text: t`Cancel`, style: "cancel", onPress: () => resolve(null) },
                      ]
                    : actions,
                  { cancelable: true, onDismiss: () => resolve(null) },
                );
              }
            }),
          confirmStop: (goalTitle) =>
            new Promise((resolve) =>
              Alert.alert(
                t`Stop ${goalTitle}?`,
                undefined,
                [
                  { text: t`Cancel`, style: "cancel", onPress: () => resolve(false) },
                  { text: t`Stop`, style: "destructive", onPress: () => resolve(true) },
                ],
                { cancelable: true, onDismiss: () => resolve(false) },
              ),
            ),
        },
        () => {
          const live = current.current;
          return mayAct() && live.goal?.id === goalId
            ? { goal: live.goal, account: live.account }
            : null;
        },
        { scope, pending: retry },
      );
      if (!plan || !mayAct()) return;
      if (plan.action === "refresh") {
        pending.current = null;
      } else {
        const { op, goalId, commandId, expectedRevision } = plan.request;
        if (op !== "pause" && op !== "resume" && op !== "stop") return;
        const requestContext = await captureApiRequestContext(scope[2]);
        if (
          !mayAct() ||
          current.current.goal?.id !== goalId ||
          !current.current.goal.allowedCommands.includes(op)
        )
          return;
        pending.current = plan.pending;
        await rpc(
          "goals/command",
          { op, goalId, commandId, expectedRevision },
          { requestContext, signal: controller.signal, skipSpaceAuthRecovery: true },
        );
        if (pending.current === plan.pending) pending.current = null;
      }
      if (mayAct()) await read(scope, controller.signal);
    } catch (error) {
      if (!mayAct()) return;
      if (
        error instanceof Error &&
        "status" in error &&
        typeof error.status === "number" &&
        error.status >= 400 &&
        error.status < 500
      ) {
        pending.current = null;
        setProjection(null);
        select(null);
        await read(scope, controller.signal);
      } else {
        Alert.alert(t`Could not confirm the goal change`);
      }
    } finally {
      busy.current = false;
      setControlling(false);
    }
  }
  const close = () => select(null);
  const refresh = () => {
    if (space) void read([currentApiBase(), String(account), space], new AbortController().signal);
  };
  if (
    editing &&
    projection?.canCreateDraft !== false &&
    creating?.scope === scopeKey &&
    enabled &&
    space
  ) {
    return (
      <NativeCreateGoal
        spaceId={space}
        botId={editing.id}
        threadId={editing.threadId}
        onCancel={() => setCreating({ scope: scopeKey })}
        onCreated={(goalId) => {
          setCreating(null);
          select({ goalId, space, scope: scopeKey });
          refresh();
        }}
      />
    );
  }
  if (creating?.scope === scopeKey && authorizedItems?.canCreateDraft) {
    return (
      <SettingsGroup label={t`Choose a private chat`}>
        {choices.map((bot) => (
          <SettingsRow
            key={bot.id}
            title={bot.name}
            chevron="right"
            onPress={() => setCreating({ scope: scopeKey, botId: bot.id, threadId: bot.threadId })}
          />
        ))}
        <SettingsRow title={t`Cancel`} onPress={() => setCreating(null)} />
      </SettingsGroup>
    );
  }
  return (
    <>
      <GoalList
        authorizedItems={authorizedItems}
        nativeNavigation={{ openGoal: (target) => select({ ...target, scope: scopeKey }) }}
      />
      {authorizedItems?.canCreateDraft && choices.length > 0 && (
        <SettingsGroup>
          <SettingsRow
            title={t`New goal`}
            chevron="right"
            onPress={() => setCreating({ scope: scopeKey })}
          />
        </SettingsGroup>
      )}
      {selectedGoal !== undefined && authorizedItems && (
        <GoalSheet
          goal={selectedGoal}
          space={authorizedItems.space}
          refresh={refresh}
          close={close}
          onActions={openControls}
          controlling={controlling}
        />
      )}
    </>
  );
}

function GoalSheet({
  goal,
  space,
  refresh,
  close,
  onActions,
  controlling,
}: {
  goal: GoalView | null;
  space: string;
  refresh: () => void;
  close: () => void;
  onActions?: () => Promise<void>;
  controlling?: boolean;
}) {
  const { t } = useLingui();
  const tokens = useMobileTokens();
  const sheetPadding = useSheetPadding();
  return (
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
        <ScrollView contentContainerStyle={{ paddingHorizontal: 16 }}>
          <SettingsGroup>
            <SettingsRow title={goal?.title ?? t`This goal isn't available.`} />
            {onActions &&
              goal?.allowedCommands.some(
                (op) => op === "pause" || op === "resume" || op === "stop",
              ) && (
                <SettingsRow
                  title={t`Actions`}
                  chevron="down"
                  disabled={controlling}
                  onPress={() => void onActions()}
                />
              )}
            {goal &&
              goalDetailLines(
                goal.latestResult ? { ...goal, latestResult: null, delivery: null } : goal,
              ).map((line) => <SettingsRow key={line} title={line} />)}
          </SettingsGroup>
          {goal && <GoalDetailActions key={goal.id} goal={goal} space={space} refresh={refresh} />}
        </ScrollView>
      </View>
    </Modal>
  );
}

export function AuthorizedGoalSheet({
  goalId,
  spaceId,
  close,
}: {
  goalId: string;
  spaceId: string;
  close: () => void;
}) {
  const account = useSyncExternalStore(subscribeSessionGeneration, currentSessionAccountGeneration);
  const space = useSyncExternalStore(subscribeSpaceSelection, selectedSpaceId);
  const foreground = useAppForeground();
  const [opened] = useState(() => ({ account, server: currentApiBase() }));
  const current =
    opened.account === account && opened.server === currentApiBase() && space === spaceId;
  const [revision, refresh] = useState(0);
  useGoalSignals(() => refresh((value) => value + 1), current && foreground);

  const goal = useGoalDetail(current && foreground ? goalId : undefined, revision);
  if (goal === undefined) return null;
  return (
    <GoalSheet
      goal={goal}
      space={spaceId}
      refresh={() => refresh((value) => value + 1)}
      close={close}
    />
  );
}

// Activity refreshes its summary on every goal signal. Notifications receive the signal directly.
// Only the detail read can grant commands or show delivery information.
function useGoalDetail(goalId: string | undefined, refresh: GoalView | number | undefined) {
  const [detail, setDetail] = useState<{ id: string; goal: GoalView | null }>();
  useEffect(() => {
    if (!goalId) {
      setDetail(undefined);
      return;
    }
    const controller = new AbortController();
    const signal = controller.signal;
    function accept(goal: GoalView | null) {
      if (!signal.aborted && goalId) setDetail({ id: goalId, goal });
    }
    void rpc("goals/get", { goalId }, { signal, skipSpaceAuthRecovery: true }).then(
      (view) => accept("id" in view && view.id === goalId ? view : null),
      () => accept(null),
    );
    return () => controller.abort();
  }, [goalId, refresh]);
  return goalId && detail?.id === goalId ? detail.goal : undefined;
}
