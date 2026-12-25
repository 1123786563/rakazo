import { deferred } from "@rakazo/core/test-async";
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
  clearSessionToken: vi.fn(),
  currentSessionGeneration: vi.fn(() => 1),
  snapshotSessionToken: vi.fn(),
  loadVerifiedScope: vi.fn(),
}));
vi.mock("../api/api", () => ({
  selectedSpaceId: vi.fn(),
}));

import * as Notifications from "expo-notifications";
import { router } from "expo-router";
import { selectedSpaceId } from "../api/api";
import {
  clearSessionToken,
  currentSessionGeneration,
  loadVerifiedScope,
  snapshotSessionToken,
} from "../api/session";
import type { GoalNotificationOpen, GoalNotificationSession } from "./notification-open.js";
import {
  notificationOpenTarget,
  notificationOpenTargetFromLink,
  notificationResponseRoute,
  openGoalNotification,
  threadRouteId,
  threadRouteSpaceOnFocus,
  threadSpaceRequest,
  threadSpaceSwitchResult,
} from "./notification-open.js";
import { openNotificationResponse as openResponse } from "./open-notification";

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

function verifiedScope(selectionId: string | null, spaceId: string) {
  return { apiBase: "https://api.test", userId: "user-1", spaceId, selectionId };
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
  vi.mocked(clearSessionToken).mockResolvedValue(true);
  vi.mocked(currentSessionGeneration).mockReturnValue(1);
  vi.mocked(snapshotSessionToken).mockReset();
  vi.mocked(loadVerifiedScope).mockReset();
  vi.mocked(selectedSpaceId).mockReset();
  vi.mocked(Notifications.getLastNotificationResponse).mockReset();
  navigation.getRootState.mockReset();
});

