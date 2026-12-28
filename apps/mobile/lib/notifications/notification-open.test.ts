// @vitest-environment jsdom

import { deferred, flush } from "@rakazo/core/test-async";
import type { NavigationState } from "expo-router/react-navigation";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("expo-notifications", () => ({
  DEFAULT_ACTION_IDENTIFIER: "expo.modules.notifications.actions.DEFAULT",
  addNotificationResponseReceivedListener: vi.fn(),
  clearLastNotificationResponse: vi.fn(),
  getLastNotificationResponse: vi.fn(),
  useLastNotificationResponse: vi.fn(),
}));
vi.mock("expo-router/react-navigation", () => ({
  CommonActions: { reset: (payload: unknown) => ({ type: "RESET", payload }) },
}));
vi.mock("../api/session", () => ({
  clearSessionToken: vi.fn(async () => true),
  currentSessionGeneration: vi.fn(() => 1),
  loadVerifiedScope: vi.fn(async () => null),
  saveVerifiedScope: vi.fn(async () => undefined),
  snapshotSessionToken: vi.fn(),
}));
vi.mock("../api/api", () => ({
  selectedSpaceId: vi.fn(),
}));
vi.mock("../auth/identity-confirmation", () => ({
  NEW_CODE: Symbol("new code"),
  confirmIdentityOnDevice: vi.fn(async () => true),
}));
vi.mock("../auth/api-auth", () => ({
  confirmIdentity: vi.fn(async () => undefined),
  fetchAccountSecurity: vi.fn(),
  requestIdentityCode: vi.fn(async () => undefined),
}));
vi.mock("../auth/sso", () => ({
  continueWithSso: vi.fn(async () => true),
}));
vi.mock("../spaces/organizations", () => ({
  selectSpaceAcrossOrganizations: vi.fn(async () => true),
}));

import type { AccountSecurity } from "@rakazo/contracts";
import * as Notifications from "expo-notifications";
import { router, useNavigationContainerRef } from "expo-router";
import { act, createElement } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import type { Alert } from "react-native";
import type { Mock } from "vitest";
import { selectedSpaceId } from "../api/api";
import {
  clearSessionToken,
  currentSessionGeneration,
  loadVerifiedScope,
  snapshotSessionToken,
} from "../api/session";
import { confirmIdentity, fetchAccountSecurity, requestIdentityCode } from "../auth/api-auth";
import type { IdentityConfirmationDeps } from "../auth/identity-confirmation";
import { confirmIdentityOnDevice, NEW_CODE } from "../auth/identity-confirmation";
import { continueWithSso } from "../auth/sso";
import { selectSpaceAcrossOrganizations } from "../spaces/organizations";
import type { GoalNotificationOpen, GoalNotificationSession } from "./notification-open.js";
import {
  notificationOpenTarget,
  notificationOpenTargetFromLink,
  notificationResponseRoute,
  onNotificationThreadOpened,
  openGoalNotification,
  threadRouteId,
  threadRouteSpaceOnFocus,
  threadSpaceRequest,
  threadSpaceSwitchResult,
} from "./notification-open.js";
import {
  goalIdentityPrompts,
  openPendingGoal,
  openNotificationResponse as openResponse,
  useNotificationResponses,
} from "./open-notification";

const DEFAULT_ACTION = "expo.modules.notifications.actions.DEFAULT";

describe("thread route identity", () => {
  it("reuses a chat screen for the same bot or group", () => {
    expect(threadRouteId("thread", { botId: "bot-1", name: "Ada" })).toBe(
      threadRouteId("thread", { botId: "bot-1", threadId: "thread-1", spaceId: "space-1" }),
    );
    expect(threadRouteId("group-thread", { botId: "bot-1", groupId: "group-1" })).toBe(
      threadRouteId("group-thread", { botId: "bot-2", groupId: "group-1" }),
    );
  });

  it("keeps different bots and group chats distinct", () => {
    const bot = threadRouteId("thread", { botId: "bot-1" });
    expect(bot).not.toBe(threadRouteId("thread", { botId: "bot-2" }));
    expect(bot).not.toBe(threadRouteId("group-thread", { botId: "bot-1", groupId: "group-1" }));
  });

  it("does not assign an identity without a bot or group", () => {
    expect(threadRouteId("thread", {})).toBeUndefined();
    expect(threadRouteId("thread", { botId: "" })).toBeUndefined();
    expect(threadRouteId("thread", { botId: ["bot-1", "bot-2"] })).toBeUndefined();
  });
});

describe("notification tap routing", () => {
  it("opens the bot thread from an Expo push payload", () => {
    expect(
      notificationOpenTarget({
        kind: "completion",
        botId: "bot-1",
        threadId: "thread-1",
      }),
    ).toEqual({
      pathname: "/thread",
      params: { botId: "bot-1", threadId: "thread-1" },
    });
  });

  it("keeps the space and the exact thread when the payload has them", () => {
    expect(
      notificationOpenTarget({
        kind: "completion",
        botId: "bot-1",
        threadId: "thread-9",
        spaceId: "space-2",
      }),
    ).toEqual({
      pathname: "/thread",
      params: { botId: "bot-1", threadId: "thread-9", spaceId: "space-2" },
    });
  });

  it("opens the group thread when the run belongs to a group", () => {
    expect(
      notificationOpenTarget({
        kind: "completion",
        botId: "bot-1",
        groupId: "group-1",
        threadId: "thread-9",
        spaceId: "space-2",
      }),
    ).toEqual({
      pathname: "/group-thread",
      params: { groupId: "group-1", threadId: "thread-9", spaceId: "space-2" },
    });
  });

  it("reads the Android notification extra keys", () => {
    expect(
      notificationOpenTarget({
        "rakazo.botId": "bot-1",
        "rakazo.threadId": "thread-9",
        "rakazo.spaceId": "space-2",
      }),
    ).toEqual({
      pathname: "/thread",
      params: { botId: "bot-1", threadId: "thread-9", spaceId: "space-2" },
    });
  });

  it("opens the thread named by an Android deep link, including its thread id", () => {
    expect(
      notificationOpenTargetFromLink(
        "rakazo://thread?botId=bot-1&name=Ada%20Lovelace&spaceId=space-2&threadId=thread-9",
      ),
    ).toEqual({
      pathname: "/thread",
      params: {
        botId: "bot-1",
        name: "Ada Lovelace",
        spaceId: "space-2",
        threadId: "thread-9",
      },
    });
    expect(
      notificationOpenTargetFromLink(
        "rakazo://group-thread?groupId=group-1&name=Squad&spaceId=space-2&threadId=thread-9",
      ),
    ).toEqual({
      pathname: "/group-thread",
      params: { groupId: "group-1", name: "Squad", spaceId: "space-2", threadId: "thread-9" },
    });
  });

  it("ignores taps that do not name a bot or group", () => {
    expect(notificationOpenTarget(null)).toBeNull();
    expect(notificationOpenTarget({ kind: "completion" })).toBeNull();
    expect(notificationOpenTargetFromLink("https://example.com/thread?botId=bot-1")).toBeNull();
    expect(notificationOpenTargetFromLink("rakazo://account")).toBeNull();
    expect(notificationOpenTargetFromLink("not a url")).toBeNull();
  });

  it("routes only the default tap, which is how a notification opens the app", () => {
    const response = {
      actionIdentifier: DEFAULT_ACTION,
      notification: {
        request: {
          content: { data: { botId: "bot-1", threadId: "thread-1", spaceId: "space-2" } },
        },
      },
    };
    expect(notificationResponseRoute(response, DEFAULT_ACTION)).toEqual({
      pathname: "/thread",
      params: { botId: "bot-1", threadId: "thread-1", spaceId: "space-2" },
    });
    expect(
      notificationResponseRoute({ ...response, actionIdentifier: "dismiss" }, DEFAULT_ACTION),
    ).toBeNull();
  });
});

describe("notification space switch", () => {
  it("shows the thread when the notification is already in the selected space", () => {
    expect(threadSpaceRequest(undefined, "space-1")).toEqual({ action: "show" });
    expect(threadSpaceRequest("space-1", "space-1")).toEqual({ action: "show" });
    expect(threadSpaceRequest(["space-1"], "space-1")).toEqual({ action: "show" });
  });

  it("switches when the notification names a different space", () => {
    expect(threadSpaceRequest("space-2", "space-1")).toEqual({
      action: "switch",
      spaceId: "space-2",
    });
    expect(threadSpaceRequest("space-2", null)).toEqual({ action: "switch", spaceId: "space-2" });
  });

  it("does not pretend a broken space id can be selected", () => {
    expect(threadSpaceRequest("", "space-1")).toEqual({ action: "unavailable" });
    expect(threadSpaceRequest(["space-1", "space-2"], "space-1")).toEqual({
      action: "unavailable",
    });
  });

  it("shows the thread only after the selected space is the one the notification asked for", () => {
    expect(threadSpaceSwitchResult("space-2", true, "space-2")).toBe("ready");
    expect(threadSpaceSwitchResult("space-2", true, "space-1")).toBe("failed");
    expect(threadSpaceSwitchResult("space-2", false, "space-2")).toBe("failed");
  });

  it("adopts the live space when a covered thread route is shown again", () => {
    const next = threadRouteSpaceOnFocus({
      focused: true,
      appliedFocus: false,
      activeSpaceId: "space-1",
      liveSpaceId: "space-2",
      switchFailed: true,
    });
    expect(next).toEqual({
      focused: true,
      appliedFocus: true,
      activeSpaceId: "space-2",
      liveSpaceId: "space-2",
      switchFailed: false,
    });
    expect(threadSpaceRequest("space-1", next.activeSpaceId)).toEqual({
      action: "switch",
      spaceId: "space-1",
    });
  });

  it("keeps showing a route that never named a space", () => {
    const next = threadRouteSpaceOnFocus({
      focused: true,
      appliedFocus: false,
      activeSpaceId: "space-1",
      liveSpaceId: "space-2",
      switchFailed: false,
    });
    expect(threadSpaceRequest(undefined, next.activeSpaceId)).toEqual({ action: "show" });
  });

  it("does not follow a space change while the route stays covered or stays visible", () => {
    const covered = threadRouteSpaceOnFocus({
      focused: false,
      appliedFocus: true,
      activeSpaceId: "space-1",
      liveSpaceId: "space-2",
      switchFailed: false,
    });
    expect(covered.activeSpaceId).toBe("space-1");
    expect(covered.appliedFocus).toBe(false);
    expect(
      threadRouteSpaceOnFocus({
        focused: true,
        appliedFocus: true,
        activeSpaceId: "space-1",
        liveSpaceId: "space-2",
        switchFailed: false,
      }).activeSpaceId,
    ).toBe("space-1");
  });
});

describe("message notification routes", () => {
  it("routes bot and group messages, including Android deep links", () => {
    expect(notificationOpenTarget({ botId: "bot-1", messageId: " msg-1 " })).toEqual({
      pathname: "/thread",
      params: { botId: "bot-1", messageId: "msg-1" },
    });
    expect(notificationOpenTarget({ groupId: "g", botId: "b", "rakazo.messageId": "m" })).toEqual({
      pathname: "/group-thread",
      params: { groupId: "g", messageId: "m" },
    });
    expect(
      notificationOpenTargetFromLink("rakazo://group-thread?groupId=g&messageId=m%2F1"),
    ).toEqual({
      pathname: "/group-thread",
      params: { groupId: "g", messageId: "m/1" },
    });
    expect(notificationOpenTarget({ botId: "b", messageId: "  " })).toEqual({
      pathname: "/thread",
      params: { botId: "b" },
    });
  });
});

