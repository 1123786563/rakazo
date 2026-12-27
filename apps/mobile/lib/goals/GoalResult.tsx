import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import type { GoalView } from "@rakazo/contracts";
import { useRef, useState, useSyncExternalStore } from "react";
import { NativeActionButton } from "../../components/native/native-action-button";
import { SettingsGroup, SettingsRow } from "../../components/settings/settings-group";
import { currentSessionAccountGeneration, subscribeSessionGeneration } from "../api/session";

/** What an explicit intent acts on: the goal and the result version the projection authorized. */
export type GoalResultTarget = { goalId: string; version: string };

/** The native route that opened this result: a row in the goal list, a notification or a saved link. */
export type GoalResultRoute = {
  /** The goal the route names. An old link keeps the goal it was made for. */
  goalId: string;
  /**
   * The user chose to read the result. The host opens the authorized artifact through native
   * navigation and raises this account's read position for the version; each is authorized anew.
   * Reading a version never proves it was delivered.
   */
  read: (target: GoalResultTarget) => void;
  /**
   * Asks the server to check the channel for the receipt of an unknown send. It never resends.
   * The entry stays busy until the returned promise settles, for as long as this detail is
   * mounted; the host reports a failed check.
   */
  review: (target: GoalResultTarget) => Promise<void>;
  /** Native navigation to the goal's history. */
  openHistory: (target: { goalId: string }) => void;
};

/**
 * The result the server authorized for one signed-in account, and where that account's reading
 * stands. Built from the readGoal projection (GoalView), which proves delivery from the
 * recipient's receipt for this result version only.
 */
export type VisibleGoalResult = {
  /** Value of currentSessionAccountGeneration() when the projection was read. */
  account: number;
  /** The server's authorized projection of the goal. */
  view: GoalView;
  /** The newest result version this account has read, or null. It never proves delivery. */
  readVersion: string | null;
  /** Whether this device allows push notifications. The result stays reachable without it. */
  pushEnabled: boolean;
};

/**
 * How far the result is known to have got. Only a confirmed receipt reads as delivered; the names
 * follow the shared result model (TASK-0147) so integration can take its state as it is.
 */
export type GoalResultState = "saved" | "accepted" | "confirmed" | "unknown";

/** An explicit intent the detail offers: reading the result or checking an unknown send. */
export type GoalResultIntent = "read" | "review";

/** What the detail may show for this route, projection and account. */
export type GoalResultOffer = {
  readonly result: NonNullable<GoalView["latestResult"]>;
  readonly state: GoalResultState;
  readonly intents: readonly GoalResultIntent[];
};

/** Maps the projection's proved delivery onto how far the result is known to have got. */
export function goalResultState(delivery: GoalView["delivery"]): GoalResultState {
  switch (delivery) {
    case "confirmed":
      return "confirmed";
    case "accepted":
      return "accepted";
    case "uncertain":
      return "unknown";
    default:
      return "saved";
  }
}

/**
 * What the detail offers for this route and projection, or null when nothing may be shown: no
 * authorized projection (revoked or not found), one read under another account, one for another
 * goal, or a goal with no stored result yet. Nothing from an earlier projection is kept.
 */
export function goalResultOffer(
  route: Pick<GoalResultRoute, "goalId">,
  visibleResult: VisibleGoalResult | null | undefined,
  account: number,
): GoalResultOffer | null {
  if (visibleResult === null || visibleResult === undefined) return null;
  if (visibleResult.account !== account) return null;
  if (visibleResult.view.id !== route.goalId) return null;
  const result = visibleResult.view.latestResult;
  if (result === null) return null;
  const state = goalResultState(visibleResult.view.delivery);
  const intents: GoalResultIntent[] = [];
  if (result.artifactRef !== null) intents.push("read");
  if (state === "unknown" && visibleResult.view.allowedCommands.includes("review")) {
    intents.push("review");
  }
  return { result, state, intents };
}

export type GoalResultProps = {
  nativeRoute:
    | GoalResultRoute
    | (Pick<GoalResultRoute, "goalId" | "openHistory"> & {
        markRead: (target: GoalResultTarget) => void;
        review?: GoalResultRoute["review"];
        preview: string | null;
        togglePreview: () => void;
        busy: boolean;
      });
  /** Absent or null when the server authorized no result, such as after a revocation. */
  visibleResult?: VisibleGoalResult | null;
};