describe("opening a goal notification tap", () => {
  it("locates the goal once for a signed-in session in the same Space", async () => {
    vi.mocked(snapshotSessionToken).mockResolvedValue(signedIn);
    vi.mocked(loadVerifiedScope).mockResolvedValue(verifiedScope("space-1", "space-1"));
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
    expect(navigation.dispatch).not.toHaveBeenCalled();
    expect(Notifications.clearLastNotificationResponse).toHaveBeenCalledTimes(1);
    expect(snapshotSessionToken).toHaveBeenCalledTimes(1);
    expect(loadVerifiedScope).toHaveBeenCalledTimes(1);
    expect(selectedSpaceId).toHaveBeenCalledTimes(1);

    await expect(openNotificationResponse(response)).resolves.toBe(false);

    expect(router.navigate).toHaveBeenCalledTimes(1);
    expect(router.dismissTo).not.toHaveBeenCalled();
    expect(Notifications.clearLastNotificationResponse).toHaveBeenCalledTimes(1);
    expect(snapshotSessionToken).toHaveBeenCalledTimes(1);
    expect(loadVerifiedScope).toHaveBeenCalledTimes(1);
    expect(selectedSpaceId).toHaveBeenCalledTimes(1);
  });

  it("ignores decision, title and body fields when locating the goal", async () => {
    vi.mocked(snapshotSessionToken).mockResolvedValue(signedIn);
    vi.mocked(loadVerifiedScope).mockResolvedValue(verifiedScope("space-1", "space-1"));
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
    expect(Notifications.clearLastNotificationResponse).toHaveBeenCalledTimes(1);
  });

  it("sends a signed-out goal tap to sign-in and keeps it retryable", async () => {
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
    expect(loadVerifiedScope).not.toHaveBeenCalled();
    expect(selectedSpaceId).not.toHaveBeenCalled();
    expect(Notifications.clearLastNotificationResponse).toHaveBeenCalledTimes(1);

    vi.mocked(Notifications.getLastNotificationResponse).mockReset();
    vi.mocked(snapshotSessionToken).mockResolvedValue(signedIn);
    vi.mocked(loadVerifiedScope).mockResolvedValue(verifiedScope("space-1", "space-1"));
    vi.mocked(selectedSpaceId).mockReturnValue("space-1");

    await expect(openNotificationResponse(response)).resolves.toBe(true);

    expect(router.navigate).toHaveBeenCalledExactlyOnceWith({
      pathname: "/",
      params: { goalId: "goal-1", spaceId: "space-1" },
    });
    expect(router.dismissTo).toHaveBeenCalledTimes(1);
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
    expect(loadVerifiedScope).not.toHaveBeenCalled();
    expect(Notifications.clearLastNotificationResponse).toHaveBeenCalledTimes(1);
  });

  it("asks again through sign-in when the verified scope is missing and keeps it retryable", async () => {
    vi.mocked(snapshotSessionToken).mockResolvedValue(signedIn);
    vi.mocked(loadVerifiedScope).mockResolvedValue(null);
    const response = tap("goal-scope-missing", goal());
    vi.mocked(Notifications.getLastNotificationResponse).mockReturnValue(response);

    await expect(openNotificationResponse(response)).resolves.toBe(false);

    expect(clearSessionToken).toHaveBeenCalledTimes(1);
    expect(router.dismissTo).toHaveBeenCalledExactlyOnceWith("/");
    expect(router.replace).toHaveBeenCalledExactlyOnceWith({
      pathname: "/sign-in",
      params: { mode: "in" },
    });
    expect(router.navigate).not.toHaveBeenCalled();
    expect(router.push).not.toHaveBeenCalled();
    expect(selectedSpaceId).not.toHaveBeenCalled();
    expect(Notifications.clearLastNotificationResponse).toHaveBeenCalledTimes(1);

    vi.mocked(Notifications.getLastNotificationResponse).mockReset();
    vi.mocked(loadVerifiedScope).mockResolvedValue(verifiedScope("space-1", "space-1"));
    vi.mocked(selectedSpaceId).mockReturnValue("space-1");

    await expect(openNotificationResponse(response)).resolves.toBe(true);

    expect(router.navigate).toHaveBeenCalledExactlyOnceWith({
      pathname: "/",
      params: { goalId: "goal-1", spaceId: "space-1" },
    });
    expect(router.dismissTo).toHaveBeenCalledTimes(1);
  });

  it("asks again through sign-in when the live selected Space is another Space", async () => {
    vi.mocked(snapshotSessionToken).mockResolvedValue(signedIn);
    vi.mocked(loadVerifiedScope).mockResolvedValue(verifiedScope("space-1", "space-1"));
    vi.mocked(selectedSpaceId).mockReturnValue("space-2");
    const response = tap("goal-space-mismatch", goal());
    vi.mocked(Notifications.getLastNotificationResponse).mockReturnValue(response);

    await expect(openNotificationResponse(response)).resolves.toBe(false);

    expect(clearSessionToken).toHaveBeenCalledTimes(1);
    expect(router.dismissTo).toHaveBeenCalledExactlyOnceWith("/");
    expect(router.replace).toHaveBeenCalledExactlyOnceWith({
      pathname: "/sign-in",
      params: { mode: "in" },
    });
    expect(router.navigate).not.toHaveBeenCalled();
    expect(router.push).not.toHaveBeenCalled();
    expect(Notifications.clearLastNotificationResponse).toHaveBeenCalledTimes(1);

    vi.mocked(Notifications.getLastNotificationResponse).mockReset();
    vi.mocked(selectedSpaceId).mockReturnValue("space-1");

    await expect(openNotificationResponse(response)).resolves.toBe(true);

    expect(router.navigate).toHaveBeenCalledExactlyOnceWith({
      pathname: "/",
      params: { goalId: "goal-1", spaceId: "space-1" },
    });
    expect(router.dismissTo).toHaveBeenCalledTimes(1);
  });

  it("asks again through sign-in when the live selected Space is unknown", async () => {
    vi.mocked(snapshotSessionToken).mockResolvedValue(signedIn);
    vi.mocked(loadVerifiedScope).mockResolvedValue(verifiedScope("space-1", "space-1"));
    vi.mocked(selectedSpaceId).mockReturnValue(null);
    const response = tap("goal-space-unknown", goal());
    vi.mocked(Notifications.getLastNotificationResponse).mockReturnValue(response);

    await expect(openNotificationResponse(response)).resolves.toBe(false);

    expect(clearSessionToken).toHaveBeenCalledTimes(1);
    expect(router.dismissTo).toHaveBeenCalledExactlyOnceWith("/");
    expect(router.replace).toHaveBeenCalledExactlyOnceWith({
      pathname: "/sign-in",
      params: { mode: "in" },
    });
    expect(router.navigate).not.toHaveBeenCalled();
    expect(router.push).not.toHaveBeenCalled();
    expect(Notifications.clearLastNotificationResponse).toHaveBeenCalledTimes(1);
  });

  it("ends a live session before sign-in so the screen asks for identity again", async () => {
    vi.mocked(snapshotSessionToken).mockResolvedValue(signedIn);
    vi.mocked(loadVerifiedScope).mockResolvedValue(verifiedScope("space-1", "space-1"));
    vi.mocked(selectedSpaceId).mockReturnValue("space-2");
    const response = tap("goal-mismatch-order", goal());
    vi.mocked(Notifications.getLastNotificationResponse).mockReturnValue(response);

    await expect(openNotificationResponse(response)).resolves.toBe(false);

    expect(clearSessionToken).toHaveBeenCalledTimes(1);
    const cleared = vi.mocked(clearSessionToken).mock.invocationCallOrder.at(0) ?? Infinity;
    const signIn = vi.mocked(router.replace).mock.invocationCallOrder.at(0) ?? -Infinity;
    expect(cleared).toBeLessThan(signIn);
    expect(router.navigate).not.toHaveBeenCalled();
    expect(Notifications.clearLastNotificationResponse).toHaveBeenCalledTimes(1);
  });

  it("uses the live selected Space when the saved scope still names another", async () => {
    vi.mocked(snapshotSessionToken).mockResolvedValue(signedIn);
    vi.mocked(loadVerifiedScope).mockResolvedValue(verifiedScope("space-1", "space-1"));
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
  });

  it("does not locate a goal in a Space the saved scope names after the live selection moved", async () => {
    vi.mocked(snapshotSessionToken).mockResolvedValue(signedIn);
    vi.mocked(loadVerifiedScope).mockResolvedValue(verifiedScope("space-1", "space-1"));
    vi.mocked(selectedSpaceId).mockReturnValue("space-2");
    const response = tap("goal-stale-scope-space", goal());
    vi.mocked(Notifications.getLastNotificationResponse).mockReturnValue(response);

    await expect(openNotificationResponse(response)).resolves.toBe(false);

    expect(router.navigate).not.toHaveBeenCalled();
    expect(clearSessionToken).toHaveBeenCalledTimes(1);
    expect(router.replace).toHaveBeenCalledExactlyOnceWith({
      pathname: "/sign-in",
      params: { mode: "in" },
    });
  });

  it("checks the goal against the live selected Space over the saved scope", async () => {
    vi.mocked(snapshotSessionToken).mockResolvedValue(signedIn);
    vi.mocked(loadVerifiedScope).mockResolvedValue(verifiedScope(null, "space-2"));
    vi.mocked(selectedSpaceId).mockReturnValue("space-1");
    const response = tap("goal-selected-space", goal());
    vi.mocked(Notifications.getLastNotificationResponse).mockReturnValue(response);

    await expect(openNotificationResponse(response)).resolves.toBe(true);

    expect(router.navigate).toHaveBeenCalledExactlyOnceWith({
      pathname: "/",
      params: { goalId: "goal-1", spaceId: "space-1" },
    });
    expect(router.dismissTo).not.toHaveBeenCalled();
    expect(clearSessionToken).not.toHaveBeenCalled();
  });

  it("consumes a goal tap whose session changed while the session was being read", async () => {
    const token = deferred<{ ok: true; value: string }>();
    vi.mocked(snapshotSessionToken).mockReturnValueOnce(token.promise);
    vi.mocked(loadVerifiedScope).mockResolvedValue(verifiedScope("space-1", "space-1"));
    vi.mocked(selectedSpaceId).mockReturnValue("space-1");
    const response = tap("goal-generation-change", goal());
    vi.mocked(Notifications.getLastNotificationResponse).mockReturnValue(response);

    const pending = openNotificationResponse(response);

    vi.mocked(currentSessionGeneration).mockReturnValue(2);
    token.resolve(signedIn);

    await expect(pending).resolves.toBe(false);

    expect(clearSessionToken).not.toHaveBeenCalled();
    expect(loadVerifiedScope).not.toHaveBeenCalled();
    expect(selectedSpaceId).not.toHaveBeenCalled();
    expect(router.navigate).not.toHaveBeenCalled();
    expect(router.replace).not.toHaveBeenCalled();
    expect(router.dismissTo).not.toHaveBeenCalled();
    expect(Notifications.clearLastNotificationResponse).toHaveBeenCalledTimes(1);
  });

  it("does not open or claim a goal notification tapped through another action", async () => {
    vi.mocked(snapshotSessionToken).mockResolvedValue(signedIn);
    vi.mocked(loadVerifiedScope).mockResolvedValue(verifiedScope("space-1", "space-1"));
    const otherAction = tap("goal-other-action", goal(), { actionIdentifier: "goal.approve" });
    vi.mocked(Notifications.getLastNotificationResponse).mockReturnValue(otherAction);

    await expect(openNotificationResponse(otherAction)).resolves.toBe(false);

    expect(router.navigate).not.toHaveBeenCalled();
    expect(router.dismissTo).not.toHaveBeenCalled();
    expect(router.replace).not.toHaveBeenCalled();
    expect(router.push).not.toHaveBeenCalled();
    expect(Notifications.clearLastNotificationResponse).not.toHaveBeenCalled();
    expect(snapshotSessionToken).not.toHaveBeenCalled();
    expect(loadVerifiedScope).not.toHaveBeenCalled();
    expect(selectedSpaceId).not.toHaveBeenCalled();
    expect(clearSessionToken).not.toHaveBeenCalled();

    const defaultAction = tap("goal-other-action", goal());
    vi.mocked(selectedSpaceId).mockReturnValue("space-1");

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
    vi.mocked(loadVerifiedScope).mockResolvedValue(verifiedScope("space-1", "space-1"));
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
    expect(loadVerifiedScope).not.toHaveBeenCalled();
    expect(selectedSpaceId).not.toHaveBeenCalled();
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
      vi.mocked(loadVerifiedScope).mockResolvedValue(verifiedScope("space-1", "space-1"));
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
      expect(loadVerifiedScope).not.toHaveBeenCalled();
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
    expect(loadVerifiedScope).not.toHaveBeenCalled();
    expect(selectedSpaceId).not.toHaveBeenCalled();
    expect(clearSessionToken).not.toHaveBeenCalled();
    expect(Notifications.clearLastNotificationResponse).toHaveBeenCalledTimes(1);
  });
});
