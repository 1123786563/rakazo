// @vitest-environment jsdom

import type { GoalView, GoalWait, RpcOutput } from "@rakazo/contracts";
import { deferred } from "@rakazo/core/test-async";
import type { ReactNode } from "react";
import { act, createElement } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { Alert } from "react-native";
import type { Mock } from "vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  AuthorizedGoalItems,
  GoalListNavigation,
  GoalListProps,
  GoalNextAction,
} from "./GoalList";
import { AuthorizedGoalSheet, GoalActivity, GoalList, goalNextAction } from "./GoalList";

const session = vi.hoisted(() => {
  const state = { account: 7, listeners: new Set<() => void>() };
  const notify = () => {
    for (const listener of [...state.listeners]) listener();
  };
  return {
    current: () => state.account,
    subscribe: (listener: () => void) => {
      state.listeners.add(listener);
      return () => {
        state.listeners.delete(listener);
      };
    },
    /** A sign-in as another account. */
    switchTo: (account: number) => {
      state.account = account;
      notify();
    },
    /** A session change that stays on the account, such as a verified token rotation. */
    rotate: notify,
  };
});
const activity = vi.hoisted(() => ({
  rpc: vi.fn(),
  alert: vi.fn(),
  foreground: true,
  sync: vi.fn(),
  signals: vi.fn(),
}));
vi.mock("../api/api", () => ({
  currentApiBase: () => "server",
  currentSpaceSelectionGeneration: () => 1,
  captureApiRequestContext: async () => ({ spaceId: "s1" }),
  selectedSpaceId: () => "s1",
  subscribeSpaceSelection: () => () => undefined,
  rpc: activity.rpc,
}));
vi.mock("../platform/app-foreground", () => ({
  currentForeground: () => activity.foreground,
  useAppForeground: () => activity.foreground,
}));
vi.mock("../api/roster-signals", () => ({ useGoalSignals: activity.signals }));
vi.mock("./sync", () => ({ useMobileGoalSync: activity.sync }));
vi.mock("../native/native", () => ({ useMobileTokens: () => ({ background: "white" }) }));
vi.mock("../layout/side-insets", () => ({ useSheetPadding: () => ({}) }));
vi.mock("../../components/native/sheet-bar", async () => {
  const { createElement } = await import("react");
  return {
    SheetBar: ({ leading }: { leading: ReactNode }) => leading,
    SheetBarClose: ({ label, onPress }: { label: string; onPress: () => void }) =>
      createElement("button", { onClick: onPress }, label),
  };
});
vi.mock("../api/session", () => ({
  currentSessionAccountGeneration: session.current,
  subscribeSessionGeneration: session.subscribe,
}));
vi.mock("../../components/settings/settings-group", async () => {
  const { createElement } = await import("react");
  return {
    // A labeled group; a row with onPress is a button whose text is its title and value.
    SettingsGroup: ({ label, children }: { label?: string; children?: ReactNode }) =>
      createElement("section", { "aria-label": label }, children),
    SettingsRow: ({
      title,
      value,
      onPress,
    }: {
      title: string;
      value?: string;
      onPress?: () => void;
    }) =>
      onPress
        ? createElement(
            "button",
            { type: "button", onClick: onPress },
            value ? `${title} · ${value}` : title,
          )
        : createElement("div", {}, title),
  };
});

function goal(
  id: string,
  title: string,
  phase: GoalView["phase"],
  overrides: Partial<GoalView> = {},
): GoalView {
  return {
    id,
    revision: "1",
    title,
    phase,
    lastProgress: null,
    upcoming: null,
    waiting: [],
    latestResult: null,
    delivery: null,
    budget: { unit: "USD", cap: "100", held: "0", spent: "0", unknownCalls: 0 },
    allowedCommands: [],
    ...overrides,
  };
}

