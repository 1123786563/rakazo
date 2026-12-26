import { t } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import type { CreateGoalIntent, GoalCapability } from "@rakazo/contracts";
import { normalizeCreateGoal } from "@rakazo/contracts";
import type { ClientScope } from "@rakazo/core";
import { newClientId } from "@rakazo/core";
import { summarizeCreateIntent } from "@rakazo/core/goal-create-summary";
import type { ReactElement } from "react";
import { useEffect, useRef, useState } from "react";
import { ConfirmDialog } from "../../components/ConfirmDialog";

/** The create request version this UI speaks. Another version sends nothing. */
const SUPPORTED_PROTOCOL = 1;
/** Who keeps the results: "self" stays private, any other id is a person outside the goal. */
const SELF = "self";
/** A well-formed number for checking the request's shape before the person confirms. */
const SHAPE_COMMAND_ID = "00000000-0000-4000-8000-000000000000";

/** Where the goal lives and what it says. The scope it grants comes from the confirmation. */
export type CreateGoalDraft = {
  readonly botId: string;
  readonly threadId: string;
  readonly instruction: string;
  readonly schedule: { readonly zone: string; readonly at: string };
};

/** What the server verified this account may grant, and the protocol it speaks. */
export type CreateGoalCapabilities = {
  readonly protocol: number;
  /** Source ids the account may attach to a goal. */
  readonly sources: readonly string[];
  /** Highest budget cap allowed, in whole micros of `currency`. */
  readonly capMicros: string;
  readonly currency: string;
  /** Optional capabilities the server granted; absent means none. */
  readonly capabilities?: readonly GoalCapability[];
};

/** The scope a person confirms: the confirmation of the shared create summary, passed as is. */
export type CreateGoalConfirmation = {
  readonly sources: readonly string[];
  readonly capMicros: string;
  readonly currency: string;
  readonly audience: readonly string[];
  readonly endsAt: string;
};

/** The host's answer to a create request it sent. */
export type CreateGoalReply =
  | { readonly kind: "receipt"; readonly commandId: string }
  /** No answer arrived for the attempt, so a retry sends the same request again. */
  | { readonly kind: "dropped" };

export type CreateGoalProps = {
  open?: boolean;
  draft: CreateGoalDraft;
  capabilities: CreateGoalCapabilities;
  confirmation: CreateGoalConfirmation;
  /** Names to show for source and recipient ids. A surface never shows a raw id. */
  names?: Readonly<Record<string, string>>;
  /** The host's newest answer. Each distinct object is settled once. */
  reply?: CreateGoalReply | null;
  /** Called with the request the host sends. The same scope always hands back the same request. */
  onCreate?: (intent: CreateGoalIntent) => void;
  /** Called when the create succeeded: the host invalidates its lists and reads them again. */
  onCreated?: () => void;
  /** Called when the person dismisses the confirmation. Nothing is sent then. */
  onCancel?: () => void;
};

type Prepared =
  | { readonly ok: true; readonly key: string }
  | { readonly ok: false; readonly message: string };

function buildInput(
  draft: CreateGoalDraft,
  confirmation: CreateGoalConfirmation,
  commandId: string,
) {
  const recipients = confirmation.audience.filter((id) => id !== SELF);
  return {
    commandId,
    botId: draft.botId,
    threadId: draft.threadId,
    instruction: draft.instruction,
    sourceSelections: [...confirmation.sources],
    policySelection:
      recipients.length > 0
        ? { mode: "read" as const, outbound: { recipients } }
        : { mode: "read" as const },
    budgetSelection: { capMicros: confirmation.capMicros, currency: confirmation.currency },
    schedule: { zone: draft.schedule.zone, at: draft.schedule.at },
  };
}

/** The request without its command number, so the same content compares equal. */
function withoutCommand(intent: CreateGoalIntent): string {
  return JSON.stringify({ ...intent, commandId: "" });
}

/**
 * Decides whether the confirmed scope can be sent now, through the real create contract: the
 * server's protocol, the still granted sources, the budget ceiling, and the account's
 * capabilities. Whatever fails is refused, never narrowed.
 */