describe("goal notification open", () => {
  const goalId = "goal-1";
  const spaceId = "space-1";
  const sameSpace: GoalNotificationSession = { spaceId };
  const otherSpace: GoalNotificationSession = { spaceId: "space-2" };
  const payload = { route: "goal", goalId, spaceId };
  const navigate: GoalNotificationOpen = { action: "navigate", goalId, spaceId };
  const reauthenticate: GoalNotificationOpen = { action: "reauthenticate", goalId, spaceId };
  const ignore: GoalNotificationOpen = { action: "ignore" };

  it("navigates to the goal when the session is in the goal's space", () => {
    expect(openGoalNotification(payload, sameSpace)).toEqual(navigate);
  });

  it("asks to confirm identity when nobody is signed in, still naming the target", () => {
    expect(openGoalNotification(payload, null)).toEqual(reauthenticate);
  });

  it("asks to confirm identity when the session's space is unknown or another space", () => {
    expect(openGoalNotification(payload, { spaceId: null })).toEqual(reauthenticate);
    expect(openGoalNotification(payload, otherSpace)).toEqual(reauthenticate);
  });

  it("reads the rakazo-prefixed Android extras and trims the values", () => {
    expect(
      openGoalNotification(
        {
          "rakazo.route": " goal ",
          "rakazo.goalId": ` ${goalId} `,
          "rakazo.spaceId": ` ${spaceId} `,
        },
        sameSpace,
      ),
    ).toEqual(navigate);
    expect(
      openGoalNotification(
        { route: "goal", "rakazo.goalId": goalId, "rakazo.spaceId": spaceId },
        null,
      ),
    ).toEqual(reauthenticate);
  });

  it("ignores arrays, even of one value, for the locating fields", () => {
    for (const [data, session] of [
      [{ route: ["goal"], goalId, spaceId }, sameSpace],
      [{ route: "goal", goalId: [goalId], spaceId }, sameSpace],
      [{ route: "goal", goalId, spaceId: [spaceId] }, sameSpace],
      [{ route: "goal", goalId, space: [spaceId] }, null],
      [{ "rakazo.route": ["goal"], "rakazo.goalId": [goalId], "rakazo.spaceId": [spaceId] }, null],
    ] as const) {
      expect(openGoalNotification(data, session)).toEqual(ignore);
    }
  });

  it("reads the space from the space key as well as spaceId", () => {
    expect(openGoalNotification({ route: "goal", goalId, space: spaceId }, sameSpace)).toEqual(
      navigate,
    );
    expect(openGoalNotification({ route: "goal", goalId, space: spaceId }, null)).toEqual(
      reauthenticate,
    );
  });

  it("falls back to prefixed extras when a direct field is not a string", () => {
    expect(
      openGoalNotification(
        {
          route: "goal",
          goalId: 42,
          "rakazo.goalId": goalId,
          spaceId: null,
          "rakazo.spaceId": spaceId,
        },
        sameSpace,
      ),
    ).toEqual(navigate);
    expect(
      openGoalNotification(
        { route: "goal", goalId, space: ["space-2"], "rakazo.spaceId": spaceId },
        sameSpace,
      ),
    ).toEqual(navigate);
  });

  it("prefers spaceId over space when both are present", () => {
    expect(
      openGoalNotification({ route: "goal", goalId, spaceId, space: "space-2" }, sameSpace),
    ).toEqual(navigate);
    expect(
      openGoalNotification({ route: "goal", goalId, spaceId, space: "space-2" }, otherSpace),
    ).toEqual(reauthenticate);
    expect(
      openGoalNotification({ route: "goal", goalId, spaceId: "  ", space: spaceId }, sameSpace),
    ).toEqual(navigate);
  });

  it("ignores anything that is not a plain object", () => {
    for (const data of [
      null,
      undefined,
      "goal",
      42,
      true,
      [payload],
      [payload, payload],
      Object.assign([], payload),
      Object.assign(["goal"], payload),
      Object.assign(() => undefined, payload),
    ]) {
      expect(openGoalNotification(data, sameSpace)).toEqual(ignore);
      expect(openGoalNotification(data, null)).toEqual(ignore);
    }
  });

  it("ignores payloads whose route is not exactly the goal protocol", () => {
    const routes = [
      undefined,
      "",
      "   ",
      "decision",
      "thread",
      "Goal",
      "goal-1",
      { route: "goal" },
      ["goal"],
      ["goal", "goal"],
      [],
      ["decision"],
      1,
      true,
    ];
    for (const route of routes) {
      const data = route === undefined ? { goalId, spaceId } : { route, goalId, spaceId };
      expect(openGoalNotification(data, sameSpace)).toEqual(ignore);
      expect(openGoalNotification(data, null)).toEqual(ignore);
    }
    expect(
      openGoalNotification(
        { "rakazo.route": "decision", "rakazo.goalId": goalId, "rakazo.spaceId": spaceId },
        sameSpace,
      ),
    ).toEqual(ignore);
  });

  it("ignores goal payloads without an unambiguous goal or space", () => {
    const goals = [
      undefined,
      "",
      "   ",
      ["goal-1"],
      ["goal-1", "goal-2"],
      [],
      { id: goalId },
      7,
      null,
      true,
    ];
    for (const goal of goals) {
      const data =
        goal === undefined ? { route: "goal", spaceId } : { route: "goal", goalId: goal, spaceId };
      expect(openGoalNotification(data, sameSpace)).toEqual(ignore);
      expect(openGoalNotification(data, null)).toEqual(ignore);
    }
    const spaces = [
      undefined,
      "",
      "   ",
      ["space-1"],
      ["space-1", "space-2"],
      [],
      { id: spaceId },
      7,
      null,
      true,
    ];
    for (const space of spaces) {
      expect(openGoalNotification({ route: "goal", goalId, spaceId: space }, sameSpace)).toEqual(
        ignore,
      );
      expect(openGoalNotification({ route: "goal", goalId, space }, sameSpace)).toEqual(ignore);
      expect(openGoalNotification({ route: "goal", goalId, spaceId: space }, null)).toEqual(ignore);
    }
  });

  it("ignores decision-route payloads even when they carry answer fields", () => {
    const decision = {
      route: "decision",
      goalId,
      spaceId,
      kind: "answer",
      commandId: "command-1",
      runId: "run-1",
      messageId: "message-1",
      actionId: "action-1",
      approvalVersion: "3",
      previewDigest: "digest-1",
      decision: "approve",
    };
    expect(openGoalNotification(decision, sameSpace)).toEqual(ignore);
    expect(openGoalNotification(decision, null)).toEqual(ignore);
  });

  it("never lets decision, read or display fields change the outcome or add a command", () => {
    const extras = {
      decision: "approve",
      kind: "answer",
      commandId: "command-1",
      runId: "run-1",
      messageId: "message-1",
      actionId: "action-1",
      approvalVersion: "3",
      previewDigest: "digest-1",
      markRead: true,
      command: "approve",
      action: "deny",
      expectedRevision: "4",
      resolution: "verify",
      evidenceRef: "receipt-1",
      resultVersion: "5",
      title: "Approve the refund",
      body: "A goal needs your answer",
      notificationId: "notification-1",
      taps: 3,
    };
    const extraPayload = { ...payload, ...extras };
    expect(openGoalNotification(extraPayload, sameSpace)).toEqual(
      openGoalNotification(payload, sameSpace),
    );
    expect(openGoalNotification(extraPayload, sameSpace)).toEqual(navigate);
    expect(openGoalNotification(extraPayload, null)).toEqual(openGoalNotification(payload, null));
    expect(openGoalNotification(extraPayload, otherSpace)).toEqual(
      openGoalNotification(payload, otherSpace),
    );
    const result = openGoalNotification(extraPayload, sameSpace);
    expect(Object.keys(result).sort()).toEqual(["action", "goalId", "spaceId"]);
    expect("command" in result).toBe(false);
    expect(openGoalNotification({ ...payload, ...extras, route: "decision" }, sameSpace)).toEqual(
      ignore,
    );
  });

  it("answers the same way every time the same notification is opened", () => {
    const first = openGoalNotification({ route: "goal", goalId, spaceId }, sameSpace);
    const second = openGoalNotification({ route: "goal", goalId, spaceId }, sameSpace);
    expect(first).toEqual(navigate);
    expect(second).toEqual(first);
    expect(openGoalNotification(payload, null)).toEqual(openGoalNotification(payload, null));
    expect(openGoalNotification({ route: "decision" }, sameSpace)).toEqual(
      openGoalNotification({ route: "decision" }, sameSpace),
    );
  });
});

const signedIn = { ok: true, value: "token" } as const;
const signedOut = { ok: true, value: "" } as const;
const navigation = { getRootState: vi.fn<() => NavigationState>(), dispatch: vi.fn() };

function openNotificationResponse(response: Notifications.NotificationResponse | null) {
  return openResponse(response, navigation);
}

function tap(
  id: string,
  data: Record<string, unknown>,
  options: { actionIdentifier?: string; date?: number } = {},
) {
  return {
    actionIdentifier: options.actionIdentifier ?? DEFAULT_ACTION,
    notification: {
      ...(options.date === undefined ? {} : { date: options.date }),
      request: { identifier: id, content: { data } },
    },
  } as Notifications.NotificationResponse;
}

function goal(extra: Record<string, unknown> = {}) {
  return { route: "goal", goalId: "goal-1", spaceId: "space-1", ...extra };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(clearSessionToken).mockReset();
  vi.mocked(currentSessionGeneration).mockReturnValue(1);
  vi.mocked(snapshotSessionToken).mockReset();
  vi.mocked(selectedSpaceId).mockReset();
  vi.mocked(confirmIdentityOnDevice).mockReset();
  vi.mocked(selectSpaceAcrossOrganizations).mockReset();
  vi.mocked(Notifications.getLastNotificationResponse).mockReset();
  navigation.getRootState.mockReset();
});