const approval: GoalWait = {
  kind: "approval",
  actionId: "action-1",
  runId: "run-1",
  messageId: "message-1",
  approvalVersion: "1",
  previewDigest: "digest",
  expiresAt: "2027-01-01T00:00:00Z",
  preview: "Send the quote",
};
const clarify: GoalWait = {
  kind: "clarify",
  runId: "run-1",
  messageId: "message-2",
  question: "Which plan?",
};
const uncertain: GoalWait = { kind: "uncertain", actionId: "action-2", lastEvidence: null };
const device: GoalWait = { kind: "device", detail: "Laptop offline", retryAt: null };
const source: GoalWait = { kind: "source", detail: "Calendar disconnected", retryAt: null };
const budget: GoalWait = { kind: "budget", detail: "Cap reached", retryAt: null };

// The card's fixture: two goals of Space s1, the second one tapped.
const quote = goal("goal-quote", "报价审批", "waiting_input");
const delivery = goal("goal-delivery", "交付核对", "review");
const quoteRows = ["报价审批 · Needs you", "交付核对 · Review"];

/** Goals the server authorized in Space s1 for the account that read them. */
function authorized(items: readonly GoalView[], account = 7, space = "s1"): AuthorizedGoalItems {
  return { account, space, items };
}

let host: HTMLElement;
let root: Root;
let openGoal: Mock<GoalListNavigation["openGoal"]>;

function mount(authorizedItems: GoalListProps["authorizedItems"]) {
  act(() =>
    root.render(createElement(GoalList, { nativeNavigation: { openGoal }, authorizedItems })),
  );
}

/** Native Back: the list unmounts, then the same screen mounts again fresh. */
function back() {
  act(() => root.unmount());
  root = createRoot(host);
}

function rows(): string[] {
  return [...document.body.querySelectorAll("button")].map((button) => button.textContent ?? "");
}

function press(index: number) {
  const button = document.body.querySelectorAll("button")[index];
  if (!button) throw new Error(`No row at index ${index}`);
  act(() => button.click());
}

function nothingRendered() {
  expect(rows()).toEqual([]);
  expect(host.querySelector("section")).toBeNull();
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  session.switchTo(7);
  openGoal = vi.fn<GoalListNavigation["openGoal"]>();
  vi.spyOn(Alert, "alert").mockImplementation(activity.alert);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  vi.mocked(Alert.alert).mockRestore();
  host.remove();
});

it("reads Activity rows, opens the selected goal and drops the detail on account switch", async () => {
  activity.rpc.mockResolvedValueOnce({ items: [quote], nextCursor: "older" });
  activity.rpc.mockResolvedValueOnce({ items: [delivery], nextCursor: null });
  activity.rpc.mockResolvedValueOnce({ ...delivery, delivery: "accepted" });
  activity.rpc.mockResolvedValueOnce({ items: [quote, delivery], nextCursor: null });
  activity.rpc.mockResolvedValueOnce(delivery);
  activity.rpc.mockRejectedValueOnce(new Error("procedure unavailable"));
  activity.sync.mockClear();
  act(() => root.render(createElement(GoalActivity, { enabled: true })));
  const sync = activity.sync.mock.lastCall?.[0];
  const signal = new AbortController().signal;
  await act(async () => sync.read(["server", "7", "s1"], signal));
  expect(rows()).toEqual(quoteRows);
  await act(async () => press(1));
  expect(document.querySelector('[aria-modal="true"]')?.textContent).toContain(
    "Accepted for delivery",
  );
  expect(document.querySelector('[aria-modal="true"]')?.textContent).toContain(delivery.title);
  press(2);
  expect(document.querySelector('[aria-modal="true"]')).toBeNull();
  expect(rows()).toEqual(quoteRows);
  activity.foreground = false;
  act(() => root.render(createElement(GoalActivity, { enabled: true })));
  nothingRendered();
  activity.foreground = true;
  act(() => root.render(createElement(GoalActivity, { enabled: true })));
  nothingRendered();
  await act(async () => sync.read(["server", "7", "s1"], signal));
  await act(async () => press(1));
  act(() => session.switchTo(8));
  expect(document.querySelector('[aria-modal="true"]')).toBeNull();
  nothingRendered();
  await act(async () => sync.read(["server", "8", "s1"], signal));
  nothingRendered();
});