function prepare(
  draft: CreateGoalDraft,
  capabilities: CreateGoalCapabilities,
  confirmation: CreateGoalConfirmation,
): Prepared {
  if (capabilities.protocol !== SUPPORTED_PROTOCOL) {
    return {
      ok: false,
      message: t`This server uses a create request version this app does not support.`,
    };
  }
  const granted = new Set(capabilities.sources);
  if (
    confirmation.sources.length === 0 ||
    confirmation.sources.some((source) => !granted.has(source))
  ) {
    return { ok: false, message: t`A selected source is no longer available.` };
  }
  if (confirmation.currency !== capabilities.currency) {
    return { ok: false, message: t`The budget currency changed.` };
  }
  let above = true;
  try {
    above = BigInt(confirmation.capMicros) > BigInt(capabilities.capMicros);
  } catch {
    // An unreadable cap is not a grant either.
  }
  if (above) {
    return { ok: false, message: t`The budget cap is above what this account is allowed.` };
  }
  try {
    const base = normalizeCreateGoal(
      buildInput(draft, confirmation, SHAPE_COMMAND_ID),
      capabilities.capabilities ?? [],
    );
    return { ok: true, key: withoutCommand(base) };
  } catch {
    const outbound = confirmation.audience.some((id) => id !== SELF);
    if (outbound && !(capabilities.capabilities ?? []).includes("outbound")) {
      return {
        ok: false,
        message: t`Sending results to other people is not available for this account.`,
      };
    }
    return { ok: false, message: t`This goal cannot be created as set up.` };
  }
}

/**
 * Confirms the scope of a new goal before it is created. The person sees the confirmed sources,
 * budget, deadline and audience, and only the confirming click hands a request to the host. The
 * request is the create contract's own intent; a retry after a lost answer carries the same
 * command number, and a changed scope starts a new one. Nothing here talks to the server.
 */
export function CreateGoal({
  open = true,
  draft,
  capabilities,
  confirmation,
  names,
  reply,
  onCreate,
  onCreated,
  onCancel,
}: CreateGoalProps): ReactElement | null {
  const { i18n } = useLingui();
  // The request handed to the host and not yet answered by a receipt. It changes nothing on
  // screen, so it lives in a ref rather than state.
  const pending = useRef<CreateGoalIntent | null>(null);
  const settledReply = useRef<CreateGoalReply | null>(null);
  // Set before the host is called and cleared by its answer, so a second click in the same
  // tick cannot hand over a second request.
  const inFlight = useRef(false);
  const [sending, setSending] = useState(false);
  const [created, setCreated] = useState(false);
  const statusRef = useRef<HTMLParagraphElement | null>(null);

  // Opening or closing the dialog lets the next create start fresh.
  useEffect(() => {
    setCreated(false);
  }, [open]);

  useEffect(() => {
    if (!reply || reply === settledReply.current) return;
    settledReply.current = reply;
    const marker = pending.current;
    if (!marker) return;
    if (reply.kind === "receipt") {
      if (reply.commandId !== marker.commandId) return;
      pending.current = null;
      inFlight.current = false;
      setSending(false);
      setCreated(true);
      onCreated?.();
    } else {
      inFlight.current = false;
      setSending(false);
    }
  }, [reply, onCreated]);

  const prepared = prepare(draft, capabilities, confirmation);
  const replay =
    prepared.ok && pending.current !== null && withoutCommand(pending.current) === prepared.key;

  // While a request is in flight its button is disabled; focus moves to the waiting line, or to
  // the retry notice once an answer is lost, so it stays inside the dialog and is announced.
  useEffect(() => {
    if (sending || replay) statusRef.current?.focus();
  }, [sending, replay]);

  if (!open || created) return null;

  const send = () => {
    if (!prepared.ok || inFlight.current) return;
    const candidate = normalizeCreateGoal(
      buildInput(draft, confirmation, newClientId()),
      capabilities.capabilities ?? [],
    );
    const marker = pending.current;
    const request =
      marker && withoutCommand(marker) === withoutCommand(candidate) ? marker : candidate;
    pending.current = request;
    inFlight.current = true;
    setSending(true);
    onCreate?.(request);
  };

  const sources = confirmation.sources.map((id) => names?.[id] || t`Unnamed source`);
  const recipients = confirmation.audience.filter((id) => id !== SELF);
  const audience =
    recipients.length === 0
      ? t`Only me`
      : recipients.map((id) => names?.[id] || t`Unnamed recipient`).join(", ");
  const confirmLabel = sending ? t`Creating…` : replay ? t`Retry` : t`Create goal`;

  return (
    <ConfirmDialog
      open={open}
      onCancel={() => onCancel?.()}
      title={t`Create this goal?`}
      confirmLabel={confirmLabel}
      onConfirm={send}
      busy={sending}
      confirmDisabled={!prepared.ok}
      variant="default"
      error={prepared.ok ? undefined : prepared.message}
    >
      <div className="space-y-3">
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-body">
          <dt className="text-muted-foreground">{t`Sources`}</dt>
          <dd>{sources.join(", ")}</dd>
          <dt className="text-muted-foreground">{t`Budget`}</dt>
          <dd>{t`Up to ${confirmation.capMicros} micro${confirmation.currency}`}</dd>
          <dt className="text-muted-foreground">{t`Ends`}</dt>
          <dd>{i18n.date(confirmation.endsAt, { dateStyle: "medium" })}</dd>
          <dt className="text-muted-foreground">{t`Sends to`}</dt>
          <dd>{audience}</dd>
        </dl>
        {sending ? (
          <p
            ref={statusRef}
            role="status"
            tabIndex={-1}
            className="text-body text-muted-foreground"
          >
            {t`Waiting for the server.`}
          </p>
        ) : null}
        {!sending && replay ? (
          <p
            ref={statusRef}
            role="status"
            tabIndex={-1}
            className="text-body text-muted-foreground"
          >
            {t`No answer arrived. Retry sends the same request.`}
          </p>
        ) : null}
      </div>
    </ConfirmDialog>
  );
}

