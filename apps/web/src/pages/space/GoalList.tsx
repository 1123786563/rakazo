import type { MessageDescriptor } from "@lingui/core";
import { i18n } from "@lingui/core";
import { msg, t } from "@lingui/core/macro";
import { useLatestGate } from "@rakazo/chat-ui/hooks";
import type { GoalNotFound, GoalView, ListedBot } from "@rakazo/contracts";
import type { ClientCommandIntent, ClientScope } from "@rakazo/core";
import { readGoalPages } from "@rakazo/core";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@rakazo/ui-web";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { ReactElement } from "react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { spaceQueries } from "../../lib/query/query";
import { createSpaceRpc } from "../../lib/query/rpc";
import { applyGoalSignal, GOAL_CAPABILITY_QUERY } from "../../lib/query/space-changes";
import type { GoalControlReply } from "./GoalControls";
import { GoalControls } from "./GoalControls";
import { frozenGoalWait, GoalDecision } from "./GoalDecision";
import { GoalDraft } from "./GoalDraft";
import { deliveryStatusLabel, GoalResult } from "./GoalResult";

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

const freshRead = { gcTime: 0, refetchOnMount: "always", retry: false } as const;

export function ActivityGoals({ userId, spaceId }: { userId: string; spaceId: string | null }) {
  const queries = spaceQueries(userId, spaceId);
  const options = queries.bootstrap.queryOptions({
    input: {},
    context: { expectedUserId: userId },
  });
  const capability = useQuery({
    ...options,
    ...freshRead,
    queryKey: [...options.queryKey, GOAL_CAPABILITY_QUERY],
  });
  const bootstrap = capability.data;
  if (
    !capability.isSuccess ||
    !capability.isFetchedAfterMount ||
    !bootstrap ||
    bootstrap.goalsEnabled !== true ||
    bootstrap.me.userId !== userId ||
    !bootstrap.me.spaceId ||
    (spaceId !== null && bootstrap.me.spaceId !== spaceId)
  ) {
    return null;
  }
  return (
    <AuthorizedGoals
      key={JSON.stringify([userId, bootstrap.me.spaceId])}
      bots={bootstrap.bots ?? []}
      userId={userId}
      spaceId={bootstrap.me.spaceId}
    />
  );
}

function AuthorizedGoals({
  userId,
  spaceId,
  bots,
}: {
  userId: string;
  spaceId: string;
  bots: ListedBot[];
}) {
  const client = useQueryClient();
  const [opened, setOpened] = useState<string | undefined>();
  const [denied, setDenied] = useState<ReadonlySet<string>>(() => new Set());
  const queries = spaceQueries(userId, spaceId);
  const context = { expectedUserId: userId };
  const list = useQuery({
    ...queries.goals.list.queryOptions({ input: { limit: 50 }, context, ...freshRead }),
    queryFn: ({ signal }) =>
      readGoalPages(
        (input) => queries.goals.list.call(input, { context, signal }),
        () => !signal.aborted,
      ),
  });
  const items =
    list.isSuccess && list.isFetchedAfterMount
      ? list.data.items.filter((goal) => !denied.has(goal.id))
      : [];
  const selected = items.find((goal) => goal.id === opened);

  return (
    <>
      {list.isSuccess && list.isFetchedAfterMount && list.data.canCreateDraft && (
        <GoalDraft
          userId={userId}
          spaceId={spaceId}
          bots={bots}
          onCreated={(goalId) => {
            setOpened(goalId);
            void applyGoalSignal(client, [window.location.origin, userId, spaceId], goalId);
          }}
        />
      )}
      <GoalList
        items={items}
        capabilities={{ goals: true }}
        onSelect={(goal) => setOpened(goal?.id)}
      />
      {selected ? (
        <GoalDetails
          key={selected.id}
          goalId={selected.id}
          userId={userId}
          spaceId={spaceId}
          onClose={() => setOpened(undefined)}
          onDenied={() => {
            setDenied((previous) => new Set(previous).add(selected.id));
            setOpened(undefined);
          }}
        />
      ) : null}
    </>
  );
}

