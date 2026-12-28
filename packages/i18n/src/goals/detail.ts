import { i18n } from "@lingui/core";
import { t } from "@lingui/core/macro";
import type { GoalView, GoalWait, MessageBlock } from "@rakazo/contracts";
import { readGoalApprovalPreview, trimEndChars } from "@rakazo/contracts";

// Compare visible names without changing joined scripts or emoji in the text the person sees.
function visibleName(name: string) {
  return name
    .normalize("NFKC")
    .replace(/[\p{Default_Ignorable_Code_Point}\p{C}\p{Z}\p{M}\u2800]/gu, "");
}

/** All six decimal places can matter for an approval, including for amounts too large for Number. */
export function goalApprovalPresentation(
  wait: Extract<GoalWait, { kind: "approval" }>,
  includeExpiry = true,
) {
  const frozen = readGoalApprovalPreview(wait);
  if (frozen === null) return null;
  if (typeof frozen === "string") return { text: frozen, denyOnly: false };
  const { destination, impact, artifact, amount, expiresAt, reversible } = frozen;
  const figures = amount.micros.padStart(7, "0");
  const fraction = trimEndChars(figures.slice(-6), "0");
  const whole = figures.slice(0, -6);
  const price = fraction ? `${whole}.${fraction}` : whole;
  const recipients = impact.kind === "recipients" ? impact.recipients : [];
  const identities = [destination, ...recipients];
  const rawKeys = identities.map((entry) => visibleName(entry.id));
  const printable = (label: string) => {
    // A label cannot introduce its own approval line or change the reading order of the terms.
    if (/[\p{Cc}\p{Zl}\p{Zp}\p{Bidi_Control}]/u.test(label)) return false;
    const key = visibleName(label);
    return key !== "" && !rawKeys.some((id) => key.includes(id));
  };
  const denyOnly = identities.some((item) => !printable(item.label)) || !printable(artifact.name);
  const file = printable(artifact.name) ? artifact.name : t`Unnamed file`;
  const version = String(artifact.version);
  const currency = amount.currency;
  const target = printable(destination.label) ? destination.label : t`Unnamed destination`;
  const lines = [t`To ${target}`];
  if (impact.kind === "recipients") {
    const names = recipients
      .map((r) => (printable(r.label) ? r.label : t`Unnamed recipient`))
      .join(", ");
    lines.push(t`Recipients ${names}`);
  }
  lines.push(
    t`${file}, version ${version}`,
    t`Cost ${price} ${currency}`,
    reversible ? t`Can be undone` : t`Cannot be undone`,
  );
  if (includeExpiry) {
    const when = new Date(expiresAt).toLocaleString(i18n.locale || "en");
    lines.push(t`Expires ${when}`);
  }
  if (denyOnly)
    lines.push(
      t`You can decline this request. Ask for a new one with readable names to approve it.`,
    );
  return { text: lines.join("\n"), denyOnly };
}

function waitingText(item: GoalWait): string {
  switch (item.kind) {
    case "approval": {
      const preview = goalApprovalPresentation(item)?.text;
      return preview ? t`Awaiting approval: ${preview}` : t`Approval details unavailable`;
    }
    case "clarify":
      return item.question;
    case "uncertain":
      return item.lastEvidence || t`Check whether the action completed`;
    default:
      return item.detail;
  }
}

export function goalDetailLines(goal: GoalView): string[] {
  const delivery = {
    silent: t`No notification requested`,
    pending: t`Delivery pending`,
    deferred: t`Delivery deferred`,
    sending: t`Sending…`,
    accepted: t`Accepted for delivery`,
    confirmed: t`Delivery confirmed`,
    uncertain: t`Delivery unconfirmed`,
    failed: t`Delivery failed`,
    cancelled: t`Delivery cancelled`,
  };
  const next = goal.upcoming && new Date(goal.upcoming.at);
  const nextTime =
    next && Number.isFinite(next.getTime()) && goal.upcoming
      ? next.toLocaleString(i18n.locale, {
          timeZone: goal.upcoming.timezone,
          timeZoneName: "short",
        })
      : null;
  return Array.from(
    new Set(
      [
        ...goal.waiting.map(waitingText),
        goal.lastProgress?.summary,
        goal.latestResult?.title,
        goal.delivery && delivery[goal.delivery],
        nextTime && t`Next check: ${nextTime}`,
      ].filter((text): text is string => Boolean(text)),
    ),
  );
}

export function pendingGoalChatNotice() {
  return t`Review this request in Goals.`;
}

/** Chat has no authority to approve a goal action. */
export function goalChatNotice(ask: Extract<MessageBlock, { kind: "ask" }>) {
  if (ask.status !== "answered") return pendingGoalChatNotice();
  if (ask.expired) return t`This goal request expired.`;
  if (ask.answer === "allow") return t`Approved in Goals`;
  if (ask.answer === "deny") return t`Declined in Goals`;
  return t`This goal request is closed.`;
}