type DraftPermit = {
  version: string;
  sourceRefs: readonly string[];
  capMicros: "0";
  currency: string;
  expiresAt: string;
};

type PermittedCreateGoalProps = Omit<
  CreateGoalProps,
  "capabilities" | "confirmation" | "onCreate"
> & {
  scope: ClientScope;
  permit: DraftPermit | null;
  permitContext: { scope: ClientScope; botId: string; threadId: string };
  selection: readonly string[];
  onCreate: (intent: CreateGoalIntent & { draftPermitVersion: string }) => void;
};

export function PermittedCreateGoal({
  scope,
  permit,
  permitContext,
  selection,
  onCreate,
  ...props
}: PermittedCreateGoalProps) {
  if (
    !permit ||
    !permitContext.scope.every((part, index) => part === scope[index]) ||
    permitContext.botId !== props.draft.botId ||
    permitContext.threadId !== props.draft.threadId ||
    !/^[1-9][0-9]{0,18}$/.test(permit.version) ||
    BigInt(permit.version) > 9223372036854775807n ||
    permit.capMicros !== "0" ||
    !(Date.parse(permit.expiresAt) > Date.now())
  )
    return null;

  const grants = {
    sources: permit.sourceRefs,
    capMicros: permit.capMicros,
    currency: permit.currency,
    endsAt: permit.expiresAt,
  };
  let summary: ReturnType<typeof summarizeCreateIntent>;
  try {
    summary = summarizeCreateIntent(
      { sources: selection, capMicros: "0", audience: ["self"] },
      grants,
    );
  } catch {
    return null;
  }

  return (
    <CreateGoal
      key={JSON.stringify([
        scope,
        props.draft.botId,
        props.draft.threadId,
        permit.version,
        summary.identity,
      ])}
      {...props}
      capabilities={{ ...grants, protocol: 1 }}
      confirmation={summary.confirmation}
      onCreate={(intent) => {
        if (Date.parse(permit.expiresAt) > Date.now()) {
          onCreate({ ...intent, draftPermitVersion: permit.version });
        } else {
          props.onCancel?.();
        }
      }}
    />
  );
}