it("uses the authorized detail for controls and refreshes it after a command", async () => {
  const summary = { ...delivery, allowedCommands: ["stop"] };
  const detail = { ...delivery, revision: "2", allowedCommands: ["pause"], delivery: "pending" };
  const paused = { ...delivery, phase: "paused", revision: "3", delivery: "confirmed" };
  activity.rpc
    .mockReset()
    .mockResolvedValueOnce({ items: [summary], nextCursor: null })
    .mockResolvedValueOnce(detail)
    .mockResolvedValueOnce({ phase: "paused", revision: "3" })
    .mockResolvedValueOnce({ items: [paused], nextCursor: null })
    .mockResolvedValueOnce(paused);
  activity.alert.mockReset();
  act(() => root.render(createElement(GoalActivity, { enabled: true })));
  await act(async () =>
    activity.sync.mock.lastCall?.[0].read(["server", "7", "s1"], new AbortController().signal),
  );
  await act(async () => press(0));
  expect(document.querySelector('[aria-modal="true"]')?.textContent).toContain("Delivery pending");
  expect(rows()).toContain("Actions");
  await act(async () => press(rows().indexOf("Actions")));
  const menu = activity.alert.mock.lastCall?.[2];
  expect(menu.map((entry: { text: string }) => entry.text)).toEqual(["Pause", "Cancel"]);
  await act(async () => menu[0].onPress());
  expect(activity.rpc).toHaveBeenCalledWith(
    "goals/command",
    { goalId: delivery.id, op: "pause", commandId: expect.any(String), expectedRevision: "2" },
    expect.objectContaining({ skipSpaceAuthRecovery: true }),
  );
  expect(document.querySelector('[aria-modal="true"]')?.textContent).toContain(
    "Delivery confirmed",
  );
  expect(rows()).not.toContain("Actions");
});

describe("GoalList", () => {
  it("opens only the goal at the tapped row, in the list's Space", () => {
    // The card's fixture grants no push permission: the list consults none.
    mount(authorized([quote, delivery]));

    expect(rows()).toEqual(quoteRows);
    expect(host.querySelector("section")?.getAttribute("aria-label")).toBeTruthy();

    press(1);
    expect(openGoal).toHaveBeenCalledExactlyOnceWith({ goalId: "goal-delivery", space: "s1" });
  });

  it("shows the same Space's rows on return from native Back without opening anything", () => {
    const props = authorized([quote, delivery]);
    mount(props);
    press(1);

    back();
    mount(props);

    expect(rows()).toEqual(quoteRows);
    expect(openGoal).toHaveBeenCalledTimes(1);
    press(0);
    expect(openGoal).toHaveBeenLastCalledWith({ goalId: "goal-quote", space: "s1" });
  });

  it("shows no goal of the previous account after Back into a list read before a switch", () => {
    const stale = authorized([quote, delivery]);
    mount(stale);
    press(1);
    expect(openGoal).toHaveBeenCalledExactlyOnceWith({ goalId: "goal-delivery", space: "s1" });

    back();
    session.switchTo(8);
    // The host still holds the projections read under the previous account.
    mount(stale);

    nothingRendered();
    expect(openGoal).toHaveBeenCalledTimes(1);
  });

  it("keeps the server's order whatever the phases, ids and titles are", () => {
    mount(
      authorized([
        goal("goal-3", "Marked stopped", "stopped"),
        goal("goal-1", "Still running", "running"),
        goal("goal-2", "For review", "review"),
      ]),
    );

    expect(rows()).toEqual([
      "Marked stopped · Stopped",
      "Still running · Running",
      "For review · Review",
    ]);
  });

  it("hides the previous account's rows when another account signs in", () => {
    mount(authorized([quote, delivery]));
    expect(rows()).toHaveLength(2);

    act(() => session.switchTo(8));

    nothingRendered();
    expect(openGoal).not.toHaveBeenCalled();
  });

  it("shows only the new account's goals once its projections arrive", () => {
    mount(authorized([quote, delivery]));
    act(() => session.switchTo(8));

    // The new account's projections were read in another Space, so an opened goal carries s2.
    mount(authorized([goal("goal-fresh", "New account's goal", "running")], 8, "s2"));

    expect(rows()).toEqual(["New account's goal · Running"]);
    press(0);
    expect(openGoal).toHaveBeenCalledExactlyOnceWith({ goalId: "goal-fresh", space: "s2" });
  });

  it("renders nothing for projections read under an account that is not the signed-in one", () => {
    for (const account of [6, 8]) {
      mount(authorized([quote, delivery], account));
      nothingRendered();
    }
    expect(openGoal).not.toHaveBeenCalled();
  });

  it("keeps the rows on a session change that stays on the account", () => {
    mount(authorized([quote, delivery]));

    act(() => session.rotate());

    expect(rows()).toEqual(quoteRows);
    press(0);
    expect(openGoal).toHaveBeenCalledExactlyOnceWith({ goalId: "goal-quote", space: "s1" });
  });

  it.each<[string, GoalListProps["authorizedItems"]]>([
    ["omitted", undefined],
    ["null", null],
    ["an empty list", authorized([])],
  ])("renders nothing when the authorized items are %s", (_case, authorizedItems) => {
    mount(authorizedItems);

    nothingRendered();
    expect(openGoal).not.toHaveBeenCalled();
  });

  it("shows the rows when the projections arrive after a first render without any", () => {
    mount(undefined);
    nothingRendered();

    mount(authorized([quote, delivery]));
    expect(rows()).toEqual(quoteRows);
    press(1);
    expect(openGoal).toHaveBeenCalledExactlyOnceWith({ goalId: "goal-delivery", space: "s1" });

    mount(null);
    nothingRendered();
  });

  it("shows each goal's next action as its row's value, and none for an idle goal", () => {
    mount(
      authorized([
        goal("goal-1", "Send the quote", "running", { waiting: [approval] }),
        goal("goal-2", "Which plan", "running", { waiting: [clarify] }),
        goal("goal-3", "Lost reply", "paused", { waiting: [uncertain] }),
        goal("goal-4", "Draft", "review"),
        goal("goal-5", "Missing detail", "waiting_input"),
        goal("goal-6", "Busy device", "waiting_resource"),
        goal("goal-7", "On hold", "paused"),
        goal("goal-8", "Over cap", "budget"),
        goal("goal-9", "Dropped", "stopped"),
        goal("goal-10", "In flight", "running"),
        goal("goal-11", "Someday", "idle"),
      ]),
    );

    expect(rows()).toEqual([
      "Send the quote · Approve",
      "Which plan · Answer",
      "Lost reply · Check",
      "Draft · Review",
      "Missing detail · Needs you",
      "Busy device · Waiting",
      "On hold · Paused",
      "Over cap · Budget reached",
      "Dropped · Stopped",
      "In flight · Running",
      "Someday",
    ]);
  });
});

