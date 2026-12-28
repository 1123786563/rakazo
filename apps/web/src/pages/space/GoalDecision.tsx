import { Trans, useLingui } from "@lingui/react/macro";
import type { GoalAnswer, GoalView, GoalWait } from "@rakazo/contracts";
import { toGoalDecision } from "@rakazo/contracts";
import type { LatestGate } from "@rakazo/core";
import { createLatestGate, newClientId } from "@rakazo/core";
import { goalApprovalPresentation } from "@rakazo/i18n/goal-detail";
import { Button } from "@rakazo/ui-web";
import type { ReactElement } from "react";
import { useCallback, useInsertionEffect, useLayoutEffect, useRef, useState } from "react";
import { Notice } from "../../components/Notice";
import { errorText } from "../../lib/query/user-error";

/** The approval wait as the projection freezes it; an answer echoes approvalVersion and previewDigest. */
export type ApprovalWait = Extract<GoalWait, { kind: "approval" }>;

/** One decidable approval: its goal, its frozen wait and whether the viewer may still answer. */
export interface FrozenGoalWait {
  readonly goalId: string;
  readonly wait: ApprovalWait;
  readonly canAnswer: boolean;
}

/** What the signed-in session lets the card call. Integration passes the real client. */
export interface GoalDecisionSession {
  goals: {
    /** Sends one explicit decision; resolves with the server's receipt. */
    answer(intent: GoalAnswer): Promise<unknown>;
  };
}

export interface GoalDecisionProps {
  /** This approval from the latest projection (by actionId), or null once the projection drops it. */
  frozenWait: FrozenGoalWait | null;
  /** Session. The viewer comes from the projection, never from this component. */
  session: GoalDecisionSession;
  /** Called once per receipt so the owner can re-read the goal under the current grant. */
  onAnswered?: (receipt: unknown) => void;
}

/** Picks one approval out of a projected goal; canAnswer is whether the projection allows "answer". */
export function frozenGoalWait(view: GoalView, actionId: string): FrozenGoalWait | null {
  const wait = view.waiting.find(
    (candidate): candidate is ApprovalWait =>
      candidate.kind === "approval" && candidate.actionId === actionId,
  );
  if (wait === undefined) return null;
  return {
    goalId: view.id,
    wait: { ...wait },
    canAnswer: view.allowedCommands.includes("answer"),
  };
}

/** Builds one strictly valid answer from the frozen wait, minting a client id when none is given. */
export function goalAnswerIntent(
  frozen: FrozenGoalWait,
  decision: "approve" | "deny",
  commandId: string = newClientId(),
): GoalAnswer {
  const parsed = toGoalDecision({
    goalId: frozen.goalId,
    commandId,
    runId: frozen.wait.runId,
    messageId: frozen.wait.messageId,
    actionId: frozen.wait.actionId,
    approvalVersion: frozen.wait.approvalVersion,
    previewDigest: frozen.wait.previewDigest,
    decision,
  });
  if (parsed.kind !== "answer") throw new Error("Expected an answer decision");
  return parsed;
}

type Decision = "approve" | "deny";
type FocusTarget = Decision | "group" | "review" | "sending" | "status" | "notice";

interface ViewState {
  /** The frozen approval this state belongs to; null while the card is off the projection. */
  readonly key: string | null;
  /** Bumped whenever a different frozen approval replaces the current one. */
  readonly generation: number;
  readonly expanded: boolean;
  readonly sending: Decision | null;
  readonly answered: Decision | null;
  readonly failure: { readonly decision: Decision; readonly error: unknown } | null;
  readonly changed: boolean;
}

interface InFlight {
  readonly generation: number;
  readonly decision: Decision;
}

interface CommandIds {
  readonly generation: number;
  readonly ids: Partial<Record<Decision, string>>;
}

// Any change to what the user reviewed is a different frozen approval: the old confirmation dies.
function frozenKey(frozen: FrozenGoalWait): string {
  const { wait } = frozen;
  return JSON.stringify([
    frozen.goalId,
    wait.actionId,
    wait.runId,
    wait.messageId,
    wait.approvalVersion,
    wait.previewDigest,
    wait.expiresAt,
    wait.preview,
  ]);
}