/** A check in flight: the view it belongs to and the host's promise. */
type PendingCheck = {
  readonly key: string;
  readonly promise: Promise<void>;
};

/** Native detail of a goal result: read it, see how far its delivery got, check an unknown send. */
export function GoalResult({ nativeRoute, visibleResult }: GoalResultProps) {
  const { t } = useLingui();
  const account = useSyncExternalStore(subscribeSessionGeneration, currentSessionAccountGeneration);
  const offer = goalResultOffer(nativeRoute, visibleResult, account);
  const viewKey =
    offer === null ? null : `${account}:${nativeRoute.goalId}:${offer.result.version}`;
  const [checking, setChecking] = useState<readonly PendingCheck[]>([]);
  const checks = useRef<readonly PendingCheck[]>([]);
  if (offer === null || visibleResult === null || visibleResult === undefined) return null;
  const { result, state, intents } = offer;
  const { view } = visibleResult;
  const { budget } = view;
  const canRead = "read" in nativeRoute && intents.includes("read");
  const canReview = nativeRoute.review && intents.includes("review");
  // Each check belongs to the view it started on: another view's check never ends it, and a
  // settlement removes only its own.
  const busy = checking.some((check) => check.key === viewKey);
  const stateLabel: Record<GoalResultState, string> = {
    saved: t`Saved`,
    accepted: t`Received`,
    confirmed: t`Delivered`,
    unknown: t`Needs check`,
  };
  function checkDelivery() {
    if (viewKey === null || !nativeRoute.review || ("busy" in nativeRoute && nativeRoute.busy))
      return;
    if (checks.current.some((check) => check.key === viewKey)) return;
    const promise = Promise.resolve(
      nativeRoute.review({ goalId: nativeRoute.goalId, version: result.version }),
    );
    const started = [...checks.current, { key: viewKey, promise }];
    checks.current = started;
    setChecking(started);
    const settle = () => {
      const settled = checks.current.filter((check) => check.promise !== promise);
      checks.current = settled;
      setChecking(settled);
    };
    void promise.then(settle, settle);
  }
  return (
    <>
      <SettingsGroup label={t`Result`}>
        <SettingsRow
          title={result.title}
          value={t`Version ${result.version}`}
          chevron={canRead ? "right" : undefined}
          onPress={
            canRead
              ? () => nativeRoute.read({ goalId: nativeRoute.goalId, version: result.version })
              : undefined
          }
        />
        {"preview" in nativeRoute && intents.includes("read") && (
          <SettingsRow
            title={nativeRoute.preview === null ? t`Preview attachment` : t`Hide preview`}
            onPress={nativeRoute.togglePreview}
            disabled={nativeRoute.busy}
          />
        )}
        {"preview" in nativeRoute && nativeRoute.preview !== null && (
          <SettingsRow title={nativeRoute.preview || t`Empty attachment`} />
        )}
        {"markRead" in nativeRoute && visibleResult.readVersion !== result.version && (
          <SettingsRow
            title={t`Mark as read`}
            disabled={nativeRoute.busy}
            onPress={() => nativeRoute.markRead({ goalId: view.id, version: result.version })}
          />
        )}
        <SettingsRow title={t`Delivery`} value={stateLabel[state]} />
        <SettingsRow
          title={t`Budget`}
          value={t`${budget.spent} of ${budget.cap} ${budget.unit}`}
          detail={
            budget.unknownCalls > 0
              ? t`${plural(budget.unknownCalls, {
                  one: "# call of unknown cost",
                  other: "# calls of unknown cost",
                })}`
              : undefined
          }
        />
        <SettingsRow
          title={t`History`}
          chevron="right"
          onPress={() => nativeRoute.openHistory({ goalId: nativeRoute.goalId })}
        />
      </SettingsGroup>
      {canReview ? (
        <NativeActionButton
          label={t`Check delivery`}
          busy={busy}
          disabled={"busy" in nativeRoute && nativeRoute.busy}
          onPress={checkDelivery}
        />
      ) : null}
    </>
  );
}