describe("goalNextAction", () => {
  const next = (phase: GoalView["phase"], waiting: GoalWait[] = []) =>
    goalNextAction(goal("goal", "Goal", phase, { waiting }));

  it.each<[GoalView["phase"], GoalNextAction | null]>([
    ["idle", null],
    ["ready", "running"],
    ["running", "running"],
    ["waiting_input", "needs-you"],
    ["waiting_resource", "waiting"],
    ["paused", "paused"],
    ["budget", "budget"],
    ["review", "review"],
    ["stopped", "stopped"],
  ])("%s goal with nothing waiting asks %s", (phase, expected) => {
    expect(next(phase)).toBe(expected);
  });

  it.each<[string, GoalWait, GoalNextAction]>([
    ["approval", approval, "approve"],
    ["clarify", clarify, "answer"],
    ["uncertain", uncertain, "check"],
  ])("%s wait comes before every phase", (_kind, wait, expected) => {
    expect(next("running", [wait])).toBe(expected);
    expect(next("review", [wait])).toBe(expected);
  });

  it.each<[string, GoalWait]>([
    ["device", device],
    ["source", source],
    ["budget", budget],
  ])("%s wait falls through to the phase", (_kind, wait) => {
    expect(next("paused", [wait])).toBe("paused");
    expect(next("running", [wait])).toBe("running");
    expect(next("idle", [wait])).toBeNull();
  });

  it("asks approval before an answer before a check, whatever the order of the waits", () => {
    expect(next("running", [approval, clarify, uncertain])).toBe("approve");
    expect(next("running", [uncertain, clarify, approval])).toBe("approve");
    expect(next("running", [clarify, uncertain, approval])).toBe("approve");
    expect(next("running", [uncertain, clarify])).toBe("answer");
    expect(next("running", [clarify, uncertain])).toBe("answer");
    expect(next("running", [uncertain, approval])).toBe("approve");
  });
});