function GoalDetails({
  goalId,
  userId,
  spaceId,
  onClose,
  onDenied,
}: {
  goalId: string;
  userId: string;
  spaceId: string;
  onClose: () => void;
  onDenied: () => void;
}) {
  const detail = useQuery(
    spaceQueries(userId, spaceId).goals.get.queryOptions({
      input: { goalId },
      context: { expectedUserId: userId },
      ...freshRead,
    }),
  );
  const queryClient = useQueryClient();
  const scope: ClientScope = [window.location.origin, userId, spaceId];
  const [reply, setReply] = useState<GoalControlReply | null>(null);
  const request = useRef<AbortController | null>(null);
  useLayoutEffect(() => () => request.current?.abort(), [goalId, userId, spaceId]);

  const [readFailed, setReadFailed] = useState<string | null>(null);
  const [check, setCheck] = useState<string | null>(null);
  const projection = detail.data && "id" in detail.data ? detail.data : null;
  const checkKey = JSON.stringify([
    projection?.revision,
    projection?.latestResult?.version,
    projection?.waiting.find((wait) => wait.kind === "uncertain")?.actionId,
    projection?.delivery,
  ]);
  const checkGate = useLatestGate(checkKey);
  useLayoutEffect(() => setCheck(null), [checkKey]);
  const error = detail.error;
  useEffect(() => {
    if (!error) return;
    if (
      "code" in error &&
      (error.code === "NOT_FOUND" || error.code === "FORBIDDEN" || error.code === "UNAUTHORIZED")
    ) {
      onDenied();
    } else {
      onClose();
    }
  }, [error, onClose, onDenied]);

  const goal = detail.data;
  if (
    !detail.isSuccess ||
    !detail.isFetchedAfterMount ||
    !goal ||
    !("id" in goal) ||
    goal.id !== goalId
  )
    return null;

  const view = goal;
  const readBack = () => void applyGoalSignal(queryClient, scope, goalId);

  async function command({ goalId: target, expectedRevision, commandId, op }: ClientCommandIntent) {
    if (
      request.current ||
      target !== goalId ||
      expectedRevision !== view.revision ||
      (op !== "pause" && op !== "resume" && op !== "stop") ||
      !view.allowedCommands.includes(op)
    )
      return;
    const controller = new AbortController();
    request.current = controller;
    try {
      const receipt = await createSpaceRpc(spaceId, userId).goals.command(
        { goalId, expectedRevision, commandId, op },
        { signal: controller.signal },
      );
      if (!controller.signal.aborted) {
        setReply({ reply: { kind: "receipt", commandId, revision: receipt.revision } });
        readBack();
      }
    } catch (error) {
      if (controller.signal.aborted || !error || typeof error !== "object" || !("status" in error))
        return;
      if (error.status === 401 || error.status === 403 || error.status === 404) {
        onDenied();
      } else if (typeof error.status === "number" && error.status >= 400 && error.status < 500) {
        setReply({ reply: { kind: "stale" } });
      }
    } finally {
      request.current = null;
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{goal.title}</DialogTitle>
          <DialogDescription>{goalStatusLabel(goal.phase)}</DialogDescription>
        </DialogHeader>
        {goal.waiting.map((wait) =>
          wait.kind === "approval" ? (
            <GoalDecision
              key={wait.actionId}
              frozenWait={frozenGoalWait(goal, wait.actionId)}
              session={{
                goals: {
                  answer: ({ kind: _kind, ...intent }) =>
                    createSpaceRpc(spaceId, userId).goals.answer(intent),
                },
              }}
              onAnswered={readBack}
            />
          ) : null,
        )}
        <GoalResult
          view={goal}
          allowedCommands={goal.allowedCommands}
          viewer={userId}
          openResult={async (input) => {
            try {
              return await createSpaceRpc(spaceId, userId).goals.preview(input);
            } catch (error) {
              if (
                error &&
                typeof error === "object" &&
                "status" in error &&
                (error.status === 401 || error.status === 403 || error.status === 404)
              )
                return null;
              throw error;
            }
          }}
          onReview={({ actionId, commandId, expectedRevision }) => {
            const current = checkGate.begin();
            setCheck(t`Checking delivery…`);
            void createSpaceRpc(spaceId, userId)
              .goals.review({ goalId, actionId, commandId, expectedRevision, resolution: "query" })
              .then(
                ({ delivery }) => {
                  if (!current()) return;
                  const status = deliveryStatusLabel(delivery);
                  setCheck(
                    !status || delivery === "uncertain"
                      ? t`Delivery still unconfirmed.`
                      : t`Delivery check: ${status}`,
                  );
                  readBack();
                },
                () => {
                  if (!current()) return;
                  setCheck(t`Could not check delivery. Reopen the goal to try again.`);
                  readBack();
                },
              );
          }}
          onMarkRead={({ goalId, resultVersion, commandId }) => {
            void createSpaceRpc(spaceId, userId)
              .goals.markRead({ goalId, resultVersion, commandId })
              .then(readBack, () => {
                setReadFailed(resultVersion);
                readBack();
              });
          }}
        />
        {check && <p role="status">{check}</p>}
        {readFailed && readFailed === goal.latestResult?.version ? (
          <p role="alert">{t`Could not mark as read. Reopen the goal to try again.`}</p>
        ) : null}
        <GoalControls
          view={goal}
          scope={scope}
          reply={reply}
          onCommand={command}
          onReadBack={readBack}
        />
        {goal.lastProgress ? <p className="text-body">{goal.lastProgress.summary}</p> : null}
      </DialogContent>
    </Dialog>
  );
}
