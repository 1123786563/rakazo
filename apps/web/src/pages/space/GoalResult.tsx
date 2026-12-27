import type { MessageDescriptor } from "@lingui/core";
import { i18n } from "@lingui/core";
import { msg, t } from "@lingui/core/macro";
import { useLatestGate } from "@rakazo/chat-ui/hooks";
import type {
  GoalDecision,
  GoalMarkRead,
  GoalNotFound,
  GoalReview,
  GoalView,
  GoalWait,
} from "@rakazo/contracts";
import { toGoalDecision } from "@rakazo/contracts";
import { newClientId } from "@rakazo/core";
import { Button, SectionHeading } from "@rakazo/ui-web";
import type { ReactElement } from "react";
import { useRef, useState } from "react";
import { Notice } from "../../components/Notice";

type GoalCommand = GoalView["allowedCommands"][number];
type Delivery = GoalView["delivery"];
type UncertainWait = Extract<GoalWait, { kind: "uncertain" }>;

const deliveryMessages: Partial<Record<NonNullable<Delivery>, MessageDescriptor>> = {
  accepted: msg`Sent`,
  confirmed: msg`Delivered`,
  uncertain: msg`Needs a check`,
  failed: msg`Delivery failed`,
  cancelled: msg`Cancelled`,
  pending: msg`Sending`,
  deferred: msg`Sending`,
  sending: msg`Sending`,
};

/** How a delivery reads to its recipient; a state that asks nothing of them reads as nothing. */
export function deliveryStatusLabel(delivery: Delivery): string | null {
  if (delivery === null) return null;
  const message = deliveryMessages[delivery];
  if (message === undefined) return null;
  return i18n.locale ? i18n._(message) : (message.message ?? message.id);
}

function deliveryStatusTone(delivery: Delivery): string {
  if (delivery === "uncertain") return "text-warning";
  if (delivery === "failed") return "text-destructive";
  return "text-muted-foreground";
}

function isGoalView(view: GoalView | GoalNotFound): view is GoalView {
  return !("code" in view);
}

function scopeOf(...parts: string[]): string {
  return parts.join("\u0000");
}

/** What the host needs to open the controlled reference under a fresh authorization. */
export type GoalResultOpenRequest = {
  readonly goalId: string;
  readonly artifactRef: string;
  readonly resultVersion: string;
};

/** The preview a fresh authorization returned; null when it refused. */
export type GoalResultOpened = { readonly content: string } | null;

export type GoalResultProps = {
  /** The server's projection for this viewer; `not_found` once she may no longer read the goal. */
  view: GoalView | GoalNotFound;
  /** The commands the server allows this viewer now; they guide the screen only. */
  allowedCommands: readonly GoalCommand[];
  /** The server-derived account the projection was read for; a switch keeps nothing on screen. */
  viewer: string;
  /** Opens the result's controlled reference after checking the viewer's access again. */
  openResult?: (request: GoalResultOpenRequest) => Promise<GoalResultOpened>;
  /** Receives the review intent the host sends to `goals.review`. */
  onReview?: (intent: GoalReview) => Promise<Delivery> | undefined;
  /** Receives the read intent the host sends to `goals.markRead`. */
  onMarkRead?: (intent: GoalMarkRead) => void;
  /** Fresh command ids; the default works on plain HTTP. */
  newCommandId?: () => string;
};

type Refusal = "refused" | "failed";

const DISABLED_LOOK = "aria-disabled:pointer-events-none aria-disabled:opacity-50";

/**
 * The latest result of one goal as its viewer may read it, with the actions a delivery that is
 * not proven needs: open the controlled reference under a fresh authorization, check the
 * delivery through `goals.review`, and mark the result read. Each action appears only when its
 * handler is wired, and a scope already asked for in this window is not offered again; a new
 * window starts clean. Nothing here sends a message, reads the goal or guesses a delivery; the
 * projection and the host's answers decide.
 */