it("opens the notification target outside Activity and drops its facts on revocation", async () => {
  const close = vi.fn();
  activity.rpc.mockClear().mockResolvedValueOnce({
    ...delivery,
    waiting: [clarify],
    delivery: "accepted",
  });
  await act(async () => {
    root.render(createElement(AuthorizedGoalSheet, { goalId: delivery.id, spaceId: "s1", close }));
  });
  expect(activity.rpc).toHaveBeenCalledExactlyOnceWith(
    "goals/get",
    { goalId: delivery.id },
    expect.objectContaining({ skipSpaceAuthRecovery: true }),
  );
  expect(document.querySelector('[aria-modal="true"]')?.textContent).toContain(clarify.question);
  expect(document.querySelector('[aria-modal="true"]')?.textContent).toContain(
    "Accepted for delivery",
  );
  activity.rpc.mockRejectedValueOnce(new Error("not_found"));
  await act(async () => activity.signals.mock.lastCall?.[0]());
  expect(document.body.textContent).not.toContain(delivery.title);
  expect(document.body.textContent).not.toContain(clarify.question);
  act(() => session.switchTo(9));
  nothingRendered();
  expect(activity.rpc).toHaveBeenCalledTimes(2);
});

vi.mock("../../components/native/native-action-button", () => ({ NativeActionButton: () => null }));
vi.mock("./NativeCreateGoal", () => ({
  NativeCreateGoal: ({
    botId,
    threadId,
    spaceId,
    onCreated,
  }: {
    botId: string;
    threadId: string;
    spaceId: string;
    onCreated: (id: string) => void;
  }) => (
    <button type="button" onClick={() => onCreated("created")}>
      {JSON.stringify([botId, threadId, spaceId])}
    </button>
  ),
}));

it("offers only current chats and opens a new draft after a fresh authorized list and detail", async () => {
  const draft = goal("created", "My draft", "idle");
  activity.rpc
    .mockReset()
    .mockResolvedValueOnce({ items: [], nextCursor: null, canCreateDraft: true })
    .mockResolvedValueOnce({ items: [draft], nextCursor: null })
    .mockResolvedValueOnce(draft);
  act(() =>
    root.render(
      <GoalActivity
        enabled
        inboxSpace="s1"
        chats={[
          { id: "a", name: "Quotes", threadId: "t", conversationMode: "private" },
          { id: "g", name: "Shared", threadId: "group", conversationMode: "group" },
          { id: "b", name: "Other", threadId: "u", spaceId: "s2" },
          { id: "c", name: "Archived", threadId: "v", archivedAt: "2025-01-01" },
        ]}
      />,
    ),
  );
  await act(async () =>
    activity.sync.mock.lastCall?.[0].read(["server", "7", "s1"], new AbortController().signal),
  );
  press(rows().indexOf("New goal"));
  expect(rows()).toEqual(["Quotes", "Cancel"]);
  press(0);
  expect(rows()).toEqual([JSON.stringify(["a", "t", "s1"])]);
  await act(async () => press(0));
  expect(rows()).not.toContain("New goal");
  expect(document.querySelector('[aria-modal="true"]')?.textContent).toContain(draft.title);
  activity.foreground = false;
  const renderActivity = () =>
    root.render(
      <GoalActivity enabled inboxSpace="s1" chats={[{ id: "a", name: "Quotes", threadId: "t" }]} />,
    );
  act(renderActivity);
  expect(document.querySelector('[aria-modal="true"]')).toBeNull();
  activity.foreground = true;
  act(renderActivity);
  expect(document.querySelector('[aria-modal="true"]')).toBeNull();
  activity.rpc
    .mockResolvedValueOnce({ items: [draft], nextCursor: null })
    .mockResolvedValueOnce({ ...draft, title: "Updated draft" });
  await act(async () =>
    activity.sync.mock.lastCall?.[0].read(["server", "7", "s1"], new AbortController().signal),
  );
  expect(document.querySelector('[aria-modal="true"]')?.textContent).toContain("Updated draft");
});