describe("opening a goal notification tap", () => {
  it("locates the goal directly when signed in and the live Space matches, without a saved scope", async () => {
    vi.mocked(snapshotSessionToken).mockResolvedValue(signedIn);
    vi.mocked(selectedSpaceId).mockReturnValue("space-1");
    const response = tap("goal-same-space", goal());
    vi.mocked(Notifications.getLastNotificationResponse).mockReturnValue(response);

    await expect(openNotificationResponse(response)).resolves.toBe(true);

    expect(router.navigate).toHaveBeenCalledExactlyOnceWith({
      pathname: "/",
      params: { goalId: "goal-1", spaceId: "space-1" },
    });
    expect(router.push).not.toHaveBeenCalled();
    expect(router.dismissTo).not.toHaveBeenCalled();
    expect(router.replace).not.toHaveBeenCalled();
    expect(clearSessionToken).not.toHaveBeenCalled();
    expect(confirmIdentityOnDevice).not.toHaveBeenCalled();
    expect(selectSpaceAcrossOrganizations).not.toHaveBeenCalled();
    expect(navigation.dispatch).not.toHaveBeenCalled();
    expect(Notifications.clearLastNotificationResponse).toHaveBeenCalledTimes(1);
    expect(snapshotSessionToken).toHaveBeenCalledTimes(1);
    expect(selectedSpaceId).toHaveBeenCalledTimes(1);

    await expect(openNotificationResponse(response)).resolves.toBe(false);

    expect(router.navigate).toHaveBeenCalledTimes(1);
    expect(router.dismissTo).not.toHaveBeenCalled();
    expect(confirmIdentityOnDevice).not.toHaveBeenCalled();
    expect(Notifications.clearLastNotificationResponse).toHaveBeenCalledTimes(1);
    expect(snapshotSessionToken).toHaveBeenCalledTimes(1);
    expect(selectedSpaceId).toHaveBeenCalledTimes(1);
  });

  it("ignores decision, title and body fields when locating the goal", async () => {
    vi.mocked(snapshotSessionToken).mockResolvedValue(signedIn);
    vi.mocked(selectedSpaceId).mockReturnValue("space-1");
    const response = tap(
      "goal-with-decision",
      goal({
        decision: "approve",
        command: "goal.decide",
        markRead: true,
        approvalVersion: 3,
        previewDigest: "digest-1",
        title: "Synthetic decision title",
        body: "Synthetic decision body",
      }),
    );
    vi.mocked(Notifications.getLastNotificationResponse).mockReturnValue(response);

    await expect(openNotificationResponse(response)).resolves.toBe(true);

    expect(router.navigate).toHaveBeenCalledExactlyOnceWith({
      pathname: "/",
      params: { goalId: "goal-1", spaceId: "space-1" },
    });
    expect(JSON.stringify(vi.mocked(router.navigate).mock.calls)).not.toContain("approve");
    expect(JSON.stringify(vi.mocked(router.navigate).mock.calls)).not.toContain("Synthetic");
    expect(router.push).not.toHaveBeenCalled();
    expect(navigation.dispatch).not.toHaveBeenCalled();
    expect(confirmIdentityOnDevice).not.toHaveBeenCalled();
    expect(Notifications.clearLastNotificationResponse).toHaveBeenCalledTimes(1);
  });

  it("confirms identity for a goal tap in another Space, switches to its Space, then opens it", async () => {
    vi.mocked(snapshotSessionToken).mockResolvedValue(signedIn);
    vi.mocked(selectedSpaceId).mockReturnValue("space-2");
    vi.mocked(confirmIdentityOnDevice).mockResolvedValue(true);
    vi.mocked(selectSpaceAcrossOrganizations).mockResolvedValue(true);
    const response = tap("goal-space-mismatch", goal());
    vi.mocked(Notifications.getLastNotificationResponse).mockReturnValue(response);

    await expect(openNotificationResponse(response)).resolves.toBe(true);

    expect(confirmIdentityOnDevice).toHaveBeenCalledTimes(1);
    expect(selectSpaceAcrossOrganizations).toHaveBeenCalledExactlyOnceWith("space-1");
    expect(router.navigate).toHaveBeenCalledExactlyOnceWith({
      pathname: "/",
      params: { goalId: "goal-1", spaceId: "space-1" },
    });
    // The session survives the mismatch: no sign-out, no sign-in screen.
    expect(clearSessionToken).not.toHaveBeenCalled();
    expect(router.dismissTo).not.toHaveBeenCalled();
    expect(router.replace).not.toHaveBeenCalled();
    expect(router.push).not.toHaveBeenCalled();
    expect(Notifications.clearLastNotificationResponse).toHaveBeenCalledTimes(1);
    const confirmOrder =
      vi.mocked(confirmIdentityOnDevice).mock.invocationCallOrder.at(0) ?? Infinity;
    const switchOrder =
      vi.mocked(selectSpaceAcrossOrganizations).mock.invocationCallOrder.at(0) ?? Infinity;
    const navigateOrder = vi.mocked(router.navigate).mock.invocationCallOrder.at(0) ?? Infinity;
    expect(confirmOrder).toBeLessThan(switchOrder);
    expect(switchOrder).toBeLessThan(navigateOrder);
  });

  it("opens directly after confirmation when the live Space became the goal's during confirmation", async () => {
    vi.mocked(snapshotSessionToken).mockResolvedValue(signedIn);
    vi.mocked(selectedSpaceId).mockReturnValue("space-2");
    vi.mocked(confirmIdentityOnDevice).mockImplementation(async () => {
      vi.mocked(selectedSpaceId).mockReturnValue("space-1");
      return true;
    });
    const response = tap("goal-space-became", goal());
    vi.mocked(Notifications.getLastNotificationResponse).mockReturnValue(response);

    await expect(openNotificationResponse(response)).resolves.toBe(true);

    expect(confirmIdentityOnDevice).toHaveBeenCalledTimes(1);
    expect(selectSpaceAcrossOrganizations).not.toHaveBeenCalled();
    expect(router.navigate).toHaveBeenCalledExactlyOnceWith({
      pathname: "/",
      params: { goalId: "goal-1", spaceId: "space-1" },
    });
    expect(clearSessionToken).not.toHaveBeenCalled();
    expect(Notifications.clearLastNotificationResponse).toHaveBeenCalledTimes(1);
  });

  it("asks again on the next tap and never ends the session; once the live Space matches it locates directly", async () => {
    vi.mocked(snapshotSessionToken).mockResolvedValue(signedIn);
    vi.mocked(selectedSpaceId).mockReturnValue("space-2");
    vi.mocked(confirmIdentityOnDevice).mockResolvedValue(false);
    vi.mocked(selectSpaceAcrossOrganizations).mockResolvedValue(true);
    const response = tap("goal-ask-again", goal());
    vi.mocked(Notifications.getLastNotificationResponse).mockReturnValue(response);

    await expect(openNotificationResponse(response)).resolves.toBe(false);

    expect(confirmIdentityOnDevice).toHaveBeenCalledTimes(1);
    expect(router.navigate).not.toHaveBeenCalled();
    expect(clearSessionToken).not.toHaveBeenCalled();
    expect(router.dismissTo).not.toHaveBeenCalled();
    expect(router.replace).not.toHaveBeenCalled();
    expect(selectSpaceAcrossOrganizations).not.toHaveBeenCalled();
    expect(Notifications.clearLastNotificationResponse).toHaveBeenCalledTimes(1);

    await expect(openNotificationResponse(response)).resolves.toBe(false);

    expect(confirmIdentityOnDevice).toHaveBeenCalledTimes(2);
    expect(router.navigate).not.toHaveBeenCalled();
    expect(clearSessionToken).not.toHaveBeenCalled();
    expect(router.dismissTo).not.toHaveBeenCalled();
    expect(Notifications.clearLastNotificationResponse).toHaveBeenCalledTimes(2);

    vi.mocked(selectedSpaceId).mockReturnValue("space-1");

    await expect(openNotificationResponse(response)).resolves.toBe(true);

    expect(confirmIdentityOnDevice).toHaveBeenCalledTimes(2);
    expect(router.navigate).toHaveBeenCalledExactlyOnceWith({
      pathname: "/",
      params: { goalId: "goal-1", spaceId: "space-1" },
    });
    expect(clearSessionToken).not.toHaveBeenCalled();
    expect(Notifications.clearLastNotificationResponse).toHaveBeenCalledTimes(3);
  });

  it("keeps the session and lets a later tap retry after identity confirmation fails", async () => {
    vi.mocked(snapshotSessionToken).mockResolvedValue(signedIn);
    vi.mocked(selectedSpaceId).mockReturnValue("space-2");
    vi.mocked(confirmIdentityOnDevice).mockRejectedValueOnce(
      new Error("synthetic-confirm-failure"),
    );
    vi.mocked(selectSpaceAcrossOrganizations).mockResolvedValue(true);
    const response = tap("goal-confirm-failure", goal());
    vi.mocked(Notifications.getLastNotificationResponse).mockReturnValue(response);

    await expect(openNotificationResponse(response)).resolves.toBe(false);

    expect(confirmIdentityOnDevice).toHaveBeenCalledTimes(1);
    expect(router.navigate).not.toHaveBeenCalled();
    expect(selectSpaceAcrossOrganizations).not.toHaveBeenCalled();
    expect(clearSessionToken).not.toHaveBeenCalled();
    expect(router.dismissTo).not.toHaveBeenCalled();
    expect(router.replace).not.toHaveBeenCalled();
    expect(Notifications.clearLastNotificationResponse).toHaveBeenCalledTimes(1);

    vi.mocked(confirmIdentityOnDevice).mockResolvedValue(true);

    await expect(openNotificationResponse(response)).resolves.toBe(true);

    expect(confirmIdentityOnDevice).toHaveBeenCalledTimes(2);
    expect(selectSpaceAcrossOrganizations).toHaveBeenCalledExactlyOnceWith("space-1");
    expect(router.navigate).toHaveBeenCalledExactlyOnceWith({
      pathname: "/",
      params: { goalId: "goal-1", spaceId: "space-1" },
    });
    expect(clearSessionToken).not.toHaveBeenCalled();
    expect(Notifications.clearLastNotificationResponse).toHaveBeenCalledTimes(2);
  });

  it("does not open the goal when switching to its Space fails or throws", async () => {
    vi.mocked(snapshotSessionToken).mockResolvedValue(signedIn);
    vi.mocked(selectedSpaceId).mockReturnValue("space-2");
    vi.mocked(confirmIdentityOnDevice).mockResolvedValue(true);
    vi.mocked(selectSpaceAcrossOrganizations).mockResolvedValue(false);
    const response = tap("goal-switch-fails", goal());
    vi.mocked(Notifications.getLastNotificationResponse).mockReturnValue(response);

    await expect(openNotificationResponse(response)).resolves.toBe(false);

    expect(selectSpaceAcrossOrganizations).toHaveBeenCalledExactlyOnceWith("space-1");
    expect(router.navigate).not.toHaveBeenCalled();
    expect(clearSessionToken).not.toHaveBeenCalled();
    expect(router.dismissTo).not.toHaveBeenCalled();
    expect(Notifications.clearLastNotificationResponse).toHaveBeenCalledTimes(1);

    vi.mocked(selectSpaceAcrossOrganizations).mockRejectedValueOnce(new Error("synthetic-switch"));

    await expect(openNotificationResponse(response)).resolves.toBe(false);

    expect(selectSpaceAcrossOrganizations).toHaveBeenCalledTimes(2);
    expect(router.navigate).not.toHaveBeenCalled();
    expect(clearSessionToken).not.toHaveBeenCalled();
    expect(Notifications.clearLastNotificationResponse).toHaveBeenCalledTimes(2);

    vi.mocked(selectSpaceAcrossOrganizations).mockResolvedValue(true);

    await expect(openNotificationResponse(response)).resolves.toBe(true);

    expect(router.navigate).toHaveBeenCalledExactlyOnceWith({
      pathname: "/",
      params: { goalId: "goal-1", spaceId: "space-1" },
    });
    expect(Notifications.clearLastNotificationResponse).toHaveBeenCalledTimes(3);
  });

  it("does not open the goal when the session ended during identity confirmation", async () => {
    vi.mocked(snapshotSessionToken).mockResolvedValue(signedIn);
    vi.mocked(selectedSpaceId).mockReturnValue("space-2");
    vi.mocked(confirmIdentityOnDevice).mockImplementation(async () => {
      vi.mocked(snapshotSessionToken).mockResolvedValue(signedOut);
      return true;
    });
    const response = tap("goal-session-ended-confirming", goal());
    vi.mocked(Notifications.getLastNotificationResponse).mockReturnValue(response);

    await expect(openNotificationResponse(response)).resolves.toBe(false);

    expect(confirmIdentityOnDevice).toHaveBeenCalledTimes(1);
    expect(selectSpaceAcrossOrganizations).not.toHaveBeenCalled();
    expect(router.navigate).not.toHaveBeenCalled();
    expect(clearSessionToken).not.toHaveBeenCalled();
    expect(router.dismissTo).not.toHaveBeenCalled();
    expect(router.replace).not.toHaveBeenCalled();
    expect(Notifications.clearLastNotificationResponse).toHaveBeenCalledTimes(1);
  });

  it("runs one identity confirmation at a time and drops a second goal tap while it is open", async () => {
    const confirmation = deferred<boolean>();
    vi.mocked(snapshotSessionToken).mockResolvedValue(signedIn);
    vi.mocked(selectedSpaceId).mockReturnValue("space-2");
    vi.mocked(confirmIdentityOnDevice).mockImplementation(() => confirmation.promise);
    vi.mocked(selectSpaceAcrossOrganizations).mockResolvedValue(true);
    const first = tap("goal-confirm-serial-1", goal());
    const second = tap("goal-confirm-serial-2", goal());
    vi.mocked(Notifications.getLastNotificationResponse).mockReturnValue(first);

    const pendingFirst = openNotificationResponse(first);
    await flush();

    await expect(openNotificationResponse(second)).resolves.toBe(false);
    expect(confirmIdentityOnDevice).toHaveBeenCalledTimes(1);
    expect(router.navigate).not.toHaveBeenCalled();

    confirmation.resolve(true);

    await expect(pendingFirst).resolves.toBe(true);
    expect(confirmIdentityOnDevice).toHaveBeenCalledTimes(1);
    expect(selectSpaceAcrossOrganizations).toHaveBeenCalledExactlyOnceWith("space-1");
    expect(router.navigate).toHaveBeenCalledExactlyOnceWith({
      pathname: "/",
      params: { goalId: "goal-1", spaceId: "space-1" },
    });
    expect(clearSessionToken).not.toHaveBeenCalled();
    expect(Notifications.clearLastNotificationResponse).toHaveBeenCalledTimes(1);
  });

  it("drops a concurrent delivery of the same goal tap while the first is confirming", async () => {
    const confirmation = deferred<boolean>();
    vi.mocked(snapshotSessionToken).mockResolvedValue(signedIn);
    vi.mocked(selectedSpaceId).mockReturnValue("space-2");
    vi.mocked(confirmIdentityOnDevice).mockImplementation(() => confirmation.promise);
    vi.mocked(selectSpaceAcrossOrganizations).mockResolvedValue(true);
    const response = tap("goal-confirm-concurrent", goal());
    vi.mocked(Notifications.getLastNotificationResponse).mockReturnValue(response);

    const pending = openNotificationResponse(response);
    await flush();

    await expect(openNotificationResponse(response)).resolves.toBe(false);
    expect(confirmIdentityOnDevice).toHaveBeenCalledTimes(1);

    confirmation.resolve(true);

    await expect(pending).resolves.toBe(true);
    expect(confirmIdentityOnDevice).toHaveBeenCalledTimes(1);
    expect(router.navigate).toHaveBeenCalledExactlyOnceWith({
      pathname: "/",
      params: { goalId: "goal-1", spaceId: "space-1" },
    });
    expect(Notifications.clearLastNotificationResponse).toHaveBeenCalledTimes(1);
  });

  it("treats an unreadable live Space as unknown and confirms identity instead of signing out", async () => {
    vi.mocked(snapshotSessionToken).mockResolvedValue(signedIn);
    vi.mocked(selectedSpaceId).mockImplementation(() => {
      throw new Error("synthetic-space-read");
    });
    vi.mocked(confirmIdentityOnDevice).mockResolvedValue(true);
    vi.mocked(selectSpaceAcrossOrganizations).mockResolvedValue(true);
    const response = tap("goal-space-unreadable", goal());
    vi.mocked(Notifications.getLastNotificationResponse).mockReturnValue(response);

    await expect(openNotificationResponse(response)).resolves.toBe(true);

    expect(confirmIdentityOnDevice).toHaveBeenCalledTimes(1);
    expect(selectSpaceAcrossOrganizations).toHaveBeenCalledExactlyOnceWith("space-1");
    expect(router.navigate).toHaveBeenCalledExactlyOnceWith({
      pathname: "/",
      params: { goalId: "goal-1", spaceId: "space-1" },
    });
    expect(clearSessionToken).not.toHaveBeenCalled();
    expect(router.dismissTo).not.toHaveBeenCalled();
    expect(router.replace).not.toHaveBeenCalled();
    expect(Notifications.clearLastNotificationResponse).toHaveBeenCalledTimes(1);
  });

  it("consumes a goal tap whose session changed while the session was being read", async () => {
    const token = deferred<{ ok: true; value: string }>();
    vi.mocked(snapshotSessionToken).mockReturnValueOnce(token.promise);
    vi.mocked(selectedSpaceId).mockReturnValue("space-1");
    const response = tap("goal-generation-change", goal());
    vi.mocked(Notifications.getLastNotificationResponse).mockReturnValue(response);

    const pending = openNotificationResponse(response);

    vi.mocked(currentSessionGeneration).mockReturnValue(2);
    token.resolve(signedIn);

    await expect(pending).resolves.toBe(false);

    expect(clearSessionToken).not.toHaveBeenCalled();
    expect(confirmIdentityOnDevice).not.toHaveBeenCalled();
    expect(selectSpaceAcrossOrganizations).not.toHaveBeenCalled();
    expect(selectedSpaceId).not.toHaveBeenCalled();
    expect(router.navigate).not.toHaveBeenCalled();
    expect(router.replace).not.toHaveBeenCalled();
    expect(router.dismissTo).not.toHaveBeenCalled();
    expect(Notifications.clearLastNotificationResponse).toHaveBeenCalledTimes(1);
  });

  it("consumes a goal tap whose session changed while the live Space was being read", async () => {
    const spaceRead = deferred<string>();
    vi.mocked(snapshotSessionToken).mockResolvedValue(signedIn);
    vi.mocked(selectedSpaceId).mockImplementation(
      () => spaceRead.promise as unknown as ReturnType<typeof selectedSpaceId>,
    );
    const response = tap("goal-space-generation-change", goal());
    vi.mocked(Notifications.getLastNotificationResponse).mockReturnValue(response);

    const pending = openNotificationResponse(response);
    // Let the session read and its generation check pass, so the tap waits on the Space read.
    await flush();

    vi.mocked(currentSessionGeneration).mockReturnValue(2);
    spaceRead.resolve("space-1");

    await expect(pending).resolves.toBe(false);

    expect(selectedSpaceId).toHaveBeenCalledTimes(1);
    expect(confirmIdentityOnDevice).not.toHaveBeenCalled();
    expect(selectSpaceAcrossOrganizations).not.toHaveBeenCalled();
    expect(clearSessionToken).not.toHaveBeenCalled();
    expect(router.navigate).not.toHaveBeenCalled();
    expect(router.replace).not.toHaveBeenCalled();
    expect(router.dismissTo).not.toHaveBeenCalled();
    expect(Notifications.clearLastNotificationResponse).toHaveBeenCalledTimes(1);
  });

  it("treats a goal payload that also names a thread as a goal tap", async () => {
    vi.mocked(snapshotSessionToken).mockResolvedValue(signedIn);
    vi.mocked(selectedSpaceId).mockReturnValue("space-1");
    const response = tap("goal-with-thread", {
      ...goal(),
      botId: "bot-1",
      threadId: "thread-1",
    });
    vi.mocked(Notifications.getLastNotificationResponse).mockReturnValue(response);

    await expect(openNotificationResponse(response)).resolves.toBe(true);

    expect(router.navigate).toHaveBeenCalledExactlyOnceWith({
      pathname: "/",
      params: { goalId: "goal-1", spaceId: "space-1" },
    });
    expect(router.push).not.toHaveBeenCalled();
    expect(navigation.dispatch).not.toHaveBeenCalled();
    expect(confirmIdentityOnDevice).not.toHaveBeenCalled();
    expect(Notifications.clearLastNotificationResponse).toHaveBeenCalledTimes(1);
  });

  it("navigates with the trimmed ids the decision parsed, preferring direct fields", async () => {
    vi.mocked(snapshotSessionToken).mockResolvedValue(signedIn);
    vi.mocked(selectedSpaceId).mockReturnValue("space-1");
    const trimmed = tap("goal-trimmed", {
      route: " goal ",
      goalId: " goal-1 ",
      "rakazo.spaceId": " space-1 ",
    });
    vi.mocked(Notifications.getLastNotificationResponse).mockReturnValue(trimmed);

    await expect(openNotificationResponse(trimmed)).resolves.toBe(true);

    expect(router.navigate).toHaveBeenCalledExactlyOnceWith({
      pathname: "/",
      params: { goalId: "goal-1", spaceId: "space-1" },
    });
    expect(confirmIdentityOnDevice).not.toHaveBeenCalled();
    expect(selectSpaceAcrossOrganizations).not.toHaveBeenCalled();

    const direct = tap("goal-direct-wins", {
      route: "goal",
      goalId: "goal-1",
      spaceId: "space-1",
      "rakazo.goalId": "goal-2",
      "rakazo.spaceId": "space-2",
    });
    vi.mocked(Notifications.getLastNotificationResponse).mockReturnValue(direct);

    await expect(openNotificationResponse(direct)).resolves.toBe(true);

    expect(router.navigate).toHaveBeenCalledTimes(2);
    expect(vi.mocked(router.navigate).mock.calls[1]).toEqual([
      { pathname: "/", params: { goalId: "goal-1", spaceId: "space-1" } },
    ]);
  });

  it("locates a goal in the Space the app has already switched to", async () => {
    vi.mocked(snapshotSessionToken).mockResolvedValue(signedIn);
    vi.mocked(selectedSpaceId).mockReturnValue("space-2");
    const response = tap("goal-live-space", goal({ spaceId: "space-2" }));
    vi.mocked(Notifications.getLastNotificationResponse).mockReturnValue(response);

    await expect(openNotificationResponse(response)).resolves.toBe(true);

    expect(router.navigate).toHaveBeenCalledExactlyOnceWith({
      pathname: "/",
      params: { goalId: "goal-1", spaceId: "space-2" },
    });
    expect(router.dismissTo).not.toHaveBeenCalled();
    expect(router.replace).not.toHaveBeenCalled();
    expect(clearSessionToken).not.toHaveBeenCalled();
    expect(confirmIdentityOnDevice).not.toHaveBeenCalled();
    expect(selectSpaceAcrossOrganizations).not.toHaveBeenCalled();
  });

  it("sends a signed-out goal tap to sign-in and opens the goal after the next sign-in", async () => {
    vi.mocked(snapshotSessionToken).mockResolvedValue(signedOut);
    const response = tap("goal-signed-out", goal());
    vi.mocked(Notifications.getLastNotificationResponse).mockReturnValue(response);

    await expect(openNotificationResponse(response)).resolves.toBe(false);

    expect(router.dismissTo).toHaveBeenCalledExactlyOnceWith("/");
    expect(router.replace).toHaveBeenCalledExactlyOnceWith({
      pathname: "/sign-in",
      params: { mode: "in" },
    });
    expect(router.navigate).not.toHaveBeenCalled();
    expect(router.push).not.toHaveBeenCalled();
    expect(clearSessionToken).not.toHaveBeenCalled();
    expect(confirmIdentityOnDevice).not.toHaveBeenCalled();
    expect(selectedSpaceId).not.toHaveBeenCalled();
    expect(selectSpaceAcrossOrganizations).not.toHaveBeenCalled();
    expect(Notifications.clearLastNotificationResponse).toHaveBeenCalledTimes(1);

    // While still signed out the remembered goal is kept and nothing opens.
    await expect(openPendingGoal()).resolves.toBe(false);
    expect(router.navigate).not.toHaveBeenCalled();
    expect(selectSpaceAcrossOrganizations).not.toHaveBeenCalled();

    // After the next sign-in the remembered goal opens, switching Spaces if needed.
    vi.mocked(snapshotSessionToken).mockResolvedValue(signedIn);
    vi.mocked(selectedSpaceId).mockReturnValue("space-2");
    vi.mocked(selectSpaceAcrossOrganizations).mockResolvedValue(true);

    await expect(openPendingGoal()).resolves.toBe(true);

    expect(selectSpaceAcrossOrganizations).toHaveBeenCalledExactlyOnceWith("space-1");
    expect(router.navigate).toHaveBeenCalledExactlyOnceWith({
      pathname: "/",
      params: { goalId: "goal-1", spaceId: "space-1" },
    });
    expect(clearSessionToken).not.toHaveBeenCalled();
    expect(router.dismissTo).toHaveBeenCalledTimes(1);

    // The remembered goal opens once.
    await expect(openPendingGoal()).resolves.toBe(false);
    expect(router.navigate).toHaveBeenCalledTimes(1);
    expect(selectSpaceAcrossOrganizations).toHaveBeenCalledTimes(1);
  });

  it("silently drops a signed-out thread tap without redirecting to sign-in", async () => {
    vi.mocked(snapshotSessionToken).mockResolvedValue(signedOut);
    const response = tap("thread-signed-out", { botId: "bot-1", threadId: "thread-1" });
    vi.mocked(Notifications.getLastNotificationResponse).mockReturnValue(response);

    await expect(openNotificationResponse(response)).resolves.toBe(false);

    expect(router.dismissTo).not.toHaveBeenCalled();
    expect(router.replace).not.toHaveBeenCalled();
    expect(router.navigate).not.toHaveBeenCalled();
    expect(router.push).not.toHaveBeenCalled();
    expect(navigation.dispatch).not.toHaveBeenCalled();
    expect(confirmIdentityOnDevice).not.toHaveBeenCalled();
    expect(Notifications.clearLastNotificationResponse).toHaveBeenCalledTimes(1);

    // A thread tap never promises a goal to open after sign-in.
    vi.mocked(snapshotSessionToken).mockClear();

    await expect(openPendingGoal()).resolves.toBe(false);
    expect(snapshotSessionToken).not.toHaveBeenCalled();
    expect(router.navigate).not.toHaveBeenCalled();
  });

  it("does not open or claim a goal notification tapped through another action", async () => {
    vi.mocked(snapshotSessionToken).mockResolvedValue(signedIn);
    vi.mocked(selectedSpaceId).mockReturnValue("space-1");
    const otherAction = tap("goal-other-action", goal(), { actionIdentifier: "goal.approve" });
    vi.mocked(Notifications.getLastNotificationResponse).mockReturnValue(otherAction);

    await expect(openNotificationResponse(otherAction)).resolves.toBe(false);

    expect(router.navigate).not.toHaveBeenCalled();
    expect(router.dismissTo).not.toHaveBeenCalled();
    expect(router.replace).not.toHaveBeenCalled();
    expect(router.push).not.toHaveBeenCalled();
    expect(Notifications.clearLastNotificationResponse).not.toHaveBeenCalled();
    expect(snapshotSessionToken).not.toHaveBeenCalled();
    expect(selectedSpaceId).not.toHaveBeenCalled();
    expect(confirmIdentityOnDevice).not.toHaveBeenCalled();
    expect(clearSessionToken).not.toHaveBeenCalled();

    const defaultAction = tap("goal-other-action", goal());

    await expect(openNotificationResponse(defaultAction)).resolves.toBe(true);

    expect(router.navigate).toHaveBeenCalledExactlyOnceWith({
      pathname: "/",
      params: { goalId: "goal-1", spaceId: "space-1" },
    });
    expect(Notifications.clearLastNotificationResponse).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["a missing goal id", { route: "goal", spaceId: "space-1" }],
    ["a blank goal id", { route: "goal", goalId: "  ", spaceId: "space-1" }],
    ["an unknown route", { route: "decision", goalId: "goal-1", spaceId: "space-1" }],
  ])("ignores a goal notification with %s without claiming it", async (label, data) => {
    vi.mocked(snapshotSessionToken).mockResolvedValue(signedIn);
    const id = `goal-invalid-${label}`;
    const invalid = tap(id, data);
    vi.mocked(Notifications.getLastNotificationResponse).mockReturnValue(invalid);

    await expect(openNotificationResponse(invalid)).resolves.toBe(false);

    expect(router.navigate).not.toHaveBeenCalled();
    expect(router.dismissTo).not.toHaveBeenCalled();
    expect(router.replace).not.toHaveBeenCalled();
    expect(router.push).not.toHaveBeenCalled();
    expect(Notifications.clearLastNotificationResponse).not.toHaveBeenCalled();
    expect(snapshotSessionToken).not.toHaveBeenCalled();
    expect(selectedSpaceId).not.toHaveBeenCalled();
    expect(confirmIdentityOnDevice).not.toHaveBeenCalled();
    expect(clearSessionToken).not.toHaveBeenCalled();

    const valid = tap(id, goal());
    vi.mocked(selectedSpaceId).mockReturnValue("space-1");
    vi.mocked(Notifications.getLastNotificationResponse).mockReturnValue(valid);

    await expect(openNotificationResponse(valid)).resolves.toBe(true);

    expect(router.navigate).toHaveBeenCalledExactlyOnceWith({
      pathname: "/",
      params: { goalId: "goal-1", spaceId: "space-1" },
    });
    expect(Notifications.clearLastNotificationResponse).toHaveBeenCalledTimes(1);
  });

  it.each(["unreadable store", "rejected read"])(
    "keeps a goal tap retryable after a %s without redirecting to sign-in",
    async (scenario) => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      vi.mocked(selectedSpaceId).mockReturnValue("space-1");
      const response = tap(`goal-session-${scenario}`, goal());
      vi.mocked(Notifications.getLastNotificationResponse).mockReturnValue(response);
      if (scenario === "unreadable store") {
        vi.mocked(snapshotSessionToken).mockResolvedValueOnce({ ok: false });
      } else {
        vi.mocked(snapshotSessionToken).mockRejectedValueOnce(
          new Error("synthetic-private-detail"),
        );
      }

      await expect(openNotificationResponse(response)).resolves.toBe(false);

      expect(warn).toHaveBeenCalledTimes(1);
      expect(router.dismissTo).not.toHaveBeenCalled();
      expect(router.replace).not.toHaveBeenCalled();
      expect(router.navigate).not.toHaveBeenCalled();
      expect(confirmIdentityOnDevice).not.toHaveBeenCalled();
      expect(clearSessionToken).not.toHaveBeenCalled();
      expect(Notifications.clearLastNotificationResponse).not.toHaveBeenCalled();

      vi.mocked(snapshotSessionToken).mockResolvedValueOnce(signedIn);

      await expect(openNotificationResponse(response)).resolves.toBe(true);

      expect(router.navigate).toHaveBeenCalledExactlyOnceWith({
        pathname: "/",
        params: { goalId: "goal-1", spaceId: "space-1" },
      });
      expect(Notifications.clearLastNotificationResponse).toHaveBeenCalledTimes(1);
    },
  );

  it("still opens a thread notification with push", async () => {
    vi.mocked(snapshotSessionToken).mockResolvedValue(signedIn);
    const response = tap("thread-tap", { botId: "bot-1", threadId: "thread-1" });
    vi.mocked(Notifications.getLastNotificationResponse).mockReturnValue(response);

    await expect(openNotificationResponse(response)).resolves.toBe(true);

    expect(router.push).toHaveBeenCalledExactlyOnceWith(
      { pathname: "/thread", params: { botId: "bot-1", threadId: "thread-1" } },
      { dangerouslySingular: threadRouteId, withAnchor: true },
    );
    expect(router.navigate).not.toHaveBeenCalled();
    expect(router.dismissTo).not.toHaveBeenCalled();
    expect(confirmIdentityOnDevice).not.toHaveBeenCalled();
    expect(selectedSpaceId).not.toHaveBeenCalled();
    expect(clearSessionToken).not.toHaveBeenCalled();
    expect(Notifications.clearLastNotificationResponse).toHaveBeenCalledTimes(1);
  });

  it("keeps the pending goal when the post-sign-in session read fails, and opens it later", async () => {
    vi.mocked(snapshotSessionToken).mockResolvedValue(signedOut);
    const response = tap("goal-pending-retry", goal());
    vi.mocked(Notifications.getLastNotificationResponse).mockReturnValue(response);

    await expect(openNotificationResponse(response)).resolves.toBe(false);

    vi.mocked(snapshotSessionToken).mockRejectedValue(new Error("synthetic-private-detail"));

    await expect(openPendingGoal()).resolves.toBe(false);

    vi.mocked(snapshotSessionToken).mockResolvedValue(signedIn);
    vi.mocked(selectedSpaceId).mockReturnValue("space-1");

    await expect(openPendingGoal()).resolves.toBe(true);

    expect(router.navigate).toHaveBeenCalledExactlyOnceWith({
      pathname: "/",
      params: { goalId: "goal-1", spaceId: "space-1" },
    });
    expect(selectSpaceAcrossOrganizations).not.toHaveBeenCalled();
  });

  it("has no pending goal before any signed-out goal tap", async () => {
    vi.mocked(snapshotSessionToken).mockResolvedValue(signedIn);
    vi.mocked(selectedSpaceId).mockReturnValue("space-1");

    await expect(openPendingGoal()).resolves.toBe(false);

    expect(snapshotSessionToken).not.toHaveBeenCalled();
    expect(router.navigate).not.toHaveBeenCalled();
  });
});

