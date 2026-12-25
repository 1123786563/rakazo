import { Trans, useLingui } from "@lingui/react/macro";
import { useLatestGate } from "@rakazo/chat-ui/hooks";
import type { GoalAnswer, GoalView, GoalWait } from "@rakazo/contracts";
import { toGoalDecision } from "@rakazo/contracts";
import { newClientId } from "@rakazo/core";
import { Button } from "@rakazo/ui-web";
import type { ReactElement } from "react";
import { useLayoutEffect, useRef, useState } from "react";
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
type FocusTarget = Decision | "review" | "status";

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

  // Leaving the projection, or unmounting, voids every command still in flight, even when the
  // same approval comes back before the answer settles.
  const placement = useLatestGate(frozenWait === null ? "absent" : "shown");
  const placementRef = useRef<(() => boolean) | null>(null);

  // A different frozen approval (or none) replaces the state before it can paint.
  let current = view;
  if (view.key !== key) {
    current = freshState(key, view.generation + 1, view.key !== null && key !== null);
    setView(current);
  } else if (view.expanded && view.sending === null && frozenWait?.canAnswer === false) {
    // Losing the grant voids an open confirmation; a later grant starts from Review.
    current = { ...view, expanded: false };
    setView(current);
  }
  if (frozenWait === null) placementRef.current = null;

  const approveRef = useRef<HTMLButtonElement>(null);
  const denyRef = useRef<HTMLButtonElement>(null);
  const reviewRef = useRef<HTMLButtonElement>(null);
  const statusRef = useRef<HTMLDivElement>(null);
  const focusRequest = useRef<FocusTarget | null>(null);
  const inFlight = useRef<InFlight | null>(null);
  const commands = useRef<CommandIds>({ generation: -1, ids: {} });
  const viewRef = useRef(current);
  const onAnsweredRef = useRef(onAnswered);

  useLayoutEffect(() => {
    viewRef.current = current;
    onAnsweredRef.current = onAnswered;
  });

  useLayoutEffect(() => {
    const target = focusRequest.current;
    if (target === null) return;
    focusRequest.current = null;
    const node =
      target === "approve"
        ? approveRef.current
        : target === "deny"
          ? denyRef.current
          : target === "review"
            ? reviewRef.current
            : statusRef.current;
    node?.focus();
  });

  if (frozenWait === null) return null;
  const frozen = frozenWait;
  const { wait, canAnswer } = frozen;

  function expand() {
    focusRequest.current = "approve";
    setView((state) => (state.key === key ? { ...state, expanded: true } : state));
  }

  function collapse() {
    focusRequest.current = "review";
    setView((state) => (state.key === key ? { ...state, expanded: false } : state));
  }

  async function submit(decision: Decision) {
    if (!frozen.canAnswer) return;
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
      intent = goalAnswerIntent(frozen, decision, commandId);
    } catch (error) {
      focusRequest.current = decision;
      setView((latest) =>
        latest.generation === state.generation
          ? { ...latest, failure: { decision, error } }
          : latest,
      );
      return;
    }

    const placed = placementRef.current ?? placement.begin();
    placementRef.current = placed;
    const token: InFlight = { generation: state.generation, decision };
    inFlight.current = token;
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
      if (!placed()) return;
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
    if (!placed()) return;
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

  const answered = current.answered;
  const sending = current.sending !== null;
  const canDecide = canAnswer && answered === null;
  const changed = current.changed && answered === null;
  const expires = new Date(wait.expiresAt).toLocaleString(i18n.locale || "en");

  return (
    <div className="min-w-0 space-y-3">
      <p className="whitespace-pre-wrap break-words text-body text-foreground">{wait.preview}</p>
      <p className="text-body-sm text-muted-foreground">
        <Trans>Expires</Trans> <time dateTime={wait.expiresAt}>{expires}</time>
      </p>
      {changed ? (
        <Notice tone="warning">
          <Trans>This request changed. Review it again.</Trans>
        </Notice>
      ) : null}
      {current.failure === null ? null : (
        <Notice tone="error">
          {errorText(current.failure.error, t`Could not send your decision`)}
        </Notice>
      )}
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
            aria-label={t`Decision for this approval`}
            className="m-0 mt-3 flex min-w-0 flex-wrap items-center gap-2 border-0 p-0"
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
            <Button
              ref={approveRef}
              type="button"
              variant="default"
              disabled={sending}
              onClick={() => void submit("approve")}
            >
              <Trans>Approve</Trans>
            </Button>
          </fieldset>
        ) : (
          <Button
            ref={reviewRef}
            type="button"
            variant="secondary"
            aria-expanded={current.expanded}
            onClick={expand}
          >
            <Trans>Review</Trans>
          </Button>
        )
      ) : null}
    </div>
  );
}
