import { useLingui } from "@lingui/react/macro";
import { useScopedSave } from "@rakazo/chat-ui/scoped-save";
import type { GoalAnswer, GoalView, RpcOutput } from "@rakazo/contracts";
import { readGoalApprovalPreview } from "@rakazo/contracts";
import { newClientId } from "@rakazo/core";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { Alert } from "react-native";
import { NativeActionButton } from "../../components/native/native-action-button";
import { SettingsGroup, SettingsRow } from "../../components/settings/settings-group";
import {
  captureApiRequestContext,
  currentApiBase,
  currentSpaceSelectionGeneration,
  rpc,
  selectedSpaceId,
} from "../api/api";
import { currentSessionAccountGeneration } from "../api/session";
import { currentForeground } from "../platform/app-foreground";
import { approvalKey, GoalDecision, isExpired } from "./GoalDecision";
import { GoalResult } from "./GoalResult";

type History = RpcOutput<"goals/history">;

export function GoalDetailActions({
  goal,
  space,
  refresh,
}: {
  goal: GoalView;
  space: string;
  refresh: () => void;
}) {
  const { t } = useLingui();
  const [confirming, setConfirming] = useState<GoalView | null>(null);
  const [readVersion, setReadVersion] = useState<string | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [history, setHistory] = useState<History | null>(null);
  const { busy, identity, act } = useGoalAction(space, refresh, goal);
  useLayoutEffect(() => {
    setPreview(null);
    setHistory(null);
    setConfirming(null);
  }, [goal]);
  function loadHistory(after?: string) {
    void act(async (options) => {
      const page = await rpc("goals/history", { goalId: goal.id, after, limit: 20 }, options);
      return () =>
        setHistory({
          items: [...(after ? (history?.items ?? []) : []), ...page.items],
          nextCursor: page.nextCursor,
        });
    });
  }
  function historyStep(step: string) {
    switch (step) {
      case "idle":
        return t`Drafted`;
      case "ready":
        return t`Ready`;
      case "running":
        return t`Running`;
      case "paused":
        return t`Paused`;
      case "waiting_input":
        return t`Needs you`;
      case "waiting_resource":
        return t`Waiting`;
      case "budget":
        return t`Budget`;
      case "stopped":
        return t`Stopped`;
      case "review":
        return t`Review`;
      case "revise":
        return t`Revised`;
      case "read":
        return t`Read`;
      default:
        return t`Updated`;
    }
  }
  const uncertain = goal.waiting.filter((item) => item.kind === "uncertain");
  const result = goal.latestResult;
  function togglePreview() {
    if (preview !== null) return setPreview(null);
    if (!result?.artifactRef) return;
    const input = {
      goalId: goal.id,
      resultVersion: result.version,
      artifactRef: result.artifactRef,
    };
    void act(async (options) => {
      const opened = await rpc("goals/preview", input, options);
      return () => {
        if (opened) setPreview(opened.content);
        else {
          Alert.alert(t`Attachment unavailable`);
          refresh();
        }
      };
    }, t`Could not open the attachment`);
  }
  const wait = goal.waiting.find((item) => item.kind === "approval");
  const approval =
    wait &&
    goal.allowedCommands.includes("answer") &&
    !isExpired(wait, Date.now()) &&
    wait.preview.trim() &&
    readGoalApprovalPreview(wait)
      ? approvalKey(goal.id, wait)
      : null;
  // Confirm again on retry, but keep the id of each choice while the same card is visible.
  const commands = useRef<Partial<Record<GoalAnswer["decision"], string>>>({});
  useLayoutEffect(() => {
    commands.current = {};
  }, [approval, space]);
  return (
    <>
      {wait && approval !== null && (
        <SettingsGroup>
          <SettingsRow
            title={t`Review approval`}
            disabled={busy || !!confirming}
            onPress={() => setConfirming(goal)}
          />
          {confirming === goal && (
            <GoalDecision
              activeWait={{ account: identity.account, goal, wait }}
              commandIdFor={(decision) => (commands.current[decision] ??= newClientId())}
              nativeConfirmation={{
                confirm: ({ title, preview, denyOnly }) =>
                  new Promise((resolve) =>
                    Alert.alert(
                      title,
                      preview,
                      [
                        { text: t`Cancel`, style: "cancel", onPress: () => resolve("cancel") },
                        { text: t`Deny`, onPress: () => resolve("deny") },
                        ...(denyOnly
                          ? []
                          : [{ text: t`Approve`, onPress: () => resolve("approve") }]),
                      ],
                      { cancelable: true, onDismiss: () => resolve("cancel") },
                    ),
                  ),
              }}
              onDecision={(outcome) => {
                setConfirming(null);
                if (outcome.kind !== "answered") return;
                const { kind: _kind, ...answer } = outcome.answer;
                void act(async (options) => {
                  await rpc("goals/answer", answer, options);
                  return refresh;
                });
              }}
            />
          )}
        </SettingsGroup>
      )}
      {goal.latestResult && (
        <GoalResult
          visibleResult={{ account: identity.account, view: goal, readVersion, pushEnabled: false }}
          nativeRoute={{
            goalId: goal.id,
            preview,
            togglePreview,
            openHistory: () => (history ? setHistory(null) : loadHistory()),
            markRead: ({ goalId, version }) =>
              void act(async (options) => {
                const receipt = await rpc(
                  "goals/markRead",
                  { goalId, resultVersion: version, commandId: newClientId() },
                  options,
                );
                return () => setReadVersion(receipt.resultVersion);
              }),
            busy,
          }}
        />
      )}
      {result &&
        goal.delivery === "uncertain" &&
        goal.allowedCommands.includes("review") &&
        uncertain.map((item, index) => (
          <DeliveryCheck
            key={JSON.stringify([space, goal.id, goal.revision, result.version, item.actionId])}
            goal={goal}
            space={space}
            refresh={refresh}
            actionId={item.actionId}
            recipientNumber={item.recipientNumber ?? (uncertain.length > 1 ? index + 1 : undefined)}
          />
        ))}
      {history && (
        <SettingsGroup label={t`History`}>
          {history.items.length === 0 && <SettingsRow title={t`No history yet`} />}
          {history.items.map((item, index) => (
            <SettingsRow
              key={index}
              title={historyStep(item.step)}
              value={new Date(item.at).toLocaleString()}
            />
          ))}
          {history.nextCursor && (
            <SettingsRow
              title={t`Show more`}
              disabled={busy}
              onPress={() => loadHistory(history.nextCursor ?? undefined)}
            />
          )}
        </SettingsGroup>
      )}
    </>
  );
}