it("sends only the explicit answer to the approval the detail authorized", async () => {
  const id = "52ddb468-9c0b-4f19-9d52-f3934577a61f";
  const wait = { ...approval, expiresAt: "2099-01-01T00:00:00Z" };
  const view = goal(id, "A quote", "waiting_input", {
    waiting: [wait],
    allowedCommands: ["answer"],
  });
  activity.alert.mockReset();
  activity.rpc
    .mockReset()
    .mockResolvedValueOnce(view)
    .mockResolvedValueOnce({})
    .mockResolvedValueOnce({ ...view, waiting: [] });
  await act(async () =>
    root.render(<AuthorizedGoalSheet goalId={id} spaceId="s1" close={vi.fn()} />),
  );
  expect(activity.alert).not.toHaveBeenCalled();
  await act(async () => press(rows().indexOf("Review approval")));
  expect(activity.alert.mock.lastCall?.[1]).toBe(wait.preview);
  await act(async () => activity.alert.mock.lastCall?.[2][2].onPress());
  expect(activity.rpc).toHaveBeenCalledWith(
    "goals/answer",
    {
      goalId: id,
      commandId: expect.any(String),
      decision: "approve",
      runId: wait.runId,
      messageId: wait.messageId,
      actionId: wait.actionId,
      approvalVersion: wait.approvalVersion,
      previewDigest: wait.previewDigest,
    },
    expect.objectContaining({ skipSpaceAuthRecovery: true }),
  );
  expect(rows()).not.toContain("Review approval");
});

it("requires fresh confirmation but reuses the command only for the same foreground approval and choice", async () => {
  const id = "52ddb468-9c0b-4f19-9d52-f3934577a61f";
  let wait = { ...approval, expiresAt: "2099-01-01T00:00:00Z" };
  activity.alert.mockReset();
  activity.rpc.mockReset().mockImplementation(async (procedure) => {
    if (procedure === "goals/get")
      return goal(id, "A quote", "waiting_input", {
        waiting: [{ ...wait }],
        allowedCommands: ["answer"],
      });
    throw new Error("Connection lost");
  });
  const render = () =>
    root.render(<AuthorizedGoalSheet goalId={id} spaceId="s1" close={vi.fn()} />);
  const attempts = () =>
    activity.rpc.mock.calls.filter(([procedure]) => procedure === "goals/answer");
  async function decide(choice: "approve" | "deny") {
    const count = attempts().length;
    await act(async () => press(rows().indexOf("Review approval")));
    expect(activity.alert.mock.lastCall?.[1]).toBe(wait.preview);
    expect(attempts()).toHaveLength(count);
    await act(async () =>
      activity.alert.mock.lastCall?.[2][choice === "approve" ? 2 : 1].onPress(),
    );
    expect(attempts()).toHaveLength(count + 1);
    const answer = attempts()[count]![1];
    expect(answer).toMatchObject({
      decision: choice,
      commandId: expect.any(String),
      previewDigest: wait.previewDigest,
    });
    return answer.commandId;
  }
  try {
    await act(async () => render());
    const original = await decide("approve");
    expect(await decide("approve")).toBe(original);
    expect(await decide("deny")).not.toBe(original);
    expect(await decide("approve")).toBe(original);
    wait = {
      ...wait,
      preview: "Approve the revised quote",
      previewDigest: "changed",
      approvalVersion: "2",
    };
    await act(async () => activity.signals.mock.lastCall?.[0]());
    const revised = await decide("approve");
    expect(revised).not.toBe(original);
    activity.foreground = false;
    await act(async () => render());
    expect(rows()).not.toContain("Review approval");
    activity.foreground = true;
    await act(async () => render());
    expect(await decide("approve")).not.toBe(revised);
  } finally {
    activity.foreground = true;
    activity.rpc.mockReset();
  }
});