function freshState(key: string | null, generation: number, changed: boolean): ViewState {
  return {
    key,
    generation,
    expanded: false,
    sending: null,
    answered: null,
    failure: null,
    changed,
  };
}

export function GoalDecision({
  frozenWait,
  session,
  onAnswered,
}: GoalDecisionProps): ReactElement | null {
  const { t, i18n } = useLingui();
  const key = frozenWait === null ? null : frozenKey(frozenWait);
  const [view, setView] = useState<ViewState>(() => freshState(key, 0, false));

  // Renders may run without committing (transitions, Suspense, Activity), so a different frozen
  // approval is only derived here; the layout effect commits it after the render commits. React
  // keeps running insertion effects for a tree it hides (Activity) while layout effects wait until
  // it shows again, so what must hold for every commit lives in an insertion effect.
  let current = view;
  if (view.key !== key) {
    current = freshState(key, view.generation + 1, view.key !== null && key !== null);
  } else if (
    view.expanded &&
    view.sending === null &&
    frozenWait !== null &&
    !frozenWait.canAnswer
  ) {
    // Losing the grant voids an open confirmation; a later grant starts from Review.
    current = { ...view, expanded: false };
  }
  // Set while no layout effect runs (a hidden tree) and cleared by the next one.
  const absentSinceCatchUp = useRef(false);
  useLayoutEffect(() => {
    const missed = absentSinceCatchUp.current;
    absentSinceCatchUp.current = false;
    if (current !== view) setView(current);
    // An absence that began while no layout effect ran ends the visit even if the same
    // approval is back.
    else if (missed) setView((latest) => freshState(latest.key, latest.generation + 1, false));
  });

  // Leaving the projection countermands every command still in flight, even when the same
  // approval comes back before the answer settles. Only a committed absence counts.
  const gate = useRef<LatestGate | null>(null);
  if (gate.current === null) gate.current = createLatestGate();
  const placementRef = useRef<(() => boolean) | null>(null);
  const listed = frozenWait !== null;
  useInsertionEffect(() => {
    if (listed) return;
    absentSinceCatchUp.current = true;
    placementRef.current = null;
    gate.current!.invalidate();
  }, [listed]);

  // A hidden tree (Activity, Suspense) cleans up layout effects and may unbind refs while its
  // DOM stays connected; a real unmount disconnects the last root node.
  const rootRef = useRef<HTMLDivElement | null>(null);
  const setRoot = useCallback((node: HTMLDivElement | null) => {
    if (node !== null) rootRef.current = node;
  }, []);

  // Effects not mounted yet have shown nothing. A tree that was hidden lost the focus it held.
  const focusRequest = useRef<FocusTarget | null>(null);
  const focusWithin = useRef(false);
  const effectsMounted = useRef(false);
  useLayoutEffect(() => {
    effectsMounted.current = true;
    focusWithin.current = rootRef.current?.contains(document.activeElement) ?? false;
    return () => {
      effectsMounted.current = false;
    };
  }, []);
  const isShown = (): boolean => effectsMounted.current || rootRef.current?.isConnected === true;

  const groupRef = useRef<HTMLFieldSetElement>(null);
  const approveRef = useRef<HTMLButtonElement>(null);
  const denyRef = useRef<HTMLButtonElement>(null);
  const reviewRef = useRef<HTMLButtonElement>(null);
  const sendingRef = useRef<HTMLDivElement>(null);
  const statusRef = useRef<HTMLDivElement>(null);
  const noticeRef = useRef<HTMLDivElement>(null);
  const inFlight = useRef<InFlight | null>(null);
  const commands = useRef<CommandIds>({ generation: -1, ids: {} });
  const viewRef = useRef(current);
  const onAnsweredRef = useRef(onAnswered);
  useInsertionEffect(() => {
    viewRef.current = current;
    onAnsweredRef.current = onAnswered;
  });

  const frozen = frozenWait;
  const canAnswer = frozen?.canAnswer === true;
  const preview = frozen && goalApprovalPresentation(frozen.wait, false);
  const reviewable = !!preview?.text.trim();
  const answered = current.answered;
  const canDecide = canAnswer && reviewable && answered === null;

  function focusNode(target: FocusTarget): HTMLElement | null {
    switch (target) {
      case "approve":
        return approveRef.current;
      case "deny":
        return denyRef.current;
      case "review":
        return reviewRef.current;
      case "group":
        return groupRef.current;
      case "sending":
        return sendingRef.current;
      case "status":
        return statusRef.current;
      case "notice":
        return noticeRef.current;
    }
  }

  // Explicit requests win, unless another control outside the card holds focus: that is the
  // user's own later choice (nothing focused counts as inside). Otherwise a focused control that
  // vanished recovers to the best target still on screen. Focus that was never inside the card is
  // left alone.
  useLayoutEffect(() => {
    const requested = focusRequest.current;
    if (requested !== null) {
      focusRequest.current = null;
      const active = document.activeElement;
      const elsewhere =
        active !== null &&
        active !== document.body &&
        active !== document.documentElement &&
        rootRef.current?.contains(active) !== true;
      if (!elsewhere) focusNode(requested)?.focus();
    }
    const rootNode = rootRef.current;
    if (focusWithin.current && rootNode !== null && !rootNode.contains(document.activeElement)) {
      const fallback =
        answered !== null
          ? statusRef.current
          : current.sending !== null
            ? sendingRef.current
            : current.expanded && canDecide
              ? groupRef.current
              : canDecide
                ? reviewRef.current
                : noticeRef.current;
      fallback?.focus();
    }
    focusWithin.current = rootNode?.contains(document.activeElement) ?? false;
  });

  if (frozen === null) return null;
  const approval = frozen;
  const { wait } = approval;
  const sending = current.sending !== null;

  function expand() {
    const state = current;
    if (!approval.canAnswer || !reviewable) return;
    if (state.sending !== null || state.answered !== null) return;
    focusRequest.current = "group";
    setView((latest) =>
      latest.generation === state.generation
        ? { ...latest, expanded: true, changed: false }
        : latest,
    );
  }

  function collapse() {
    const state = current;
    if (state.sending !== null || state.answered !== null) return;
    focusRequest.current = "review";
    setView((latest) =>
      latest.generation === state.generation
        ? { ...latest, expanded: false, failure: null }
        : latest,
    );
  }

  async function submit(decision: Decision) {
    if (!approval.canAnswer || !reviewable || (decision === "approve" && preview?.denyOnly)) return;
    const state = current;
    if (state.answered !== null) return;
    const flight = inFlight.current;
    if (flight !== null && flight.generation === state.generation) return;

    const stored = commands.current;
    const ids = stored.generation === state.generation ? stored.ids : {};
    const commandId = ids[decision] ?? newClientId();
    ids[decision] = commandId;
    commands.current = { generation: state.generation, ids };

    let intent: GoalAnswer;
    try {
      intent = goalAnswerIntent(approval, decision, commandId);
    } catch (error) {
      focusRequest.current = decision;
      setView((latest) =>
        latest.generation === state.generation
          ? { ...latest, failure: { decision, error } }
          : latest,
      );
      return;
    }

    let placed = placementRef.current;
    if (placed === null) {
      placed = gate.current!.begin();
      placementRef.current = placed;
    }
    const token: InFlight = { generation: state.generation, decision };
    inFlight.current = token;
    focusRequest.current = "sending";
    setView((latest) =>
      latest.generation === state.generation
        ? { ...latest, sending: decision, failure: null }
        : latest,
    );
    let receipt: unknown;
    try {
      receipt = await session.goals.answer(intent);
    } catch (error) {
      if (inFlight.current === token) inFlight.current = null;
      if (!placed() || !isShown()) return;
      if (viewRef.current.generation !== state.generation) return;
      focusRequest.current = decision;
      setView((latest) =>
        latest.generation === state.generation
          ? { ...latest, sending: null, failure: { decision, error } }
          : latest,
      );
      return;
    }
    if (inFlight.current === token) inFlight.current = null;
    if (!placed() || !isShown()) return;
    if (viewRef.current.generation === state.generation) {
      focusRequest.current = "status";
      setView((latest) =>
        latest.generation === state.generation
          ? { ...latest, sending: null, answered: decision, failure: null }
          : latest,
      );
    }
    try {
      onAnsweredRef.current?.(receipt);
    } catch {
      // The answer already has its receipt; a failing refresh is the owner's to report.
    }
  }

  const expires = new Date(wait.expiresAt);
  const expiresText = Number.isNaN(expires.getTime())
    ? wait.expiresAt
    : expires.toLocaleString(i18n.locale || "en");
  const showChanged = current.changed && canAnswer && reviewable && answered === null;
  const showNotice = !canAnswer || !reviewable;

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: tracks whether focus is inside the card; the handlers add no interaction.
    <div
      ref={setRoot}
      onFocus={() => {
        focusWithin.current = true;
      }}
      onBlur={(event) => {
        const next = event.relatedTarget;
        if (!(next instanceof Node) || !event.currentTarget.contains(next)) {
          focusWithin.current = false;
        }
      }}
      className="min-w-0 space-y-3"
    >
      <p className="whitespace-pre-wrap break-words text-body text-foreground">
        <bdi>{preview?.text}</bdi>
      </p>
      <p className="text-body-sm text-muted-foreground">
        <Trans>Expires</Trans> <time dateTime={wait.expiresAt}>{expiresText}</time>
      </p>
      {showChanged ? (
        <Notice tone="warning">
          <Trans>This request changed. Review it again.</Trans>
        </Notice>
      ) : null}
      {current.failure === null ? null : (
        <Notice tone="error">
          {errorText(current.failure.error, t`Could not send your decision`)}
        </Notice>
      )}
      {showNotice ? (
        <div ref={noticeRef} tabIndex={-1} className="outline-none">
          <Notice tone="warning">
            {canAnswer ? (
              <Trans>This request has no preview to review.</Trans>
            ) : (
              <Trans>You cannot answer this request.</Trans>
            )}
          </Notice>
        </div>
      ) : null}
      {sending ? (
        <div
          ref={sendingRef}
          role="status"
          tabIndex={-1}
          className="text-body-sm text-muted-foreground"
        >
          <Trans>Sending your decision…</Trans>
        </div>
      ) : null}
      {answered === null ? null : (
        <div
          ref={statusRef}
          role="status"
          tabIndex={-1}
          className="flex items-center gap-1.5 text-body font-medium text-muted-foreground"
        >
          {answered === "approve" ? <Trans>Approved</Trans> : <Trans>Denied</Trans>}
        </div>
      )}
      {canDecide ? (
        current.expanded ? (
          <fieldset
            ref={groupRef}
            tabIndex={-1}
            aria-label={t`Decision for this approval`}
            className="m-0 mt-3 flex min-w-0 flex-wrap items-center gap-2 border-0 p-0 outline-none"
          >
            <Button type="button" variant="ghost" disabled={sending} onClick={collapse}>
              <Trans>Cancel</Trans>
            </Button>
            <Button
              ref={denyRef}
              type="button"
              variant="secondary"
              disabled={sending}
              onClick={() => void submit("deny")}
            >
              <Trans>Deny</Trans>
            </Button>
            {!preview?.denyOnly && (
              <Button
                ref={approveRef}
                type="button"
                variant="default"
                disabled={sending}
                onClick={() => void submit("approve")}
              >
                <Trans>Approve</Trans>
              </Button>
            )}
          </fieldset>
        ) : (
          <Button ref={reviewRef} type="button" variant="secondary" onClick={expand}>
            <Trans>Review</Trans>
          </Button>
        )
      ) : null}
    </div>
  );
}