export function GoalResult({
  view,
  allowedCommands,
  viewer,
  openResult,
  onReview,
  onMarkRead,
  newCommandId,
}: GoalResultProps): ReactElement | null {
  const goal = isGoalView(view) ? view : null;
  const result = goal?.latestResult ?? null;
  const artifactRef = result?.artifactRef ?? null;
  const openFor =
    goal !== null && result !== null && artifactRef !== null
      ? scopeOf(viewer, goal.id, result.version, artifactRef)
      : null;
  const readFor =
    goal !== null && result !== null ? scopeOf(viewer, goal.id, result.version) : null;

  const [preview, setPreview] = useState<string | null>(null);
  const [opening, setOpening] = useState(false);
  const [refusal, setRefusal] = useState<Refusal | null>(null);
  const [reviewSpent, setReviewSpent] = useState<ReadonlySet<string>>(() => new Set());
  const [readSpent, setReadSpent] = useState<ReadonlySet<string>>(() => new Set());
  const [held, setHeld] = useState<string | null>(openFor);
  // The scopes this window already asked for, kept for its whole life: a scope met again is not
  // asked twice. The ref answers a second click that lands before the screen repaints.
  const sent = useRef<{ review: Set<string>; read: Set<string>; open: string | null }>({
    review: new Set(),
    read: new Set(),
    open: null,
  });
  // An open still out for an earlier scope, or for an unmounted view, lands stale and is dropped.
  const gate = useLatestGate(openFor);

  // A different account, goal, result or a revoked view ends what the old one held.
  if (held !== openFor) {
    setHeld(openFor);
    setPreview(null);
    setOpening(false);
    setRefusal(null);
    sent.current.open = null;
  }

  const commandId = newCommandId ?? newClientId;
  const intentOf = (input: unknown): GoalDecision | null => {
    try {
      return toGoalDecision(input);
    } catch {
      return null;
    }
  };

  const open = () => {
    if (
      openResult === undefined ||
      openFor === null ||
      goal === null ||
      result === null ||
      artifactRef === null ||
      sent.current.open === openFor
    )
      return;
    const latest = gate.begin();
    sent.current.open = openFor;
    setOpening(true);
    setRefusal(null);
    const settle = (outcome: { kind: "opened"; content: string } | { kind: Refusal }) => {
      if (!latest()) return;
      sent.current.open = null;
      setOpening(false);
      if (outcome.kind === "opened") {
        setPreview(outcome.content);
      } else if (outcome.kind === "refused") {
        setPreview(null);
        setRefusal("refused");
      } else {
        setRefusal("failed");
      }
    };
    let pending: Promise<GoalResultOpened>;
    try {
      pending = Promise.resolve(
        openResult({ goalId: goal.id, artifactRef, resultVersion: result.version }),
      );
    } catch {
      settle({ kind: "failed" });
      return;
    }
    void pending.then(
      (opened) => {
        if (opened === null) settle({ kind: "refused" });
        else if (typeof opened?.content === "string")
          settle({ kind: "opened", content: opened.content });
        else settle({ kind: "failed" });
      },
      () => settle({ kind: "failed" }),
    );
  };

  const review = (uncertain: UncertainWait, reviewFor: string) => {
    if (goal === null || sent.current.review.has(reviewFor) || !allowedCommands.includes("review"))
      return;
    const intent = intentOf({
      goalId: goal.id,
      commandId: commandId(),
      expectedRevision: goal.revision,
      actionId: uncertain.actionId,
      resolution: "query",
    });
    if (intent === null || intent.kind !== "review") return;
    sent.current.review.add(reviewFor);
    setReviewSpent(new Set(sent.current.review));
    return onReview?.(intent);
  };

  const markRead = () => {
    if (goal === null || result === null || readFor === null || sent.current.read.has(readFor))
      return;
    const intent = intentOf({
      goalId: goal.id,
      commandId: commandId(),
      resultVersion: result.version,
    });
    if (intent === null || intent.kind !== "markRead") return;
    sent.current.read.add(readFor);
    setReadSpent(new Set(sent.current.read));
    onMarkRead?.(intent);
  };

  if (goal === null || result === null) return null;
  const status = deliveryStatusLabel(goal.delivery);
  const checks =
    allowedCommands.includes("review") && onReview
      ? goal.waiting.filter((wait): wait is UncertainWait => wait.kind === "uncertain")
      : [];
  const readDone = readFor !== null && readSpent.has(readFor);

  return (
    <section aria-label={t`Result`} className="flex flex-col gap-2">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <SectionHeading as="h3" variant="title" className="min-w-0 break-words">
          {result.title}
        </SectionHeading>
        <span className="shrink-0 text-body-sm text-muted-foreground">
          {t`Version ${result.version}`}
        </span>
      </div>
      {status !== null ? (
        <p className={`text-body-sm ${deliveryStatusTone(goal.delivery)}`}>{status}</p>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        {openFor !== null && openResult !== undefined ? (
          <Button
            type="button"
            variant="outline"
            className={DISABLED_LOOK}
            disabled={opening}
            focusableWhenDisabled
            onClick={open}
          >
            {t`Open`}
          </Button>
        ) : null}
        {checks.map((wait, index) => {
          const key = scopeOf(viewer, goal.id, goal.revision, result.version, wait.actionId);
          return (
            <DeliveryCheck
              key={key}
              recipient={wait.recipientNumber ?? (checks.length > 1 ? index + 1 : undefined)}
              disabled={reviewSpent.has(key)}
              check={() => review(wait, key)}
            />
          );
        })}
        {onMarkRead !== undefined ? (
          <Button
            type="button"
            variant="text"
            className={DISABLED_LOOK}
            disabled={readDone}
            focusableWhenDisabled
            onClick={markRead}
          >
            {t`Mark as read`}
          </Button>
        ) : null}
      </div>
      {preview !== null ? (
        <output className="block max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-lg border border-border/60 bg-background/50 px-3 py-2 text-body-sm leading-[1.55] text-foreground/90">
          {preview}
        </output>
      ) : null}
      {refusal === "refused" ? (
        <Notice tone="error">{t`You no longer have access to this result.`}</Notice>
      ) : refusal === "failed" ? (
        <Notice tone="error">{t`Could not open this result. Check your connection and try again.`}</Notice>
      ) : null}
    </section>
  );
}

function DeliveryCheck({
  recipient,
  disabled,
  check,
}: {
  recipient?: number;
  disabled: boolean;
  check: () => Promise<Delivery> | undefined;
}) {
  const [status, setStatus] = useState<string | null>(null);
  async function request() {
    const pending = check();
    if (!pending) return;
    setStatus(t`Checking delivery…`);
    try {
      const delivery = await pending;
      const label = deliveryStatusLabel(delivery);
      setStatus(
        !label || delivery === "uncertain"
          ? t`Delivery still unconfirmed.`
          : t`Delivery check: ${label}`,
      );
    } catch {
      setStatus(t`Could not check delivery. Reopen the goal to try again.`);
    }
  }
  return (
    <div className="flex flex-col gap-1">
      <Button
        type="button"
        variant="outline"
        className={DISABLED_LOOK}
        disabled={disabled}
        focusableWhenDisabled
        onClick={request}
      >
        {recipient === undefined ? t`Check` : t`Check recipient ${recipient}`}
      </Button>
      {status && (
        <span role="status" className="text-body-sm text-muted-foreground">
          {status}
        </span>
      )}
    </div>
  );
}
