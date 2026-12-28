import type { GoalAnswer, GoalView, GoalWait } from "@rakazo/contracts";
import { toGoalDecision } from "@rakazo/contracts";
import { newClientId } from "@rakazo/core";
import { goalApprovalPresentation } from "@rakazo/i18n/goal-detail";
import { useLayoutEffect, useRef, useSyncExternalStore } from "react";

import { currentSessionAccountGeneration, subscribeSessionGeneration } from "../api/session";
import { currentForeground, useAppForeground } from "../platform/app-foreground";

/** One approval the server is still waiting for (E05's approval wait). */
export type ApprovalWait = Extract<GoalWait, { kind: "approval" }>;

/** One read: the goal projection under an account session generation, and the approval it waits for. */
export type ActiveWait = {
  /** currentSessionAccountGeneration() when the read happened. */
  account: number;
  goal: GoalView;
  wait: ApprovalWait;
};

/** What the host's system confirmation shows: a title and the frozen approval preview. */
export type NativeConfirmationRequest = { title: string; preview: string; denyOnly?: true };
export type NativeConfirmationChoice = "approve" | "deny" | "cancel";
/** The host's system confirmation; resolves to the person's choice. */
export type NativeConfirmation = {
  confirm: (request: NativeConfirmationRequest) => Promise<NativeConfirmationChoice>;
};

export type GoalDecisionRefusal = "cancelled" | "expired" | "foreground" | "account" | "changed";
/** How one confirmation ends: the answer to send, or why no answer is sent. */
export type GoalDecisionOutcome =
  | { kind: "answered"; answer: GoalAnswer }
  | { kind: "refused"; reason: GoalDecisionRefusal };

export type GoalDecisionProps = {
  nativeConfirmation: NativeConfirmation;
  commandIdFor?: (decision: GoalAnswer["decision"]) => string;
  /** The latest read; null means the reader no longer sees the goal or has no approval to answer. Pass a new object for every read. */
  activeWait: ActiveWait | null;
  /** Called exactly once for every confirmation. */
  onDecision: (outcome: GoalDecisionOutcome) => void;
};

/** One value key per distinct approval: part lengths keep fields from running into each other. */
export function approvalKey(goalId: string, wait: ApprovalWait): string {
  return [
    goalId,
    wait.actionId,
    wait.runId,
    wait.messageId,
    wait.approvalVersion,
    wait.previewDigest,
    wait.expiresAt,
    wait.preview,
  ]
    .map((part) => `${part.length}:${part}`)
    .join("");
}

/** The approval this read still lets the account answer (deadline not considered); otherwise null. */
export function pendingApproval(
  activeWait: ActiveWait | null,
  account: number,
): ApprovalWait | null {
  if (activeWait === null || activeWait.account !== account) return null;
  if (!activeWait.goal.allowedCommands.includes("answer")) return null;
  return activeWait.wait.kind === "approval" ? activeWait.wait : null;
}

/** Past its deadline, or the deadline cannot be read (fails closed). */
export function isExpired(wait: ApprovalWait, now: number): boolean {
  const deadline = Date.parse(wait.expiresAt);
  return !Number.isFinite(deadline) || deadline <= now;
}

/** An answer bound to the approval the person saw, checked by E04's toGoalDecision. */
export function goalAnswer(
  goalId: string,
  commandId: string,
  wait: ApprovalWait,
  decision: "approve" | "deny",
): GoalAnswer {
  const answer = toGoalDecision({
    goalId,
    commandId,
    runId: wait.runId,
    messageId: wait.messageId,
    actionId: wait.actionId,
    approvalVersion: wait.approvalVersion,
    previewDigest: wait.previewDigest,
    decision,
  });
  if (answer.kind !== "answer") throw new Error("An answer intent must be an answer decision");
  return answer;
}

type OpenConfirmation = {
  account: number;
  key: string;
  wait: ApprovalWait;
  settled: boolean;
};

