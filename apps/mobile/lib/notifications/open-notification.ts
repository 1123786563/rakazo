import { t } from "@lingui/core/macro";
import { bestEffort } from "@rakazo/logging/best-effort";
import * as Notifications from "expo-notifications";
import { router, useNavigationContainerRef } from "expo-router";
import { CommonActions } from "expo-router/react-navigation";
import { useEffect } from "react";
import type { Alert } from "react-native";
import { currentSessionGeneration, snapshotSessionToken } from "../api/session";
import { errorText } from "../api/user-error";
import { replaceWithSignIn } from "../auth/auth-routing";
import type { IdentityConfirmationDeps } from "../auth/identity-confirmation";
import { confirmIdentityOnDevice, NEW_CODE } from "../auth/identity-confirmation";
import { findChatStack } from "../navigation/chat-stack";
import { closeSettingsSheet } from "../settings/settings-sheet";
import type { NotificationRoute } from "./notification-open";
import {
  notificationResponseRoute,
  notifyNotificationThreadOpened,
  openGoalNotification,
  threadRouteId,
} from "./notification-open";

// A retryable response keeps the session generation from its first attempt.
const responseStates = new Map<string, number | "claimed">();

// The goal a signed-out tap promised to open once a session exists again.
let pendingGoal: { goalId: string; spaceId: string } | null = null;

// The identity confirmation a goal tap is waiting on, so a second tap cannot stack a prompt.
let identityConfirmation: Promise<boolean> | null = null;

type NotificationNavigation = Pick<
  ReturnType<typeof useNavigationContainerRef>,
  "dispatch" | "getRootState"
>;

type GoalTarget = { goalId: string; spaceId: string };

// Screens a notification may replace. Settings is closed for a notification either way.
const replaceableScreens = new Set(["index", "thread", "group-thread", "(settings)"]);

/** Opens the chat with the chat list under it, so Back returns to the list. Any other screen
 * in the stack (an editor, the share picker) stays, and the chat opens above it. */
function openNotificationThread(navigation: NotificationNavigation, target: NotificationRoute) {
  const stack = findChatStack(navigation.getRootState());
  if (!stack || stack.routes.some((route) => !replaceableScreens.has(route.name))) {
    closeSettingsSheet();
    router.push(target, {
      dangerouslySingular: threadRouteId,
      ...(!stack ? { withAnchor: true } : {}),
    });
    notifyNotificationThreadOpened(target);
    return;
  }

  const name = target.pathname.slice(1);
  const id = threadRouteId(name, target.params);
  const chat = stack.routes.findLast(
    (route) => route.name === name && threadRouteId(route.name, { ...route.params }) === id,
  );
  const inbox = stack.routes.find((route) => route.name === "index") ?? { name: "index" };
  // Keep the open chat's route key so a new delivery keeps the mounted screen and scroll.
  navigation.dispatch({
    ...CommonActions.reset({
      ...stack,
      index: 1,
      routes: [inbox, { ...chat, name, params: target.params }],
    }),
    target: stack.key,
  });
  notifyNotificationThreadOpened(target);
}

// Loaded on demand: the API client pulls in the native notification module, which these tests
// and the sign-in routes do not load.
async function selectedSpaceIdForNotification(): Promise<string | null> {
  const { selectedSpaceId } = await import("../api/api");
  return selectedSpaceId();
}

/** Expo's request identifier is the scheduled request. These pushes use the
 * thread id for that value, so a later delivery of the same thread shares it.
 * Legacy pushes without a delivery id can still be distinguished by their Expo delivery date. */
function occurrenceKey(response: Notifications.NotificationResponse): string | null {
  const identifier = response.notification.request.identifier;
  if (!identifier) return null;
  const data = response.notification.request.content.data;
  const deliveryId =
    data && typeof data === "object" && !Array.isArray(data)
      ? (data as Record<string, unknown>).deliveryId
      : undefined;
  const occurrence = typeof deliveryId === "string" ? deliveryId.trim() : "";
  if (occurrence) return JSON.stringify([identifier, "deliveryId", occurrence]);
  const { date } = response.notification;
  if (Number.isFinite(date) && date > 0) return JSON.stringify([identifier, "date", date]);
  return JSON.stringify([identifier]);
}

function clearNotificationResponseIfCurrent(key: string): void {
  const last = Notifications.getLastNotificationResponse();
  if (last && key === occurrenceKey(last)) Notifications.clearLastNotificationResponse();
}

/** Asks the vault's confirmation questions through system dialogs. `Alert.prompt` is iOS-only,
 * so on Android an ask resolves null: the goal stays closed and the session stays signed in. */