function useGoalAction(space: string, refresh: () => void, scope: GoalView | string) {
  const { t } = useLingui();
  const [identity] = useState(() => ({
    account: currentSessionAccountGeneration(),
    server: currentApiBase(),
    selection: currentSpaceSelectionGeneration(),
  }));
  const key = useMemo(() => newClientId(), [scope, space]);
  const request = useRef<AbortController | null>(null);
  useLayoutEffect(
    () => () => {
      request.current?.abort();
      request.current = null;
    },
    [key],
  );
  const live = (signal: AbortSignal) =>
    !signal.aborted &&
    currentForeground() &&
    currentSessionAccountGeneration() === identity.account &&
    currentApiBase() === identity.server &&
    selectedSpaceId() === space &&
    currentSpaceSelectionGeneration() === identity.selection;
  type Send = (options: {
    requestContext: Awaited<ReturnType<typeof captureApiRequestContext>>;
    signal: AbortSignal;
    skipSpaceAuthRecovery: true;
  }) => Promise<() => void>;
  const action = useScopedSave({
    scopeNow: () => ({ key }),
    sensitive: true,
    async save({ send }: { send: Send; failure: string }) {
      const controller = new AbortController();
      request.current = controller;
      const { signal } = controller;
      const requestContext = await captureApiRequestContext(space);
      if (!live(signal)) return;
      const accept = await send({ requestContext, signal, skipSpaceAuthRecovery: true });
      if (live(signal)) accept();
    },
    onFailed(_error, { failure }) {
      const signal = request.current?.signal;
      if (!signal || !live(signal)) return;
      Alert.alert(failure);
      refresh();
    },
  });

  function act(send: Send, failure = t`Could not confirm the goal change`) {
    action.run({ send, failure });
  }

  return { busy: action.pending, identity, act };
}

function DeliveryCheck({
  goal,
  space,
  refresh,
  actionId,
  recipientNumber,
}: {
  goal: GoalView;
  space: string;
  refresh: () => void;
  actionId: string;
  recipientNumber: number | undefined;
}) {
  const { t } = useLingui();
  const { act, busy } = useGoalAction(space, refresh, actionId);
  function checkDelivery() {
    return act(async (options) => {
      const reply = await rpc(
        "goals/review",
        {
          goalId: goal.id,
          commandId: newClientId(),
          expectedRevision: goal.revision,
          actionId,
          resolution: "query",
        },
        options,
      );
      if (reply.actionId !== actionId || reply.revision !== goal.revision)
        throw new Error("Unexpected delivery receipt");
      return () => {
        const message =
          reply.delivery === "confirmed"
            ? t`Delivery confirmed`
            : reply.delivery === "accepted"
              ? t`Accepted for delivery`
              : reply.delivery === "failed"
                ? t`Delivery failed`
                : t`Delivery not confirmed`;
        if (recipientNumber) Alert.alert(t`Recipient ${recipientNumber}`, message);
        else Alert.alert(message);
        refresh();
      };
    }, t`Could not check delivery`);
  }

  return (
    <NativeActionButton
      label={
        recipientNumber ? t`Check delivery to recipient ${recipientNumber}` : t`Check delivery`
      }
      busy={busy}
      prominence={recipientNumber ? "quiet" : "primary"}
      onPress={checkDelivery}
    />
  );
}
