import type { GoalRefreshScope } from "@rakazo/core";
import { useEffect, useRef, useSyncExternalStore } from "react";
import { currentApiBase, selectedSpaceId, subscribeSpaceSelection } from "../api/api";
import type { MobileGoalRefresh, MobileGoalSession } from "../api/api-live";
import { syncMobileGoals } from "../api/api-live";
import { useGoalSignals } from "../api/roster-signals";
import { currentSessionAccountGeneration, subscribeSessionGeneration } from "../api/session";
import { currentForeground, useAppForeground } from "../platform/app-foreground";

/** The identity a mobile goal read serves now: the selected Space, server and account. */
export function currentMobileGoalSession(): MobileGoalSession {
  const space = selectedSpaceId();
  if (!space) return null;
  return { server: currentApiBase(), login: String(currentSessionAccountGeneration()), space };
}

/** The identity as one string, so only a real change of Space, server or account re-renders. */
function currentIdentityKey(): string {
  const session = currentMobileGoalSession();
  return session ? `${session.server}\n${session.login}\n${session.space}` : "";
}

function subscribeIdentity(listener: () => void): () => void {
  const unfollowSpace = subscribeSpaceSelection(listener);
  const unfollowSession = subscribeSessionGeneration(listener);
  return () => {
    unfollowSpace();
    unfollowSession();
  };
}

/** The policy is told only whether the app is on screen; only a real background pauses goal work. */
const currentAppState = (): string => (currentForeground() ? "active" : "background");

type GoalSyncOptions = {
  read: (scope: GoalRefreshScope, signal: AbortSignal) => Promise<unknown>;
  clear: (scope: GoalRefreshScope) => void;
  enabled?: boolean;
};

/** Does what the policy asks for now; a read that ends asks again, and an aborted read ends there. */
function execute(refresh: MobileGoalRefresh, options: GoalSyncOptions): void {
  if (!refresh) return;
  if (refresh.kind === "clear") {
    options.clear(refresh.scope);
    return;
  }
  if (refresh.replaces !== null) options.clear(refresh.replaces);
  const { scope, signal, done } = refresh;
  const ended = () => {
    if (!signal.aborted) execute(done(), options);
  };
  void options.read(scope, signal).then(ended, ended);
}

/**
 * Keeps the mobile goals current while enabled: the policy is asked when the app comes to the
 * foreground, when the Space, server or account changes, and on each goals frame the live
 * stream delivers. Nothing reads in the background. Disabling or unmounting cancels the read in
 * flight, so one screen owns the sync at a time.
 */
export function useMobileGoalSync(options: GoalSyncOptions): void {
  const enabled = options.enabled ?? true;
  const identity = useSyncExternalStore(subscribeIdentity, currentIdentityKey, currentIdentityKey);
  const foreground = useAppForeground();
  const optionsRef = useRef(options);
  optionsRef.current = options;

  useEffect(() => {
    if (!enabled) return;
    const session = identity === "" ? null : currentMobileGoalSession();
    execute(syncMobileGoals(session, currentAppState(), null), optionsRef.current);
  }, [enabled, identity, foreground]);

  // Without an identity to serve, the policy only clears what the last one left on screen.
  useEffect(() => {
    if (!enabled) execute(syncMobileGoals(null, currentAppState(), null), optionsRef.current);
  }, [enabled]);

  // Nobody is left to show a read once this unmounts, so the one in flight ends here.
  useEffect(
    () => () => execute(syncMobileGoals(null, currentAppState(), null), optionsRef.current),
    [],
  );

  useGoalSignals(
    (goal) =>
      execute(
        syncMobileGoals(currentMobileGoalSession(), currentAppState(), goal),
        optionsRef.current,
      ),
    enabled,
  );
}