export function goalIdentityPrompts(
  alert: Pick<typeof Alert, "alert"> & Partial<Pick<typeof Alert, "prompt">>,
): Pick<IdentityConfirmationDeps, "ask" | "choose"> {
  const title = t`Confirm it's you`;
  return {
    choose: (methods) =>
      new Promise((resolve) => {
        alert.alert(
          title,
          undefined,
          [
            ...methods.map((method) => ({
              text: method === "sso" ? t`Sign in again` : t`Email me a code`,
              onPress: () => resolve(method),
            })),
            { text: t`Cancel`, style: "cancel" as const, onPress: () => resolve(null) },
          ],
          { cancelable: true, onDismiss: () => resolve(null) },
        );
      }),
    ask: (kind, error) =>
      new Promise((resolve) => {
        if (typeof alert.prompt !== "function") {
          resolve(null);
          return;
        }
        alert.prompt(
          title,
          error ?? undefined,
          [
            { text: t`Cancel`, style: "cancel" as const, onPress: () => resolve(null) },
            ...(kind === "code"
              ? [{ text: t`Email me a code`, onPress: () => resolve(NEW_CODE) }]
              : []),
            { text: t`Continue`, onPress: (entered?: string) => resolve(entered ?? null) },
          ],
          kind === "password" ? "secure-text" : "plain-text",
          "",
          kind === "code" ? "number-pad" : undefined,
        );
      }),
  };
}

/** Production identity-confirmation wiring. Everything loads on demand: the auth API client,
 * SSO, and react-native's Alert only once a prompt is really about to appear. */
function confirmGoalIdentity(): IdentityConfirmationDeps {
  let prompts: Pick<IdentityConfirmationDeps, "ask" | "choose"> | undefined;
  const loadPrompts = async () => {
    prompts ??= goalIdentityPrompts((await import("react-native")).Alert);
    return prompts;
  };
  return {
    fetchAccountSecurity: async () => (await import("../auth/api-auth")).fetchAccountSecurity(),
    confirmIdentity: async (proof) => {
      await (await import("../auth/api-auth")).confirmIdentity(proof);
    },
    requestIdentityCode: async () => {
      await (await import("../auth/api-auth")).requestIdentityCode();
    },
    reauthenticate: async () => (await import("../auth/sso")).continueWithSso("reauthenticate"),
    choose: async (methods) => (await loadPrompts()).choose(methods),
    ask: async (kind, error) => (await loadPrompts()).ask(kind, error),
    errorText: (error) => errorText(error, t`Could not continue`),
  };
}

// At most one confirmation runs at a time: a second goal tap while one is open gets false.
function confirmGoalIdentityOnce(): Promise<boolean> {
  const inFlight = identityConfirmation;
  if (inFlight) return Promise.resolve(false);
  const confirmation = confirmIdentityOnDevice(confirmGoalIdentity());
  identityConfirmation = confirmation;
  return confirmation.finally(() => {
    if (identityConfirmation === confirmation) identityConfirmation = null;
  });
}

/** Opens a goal's screen for a session that is still signed in, switching to the goal's Space
 * first when the app sits elsewhere. False — nothing opened — when the session is gone or the
 * Space is out of reach. SSO may have rotated the session, so this checks only that one still
 * exists, not which generation it is. */
async function openGoalInSpace(goal: GoalTarget): Promise<boolean> {
  const session = await snapshotSessionToken().catch(() => "rejected" as const);
  if (session === "rejected") return false;
  if (!session.ok || !session.value) return false;
  const liveSpace =
    (await bestEffort(
      "read the selected Space for a goal notification",
      selectedSpaceIdForNotification(),
    )) ?? null;
  if (liveSpace !== goal.spaceId) {
    const { selectSpaceAcrossOrganizations } = await import("../spaces/organizations");
    const switched = await bestEffort(
      "switch to the goal's Space for a notification",
      selectSpaceAcrossOrganizations(goal.spaceId),
    );
    if (switched !== true) return false;
  }
  router.navigate({ pathname: "/", params: { goalId: goal.goalId, spaceId: goal.spaceId } });
  return true;
}

/** Opens the goal a signed-out tap remembered, once a session exists again. The notification
 * hook calls this on every navigation state change; false means nothing to open or nobody is
 * signed in yet — the remembered goal stays. */
export async function openPendingGoal(): Promise<boolean> {
  const goal = pendingGoal;
  if (!goal) return false;
  const session = await snapshotSessionToken().catch(() => "rejected" as const);
  if (pendingGoal !== goal || session === "rejected") return false;
  if (!session.ok || !session.value) return false;
  pendingGoal = null;
  return (
    (await bestEffort("open the goal remembered from sign-out", openGoalInSpace(goal))) === true
  );
}