it("marks only a tapped result as read and never offers an unsupported delivery retry", async () => {
  const view = {
    ...delivery,
    delivery: "uncertain",
    allowedCommands: ["review"],
    latestResult: { title: "Summary", version: "4", artifactRef: "a" },
  };
  activity.rpc
    .mockReset()
    .mockResolvedValueOnce(view)
    .mockResolvedValueOnce({ resultVersion: "4" })
    .mockResolvedValueOnce({
      items: [{ at: "2026-01-01T00:00:00Z", step: "paused" }],
      nextCursor: null,
    });
  await act(async () =>
    root.render(<AuthorizedGoalSheet goalId={delivery.id} spaceId="s1" close={vi.fn()} />),
  );
  expect(activity.rpc).toHaveBeenCalledTimes(1);
  expect(rows()).not.toContain("Check delivery");
  await act(async () => press(rows().indexOf("Mark as read")));
  expect(activity.rpc).toHaveBeenCalledWith(
    "goals/markRead",
    { goalId: view.id, resultVersion: "4", commandId: expect.any(String) },
    expect.anything(),
  );
  expect(rows()).not.toContain("Mark as read");
  await act(async () => press(rows().indexOf("History")));
  expect(document.body.textContent).toContain("Paused");
});

vi.mock("../../components/native/native-action-button", async () => {
  const { createElement } = await import("react");
  return {
    NativeActionButton: ({
      label,
      onPress,
      busy,
      disabled,
    }: {
      label: string;
      onPress: () => void;
      busy: boolean;
      disabled?: boolean;
    }) => createElement("button", { onClick: onPress, disabled: busy || disabled }, label),
  };
});

const resultGoal = goal("52ddb468-9c0b-4f19-9d52-f3934577a61f", "Summary", "review", {
  revision: "13",
  waiting: [uncertain],
  delivery: "uncertain",
  allowedCommands: ["review"],
  latestResult: { version: "4", title: "My report", artifactRef: "a" },
});

it("previews the exact attachment as plain text without marking it read and drops it when hidden", async () => {
  activity.rpc
    .mockReset()
    .mockResolvedValueOnce(resultGoal)
    .mockResolvedValueOnce({ content: "<b>Private</b>" });
  await act(async () =>
    root.render(<AuthorizedGoalSheet goalId={resultGoal.id} spaceId="s1" close={vi.fn()} />),
  );
  await act(async () => press(rows().indexOf("Preview attachment")));
  expect(activity.rpc).toHaveBeenLastCalledWith(
    "goals/preview",
    { goalId: resultGoal.id, artifactRef: "a", resultVersion: "4" },
    expect.objectContaining({ skipSpaceAuthRecovery: true }),
  );
  expect(document.body.textContent).toContain("<b>Private</b>");
  press(rows().indexOf("Hide preview"));
  expect(document.body.textContent).not.toContain("Private");
  expect(activity.rpc).toHaveBeenCalledTimes(2);
});

it("discards a preview arriving after an account change", async () => {
  const pendingReply = deferred<{ content: string }>();
  activity.rpc
    .mockReset()
    .mockResolvedValueOnce(resultGoal)
    .mockReturnValueOnce(pendingReply.promise);
  await act(async () =>
    root.render(<AuthorizedGoalSheet goalId={resultGoal.id} spaceId="s1" close={vi.fn()} />),
  );
  await act(async () => press(rows().indexOf("Preview attachment")));
  act(() => session.switchTo(8));
  await act(async () => pendingReply.resolve({ content: "Private report" }));
  expect(document.body.textContent).not.toContain("Private report");
});

it("checks the projected action once and refreshes delivery without resending", async () => {
  activity.alert.mockClear();
  activity.rpc
    .mockReset()
    .mockResolvedValueOnce(resultGoal)
    .mockResolvedValueOnce({
      actionId: "action-2",
      resolution: "query",
      revision: "13",
      delivery: "confirmed",
    })
    .mockResolvedValueOnce({ ...resultGoal, revision: "14", delivery: "confirmed", waiting: [] });
  await act(async () =>
    root.render(<AuthorizedGoalSheet goalId={resultGoal.id} spaceId="s1" close={vi.fn()} />),
  );
  const check = rows().indexOf("Check delivery");
  await act(async () => {
    press(check);
    press(check);
  });
  expect(activity.rpc.mock.calls.map(([op]) => op)).toEqual([
    "goals/get",
    "goals/review",
    "goals/get",
  ]);
  expect(activity.rpc).toHaveBeenNthCalledWith(
    2,
    "goals/review",
    {
      goalId: resultGoal.id,
      commandId: expect.any(String),
      expectedRevision: "13",
      actionId: "action-2",
      resolution: "query",
    },
    expect.objectContaining({ skipSpaceAuthRecovery: true }),
  );
  expect(activity.alert).toHaveBeenCalledWith("Delivery confirmed");
  expect(rows()).not.toContain("Check delivery");
});