type AlertCall = Parameters<(typeof Alert)["alert"]>;
type PromptCall = Parameters<(typeof Alert)["prompt"]>;

function promptAlert() {
  return {
    alert: vi.fn<(...args: AlertCall) => void>(),
    prompt: vi.fn<(...args: PromptCall) => void>(),
  };
}

function press(button: { onPress?: unknown } | undefined, input?: string) {
  const onPress = button?.onPress;
  expect(onPress).toBeTypeOf("function");
  (onPress as (value?: string) => void)(input);
}

function alertButtons(call: AlertCall | undefined) {
  const buttons = call?.[2] ?? [];
  expect(buttons.length).toBeGreaterThan(0);
  return buttons;
}

function promptButtons(call: PromptCall | undefined) {
  const target = call?.[2];
  if (!Array.isArray(target)) throw new Error("expected the prompt to show buttons");
  return target;
}

describe("goal identity prompts", () => {
  it("offers each confirmation method and Cancel, resolving the choice or the dismissal", async () => {
    const alert = promptAlert();
    const { choose } = goalIdentityPrompts(alert);
    const choosing = choose(["sso", "email"]);
    const first = alert.alert.mock.calls[0];
    expect(first?.[0]).toBe("Confirm it's you");
    expect(first?.[1]).toBeUndefined();
    const buttons = alertButtons(first);
    expect(buttons.map((button) => button.text)).toEqual([
      "Sign in again",
      "Email me a code",
      "Cancel",
    ]);
    expect(buttons.at(-1)?.style).toBe("cancel");
    expect(first?.[3]).toEqual({ cancelable: true, onDismiss: expect.any(Function) });
    press(buttons[0]);
    await expect(choosing).resolves.toBe("sso");

    const cancelling = choose(["email"]);
    press(alertButtons(alert.alert.mock.calls[1]).at(-1));
    await expect(cancelling).resolves.toBeNull();

    const dismissing = choose(["sso"]);
    alert.alert.mock.calls[2]?.[3]?.onDismiss?.();
    await expect(dismissing).resolves.toBeNull();
  });

  it("prompts for the password with the last failure and resolves the entered value", async () => {
    const alert = promptAlert();
    const { ask } = goalIdentityPrompts(alert);
    const asking = ask("password", "Wrong password. Try again.");
    const call = alert.prompt.mock.calls[0];
    expect(call?.[0]).toBe("Confirm it's you");
    expect(call?.[1]).toBe("Wrong password. Try again.");
    const buttons = promptButtons(call);
    expect(buttons.map((button) => button.text)).toEqual(["Cancel", "Continue"]);
    expect(call?.[3]).toBe("secure-text");
    expect(call?.[4]).toBe("");
    expect(call?.[5]).toBeUndefined();
    press(buttons[1], "the-password");
    await expect(asking).resolves.toBe("the-password");

    const empty = ask("password", null);
    press(promptButtons(alert.prompt.mock.calls[1])[1]);
    await expect(empty).resolves.toBeNull();

    const cancelled = ask("password", null);
    press(promptButtons(alert.prompt.mock.calls[2])[0]);
    await expect(cancelled).resolves.toBeNull();
  });

  it("asks for the emailed code with a number pad and another code on request", async () => {
    const alert = promptAlert();
    const { ask } = goalIdentityPrompts(alert);
    const asking = ask("code", null);
    const call = alert.prompt.mock.calls[0];
    expect(call?.[0]).toBe("Confirm it's you");
    expect(call?.[1]).toBeUndefined();
    const buttons = promptButtons(call);
    expect(buttons.map((button) => button.text)).toEqual(["Cancel", "Email me a code", "Continue"]);
    expect(call?.[3]).toBe("plain-text");
    expect(call?.[4]).toBe("");
    expect(call?.[5]).toBe("number-pad");
    press(buttons[1]);
    await expect(asking).resolves.toBe(NEW_CODE);

    const entered = ask("code", null);
    press(promptButtons(alert.prompt.mock.calls[1])[2], "123456");
    await expect(entered).resolves.toBe("123456");
  });

  it("dismisses the confirmation on a platform without a system text prompt", async () => {
    const { ask } = goalIdentityPrompts({ alert: vi.fn() });
    await expect(ask("password", null)).resolves.toBeNull();
    await expect(ask("code", null)).resolves.toBeNull();
  });
});

