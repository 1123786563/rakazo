import { i18n } from "@lingui/core";
import { t } from "@lingui/core/macro";
import type { GoalView, GoalWait } from "@rakazo/contracts";

function waitingText(item: GoalWait): string {
  switch (item.kind) {
    case "approval":
      return t`Awaiting approval: ${item.preview}`;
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
