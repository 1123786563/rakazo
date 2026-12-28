import type { GoalResultState } from "@rakazo/core";
import { goalResultState } from "@rakazo/core";
// @vitest-environment jsdom

import type { GoalView } from "@rakazo/contracts";
import { deferred, flush } from "@rakazo/core/test-async";
import type { ReactNode } from "react";
import { act, createElement } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import type { Mock } from "vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  GoalResultIntent,
  GoalResultOffer,
  GoalResultProps,
  GoalResultRoute,
  GoalResultTarget,
  VisibleGoalResult,
} from "./GoalResult";
import { GoalResult, goalResultOffer } from "./GoalResult";

// The real session store, settings rows and action button all import react-native, which cannot
// load under Vitest. Everything else the detail uses is real.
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
vi.mock("../api/session", () => ({
  currentSessionAccountGeneration: session.current,
  subscribeSessionGeneration: session.subscribe,
}));
vi.mock("../../components/settings/settings-group", () => ({
  // A labeled group. A row with onPress is a real button; a row without one is not a button.
  // Both keep their title, detail and value text so tests read what the detail shows.
  SettingsGroup: ({ label, children }: { label?: string; children?: ReactNode }) => (
    <section aria-label={label}>{children}</section>
  ),
  SettingsRow: ({
    title,
    detail,
    value,
    chevron,
    onPress,
  }: {
    title: string;
    detail?: string;
    value?: string;
    chevron?: "right" | "down";
    onPress?: () => void;
  }) => {
    const text = [title, detail, value].filter(Boolean).join(" ");
    const attributes = { "data-chevron": chevron };
    return onPress ? (
      <button type="button" {...attributes} onClick={onPress}>
        {text}
      </button>
    ) : (
      <div {...attributes}>{text}</div>
    );
  },
}));
// The press handler the native action button was last given, so one render can be pressed twice.
const actionButton = vi.hoisted(() => ({ press: null as (() => void) | null }));
vi.mock("../../components/native/native-action-button", () => ({
  NativeActionButton: ({
    label,
    busy,
    onPress,
  }: {
    label: string;
    busy?: boolean;
    onPress: () => void;
  }) => {
    actionButton.press = onPress;
    return (
      <button type="button" disabled={Boolean(busy)} onClick={onPress}>
        {label}
      </button>
    );
  },
}));

const target: GoalResultTarget = { goalId: "goal-quote", version: "2" };

function goal(overrides: Partial<GoalView> = {}): GoalView {
  return {
    id: "goal-quote",
    revision: "1",
    title: "Quote approval",
    phase: "review",
    lastProgress: null,
    upcoming: null,
    waiting: [],
    latestResult: { version: "2", title: "First draft", artifactRef: "artifact-2" },
    delivery: "uncertain",
    budget: { unit: "USD", cap: "100", held: "0", spent: "12.50", unknownCalls: 0 },
    allowedCommands: ["review"],
    ...overrides,
  };
}

/** The card's fixture: uncertain, already read, no push permission, checking allowed. */
function visibleResult(overrides: Partial<VisibleGoalResult> = {}): VisibleGoalResult {
  return { account: 7, view: goal(), readVersion: "2", pushEnabled: false, ...overrides };
}

type RouteSpies = {
  read: Mock<GoalResultRoute["read"]>;
  review: Mock<GoalResultRoute["review"]>;
  openHistory: Mock<GoalResultRoute["openHistory"]>;
};

function routeFor(goalId = "goal-quote"): GoalResultRoute & RouteSpies {
  return {
    goalId,
    read: vi.fn<GoalResultRoute["read"]>(),
    review: vi.fn<GoalResultRoute["review"]>(() => Promise.resolve()),
    openHistory: vi.fn<GoalResultRoute["openHistory"]>(),
  };
}

let host: HTMLElement;
let root: Root;

function show(props: GoalResultProps) {
  act(() => root.render(createElement(GoalResult, props)));
}

function rows(): Element[] {
  return [...(host.querySelector("section")?.children ?? [])];
}

function rowTexts(): string[] {
  return rows().map((row) => row.textContent ?? "");
}

function buttons(): HTMLButtonElement[] {
  return [...host.querySelectorAll<HTMLButtonElement>("button")];
}

/** Action buttons outside the settings group, such as Check delivery. */
function actionButtons(): HTMLButtonElement[] {
  const groupRows = new Set(rows());
  return buttons().filter((button) => !groupRows.has(button));
}

function button(label: string): HTMLButtonElement | undefined {
  return buttons().find((candidate) => candidate.textContent === label);
}

function text(): string {
  return host.textContent ?? "";
}

function nothingShown() {
  expect(host.querySelector("section")).toBeNull();
  expect(rows()).toEqual([]);
  expect(buttons()).toEqual([]);
  expect(text()).toBe("");
}