export async function openNotificationResponse(
  response: Notifications.NotificationResponse | null | undefined,
  navigation: NotificationNavigation,
): Promise<boolean> {
  if (!response) return false;
  const key = occurrenceKey(response);
  if (!key) return false;
  const previous = responseStates.get(key);
  if (previous === "claimed") return false;
  const target = notificationResponseRoute(response, Notifications.DEFAULT_ACTION_IDENTIFIER);
  const data = response.notification.request.content.data;
  const signedOutDecision = openGoalNotification(data, null);
  const isGoalTap =
    response.actionIdentifier === Notifications.DEFAULT_ACTION_IDENTIFIER &&
    signedOutDecision.action !== "ignore";
  if (!target && !isGoalTap) return false;
  // Claim before the session read so a cold-start hook and the tap listener
  // cannot both open the same response.
  const currentGeneration = currentSessionGeneration();
  const generation = previous ?? currentGeneration;
  responseStates.set(key, "claimed");
  try {
    const session =
      generation === currentGeneration
        ? await snapshotSessionToken().catch(() => "rejected" as const)
        : null;
    if (session === null || generation !== currentSessionGeneration()) {
      // Consume this delivery so a second callback cannot open it in the replacement session.
      clearNotificationResponseIfCurrent(key);
      return false;
    }
    if (session === "rejected") {
      console.warn("The session read unexpectedly failed for a notification tap");
      responseStates.set(key, generation);
      return false;
    }
    if (!session.ok || !session.value) {
      // Only a confirmed sign-out clears the tap. An unreadable session can retry.
      if (session.ok) {
        if (signedOutDecision.action === "reauthenticate") {
          // Remember where the tap was headed; opening it waits for the next sign-in.
          pendingGoal = { goalId: signedOutDecision.goalId, spaceId: signedOutDecision.spaceId };
          replaceWithSignIn();
        }
        clearNotificationResponseIfCurrent(key);
        responseStates.delete(key);
      } else {
        console.warn("Could not read the session for a notification tap");
        responseStates.set(key, generation);
      }
      return false;
    }
    if (isGoalTap) {
      const spaceId =
        (await bestEffort(
          "read the selected Space for a goal notification",
          selectedSpaceIdForNotification(),
        )) ?? null;
      const decision = openGoalNotification(data, { spaceId });
      if (decision.action === "navigate") {
        // Re-check the session before navigating: a token rotation while the Space was read
        // consumes this tap instead of opening the goal in the replacement session.
        if (generation !== currentSessionGeneration()) {
          clearNotificationResponseIfCurrent(key);
          return false;
        }
        router.navigate({
          pathname: "/",
          params: { goalId: decision.goalId, spaceId: decision.spaceId },
        });
      } else if (decision.action === "reauthenticate") {
        // Another Space, or an unknown one: confirm it is still the signed-in person. The
        // session is never ended here; the goal opens only after a confirmed identity.
        const goal = { goalId: decision.goalId, spaceId: decision.spaceId };
        const confirmed = await bestEffort(
          "confirm the identity for a goal notification",
          confirmGoalIdentityOnce(),
        );
        const opened =
          confirmed === true &&
          (await bestEffort("open the goal after identity confirmation", openGoalInSpace(goal))) ===
            true;
        if (!opened) {
          // Consumed, but a later tap can try again from the start.
          clearNotificationResponseIfCurrent(key);
          responseStates.delete(key);
          return false;
        }
      } else {
        return false;
      }
    } else if (target) {
      openNotificationThread(navigation, target);
    } else {
      return false;
    }
  } catch {
    if (generation === currentSessionGeneration()) responseStates.set(key, generation);
    return false;
  }
  try {
    clearNotificationResponseIfCurrent(key);
  } catch {
    // Navigation succeeded. A native cleanup failure must not reopen the same tap.
  }
  return true;
}

/** Opens the thread for a notification tap, including the tap that cold-started the app. */
export function useNotificationResponses(enabled: boolean): void {
  const navigation = useNavigationContainerRef();
  const lastResponse = Notifications.useLastNotificationResponse();

  useEffect(() => {
    if (!enabled) return;
    const subscription = Notifications.addNotificationResponseReceivedListener((response) => {
      void openNotificationResponse(response, navigation);
    });
    return () => subscription.remove();
  }, [enabled, navigation]);

  useEffect(() => {
    if (!enabled || !lastResponse) return;
    void openNotificationResponse(lastResponse, navigation);
  }, [enabled, lastResponse, navigation]);

  // replaceWithSignIn and sign-in's own screen change both fire this, so a goal a signed-out
  // tap remembered opens as soon as a session exists. Without one it returns immediately.
  useEffect(() => {
    if (!enabled) return;
    const stop = navigation.addListener("state", () => {
      void openPendingGoal();
    });
    return () => stop();
  }, [enabled, navigation]);
}