type DecisionState = {
  /** Reads already shown: one read object is shown at most once. */
  presented: WeakSet<ActiveWait>;
  /** Approvals answered or cancelled: not shown again while this component is mounted. */
  decided: Set<string>;
  open: OpenConfirmation | null;
  wasForeground: boolean;
};

export function GoalDecision({
  nativeConfirmation,
  commandIdFor,
  activeWait,
  onDecision,
}: GoalDecisionProps): null {
  const account = useSyncExternalStore(subscribeSessionGeneration, currentSessionAccountGeneration);
  const foreground = useAppForeground();
  const stateRef = useRef<DecisionState | null>(null);
  stateRef.current ??= {
    presented: new WeakSet(),
    decided: new Set(),
    open: null,
    wasForeground: foreground,
  };
  const onDecisionRef = useRef<typeof onDecision | null>(null);
  useLayoutEffect(() => {
    onDecisionRef.current = onDecision;
    return () => {
      onDecisionRef.current = null;
    };
  }, [onDecision]);

  useLayoutEffect(() => {
    const state = stateRef.current;
    if (state === null) return;
    const returnedToForeground = foreground && !state.wasForeground;
    state.wasForeground = foreground;

    const settle = (open: OpenConfirmation, outcome: GoalDecisionOutcome, decided: boolean) => {
      if (open.settled) return;
      open.settled = true;
      if (state.open === open) state.open = null;
      if (decided) state.decided.add(open.key);
      onDecisionRef.current?.(outcome);
    };
    const refuse = (open: OpenConfirmation, reason: GoalDecisionRefusal) =>
      settle(open, { kind: "refused", reason }, false);

    const open = state.open;
    if (open !== null) {
      const current = activeWait === null ? null : pendingApproval(activeWait, account);
      const sameApproval =
        activeWait !== null &&
        current !== null &&
        approvalKey(activeWait.goal.id, current) === open.key;
      if (returnedToForeground) refuse(open, "foreground");
      else if (account !== open.account) refuse(open, "account");
      else if (!sameApproval) refuse(open, "changed");
    }

    if (state.open !== null || !foreground || activeWait === null) return;
    if (state.presented.has(activeWait)) return;
    const wait = pendingApproval(activeWait, account);
    if (wait === null || isExpired(wait, Date.now())) return;
    const preview = goalApprovalPresentation(wait);
    if (!preview?.text.trim()) return;
    const key = approvalKey(activeWait.goal.id, wait);
    if (state.decided.has(key)) return;

    const goalId = activeWait.goal.id;
    const confirmation: OpenConfirmation = {
      account: activeWait.account,
      key,
      wait,
      settled: false,
    };
    state.presented.add(activeWait);
    state.open = confirmation;
    void nativeConfirmation
      .confirm({
        title: activeWait.goal.title,
        preview: preview.text,
        ...(preview.denyOnly ? { denyOnly: true } : {}),
      })
      .then((choice) => {
        if (confirmation.settled || !onDecisionRef.current) return;
        if (currentSessionAccountGeneration() !== confirmation.account) {
          refuse(confirmation, "account");
        } else if (!currentForeground()) {
          refuse(confirmation, "foreground");
        } else if (
          (choice !== "approve" && choice !== "deny") ||
          (choice === "approve" && preview.denyOnly)
        ) {
          settle(confirmation, { kind: "refused", reason: "cancelled" }, true);
        } else if (isExpired(confirmation.wait, Date.now())) {
          settle(confirmation, { kind: "refused", reason: "expired" }, false);
        } else {
          const answer = goalAnswer(
            goalId,
            commandIdFor?.(choice) ?? newClientId(),
            confirmation.wait,
            choice,
          );
          settle(confirmation, { kind: "answered", answer }, true);
        }
      });
  }, [activeWait, account, foreground, commandIdFor]);

  return null;
}