function press(element: HTMLButtonElement | undefined) {
  if (!element) throw new Error("Expected the button to be shown");
  act(() => element.click());
}

async function pressAsync(element: HTMLButtonElement | undefined) {
  if (!element) throw new Error("Expected the button to be shown");
  await act(async () => element.click());
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  session.switchTo(7);
  actionButton.press = null;
  host = document.createElement("div");
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
});

describe("GoalResult", () => {
  it("shows the card scenario as Needs check with Check delivery, even after reading and without push", () => {
    const nativeRoute = routeFor();
    show({ nativeRoute, visibleResult: visibleResult() });

    expect(host.querySelector("section")?.getAttribute("aria-label")).toBe("Result");
    expect(rowTexts()).toEqual([
      "First draft Version 2",
      "Delivery Needs check",
      "Budget 12.50 of 100 USD",
      "History",
    ]);
    expect(rows().map((row) => row.tagName === "BUTTON")).toEqual([true, false, false, true]);
    expect(rows().map((row) => row.getAttribute("data-chevron"))).toEqual([
      "right",
      null,
      null,
      "right",
    ]);
    expect(actionButtons().map((candidate) => candidate.textContent)).toEqual(["Check delivery"]);
    expect(text()).not.toContain("Delivered");
    expect(text()).not.toContain("goal-quote");
    expect(text()).not.toContain("artifact-2");
    expect(text()).not.toMatch(/[\u00b7\u2014]/);
    expect(nativeRoute.read).not.toHaveBeenCalled();
    expect(nativeRoute.review).not.toHaveBeenCalled();
    expect(nativeRoute.openHistory).not.toHaveBeenCalled();
  });

  it("calls review once per tap, keeps Check delivery busy until it settles, then offers it again", async () => {
    const pending = deferred();
    const nativeRoute = routeFor();
    nativeRoute.review.mockImplementationOnce(() => pending.promise);
    show({ nativeRoute, visibleResult: visibleResult() });

    await pressAsync(button("Check delivery"));
    expect(nativeRoute.review).toHaveBeenCalledExactlyOnceWith(target);
    expect(nativeRoute.read).not.toHaveBeenCalled();
    expect(nativeRoute.openHistory).not.toHaveBeenCalled();
    expect(button("Check delivery")?.disabled).toBe(true);
    expect(text()).not.toMatch(/resend/i);

    await pressAsync(button("Check delivery"));
    expect(nativeRoute.review).toHaveBeenCalledTimes(1);

    act(() => session.rotate());
    expect(button("Check delivery")?.disabled).toBe(true);
    await pressAsync(button("Check delivery"));
    expect(nativeRoute.review).toHaveBeenCalledTimes(1);
    act(() => actionButton.press?.());
    expect(nativeRoute.review).toHaveBeenCalledTimes(1);

    await act(async () => {
      pending.resolve();
      await flush();
    });
    expect(button("Check delivery")?.disabled).toBe(false);

    await pressAsync(button("Check delivery"));
    expect(nativeRoute.review).toHaveBeenCalledTimes(2);
    expect(nativeRoute.review).toHaveBeenLastCalledWith(target);
  });

  it("offers Check delivery again after a failed check without leaving the view stuck", async () => {
    const pending = deferred();
    const nativeRoute = routeFor();
    nativeRoute.review.mockImplementationOnce(() => pending.promise);
    show({ nativeRoute, visibleResult: visibleResult() });

    await pressAsync(button("Check delivery"));
    await act(async () => {
      pending.reject(new Error("review failed"));
      await flush();
    });

    expect(button("Check delivery")?.disabled).toBe(false);
    expect(rowTexts()[1]).toBe("Delivery Needs check");

    await pressAsync(button("Check delivery"));
    expect(nativeRoute.review).toHaveBeenCalledTimes(2);
  });

  it("leaves nothing in flight when the host throws before its check starts", async () => {
    const nativeRoute = routeFor();
    nativeRoute.review.mockImplementationOnce(() => {
      throw new Error("host failure");
    });
    show({ nativeRoute, visibleResult: visibleResult() });

    act(() => {
      expect(() => actionButton.press?.()).toThrow("host failure");
    });
    expect(button("Check delivery")?.disabled).toBe(false);

    await pressAsync(button("Check delivery"));
    expect(nativeRoute.review).toHaveBeenCalledTimes(2);
    expect(nativeRoute.review).toHaveBeenLastCalledWith(target);
  });

  it("does not stay busy when the host's check returns nothing to wait for", async () => {
    const nativeRoute = routeFor();
    nativeRoute.review.mockImplementationOnce(() => undefined as unknown as Promise<void>);
    show({ nativeRoute, visibleResult: visibleResult() });

    await pressAsync(button("Check delivery"));
    expect(nativeRoute.review).toHaveBeenCalledExactlyOnceWith(target);
    expect(button("Check delivery")?.disabled).toBe(false);
  });

  it("does not offer Check delivery when the server does not allow review", () => {
    const nativeRoute = routeFor();
    show({
      nativeRoute,
      visibleResult: visibleResult({ view: goal({ allowedCommands: [] }) }),
    });

    expect(rowTexts()[1]).toBe("Delivery Needs check");
    expect(button("Check delivery")).toBeUndefined();
    expect(actionButtons()).toEqual([]);
    expect(button("First draft Version 2")).toBeDefined();
    expect(button("History")).toBeDefined();
  });

  it.each<[GoalView["delivery"], string]>([
    ["uncertain", "Needs check"],
    ["accepted", "Received"],
    ["confirmed", "Delivered"],
    ["silent", "Saved"],
    ["pending", "Saved"],
    ["deferred", "Saved"],
    ["sending", "Saved"],
    ["failed", "Saved"],
    ["cancelled", "Saved"],
    [null, "Saved"],
  ])(
    "shows delivery %s as %s and offers Check delivery only for an unknown send",
    (delivery, label) => {
      const nativeRoute = routeFor();
      show({
        nativeRoute,
        visibleResult: visibleResult({ view: goal({ delivery, allowedCommands: ["review"] }) }),
      });

      expect(rowTexts()[1]).toBe(`Delivery ${label}`);
      expect(text().includes("Delivered")).toBe(delivery === "confirmed");
      expect(text().includes("Received")).toBe(delivery === "accepted");
      expect(button("Check delivery") !== undefined).toBe(delivery === "uncertain");
      expect(text()).not.toMatch(/[\u00b7\u2014]/);
    },
  );

  it("shows Delivered and the new version after the host's refreshed projection follows a check", async () => {
    const nativeRoute = routeFor();
    show({ nativeRoute, visibleResult: visibleResult() });

    await pressAsync(button("Check delivery"));
    expect(nativeRoute.review).toHaveBeenCalledExactlyOnceWith(target);

    show({
      nativeRoute,
      visibleResult: visibleResult({
        view: goal({
          latestResult: { version: "3", title: "Final quote", artifactRef: "artifact-3" },
          delivery: "confirmed",
          budget: { unit: "USD", cap: "100", held: "0", spent: "20", unknownCalls: 0 },
        }),
      }),
    });

    expect(rowTexts()).toEqual([
      "Final quote Version 3",
      "Delivery Delivered",
      "Budget 20 of 100 USD",
      "History",
    ]);
    expect(button("Check delivery")).toBeUndefined();
    expect(actionButtons()).toEqual([]);
    expect(text()).not.toContain("First draft");
    expect(text()).not.toContain("12.50");
    expect(text()).not.toContain("Needs check");
    expect(nativeRoute.read).not.toHaveBeenCalled();
    expect(nativeRoute.openHistory).not.toHaveBeenCalled();
    expect(nativeRoute.review).toHaveBeenCalledTimes(1);

    press(button("Final quote Version 3"));
    expect(nativeRoute.read).toHaveBeenCalledExactlyOnceWith({
      goalId: "goal-quote",
      version: "3",
    });
  });

  it("opens the result through read with the route's goal and the projection's version", () => {
    const nativeRoute = routeFor();
    show({ nativeRoute, visibleResult: visibleResult({ readVersion: "2", pushEnabled: false }) });

    const resultRow = button("First draft Version 2");
    expect(resultRow).toBeDefined();
    press(resultRow);
    expect(nativeRoute.read).toHaveBeenCalledExactlyOnceWith(target);
    expect(nativeRoute.review).not.toHaveBeenCalled();
    expect(nativeRoute.openHistory).not.toHaveBeenCalled();
  });

  it.each<[GoalView["delivery"], string]>([
    ["uncertain", "Needs check"],
    ["silent", "Saved"],
    ["pending", "Saved"],
    ["failed", "Saved"],
  ])("never shows Delivered when version 2 was read and delivery is %s", (delivery, label) => {
    const nativeRoute = routeFor();
    show({
      nativeRoute,
      visibleResult: visibleResult({
        view: goal({ delivery, allowedCommands: [] }),
        readVersion: "2",
        pushEnabled: true,
      }),
    });

    expect(button("First draft Version 2")).toBeDefined();
    expect(rowTexts()[1]).toBe(`Delivery ${label}`);
    expect(text()).not.toContain("Delivered");
  });

  it("keeps the result row inert when the projection has no artifact to open", () => {
    const nativeRoute = routeFor();
    show({
      nativeRoute,
      visibleResult: visibleResult({
        view: goal({
          latestResult: { version: "2", title: "First draft", artifactRef: null },
          allowedCommands: ["review"],
        }),
      }),
    });

    const resultRow = rows()[0];
    expect(resultRow?.tagName).not.toBe("BUTTON");
    expect(resultRow?.getAttribute("data-chevron")).toBeNull();
    expect(resultRow?.textContent).toBe("First draft Version 2");
    expect(rows().map((row) => row.getAttribute("data-chevron"))).toEqual([
      null,
      null,
      null,
      "right",
    ]);
    expect(rows().map((row) => row.tagName === "BUTTON")).toEqual([false, false, false, true]);
    expect(button("First draft Version 2")).toBeUndefined();
    expect(rowTexts()[1]).toBe("Delivery Needs check");
    expect(button("Check delivery")).toBeDefined();
    expect(button("History")).toBeDefined();
  });

  it.each<[GoalView["delivery"], string]>([
    ["confirmed", "Delivered"],
    ["silent", "Saved"],
  ])(
    "offers neither read nor review without an artifact when delivery is %s",
    (delivery, label) => {
      const nativeRoute = routeFor();
      show({
        nativeRoute,
        visibleResult: visibleResult({
          view: goal({
            delivery,
            allowedCommands: ["review"],
            latestResult: { version: "2", title: "First draft", artifactRef: null },
          }),
        }),
      });

      expect(rowTexts()).toEqual([
        "First draft Version 2",
        `Delivery ${label}`,
        "Budget 12.50 of 100 USD",
        "History",
      ]);
      expect(rows().map((row) => row.tagName === "BUTTON")).toEqual([false, false, false, true]);
      expect(rows().map((row) => row.getAttribute("data-chevron"))).toEqual([
        null,
        null,
        null,
        "right",
      ]);
      expect(button("Check delivery")).toBeUndefined();
      expect(actionButtons()).toEqual([]);
      expect(nativeRoute.read).not.toHaveBeenCalled();
      expect(nativeRoute.review).not.toHaveBeenCalled();
    },
  );

  it("offers only History when there is no artifact to open and review is not allowed", () => {
    const nativeRoute = routeFor();
    show({
      nativeRoute,
      visibleResult: visibleResult({
        view: goal({
          latestResult: { version: "2", title: "First draft", artifactRef: null },
          allowedCommands: [],
        }),
      }),
    });

    expect(
      rows()
        .filter((row) => row.tagName === "BUTTON")
        .map((row) => row.textContent),
    ).toEqual(["History"]);
    expect(actionButtons()).toEqual([]);
  });

  it("renders nothing after the projection is cleared to null or undefined", () => {
    const nativeRoute = routeFor();
    show({ nativeRoute, visibleResult: visibleResult() });
    expect(rowTexts()).toHaveLength(4);

    show({ nativeRoute, visibleResult: null });
    nothingShown();

    show({ nativeRoute, visibleResult: visibleResult() });
    expect(rowTexts()).toHaveLength(4);

    show({ nativeRoute, visibleResult: undefined });
    nothingShown();

    show({ nativeRoute });
    nothingShown();
    expect(nativeRoute.read).not.toHaveBeenCalled();
    expect(nativeRoute.review).not.toHaveBeenCalled();
    expect(nativeRoute.openHistory).not.toHaveBeenCalled();
  });

  it.each<[string, VisibleGoalResult | null | undefined]>([
    ["null", null],
    ["undefined", undefined],
  ])("renders nothing from the first render when the projection is %s", (_case, visible) => {
    const nativeRoute = routeFor();
    show({ nativeRoute, visibleResult: visible });
    nothingShown();
  });

  it("hides the previous account's result after a session switch, then shows the new account's projection", () => {
    const nativeRoute = routeFor();
    show({ nativeRoute, visibleResult: visibleResult({ account: 7 }) });
    expect(rowTexts()).toHaveLength(4);

    act(() => session.switchTo(9));

    nothingShown();
    expect(nativeRoute.read).not.toHaveBeenCalled();
    expect(nativeRoute.review).not.toHaveBeenCalled();
    expect(nativeRoute.openHistory).not.toHaveBeenCalled();

    show({ nativeRoute, visibleResult: visibleResult({ account: 9 }) });
    expect(rowTexts()[0]).toBe("First draft Version 2");
    press(button("First draft Version 2"));
    expect(nativeRoute.read).toHaveBeenCalledExactlyOnceWith(target);
  });

  it("shows nothing for a projection read under another account than the signed-in one", () => {
    const nativeRoute = routeFor();
    show({ nativeRoute, visibleResult: visibleResult({ account: 7 }) });
    expect(rowTexts()).toHaveLength(4);

    for (const account of [6, 8]) {
      show({ nativeRoute, visibleResult: visibleResult({ account }) });
      nothingShown();
    }
    expect(nativeRoute.read).not.toHaveBeenCalled();
    expect(nativeRoute.review).not.toHaveBeenCalled();
    expect(nativeRoute.openHistory).not.toHaveBeenCalled();
  });

  it("shows nothing when the projection belongs to another goal than the route", () => {
    const nativeRoute = routeFor();
    show({ nativeRoute, visibleResult: visibleResult() });
    expect(rowTexts()).toHaveLength(4);

    show({
      nativeRoute,
      visibleResult: visibleResult({ view: goal({ id: "goal-other", title: "Other" }) }),
    });
    nothingShown();

    show({ nativeRoute: routeFor("goal-other"), visibleResult: visibleResult() });
    nothingShown();
  });

  it("keeps the view on a same-account session change or an equal refreshed projection and emits no work", () => {
    const nativeRoute = routeFor();
    show({ nativeRoute, visibleResult: visibleResult() });
    const before = rowTexts();

    act(() => session.rotate());
    expect(rowTexts()).toEqual(before);

    show({ nativeRoute, visibleResult: visibleResult() });
    expect(rowTexts()).toEqual(before);

    expect(nativeRoute.read).not.toHaveBeenCalled();
    expect(nativeRoute.review).not.toHaveBeenCalled();
    expect(nativeRoute.openHistory).not.toHaveBeenCalled();

    press(button("First draft Version 2"));
    expect(nativeRoute.read).toHaveBeenCalledExactlyOnceWith(target);
  });

  it("renders nothing when the goal has no stored result yet", () => {
    const nativeRoute = routeFor();
    show({ nativeRoute, visibleResult: visibleResult() });
    expect(rowTexts()).toHaveLength(4);

    show({
      nativeRoute,
      visibleResult: visibleResult({ view: goal({ latestResult: null }) }),
    });
    nothingShown();
    expect(nativeRoute.read).not.toHaveBeenCalled();
    expect(nativeRoute.review).not.toHaveBeenCalled();
  });

  it("renders nothing from the first render when no stored result exists", () => {
    const nativeRoute = routeFor();
    show({ nativeRoute, visibleResult: visibleResult({ view: goal({ latestResult: null }) }) });
    nothingShown();
  });

  it("opens history for the routed goal only and shows budget detail only with unknown-cost calls", () => {
    const nativeRoute = routeFor();
    show({ nativeRoute, visibleResult: visibleResult() });

    expect(rowTexts()[0]).toBe("First draft Version 2");
    expect(rowTexts()[2]).toBe("Budget 12.50 of 100 USD");
    expect(text()).not.toMatch(/unknown cost/);

    press(button("History"));
    expect(nativeRoute.openHistory).toHaveBeenCalledExactlyOnceWith({ goalId: "goal-quote" });
    expect(nativeRoute.read).not.toHaveBeenCalled();
    expect(nativeRoute.review).not.toHaveBeenCalled();

    show({
      nativeRoute,
      visibleResult: visibleResult({
        view: goal({
          budget: { unit: "USD", cap: "100", held: "0", spent: "12.50", unknownCalls: 1 },
        }),
      }),
    });
    expect(rowTexts()[2]).toBe("Budget 1 call of unknown cost 12.50 of 100 USD");
    expect(text()).not.toMatch(/[\u00b7\u2014]/);

    show({
      nativeRoute,
      visibleResult: visibleResult({
        view: goal({
          budget: { unit: "USD", cap: "100", held: "0", spent: "12.50", unknownCalls: 4 },
        }),
      }),
    });
    expect(rowTexts()[2]).toBe("Budget 4 calls of unknown cost 12.50 of 100 USD");
    expect(text()).not.toMatch(/[\u00b7\u2014]/);
    expect(nativeRoute.read).not.toHaveBeenCalled();
    expect(nativeRoute.review).not.toHaveBeenCalled();
    expect(nativeRoute.openHistory).toHaveBeenCalledTimes(1);
  });

  it("does not block the new entry when the result version changes while a check is in flight", async () => {
    const first = deferred();
    const second = deferred();
    const nativeRoute = routeFor();
    nativeRoute.review
      .mockImplementationOnce(() => first.promise)
      .mockImplementationOnce(() => second.promise);
    show({ nativeRoute, visibleResult: visibleResult() });

    await pressAsync(button("Check delivery"));
    expect(button("Check delivery")?.disabled).toBe(true);

    show({
      nativeRoute,
      visibleResult: visibleResult({
        view: goal({
          latestResult: { version: "3", title: "Next result", artifactRef: "artifact-3" },
        }),
      }),
    });

    expect(rowTexts()[0]).toBe("Next result Version 3");
    expect(button("Check delivery")?.disabled).toBe(false);
    await pressAsync(button("Check delivery"));
    expect(nativeRoute.review).toHaveBeenLastCalledWith({ goalId: "goal-quote", version: "3" });
    expect(nativeRoute.review).toHaveBeenCalledTimes(2);
    expect(button("Check delivery")?.disabled).toBe(true);

    await act(async () => {
      first.resolve();
      await flush();
    });
    expect(button("Check delivery")?.disabled).toBe(true);

    await act(async () => {
      second.resolve();
      await flush();
    });
    expect(button("Check delivery")?.disabled).toBe(false);
  });

  it("does not block the new entry when the route moves to another goal while a check is in flight", async () => {
    const first = deferred();
    const second = deferred();
    const quoteRoute = routeFor();
    quoteRoute.review.mockImplementationOnce(() => first.promise);
    show({ nativeRoute: quoteRoute, visibleResult: visibleResult() });
    await pressAsync(button("Check delivery"));
    expect(button("Check delivery")?.disabled).toBe(true);

    const otherRoute = routeFor("goal-other");
    otherRoute.review.mockImplementationOnce(() => second.promise);
    show({
      nativeRoute: otherRoute,
      visibleResult: visibleResult({
        view: goal({
          id: "goal-other",
          latestResult: { version: "2", title: "Other result", artifactRef: "artifact-2" },
        }),
      }),
    });

    expect(button("Check delivery")?.disabled).toBe(false);
    await pressAsync(button("Check delivery"));
    expect(otherRoute.review).toHaveBeenCalledExactlyOnceWith({
      goalId: "goal-other",
      version: "2",
    });
    expect(quoteRoute.review).toHaveBeenCalledTimes(1);
    expect(button("Check delivery")?.disabled).toBe(true);

    await act(async () => {
      first.resolve();
      await flush();
    });
    expect(button("Check delivery")?.disabled).toBe(true);

    await act(async () => {
      second.resolve();
      await flush();
    });
    expect(button("Check delivery")?.disabled).toBe(false);
  });

  it("does not let a check from the previous account block or clear the new account's entry", async () => {
    const first = deferred();
    const second = deferred();
    const nativeRoute = routeFor();
    nativeRoute.review
      .mockImplementationOnce(() => first.promise)
      .mockImplementationOnce(() => second.promise);
    show({ nativeRoute, visibleResult: visibleResult({ account: 7 }) });
    await pressAsync(button("Check delivery"));
    expect(button("Check delivery")?.disabled).toBe(true);

    act(() => session.switchTo(9));
    nothingShown();

    show({ nativeRoute, visibleResult: visibleResult({ account: 9 }) });
    expect(button("Check delivery")?.disabled).toBe(false);
    await pressAsync(button("Check delivery"));
    expect(nativeRoute.review).toHaveBeenLastCalledWith(target);
    expect(nativeRoute.review).toHaveBeenCalledTimes(2);
    expect(button("Check delivery")?.disabled).toBe(true);

    await act(async () => {
      first.resolve();
      await flush();
    });
    expect(button("Check delivery")?.disabled).toBe(true);

    await act(async () => {
      second.resolve();
      await flush();
    });
    expect(button("Check delivery")?.disabled).toBe(false);
  });

  it("starts one check when the same render is pressed twice before it can show busy", async () => {
    const pending = deferred();
    const nativeRoute = routeFor();
    nativeRoute.review.mockImplementationOnce(() => pending.promise);
    show({ nativeRoute, visibleResult: visibleResult() });

    act(() => {
      actionButton.press?.();
      actionButton.press?.();
    });
    expect(nativeRoute.review).toHaveBeenCalledExactlyOnceWith(target);
    expect(button("Check delivery")?.disabled).toBe(true);

    await act(async () => {
      pending.resolve();
      await flush();
    });
    expect(button("Check delivery")?.disabled).toBe(false);
  });

  it("keeps a view's own check busy when its projection is cleared and shown again before it settles", async () => {
    const pending = deferred();
    const nativeRoute = routeFor();
    nativeRoute.review.mockImplementationOnce(() => pending.promise);
    show({ nativeRoute, visibleResult: visibleResult() });
    await pressAsync(button("Check delivery"));
    expect(button("Check delivery")?.disabled).toBe(true);

    show({ nativeRoute, visibleResult: null });
    nothingShown();

    show({ nativeRoute, visibleResult: visibleResult() });
    expect(button("Check delivery")?.disabled).toBe(true);
    await pressAsync(button("Check delivery"));
    expect(nativeRoute.review).toHaveBeenCalledTimes(1);

    await act(async () => {
      pending.resolve();
      await flush();
    });
    expect(button("Check delivery")?.disabled).toBe(false);
  });

  it("keeps each view's own check busy while another view's check is in flight", async () => {
    const first = deferred();
    const second = deferred();
    const quoteRoute = routeFor();
    quoteRoute.review.mockImplementationOnce(() => first.promise);
    const quote = visibleResult();
    show({ nativeRoute: quoteRoute, visibleResult: quote });
    await pressAsync(button("Check delivery"));
    expect(button("Check delivery")?.disabled).toBe(true);

    const otherRoute = routeFor("goal-other");
    otherRoute.review.mockImplementationOnce(() => second.promise);
    show({
      nativeRoute: otherRoute,
      visibleResult: visibleResult({
        view: goal({
          id: "goal-other",
          latestResult: { version: "2", title: "Other result", artifactRef: "artifact-2" },
        }),
      }),
    });
    expect(button("Check delivery")?.disabled).toBe(false);
    await pressAsync(button("Check delivery"));
    expect(button("Check delivery")?.disabled).toBe(true);

    show({ nativeRoute: quoteRoute, visibleResult: quote });
    expect(button("Check delivery")?.disabled).toBe(true);
    act(() => actionButton.press?.());
    expect(quoteRoute.review).toHaveBeenCalledTimes(1);

    await act(async () => {
      second.resolve();
      await flush();
    });
    expect(button("Check delivery")?.disabled).toBe(true);

    await act(async () => {
      first.resolve();
      await flush();
    });
    expect(button("Check delivery")?.disabled).toBe(false);
    await pressAsync(button("Check delivery"));
    expect(quoteRoute.review).toHaveBeenCalledTimes(2);
    expect(otherRoute.review).toHaveBeenCalledTimes(1);
  });

  it("tells a new version apart from the one being checked when the title stays the same", async () => {
    const first = deferred();
    const second = deferred();
    const nativeRoute = routeFor();
    nativeRoute.review
      .mockImplementationOnce(() => first.promise)
      .mockImplementationOnce(() => second.promise);
    show({ nativeRoute, visibleResult: visibleResult() });
    await pressAsync(button("Check delivery"));
    expect(button("Check delivery")?.disabled).toBe(true);

    show({
      nativeRoute,
      visibleResult: visibleResult({
        view: goal({
          latestResult: { version: "3", title: "First draft", artifactRef: "artifact-3" },
        }),
      }),
    });
    expect(rowTexts()[0]).toBe("First draft Version 3");
    expect(button("Check delivery")?.disabled).toBe(false);
    await pressAsync(button("Check delivery"));
    expect(nativeRoute.review).toHaveBeenLastCalledWith({ goalId: "goal-quote", version: "3" });
    expect(button("Check delivery")?.disabled).toBe(true);

    await act(async () => {
      first.resolve();
      await flush();
    });
    expect(button("Check delivery")?.disabled).toBe(true);
    act(() => actionButton.press?.());
    expect(nativeRoute.review).toHaveBeenCalledTimes(2);

    await act(async () => {
      second.resolve();
      await flush();
    });
    expect(button("Check delivery")?.disabled).toBe(false);
  });
});