it("refreshes after the attachment grant is refused and never opens a replacement automatically", async () => {
  activity.alert.mockClear();
  activity.rpc
    .mockReset()
    .mockResolvedValueOnce(resultGoal)
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce({ ...resultGoal, latestResult: null });
  await act(async () =>
    root.render(<AuthorizedGoalSheet goalId={resultGoal.id} spaceId="s1" close={vi.fn()} />),
  );
  await act(async () => press(rows().indexOf("Preview attachment")));
  expect(activity.alert).toHaveBeenCalledWith("Attachment unavailable");
  expect(activity.rpc.mock.calls.map(([op]) => op)).toEqual([
    "goals/get",
    "goals/preview",
    "goals/get",
  ]);
  expect(rows()).not.toContain("Preview attachment");
});

it("checks two recipients independently and ignores a late response after an account change", async () => {
  const pending = {
    ...resultGoal,
    waiting: [
      { ...uncertain, actionId: "private-a", recipientNumber: 2 },
      { ...uncertain, actionId: "private-b", recipientNumber: 4 },
    ],
  };
  const pendingReply = deferred<RpcOutput<"goals/review">>();
  activity.alert.mockClear();
  activity.rpc
    .mockReset()
    .mockResolvedValueOnce(pending)
    .mockReturnValueOnce(pendingReply.promise)
    .mockResolvedValueOnce({
      actionId: "private-b",
      resolution: "query",
      revision: pending.revision,
      delivery: "confirmed",
    })
    .mockResolvedValueOnce({ ...pending, waiting: [pending.waiting[0]] });
  await act(async () =>
    root.render(<AuthorizedGoalSheet goalId={pending.id} spaceId="s1" close={vi.fn()} />),
  );
  expect(document.body.textContent).not.toContain("private-");
  const first = "Check delivery to recipient 2";
  const second = "Check delivery to recipient 4";
  await act(async () => {
    press(rows().indexOf(first));
    press(rows().indexOf(first));
  });
  await act(async () => press(rows().indexOf(second)));
  expect(
    activity.rpc.mock.calls
      .filter(([op]) => op === "goals/review")
      .map(([, input]) => input.actionId),
  ).toEqual(["private-a", "private-b"]);
  expect(activity.alert).toHaveBeenCalledWith("Recipient 4", "Delivery confirmed");
  expect(rows()).not.toContain(second);
  expect(rows()).toContain(first);
  expect(document.body.querySelectorAll("button")[rows().indexOf(first)]?.disabled).toBe(true);
  act(() => session.switchTo(8));
  await act(async () =>
    pendingReply.resolve({
      actionId: "private-a",
      resolution: "query",
      revision: pending.revision,
      delivery: "confirmed",
    }),
  );
  expect(activity.alert).toHaveBeenCalledTimes(1);
  expect(activity.rpc).toHaveBeenCalledTimes(4);
});

it("does not display another recipient's check as confirmation", async () => {
  activity.alert.mockReset();
  activity.rpc
    .mockReset()
    .mockResolvedValueOnce(resultGoal)
    .mockResolvedValueOnce({
      actionId: "other",
      revision: resultGoal.revision,
      resolution: "query",
      delivery: "confirmed",
    })
    .mockResolvedValueOnce(resultGoal);
  await act(async () =>
    root.render(<AuthorizedGoalSheet goalId={resultGoal.id} spaceId="s1" close={vi.fn()} />),
  );
  await act(async () => press(rows().indexOf("Check delivery")));
  expect(activity.alert).toHaveBeenCalledWith("Could not check delivery");
  expect(activity.alert).not.toHaveBeenCalledWith("Delivery confirmed");
});