// Slice B: an independent adversarial suite written from the same contract against the
// previous implementation. It keeps its own helpers (scoped here) and its own defaults.
describe("adversarial goal notification contract", () => {
  type SessionSnapshot = Awaited<ReturnType<typeof snapshotSessionToken>>;
  type PromptAlert = Pick<typeof Alert, "alert"> & Partial<Pick<typeof Alert, "prompt">>;
  type FakeButton = {
    onPress?: (entered?: string) => void;
    style?: string;
    text: string;
  };

  const signedIn = { ok: true, value: "token-1" } as const;
  const signedOut = { ok: true, value: "" } as const;
  const navigation = { getRootState: vi.fn(), dispatch: vi.fn() };

  function tap(id: string, data: Record<string, unknown>, date?: number) {
    return {
      actionIdentifier: "expo.modules.notifications.actions.DEFAULT",
      notification: {
        ...(date === undefined ? {} : { date }),
        request: { identifier: id, content: { data } },
      },
    } as Notifications.NotificationResponse;
  }

  function open(response: Notifications.NotificationResponse | null) {
    return openResponse(response, navigation);
  }

  function goalData(goalId: string, spaceId: string, extra: Record<string, unknown> = {}) {
    return { route: "goal", goalId, spaceId, ...extra };
  }

  function confirmationDeps(): IdentityConfirmationDeps {
    const call = vi.mocked(confirmIdentityOnDevice).mock.calls.at(-1);
    if (!call) throw new Error("identity confirmation was not invoked");
    return call[0];
  }

  function fakeAlert(withPrompt = true): PromptAlert {
    return {
      alert: vi.fn(),
      ...(withPrompt ? { prompt: vi.fn() } : {}),
    };
  }

  function buttonsOf(call: unknown[] | undefined): FakeButton[] {
    return (call?.[2] as FakeButton[] | undefined) ?? [];
  }

  const alertCall = (alert: PromptAlert) => (alert.alert as Mock).mock.calls[0] as unknown[];
  const promptCalls = (alert: PromptAlert) => ((alert.prompt ?? vi.fn()) as Mock).mock.calls;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(currentSessionGeneration).mockReturnValue(1);
    vi.mocked(snapshotSessionToken).mockResolvedValue(signedIn);
    vi.mocked(selectedSpaceId).mockReturnValue("space-1");
    vi.mocked(confirmIdentityOnDevice).mockResolvedValue(true);
    vi.mocked(confirmIdentity).mockResolvedValue(undefined);
    vi.mocked(fetchAccountSecurity).mockResolvedValue({
      hasPassword: true,
      passwordChangeEnabled: true,
      freshOidcAuth: false,
      ssoLinked: false,
      emailDeletion: true,
      sso: null,
    } as AccountSecurity);
    vi.mocked(requestIdentityCode).mockResolvedValue(undefined);
    vi.mocked(continueWithSso).mockResolvedValue(true);
    vi.mocked(selectSpaceAcrossOrganizations).mockResolvedValue(true);
    navigation.getRootState.mockReset();
  });

  describe("a goal tap from a signed-in session", () => {
    it("confirms identity for another Space, then switches and opens the goal", async () => {
      vi.mocked(selectedSpaceId).mockReturnValue("space-1");
      const response = tap("goal-other-space", goalData("goal-1", "space-2"));
      vi.mocked(Notifications.getLastNotificationResponse).mockReturnValue(response);

      await expect(open(response)).resolves.toBe(true);

      expect(vi.mocked(confirmIdentityOnDevice)).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          ask: expect.any(Function),
          choose: expect.any(Function),
          confirmIdentity: expect.any(Function),
          errorText: expect.any(Function),
          fetchAccountSecurity: expect.any(Function),
          reauthenticate: expect.any(Function),
          requestIdentityCode: expect.any(Function),
        }),
      );
      expect(confirmOrder()).toBeLessThan(switchOrder());
      expect(switchOrder()).toBeLessThan(navigateOrder());
      expect(vi.mocked(selectSpaceAcrossOrganizations)).toHaveBeenCalledExactlyOnceWith("space-2");
      expect(vi.mocked(router.navigate)).toHaveBeenCalledExactlyOnceWith({
        pathname: "/",
        params: { goalId: "goal-1", spaceId: "space-2" },
      });
      // The session is untouched: no token clear, no saved-scope read, no sign-in screen.
      expect(vi.mocked(clearSessionToken)).not.toHaveBeenCalled();
      expect(vi.mocked(loadVerifiedScope)).not.toHaveBeenCalled();
      expect(vi.mocked(router.dismissTo)).not.toHaveBeenCalled();
      expect(vi.mocked(router.replace)).not.toHaveBeenCalled();
      expect(Notifications.clearLastNotificationResponse).toHaveBeenCalledTimes(1);
    });

    it("reaches the account security, identity code, and SSO modules from the confirmation", async () => {
      vi.mocked(selectedSpaceId).mockReturnValue("space-1");
      const response = tap("goal-deps", goalData("goal-1", "space-2"));
      await open(response);
      const deps = confirmationDeps();
      const security = { hasPassword: false } as AccountSecurity;
      vi.mocked(fetchAccountSecurity).mockResolvedValue(security);

      await expect(deps.fetchAccountSecurity()).resolves.toBe(security);
      await deps.requestIdentityCode();
      expect(vi.mocked(requestIdentityCode)).toHaveBeenCalledTimes(1);
      await deps.confirmIdentity({ code: "123456" });
      expect(vi.mocked(confirmIdentity)).toHaveBeenCalledExactlyOnceWith({ code: "123456" });
      await expect(deps.reauthenticate()).resolves.toBe(true);
      expect(vi.mocked(continueWithSso)).toHaveBeenCalledExactlyOnceWith("reauthenticate");
      expect(typeof deps.errorText(new Error("synthetic"))).toBe("string");
    });

    it("asks again on a later tap and locates directly once the app is in the goal's Space", async () => {
      vi.mocked(selectedSpaceId).mockReturnValue("space-1");
      await expect(
        open(tap("goal-again-1", { ...goalData("goal-1", "space-2"), deliveryId: "d1" })),
      ).resolves.toBe(true);
      await expect(
        open(tap("goal-again-1", { ...goalData("goal-1", "space-2"), deliveryId: "d2" })),
      ).resolves.toBe(true);
      expect(vi.mocked(confirmIdentityOnDevice)).toHaveBeenCalledTimes(2);
      expect(vi.mocked(router.dismissTo)).not.toHaveBeenCalled();
      expect(vi.mocked(clearSessionToken)).not.toHaveBeenCalled();

      // The app moved to the goal's Space meanwhile: the next tap locates without asking.
      vi.mocked(selectedSpaceId).mockReturnValue("space-2");
      await expect(
        open(tap("goal-again-1", { ...goalData("goal-1", "space-2"), deliveryId: "d3" })),
      ).resolves.toBe(true);
      expect(vi.mocked(confirmIdentityOnDevice)).toHaveBeenCalledTimes(2);
      expect(vi.mocked(selectSpaceAcrossOrganizations)).toHaveBeenCalledTimes(2);
      expect(vi.mocked(router.navigate)).toHaveBeenCalledTimes(3);
      expect(vi.mocked(router.navigate)).toHaveBeenLastCalledWith({
        pathname: "/",
        params: { goalId: "goal-1", spaceId: "space-2" },
      });
    });

    it("locates directly after a token rotation deleted the saved scope, in the same Space", async () => {
      vi.mocked(snapshotSessionToken).mockResolvedValue({ ok: true, value: "rotated-token" });
      vi.mocked(selectedSpaceId).mockReturnValue("space-2");
      const response = tap("goal-rotated", goalData("goal-1", "space-2"));

      await expect(open(response)).resolves.toBe(true);

      expect(vi.mocked(router.navigate)).toHaveBeenCalledExactlyOnceWith({
        pathname: "/",
        params: { goalId: "goal-1", spaceId: "space-2" },
      });
      expect(vi.mocked(confirmIdentityOnDevice)).not.toHaveBeenCalled();
      expect(vi.mocked(loadVerifiedScope)).not.toHaveBeenCalled();
      expect(vi.mocked(clearSessionToken)).not.toHaveBeenCalled();
      expect(vi.mocked(router.dismissTo)).not.toHaveBeenCalled();
    });

    it("consumes the tap when the session generation changes while the Space is read", async () => {
      vi.mocked(selectedSpaceId).mockImplementation(() => {
        vi.mocked(currentSessionGeneration).mockReturnValue(2);
        return "space-1";
      });
      const response = tap("goal-space-race", goalData("goal-1", "space-1"));
      vi.mocked(Notifications.getLastNotificationResponse).mockReturnValue(response);

      await expect(open(response)).resolves.toBe(false);
      expect(vi.mocked(selectedSpaceId)).toHaveBeenCalledTimes(1);
      expect(vi.mocked(router.navigate)).not.toHaveBeenCalled();
      expect(vi.mocked(confirmIdentityOnDevice)).not.toHaveBeenCalled();
      expect(vi.mocked(clearSessionToken)).not.toHaveBeenCalled();
      expect(vi.mocked(router.dismissTo)).not.toHaveBeenCalled();
      expect(Notifications.clearLastNotificationResponse).toHaveBeenCalledTimes(1);
    });

    it("consumes a goal tap whose session changes while the session is read", async () => {
      const session = deferred<SessionSnapshot>();
      vi.mocked(snapshotSessionToken).mockReturnValueOnce(session.promise);
      const response = tap("goal-session-race", goalData("goal-1", "space-1"));
      vi.mocked(Notifications.getLastNotificationResponse).mockReturnValue(response);
      const pending = open(response);

      vi.mocked(currentSessionGeneration).mockReturnValue(2);
      session.resolve(signedIn);

      await expect(pending).resolves.toBe(false);
      expect(vi.mocked(router.navigate)).not.toHaveBeenCalled();
      expect(vi.mocked(confirmIdentityOnDevice)).not.toHaveBeenCalled();
      expect(Notifications.clearLastNotificationResponse).toHaveBeenCalledTimes(1);
    });

    it("treats a goal route with thread fields as a goal, never as a thread", async () => {
      vi.mocked(selectedSpaceId).mockReturnValue("space-2");
      const threadListener = vi.fn();
      const unsubscribe = onNotificationThreadOpened(threadListener);
      const response = tap(
        "goal-with-thread-fields",
        goalData("goal-1", "space-2", { botId: "bot-9", threadId: "thread-9" }),
      );

      await expect(open(response)).resolves.toBe(true);

      expect(vi.mocked(router.navigate)).toHaveBeenCalledExactlyOnceWith({
        pathname: "/",
        params: { goalId: "goal-1", spaceId: "space-2" },
      });
      expect(navigation.dispatch).not.toHaveBeenCalled();
      expect(router.push).not.toHaveBeenCalled();
      expect(threadListener).not.toHaveBeenCalled();
      unsubscribe();
    });

    it("reads an unreadable live Space as unknown and confirms, without ending the session", async () => {
      vi.mocked(selectedSpaceId).mockImplementation(() => {
        throw new Error("store locked");
      });
      const response = tap("goal-space-unreadable-b", goalData("goal-1", "space-2"));

      await expect(open(response)).resolves.toBe(true);

      expect(vi.mocked(confirmIdentityOnDevice)).toHaveBeenCalledTimes(1);
      expect(vi.mocked(selectSpaceAcrossOrganizations)).toHaveBeenCalledExactlyOnceWith("space-2");
      expect(vi.mocked(router.navigate)).toHaveBeenCalledExactlyOnceWith({
        pathname: "/",
        params: { goalId: "goal-1", spaceId: "space-2" },
      });
      expect(vi.mocked(clearSessionToken)).not.toHaveBeenCalled();
      expect(vi.mocked(router.dismissTo)).not.toHaveBeenCalled();
      expect(vi.mocked(router.replace)).not.toHaveBeenCalled();
    });

    it("locates once for two concurrent deliveries of the same response", async () => {
      const session = deferred<SessionSnapshot>();
      vi.mocked(snapshotSessionToken).mockReturnValueOnce(session.promise);
      vi.mocked(selectedSpaceId).mockReturnValue("space-1");
      const response = tap("goal-shared", {
        ...goalData("goal-1", "space-1"),
        deliveryId: "d-shared",
      });
      vi.mocked(Notifications.getLastNotificationResponse).mockReturnValue(response);
      const first = open(response);
      const second = open(response);
      session.resolve(signedIn);

      await expect(first).resolves.toBe(true);
      await expect(second).resolves.toBe(false);
      expect(vi.mocked(router.navigate)).toHaveBeenCalledTimes(1);
      expect(vi.mocked(confirmIdentityOnDevice)).not.toHaveBeenCalled();
      expect(Notifications.clearLastNotificationResponse).toHaveBeenCalledTimes(1);
    });

    it.each([
      { rawGoal: " goal-1 ", rawSpace: " space-2 ", liveSpace: "space-2" },
      { rawGoal: "goal-direct", rawSpace: "space-2", liveSpace: "space-2" },
    ])(
      "navigates with the parsed location fields ($rawGoal / $rawSpace)",
      async ({ rawGoal, rawSpace, liveSpace }) => {
        vi.mocked(selectedSpaceId).mockReturnValue(liveSpace);
        const response = tap(`goal-parse-${rawGoal}`, {
          route: "goal",
          goalId: rawGoal,
          "rakazo.spaceId": rawSpace,
        });

        await expect(open(response)).resolves.toBe(true);

        expect(vi.mocked(router.navigate)).toHaveBeenCalledExactlyOnceWith({
          pathname: "/",
          params: { goalId: rawGoal.trim(), spaceId: rawSpace.trim() },
        });
        expect(vi.mocked(confirmIdentityOnDevice)).not.toHaveBeenCalled();
      },
    );

    it("prefers a direct field over the rakazo-prefixed one", async () => {
      vi.mocked(selectedSpaceId).mockReturnValue("space-2");
      const response = tap("goal-priority", {
        route: "goal",
        goalId: "goal-direct",
        "rakazo.goalId": "goal-prefixed",
        spaceId: "space-2",
      });

      await expect(open(response)).resolves.toBe(true);

      expect(vi.mocked(router.navigate)).toHaveBeenCalledExactlyOnceWith({
        pathname: "/",
        params: { goalId: "goal-direct", spaceId: "space-2" },
      });
    });

    it.each([{ read: "unreadable" }, { read: "rejected" }])(
      "retains a goal tap for a retry after an $read session",
      async ({ read }) => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        const response = tap(`goal-retry-${read}`, goalData("goal-1", "space-1"));
        if (read === "unreadable") {
          vi.mocked(snapshotSessionToken).mockResolvedValueOnce({ ok: false });
        } else {
          vi.mocked(snapshotSessionToken).mockRejectedValueOnce(new Error("locked"));
        }

        await expect(open(response)).resolves.toBe(false);
        expect(vi.mocked(router.navigate)).not.toHaveBeenCalled();
        expect(vi.mocked(confirmIdentityOnDevice)).not.toHaveBeenCalled();
        expect(vi.mocked(clearSessionToken)).not.toHaveBeenCalled();
        expect(vi.mocked(router.dismissTo)).not.toHaveBeenCalled();
        expect(Notifications.clearLastNotificationResponse).not.toHaveBeenCalled();

        vi.mocked(snapshotSessionToken).mockResolvedValueOnce(signedIn);
        vi.mocked(selectedSpaceId).mockReturnValue("space-1");
        await expect(open(response)).resolves.toBe(true);
        expect(vi.mocked(router.navigate)).toHaveBeenCalledExactlyOnceWith({
          pathname: "/",
          params: { goalId: "goal-1", spaceId: "space-1" },
        });
        warn.mockRestore();
      },
    );
  });

  describe("a goal tap whose confirmation is needed", () => {
    it("keeps the session and frees the tap when the confirmation is dismissed", async () => {
      vi.mocked(confirmIdentityOnDevice).mockResolvedValue(false);
      const response = tap("goal-dismissed", goalData("goal-1", "space-2"));
      vi.mocked(Notifications.getLastNotificationResponse).mockReturnValue(response);

      await expect(open(response)).resolves.toBe(false);

      expect(vi.mocked(confirmIdentityOnDevice)).toHaveBeenCalledTimes(1);
      expect(vi.mocked(router.navigate)).not.toHaveBeenCalled();
      expect(vi.mocked(clearSessionToken)).not.toHaveBeenCalled();
      expect(vi.mocked(router.dismissTo)).not.toHaveBeenCalled();
      expect(vi.mocked(router.replace)).not.toHaveBeenCalled();
      expect(Notifications.clearLastNotificationResponse).toHaveBeenCalledTimes(1);

      // Tapping the same notification again can try the confirmation again.
      vi.mocked(confirmIdentityOnDevice).mockResolvedValue(true);
      await expect(open(response)).resolves.toBe(true);
      expect(vi.mocked(router.navigate)).toHaveBeenCalledTimes(1);
    });

    it("keeps the session and frees the tap when the confirmation fails", async () => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      vi.mocked(confirmIdentityOnDevice).mockRejectedValueOnce(new Error("SSO failed"));
      const response = tap("goal-confirm-failed", goalData("goal-1", "space-2"));
      vi.mocked(Notifications.getLastNotificationResponse).mockReturnValue(response);

      await expect(open(response)).resolves.toBe(false);

      expect(vi.mocked(router.navigate)).not.toHaveBeenCalled();
      expect(vi.mocked(clearSessionToken)).not.toHaveBeenCalled();
      expect(vi.mocked(router.dismissTo)).not.toHaveBeenCalled();
      expect(vi.mocked(router.replace)).not.toHaveBeenCalled();

      vi.mocked(confirmIdentityOnDevice).mockResolvedValue(true);
      await expect(open(response)).resolves.toBe(true);
      expect(vi.mocked(router.navigate)).toHaveBeenCalledTimes(1);
      warn.mockRestore();
    });

    it.each([{ switch: "refuses" }, { switch: "throws" }])(
      "does not navigate when the Space switch $switch after confirmation",
      async ({ switch: scenario }) => {
        if (scenario === "refuses") {
          vi.mocked(selectSpaceAcrossOrganizations).mockResolvedValue(false);
        } else {
          vi.mocked(selectSpaceAcrossOrganizations).mockRejectedValueOnce(new Error("offline"));
        }
        const response = tap(`goal-switch-${scenario}`, goalData("goal-1", "space-2"));
        vi.mocked(Notifications.getLastNotificationResponse).mockReturnValue(response);

        await expect(open(response)).resolves.toBe(false);

        expect(vi.mocked(router.navigate)).not.toHaveBeenCalled();
        expect(vi.mocked(clearSessionToken)).not.toHaveBeenCalled();
        expect(vi.mocked(router.dismissTo)).not.toHaveBeenCalled();
        expect(Notifications.clearLastNotificationResponse).toHaveBeenCalledTimes(1);

        vi.mocked(selectSpaceAcrossOrganizations).mockResolvedValue(true);
        await expect(
          open(
            tap(`goal-switch-${scenario}`, { ...goalData("goal-1", "space-2"), deliveryId: "d2" }),
          ),
        ).resolves.toBe(true);
        expect(vi.mocked(router.navigate)).toHaveBeenCalledTimes(1);
      },
    );

    it("does not navigate when the session ended during the confirmation", async () => {
      vi.mocked(snapshotSessionToken)
        .mockReturnValueOnce(Promise.resolve(signedIn))
        .mockResolvedValue(signedOut);
      const response = tap("goal-confirm-outlived", goalData("goal-1", "space-2"));

      await expect(open(response)).resolves.toBe(false);

      expect(vi.mocked(confirmIdentityOnDevice)).toHaveBeenCalledTimes(1);
      expect(vi.mocked(router.navigate)).not.toHaveBeenCalled();
      expect(vi.mocked(clearSessionToken)).not.toHaveBeenCalled();
      expect(vi.mocked(router.dismissTo)).not.toHaveBeenCalled();
      expect(vi.mocked(router.replace)).not.toHaveBeenCalled();
    });

    it("does not stack a second prompt while a confirmation is in flight", async () => {
      const confirmation = deferred<boolean>();
      vi.mocked(confirmIdentityOnDevice).mockImplementation(() => confirmation.promise);
      const inFlight = tap("goal-busy-1", { ...goalData("goal-1", "space-2"), deliveryId: "d-a" });
      const pendingFirst = open(inFlight);
      await flush();

      const other = tap("goal-busy-2", { ...goalData("goal-9", "space-3"), deliveryId: "d-b" });
      vi.mocked(Notifications.getLastNotificationResponse).mockReturnValue(other);
      await expect(open(other)).resolves.toBe(false);
      expect(vi.mocked(confirmIdentityOnDevice)).toHaveBeenCalledTimes(1);

      confirmation.resolve(true);
      await expect(pendingFirst).resolves.toBe(true);
      expect(vi.mocked(confirmIdentityOnDevice)).toHaveBeenCalledTimes(1);
      expect(vi.mocked(router.navigate)).toHaveBeenCalledExactlyOnceWith({
        pathname: "/",
        params: { goalId: "goal-1", spaceId: "space-2" },
      });
      expect(Notifications.clearLastNotificationResponse).toHaveBeenCalledTimes(1);

      // The passed-over tap can be retried afterwards.
      vi.mocked(confirmIdentityOnDevice).mockResolvedValue(true);
      await expect(
        open(tap("goal-busy-2", { ...goalData("goal-9", "space-3"), deliveryId: "d-b2" })),
      ).resolves.toBe(true);
      expect(vi.mocked(router.navigate)).toHaveBeenLastCalledWith({
        pathname: "/",
        params: { goalId: "goal-9", spaceId: "space-3" },
      });
    });
  });

  describe("a signed-out goal tap and the pending goal", () => {
    it("goes to sign-in, remembers the goal, and opens it once after sign-in", async () => {
      vi.mocked(snapshotSessionToken).mockResolvedValue(signedOut);
      const response = tap("goal-signed-out-b", goalData("goal-1", "space-2"));
      vi.mocked(Notifications.getLastNotificationResponse).mockReturnValue(response);

      await expect(open(response)).resolves.toBe(false);
      expect(vi.mocked(router.dismissTo)).toHaveBeenCalledExactlyOnceWith("/");
      expect(vi.mocked(router.replace)).toHaveBeenCalledExactlyOnceWith({
        pathname: "/sign-in",
        params: { mode: "in" },
      });
      expect(vi.mocked(router.navigate)).not.toHaveBeenCalled();
      expect(vi.mocked(confirmIdentityOnDevice)).not.toHaveBeenCalled();
      expect(Notifications.clearLastNotificationResponse).toHaveBeenCalledTimes(1);

      // Still signed out: the pending goal is kept, not opened.
      await expect(openPendingGoal()).resolves.toBe(false);
      expect(vi.mocked(router.navigate)).not.toHaveBeenCalled();

      // Back in, in another Space: switch to the goal's Space, then open it.
      vi.mocked(snapshotSessionToken).mockResolvedValue(signedIn);
      vi.mocked(selectedSpaceId).mockReturnValue("space-1");
      await expect(openPendingGoal()).resolves.toBe(true);
      expect(vi.mocked(selectSpaceAcrossOrganizations)).toHaveBeenCalledExactlyOnceWith("space-2");
      expect(switchOrder()).toBeLessThan(navigateOrder());
      expect(vi.mocked(router.navigate)).toHaveBeenCalledExactlyOnceWith({
        pathname: "/",
        params: { goalId: "goal-1", spaceId: "space-2" },
      });

      // Only one continuation.
      await expect(openPendingGoal()).resolves.toBe(false);
      expect(vi.mocked(router.navigate)).toHaveBeenCalledTimes(1);
    });

    it("keeps the pending goal across a signed-out window and opens the latest one", async () => {
      vi.mocked(snapshotSessionToken).mockResolvedValue(signedOut);
      await expect(
        open(tap("goal-pending-a", { ...goalData("goal-1", "space-2"), deliveryId: "d1" })),
      ).resolves.toBe(false);
      await expect(
        open(tap("goal-pending-b", { ...goalData("goal-9", "space-3"), deliveryId: "d2" })),
      ).resolves.toBe(false);
      expect(vi.mocked(router.dismissTo)).toHaveBeenCalledTimes(2);

      vi.mocked(snapshotSessionToken).mockResolvedValue(signedIn);
      vi.mocked(selectedSpaceId).mockReturnValue("space-3");
      await expect(openPendingGoal()).resolves.toBe(true);
      expect(vi.mocked(router.navigate)).toHaveBeenCalledExactlyOnceWith({
        pathname: "/",
        params: { goalId: "goal-9", spaceId: "space-3" },
      });
    });

    it("ignores a delayed sign-in for a superseded goal and consumes the latest tap once", async () => {
      vi.mocked(snapshotSessionToken).mockResolvedValue(signedOut);
      await open(tap("pending-first", goalData("goal-1", "space-1")));
      const session = deferred<SessionSnapshot>();
      vi.mocked(snapshotSessionToken).mockReturnValueOnce(session.promise);
      const earlier = openPendingGoal();
      await open(tap("pending-newer", goalData("goal-2", "space-1")));
      vi.mocked(snapshotSessionToken).mockResolvedValue(signedIn);
      vi.mocked(selectedSpaceId).mockReturnValue("space-1");
      session.resolve(signedIn);
      expect(await earlier).toBe(false);
      const opened = await Promise.all([openPendingGoal(), openPendingGoal()]);
      expect(opened.filter(Boolean)).toHaveLength(1);
      expect(router.navigate).toHaveBeenCalledExactlyOnceWith({
        pathname: "/",
        params: { goalId: "goal-2", spaceId: "space-1" },
      });
    });

    it("never schedules a pending goal for a signed-out thread tap", async () => {
      vi.mocked(snapshotSessionToken).mockResolvedValue(signedOut);
      await expect(
        open(tap("thread-signed-out-b", { botId: "bot-1", threadId: "thread-1" })),
      ).resolves.toBe(false);

      vi.mocked(snapshotSessionToken).mockResolvedValue(signedIn);
      vi.mocked(selectedSpaceId).mockReturnValue("space-1");
      await expect(openPendingGoal()).resolves.toBe(false);
      expect(vi.mocked(router.navigate)).not.toHaveBeenCalled();
    });

    it("keeps the pending goal while the session cannot be read", async () => {
      vi.mocked(snapshotSessionToken).mockResolvedValue(signedOut);
      await expect(open(tap("goal-pending", goalData("goal-1", "space-2")))).resolves.toBe(false);

      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      vi.mocked(snapshotSessionToken).mockRejectedValue(new Error("locked"));
      await expect(openPendingGoal()).resolves.toBe(false);
      expect(vi.mocked(router.navigate)).not.toHaveBeenCalled();
      warn.mockRestore();

      vi.mocked(snapshotSessionToken).mockResolvedValue(signedOut);
      await expect(openPendingGoal()).resolves.toBe(false);

      vi.mocked(snapshotSessionToken).mockResolvedValue(signedIn);
      vi.mocked(selectedSpaceId).mockReturnValue("space-2");
      await expect(openPendingGoal()).resolves.toBe(true);
      expect(vi.mocked(router.navigate)).toHaveBeenCalledExactlyOnceWith({
        pathname: "/",
        params: { goalId: "goal-1", spaceId: "space-2" },
      });
    });
  });

  describe("the identity prompts over the system alert", () => {
    it("resolves the chosen method from the choice alert", async () => {
      const alert = fakeAlert();
      const pending = goalIdentityPrompts(alert).choose(["sso", "email"]);

      expect(alertCall(alert)?.[0]).toBe("Confirm it's you");
      expect(alertCall(alert)?.[1]).toBeUndefined();
      expect(alertCall(alert)?.[3]).toEqual({ cancelable: true, onDismiss: expect.any(Function) });
      const buttons = buttonsOf(alertCall(alert));
      expect(buttons.map(({ text }) => text)).toEqual([
        "Sign in again",
        "Email me a code",
        "Cancel",
      ]);
      expect(buttons[2]?.style).toBe("cancel");
      buttons[0]?.onPress?.();
      await expect(pending).resolves.toBe("sso");
    });

    it("labels the email method when SSO is not offered", async () => {
      const alert = fakeAlert();
      const pending = goalIdentityPrompts(alert).choose(["email"]);
      expect(buttonsOf(alertCall(alert)).map(({ text }) => text)).toEqual([
        "Email me a code",
        "Cancel",
      ]);
      buttonsOf(alertCall(alert))[0]?.onPress?.();
      await expect(pending).resolves.toBe("email");
    });

    it("resolves nothing from the choice's cancel button", async () => {
      const alert = fakeAlert();
      const pending = goalIdentityPrompts(alert).choose(["sso"]);
      buttonsOf(alertCall(alert)).at(-1)?.onPress?.();
      await expect(pending).resolves.toBeNull();
    });

    it("resolves nothing when the choice alert is dismissed", async () => {
      const alert = fakeAlert();
      const pending = goalIdentityPrompts(alert).choose(["sso"]);
      const options = alertCall(alert)?.[3] as { onDismiss?: () => void };
      options.onDismiss?.();
      await expect(pending).resolves.toBeNull();
    });

    it("continues an iOS password prompt with the entered value", async () => {
      const alert = fakeAlert();
      const pending = goalIdentityPrompts(alert).ask("password", null);

      expect(promptCalls(alert)).toHaveLength(1);
      expect(promptCalls(alert)[0]).toEqual([
        "Confirm it's you",
        undefined,
        expect.any(Array),
        "secure-text",
        "",
        undefined,
      ]);
      const buttons = buttonsOf(promptCalls(alert)[0] as unknown[]);
      expect(buttons.map(({ text }) => text)).toEqual(["Cancel", "Continue"]);
      expect(buttons[0]?.style).toBe("cancel");
      buttons[1]?.onPress?.(" pass value ");
      await expect(pending).resolves.toBe(" pass value ");
    });

    it("resolves nothing when the prompt's continue is pressed without a value", async () => {
      const alert = fakeAlert();
      const pending = goalIdentityPrompts(alert).ask("code", null);
      buttonsOf(promptCalls(alert)[0] as unknown[])
        .at(-1)
        ?.onPress?.();
      await expect(pending).resolves.toBeNull();
    });

    it("resolves nothing when the prompt is cancelled", async () => {
      const alert = fakeAlert();
      const pending = goalIdentityPrompts(alert).ask("password", null);
      buttonsOf(promptCalls(alert)[0] as unknown[])[0]?.onPress?.();
      await expect(pending).resolves.toBeNull();
    });

    it("offers another emailed code inside the code prompt", async () => {
      const alert = fakeAlert();
      const pending = goalIdentityPrompts(alert).ask("code", "Wrong code");

      expect(promptCalls(alert)[0]).toEqual([
        "Confirm it's you",
        "Wrong code",
        expect.any(Array),
        "plain-text",
        "",
        "number-pad",
      ]);
      const buttons = buttonsOf(promptCalls(alert)[0] as unknown[]);
      expect(buttons.map(({ text }) => text)).toEqual(["Cancel", "Email me a code", "Continue"]);
      buttons[1]?.onPress?.();
      await expect(pending).resolves.toBe(NEW_CODE);
    });

    it("resolves nothing on Android, where the system prompt does not exist", async () => {
      const alert = fakeAlert(false);
      await expect(goalIdentityPrompts(alert).ask("password", null)).resolves.toBeNull();
      await expect(goalIdentityPrompts(alert).ask("code", null)).resolves.toBeNull();
      expect(alert.alert).not.toHaveBeenCalled();
    });
  });

  describe("useNotificationResponses", () => {
    it("opens the pending goal when the navigation state changes after sign-in", async () => {
      vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
      vi.mocked(snapshotSessionToken).mockResolvedValue(signedOut);
      await expect(open(tap("goal-hook-pending", goalData("goal-1", "space-2")))).resolves.toBe(
        false,
      );

      const stateListeners: Array<() => void> = [];
      const unsubscribe = vi.fn(() => {
        stateListeners.splice(0);
      });
      const addListener = vi.fn((_event: string, listener: () => void) => {
        stateListeners.push(listener);
        return unsubscribe;
      });
      vi.mocked(useNavigationContainerRef).mockReturnValue({
        addListener,
      } as unknown as ReturnType<typeof useNavigationContainerRef>);
      vi.mocked(Notifications.addNotificationResponseReceivedListener).mockReturnValue({
        remove: vi.fn(),
      });

      const root: Root = createRoot(document.createElement("div"));
      await act(async () => {
        root.render(
          createElement(() => {
            useNotificationResponses(true);
            return null;
          }),
        );
      });
      expect(addListener).toHaveBeenCalledWith("state", expect.any(Function));
      expect(stateListeners).toHaveLength(1);

      vi.mocked(snapshotSessionToken).mockResolvedValue(signedIn);
      vi.mocked(selectedSpaceId).mockReturnValue("space-2");
      for (const listener of stateListeners) listener();
      await flush();
      await flush();
      expect(vi.mocked(router.navigate)).toHaveBeenCalledExactlyOnceWith({
        pathname: "/",
        params: { goalId: "goal-1", spaceId: "space-2" },
      });

      await act(async () => {
        root.unmount();
      });
      expect(unsubscribe).toHaveBeenCalled();
      vi.unstubAllGlobals();
    });
  });

  function switchOrder(): number {
    return vi.mocked(selectSpaceAcrossOrganizations).mock.invocationCallOrder.at(-1) ?? 0;
  }

  function navigateOrder(): number {
    return vi.mocked(router.navigate).mock.invocationCallOrder.at(-1) ?? 0;
  }

  function confirmOrder(): number {
    return vi.mocked(confirmIdentityOnDevice).mock.invocationCallOrder.at(-1) ?? 0;
  }
});