function offerFor(
  visible: VisibleGoalResult | null | undefined,
  account = 7,
  goalId = "goal-quote",
): GoalResultOffer | null {
  return goalResultOffer({ goalId }, visible, account);
}

function intentsFor(visible: VisibleGoalResult): readonly GoalResultIntent[] {
  const offer = offerFor(visible);
  if (!offer) throw new Error("Expected an offer for an authorized projection");
  return offer.intents;
}

describe("goalResultState", () => {
  it.each<[GoalView["delivery"], GoalResultState]>([
    ["confirmed", "confirmed"],
    ["accepted", "accepted"],
    ["uncertain", "unknown"],
  ])("maps %s delivery to %s", (delivery, state) => {
    expect(goalResultState(delivery)).toBe(state);
  });

  it.each<[GoalView["delivery"], GoalResultState]>([
    ["silent", "saved"],
    ["pending", "saved"],
    ["deferred", "saved"],
    ["sending", "saved"],
    ["failed", "saved"],
    ["cancelled", "saved"],
    [null, "saved"],
  ])("maps %s delivery to saved", (delivery, state) => {
    expect(goalResultState(delivery)).toBe(state);
  });
});

describe("goalResultOffer", () => {
  it("offers the card scenario with read and review", () => {
    const visible = visibleResult();
    const offer = offerFor(visible);

    expect(offer).not.toBeNull();
    expect(offer?.result).toEqual(visible.view.latestResult);
    expect(offer?.state).toBe("unknown");
    expect(offer?.intents).toEqual(["read", "review"]);
  });

  it("offers nothing without an authorized projection", () => {
    expect(offerFor(visibleResult())).not.toBeNull();
    expect(offerFor(null)).toBeNull();
    expect(offerFor(undefined)).toBeNull();
  });

  it("offers nothing for a projection read under another account", () => {
    expect(offerFor(visibleResult({ account: 7 }))).not.toBeNull();
    expect(offerFor(visibleResult({ account: 6 }))).toBeNull();
    expect(offerFor(visibleResult({ account: 8 }))).toBeNull();
    expect(offerFor(visibleResult({ account: 9 }))).toBeNull();
  });

  it("offers nothing when the projection is for another goal than the route", () => {
    expect(offerFor(visibleResult())).not.toBeNull();
    expect(offerFor(visibleResult(), 7, "goal-other")).toBeNull();
    expect(offerFor(visibleResult({ view: goal({ id: "goal-other" }) }))).toBeNull();
  });

  it("offers nothing when the goal has no stored result", () => {
    expect(offerFor(visibleResult())).not.toBeNull();
    expect(offerFor(visibleResult({ view: goal({ latestResult: null }) }))).toBeNull();
  });

  it.each<[string, VisibleGoalResult]>([
    [
      "push off, never read, silent delivery, no commands",
      visibleResult({
        readVersion: null,
        pushEnabled: false,
        view: goal({ delivery: "silent", allowedCommands: [] }),
      }),
    ],
    [
      "push off, already read, unknown delivery, no commands",
      visibleResult({
        readVersion: "2",
        pushEnabled: false,
        view: goal({ delivery: "uncertain", allowedCommands: [] }),
      }),
    ],
    [
      "push on, failed delivery, unrelated commands",
      visibleResult({
        readVersion: null,
        pushEnabled: true,
        view: goal({ delivery: "failed", allowedCommands: ["pause", "stop"] }),
      }),
    ],
  ])("offers read only (%s)", (_case, visible) => {
    expect(intentsFor(visible)).toEqual(["read"]);
  });

  it("offers review only for an unknown send the server allows checking", () => {
    expect(
      intentsFor(
        visibleResult({ view: goal({ delivery: "uncertain", allowedCommands: ["review"] }) }),
      ),
    ).toEqual(["read", "review"]);
    expect(
      intentsFor(visibleResult({ view: goal({ delivery: "uncertain", allowedCommands: [] }) })),
    ).toEqual(["read"]);
    expect(
      intentsFor(
        visibleResult({
          view: goal({ delivery: "uncertain", allowedCommands: ["pause", "stop", "revise"] }),
        }),
      ),
    ).toEqual(["read"]);
  });

  it.each<GoalView["delivery"]>([
    "accepted",
    "confirmed",
    "silent",
    "pending",
    "deferred",
    "sending",
    "failed",
    "cancelled",
    null,
  ])("never offers review for %s delivery even when allowed", (delivery) => {
    const visible = visibleResult({ view: goal({ delivery, allowedCommands: ["review"] }) });
    expect(intentsFor(visible)).toEqual(["read"]);
  });

  it("offers review alone when there is no artifact to open and the unknown send may be checked", () => {
    const visible = visibleResult({
      view: goal({
        delivery: "uncertain",
        allowedCommands: ["review"],
        latestResult: { version: "2", title: "First draft", artifactRef: null },
      }),
    });
    expect(intentsFor(visible)).toEqual(["review"]);
  });

  it("offers no intents when there is no artifact to open and review is not allowed", () => {
    const visible = visibleResult({
      view: goal({
        delivery: "uncertain",
        allowedCommands: [],
        latestResult: { version: "2", title: "First draft", artifactRef: null },
      }),
    });
    const offer = offerFor(visible);
    const intents: readonly GoalResultIntent[] = offer?.intents ?? [];
    expect(offer).not.toBeNull();
    expect(intents).toEqual([]);
  });

  it.each<GoalView["delivery"]>([
    "accepted",
    "confirmed",
    "silent",
    "pending",
    "deferred",
    "sending",
    "failed",
    "cancelled",
    null,
  ])(
    "offers no intent without an artifact when delivery is %s even if review is allowed",
    (delivery) => {
      const visible = visibleResult({
        view: goal({
          delivery,
          allowedCommands: ["review"],
          latestResult: { version: "2", title: "First draft", artifactRef: null },
        }),
      });
      expect(intentsFor(visible)).toEqual([]);
    },
  );

  it("keeps the state unknown and the intents unchanged when the result version was already read", () => {
    const unread = offerFor(visibleResult({ readVersion: null }));
    const read = offerFor(visibleResult({ readVersion: "2" }));
    expect(read?.state).toBe("unknown");
    expect(read?.intents).toEqual(unread?.intents);
    expect(read?.intents).toEqual(["read", "review"]);
  });

  it("does not change state or intents with push permission", () => {
    const off = offerFor(visibleResult({ pushEnabled: false }));
    const on = offerFor(visibleResult({ pushEnabled: true }));
    expect(off?.state).toBe("unknown");
    expect(on?.state).toBe(off?.state);
    expect(on?.intents).toEqual(off?.intents);
  });

  it("takes the state from the projection's proved delivery, not the read position", () => {
    expect(
      offerFor(visibleResult({ readVersion: "2", view: goal({ delivery: "uncertain" }) }))?.state,
    ).toBe("unknown");
    expect(
      offerFor(visibleResult({ readVersion: null, view: goal({ delivery: "confirmed" }) }))?.state,
    ).toBe("confirmed");
    expect(
      offerFor(visibleResult({ readVersion: "2", view: goal({ delivery: "silent" }) }))?.state,
    ).toBe("saved");
  });
});
