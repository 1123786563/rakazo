// @vitest-environment jsdom

import type {
  GoalMarkRead,
  GoalNotFound,
  GoalRecord,
  GoalReview,
  GoalView,
} from "@rakazo/contracts";
import { projectGoalView, toGoalDecision } from "@rakazo/contracts";
import { deferred } from "@rakazo/core/test-async";
import type { ReactNode } from "react";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { GoalResultOpened, GoalResultOpenRequest, GoalResultProps } from "./GoalResult";
import { deliveryStatusLabel, GoalResult } from "./GoalResult";

const GOAL = "6d1b3f0a-2c4e-4b8d-9f1a-7e5c3d2b1a09";
const OWNER = "a3b4c5d6-e7f8-4a9b-8c1d-2e3f4a5b6c7d";
const ENTRY = "9c8b7a6d-5e4f-4b9c-8c2d-1e0f9a8b7c6d";
const ACTION = "action-quote-2";
const EVIDENCE = "evidence-quote-2";
const ARTIFACT = "artifact-quote-2";
const VIEWER = "account-ada";
const OTHER_VIEWER = "account-bea";
const ID_1 = "00000000-0000-4000-8000-000000000001";
const ID_2 = "00000000-0000-4000-8000-000000000002";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const NOT_FOUND: GoalNotFound = { code: "not_found" };

/** The stored goal of the task's sample: result version 2, a delivery nobody can prove yet. */
function stored(changes: Partial<GoalRecord> = {}): GoalRecord {
  return {
    id: GOAL,
    revision: "7",
    ownerId: OWNER,
    audience: "private",
    entryId: ENTRY,
    phase: "review",
    title: "Weekly report",
    lastProgress: null,
    upcoming: null,
    waiting: [{ kind: "uncertain", actionId: ACTION, lastEvidence: EVIDENCE }],
    latestResult: { version: "2", title: "报价", artifactId: ARTIFACT },
    delivery: "uncertain",
    deliveryReceipt: null,
    budget: { unit: "credits", cap: "100", held: "0", spent: "12", unknownCalls: 0 },
    allowedCommands: ["review"],
    ...changes,
  };
}

/** What the real projection lets the goal's owner read. */
function projection(record: GoalRecord = stored()): GoalView {
  const view = projectGoalView(record, {
    accountId: OWNER,
    entries: [{ kind: "private", id: ENTRY }],
  });
  if ("code" in view) throw new Error("The sample goal is not visible to its owner");
  return view;
}

let container: HTMLDivElement;
let root: Root;
let nextCommand = 0;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  nextCommand = 0;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
  container.remove();
  vi.unstubAllGlobals();
});

async function show(node: ReactNode) {
  await act(async () => {
    root.render(node);
  });
}

/** Closing the window and opening the goal again: the same projection, a fresh component. */
async function reopen(node: ReactNode) {
  await act(async () => {
    root.unmount();
  });
  root = createRoot(container);
  await show(node);
}

async function click(element: Element) {
  await act(async () => {
    (element as HTMLElement).click();
  });
}

function buttons(): HTMLButtonElement[] {
  return [...container.querySelectorAll("button")];
}

function button(name: string): HTMLButtonElement {
  const found = buttons().find((candidate) => candidate.textContent?.trim() === name);
  if (!found) throw new Error(`No "${name}" button`);
  return found;
}

const labels = () => buttons().map((candidate) => candidate.textContent?.trim());
const disabled = (element: HTMLButtonElement) => element.getAttribute("aria-disabled") === "true";
const heading = () => container.querySelector("h3")?.textContent ?? "";
const versionText = () => container.querySelector("h3")?.nextElementSibling?.textContent ?? "";
const paragraphs = () =>
  [...container.querySelectorAll("p")].map((paragraph) => paragraph.textContent?.trim() ?? "");
/** The previews on screen, in order; there is one at most. */
const previews = () =>
  [...container.querySelectorAll("output")].map((preview) => preview.textContent ?? "");
const pageText = () => (container.textContent ?? "").replace(/\s+/g, " ").trim();

/** Text and attribute values a reader or assistive technology can get, as single words. */
function shownWords(): string[] {
  const words: string[] = [];
  for (const element of container.querySelectorAll("*")) {
    for (const attribute of [...element.attributes])
      words.push(...attribute.value.split(/\s+/).filter(Boolean));
  }
  const visit = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE)
      words.push(...(node.textContent ?? "").split(/\s+/).filter(Boolean));
    node.childNodes.forEach(visit);
  };
  visit(container);
  return words;
}

function props(changes: Partial<GoalResultProps> = {}, record: GoalRecord = stored()) {
  return {
    view: projection(record),
    allowedCommands: ["review"],
    viewer: VIEWER,
    newCommandId: () => `00000000-0000-4000-8000-${String(++nextCommand).padStart(12, "0")}`,
    ...changes,
  } satisfies GoalResultProps;
}

function spies() {
  return {
    onReview: vi.fn<(intent: GoalReview) => undefined>(),
    onMarkRead: vi.fn<(intent: GoalMarkRead) => void>(),
    openResult: vi.fn<(request: GoalResultOpenRequest) => Promise<GoalResultOpened>>(async () => ({
      content: "报价第 2 版正文",
    })),
  };
}

/** The intent as the host sends it on the wire: valid when the contract reads it back the same. */
function roundTrips(intent: GoalReview | GoalMarkRead) {
  const { kind, ...wire } = intent;
  return toGoalDecision(wire);
}

it("shows the result at its version with the open check, before and after the window is reopened", async () => {
  const { onReview, onMarkRead, openResult } = spies();
  const expected = ["报价", "Version 2", "Needs a check"];
  const read = () => [heading(), versionText(), ...paragraphs()];

  await show(<GoalResult {...props({ onReview, onMarkRead, openResult })} />);
  expect(read()).toEqual(expected);
  expect(labels()).toEqual(["Open", "Check", "Mark as read"]);
  expect(container.querySelector("section")?.getAttribute("aria-label")).toBe("Result");

  await reopen(<GoalResult {...props({ onReview, onMarkRead, openResult })} />);
  expect(read()).toEqual(expected);
  expect(labels()).toEqual(["Open", "Check", "Mark as read"]);
  // Reopening reads the projection again; it sends nothing by itself.
  expect(onReview).not.toHaveBeenCalled();
  expect(onMarkRead).not.toHaveBeenCalled();
  expect(openResult).not.toHaveBeenCalled();
});

it("checks the delivery once through review and sends nothing else", async () => {
  const { onReview, onMarkRead, openResult } = spies();
  const first = props({ onReview, onMarkRead, openResult });
  await show(<GoalResult {...first} />);

  await click(button("Check"));
  expect(onReview).toHaveBeenCalledTimes(1);
  const intent = onReview.mock.calls[0]![0];
  expect(intent).toEqual({
    kind: "review",
    goalId: GOAL,
    commandId: ID_1,
    expectedRevision: "7",
    actionId: ACTION,
    // A check asks the receiver what happened; it never approves another send.
    resolution: "query",
  });
  expect(roundTrips(intent)).toEqual(intent);
  expect(onMarkRead).not.toHaveBeenCalled();
  expect(openResult).not.toHaveBeenCalled();

  // The same projection on screen sends nothing more, by a second click or a second read.
  expect(disabled(button("Check"))).toBe(true);
  await click(button("Check"));
  await show(<GoalResult {...first} />);
  expect(disabled(button("Check"))).toBe(true);
  await click(button("Check"));
  expect(onReview).toHaveBeenCalledTimes(1);

  // The server's answer arrives as a new revision: the check is offered again for it.
  await show(<GoalResult {...props({ onReview, onMarkRead }, stored({ revision: "8" }))} />);
  expect(disabled(button("Check"))).toBe(false);
  await click(button("Check"));
  expect(onReview).toHaveBeenCalledTimes(2);
  expect(onReview.mock.calls[1]![0]).toMatchObject({ expectedRevision: "8", commandId: ID_2 });
});

it("offers the check only when the server allows review and an action is unknown", async () => {
  const { openResult, onReview, onMarkRead } = spies();
  const shared = { openResult, onReview, onMarkRead };
  await show(<GoalResult {...props({ ...shared, allowedCommands: [] })} />);
  expect(labels()).toEqual(["Open", "Mark as read"]);

  await show(<GoalResult {...props(shared, stored({ waiting: [] }))} />);
  expect(labels()).toEqual(["Open", "Mark as read"]);

  // The allowed commands the host passes guide the screen, whatever the stored record said.
  const older = stored({ allowedCommands: ["pause"] as GoalRecord["allowedCommands"] });
  await show(<GoalResult {...props({ ...shared, allowedCommands: ["review"] }, older)} />);
  expect(labels()).toEqual(["Open", "Check", "Mark as read"]);
  await click(button("Check"));
  expect(onReview).toHaveBeenCalledTimes(1);

  // The prop governs the other way too, and only the exact command allows the check.
  await show(
    <GoalResult
      {...props({ ...shared, allowedCommands: ["pause"] }, stored({ allowedCommands: ["review"] }))}
    />,
  );
  expect(labels()).toEqual(["Open", "Mark as read"]);
  await reopen(
    <GoalResult {...props({ ...shared, allowedCommands: ["pause", "review"] }, older)} />,
  );
  expect(labels()).toEqual(["Open", "Check", "Mark as read"]);
  await click(button("Check"));
  expect(onReview).toHaveBeenCalledTimes(2);
  const nearMisses = ["Review", "review ", "preview"] as unknown as GoalView["allowedCommands"];
  await reopen(<GoalResult {...props({ ...shared, allowedCommands: nearMisses }, older)} />);
  expect(labels()).toEqual(["Open", "Mark as read"]);

  await show(<GoalResult {...props({ ...shared, view: NOT_FOUND })} />);
  expect(buttons()).toEqual([]);
  expect(pageText()).toBe("");
  expect(container.innerHTML).toBe("");
});

it("keeps an unknown delivery unknown when the result is marked read", async () => {
  const { onReview, onMarkRead, openResult } = spies();
  const first = props({ onReview, onMarkRead, openResult });
  await show(<GoalResult {...first} />);

  await click(button("Mark as read"));
  expect(onMarkRead).toHaveBeenCalledTimes(1);
  const intent = onMarkRead.mock.calls[0]![0];
  expect(intent).toEqual({ kind: "markRead", goalId: GOAL, commandId: ID_1, resultVersion: "2" });
  expect(roundTrips(intent)).toEqual(intent);
  expect(onReview).not.toHaveBeenCalled();
  expect(openResult).not.toHaveBeenCalled();

  // A read position says what the viewer saw; the delivery still waits for its proof.
  expect(paragraphs()).toEqual(["Needs a check"]);
  await show(<GoalResult {...first} />);
  expect(paragraphs()).toEqual(["Needs a check"]);
  expect(pageText()).not.toMatch(/Delivered/i);
  expect(disabled(button("Mark as read"))).toBe(true);
  await click(button("Mark as read"));
  expect(onMarkRead).toHaveBeenCalledTimes(1);

  // A new result version is something new to read.
  await show(
    <GoalResult
      {...props(
        { onReview, onMarkRead },
        stored({ latestResult: { version: "3", title: "报价", artifactId: ARTIFACT } }),
      )}
    />,
  );
  expect(disabled(button("Mark as read"))).toBe(false);
  await click(button("Mark as read"));
  expect(onMarkRead).toHaveBeenLastCalledWith({
    kind: "markRead",
    goalId: GOAL,
    commandId: ID_2,
    resultVersion: "3",
  });
});

it("opens the controlled reference under a fresh authorization on every click", async () => {
  const { openResult, onReview, onMarkRead } = spies();
  const pending = deferred<GoalResultOpened>();
  openResult.mockImplementationOnce(() => pending.promise);
  await show(<GoalResult {...props({ openResult, onReview, onMarkRead })} />);
  expect(previews()).toEqual([]);

  await click(button("Open"));
  expect(openResult).toHaveBeenCalledTimes(1);
  expect(openResult).toHaveBeenCalledWith({
    goalId: GOAL,
    artifactRef: ARTIFACT,
    resultVersion: "2",
  });
  expect(previews()).toEqual([]);
  // While that answer is out, a repeated click asks nothing more.
  expect(disabled(button("Open"))).toBe(true);
  await click(button("Open"));
  expect(openResult).toHaveBeenCalledTimes(1);

  await act(async () => {
    pending.resolve({ content: "报价第 2 版正文" });
  });
  expect(previews()).toEqual(["报价第 2 版正文"]);
  expect(disabled(button("Open"))).toBe(false);

  // Opening again asks again: access is judged at the request, never kept from before.
  openResult.mockResolvedValueOnce({ content: "报价第 2 版正文（重新授权）" });
  await click(button("Open"));
  expect(openResult).toHaveBeenCalledTimes(2);
  expect(previews()).toEqual(["报价第 2 版正文（重新授权）"]);
  expect(onReview).not.toHaveBeenCalled();
  expect(onMarkRead).not.toHaveBeenCalled();

  // A re-render with fresh objects and the same answer keeps the preview and asks nothing.
  await show(<GoalResult {...props({ openResult, onReview, onMarkRead })} />);
  expect(previews()).toEqual(["报价第 2 版正文（重新授权）"]);
  expect(openResult).toHaveBeenCalledTimes(2);
});

it("asks once when a second click lands before the screen repaints", async () => {
  const { openResult, onReview, onMarkRead } = spies();
  const pending = deferred<GoalResultOpened>();
  openResult.mockImplementationOnce(() => pending.promise);
  await show(<GoalResult {...props({ openResult, onReview, onMarkRead })} />);

  await act(async () => {
    for (const name of ["Check", "Mark as read", "Open"]) {
      button(name).click();
      button(name).click();
    }
  });
  expect(onReview).toHaveBeenCalledTimes(1);
  expect(onMarkRead).toHaveBeenCalledTimes(1);
  expect(openResult).toHaveBeenCalledTimes(1);

  // The one ask is still answered; the repeats that were refused lost nothing.
  await act(async () => {
    pending.resolve({ content: "报价第 2 版正文" });
  });
  expect(previews()).toEqual(["报价第 2 版正文"]);
  expect(disabled(button("Open"))).toBe(false);
});

it("removes the preview and refuses when the fresh authorization says no", async () => {
  const { openResult, onReview, onMarkRead } = spies();
  const shown = props({ openResult, onReview, onMarkRead });
  await show(<GoalResult {...shown} />);
  await click(button("Open"));
  expect(previews()).toEqual(["报价第 2 版正文"]);

  openResult.mockResolvedValueOnce(null);
  await click(button("Open"));
  expect(previews()).toEqual([]);
  expect(container.querySelector('[role="alert"]')?.textContent).toBe(
    "You no longer have access to this result.",
  );
  expect(onReview).not.toHaveBeenCalled();
  expect(onMarkRead).not.toHaveBeenCalled();

  // Access given again clears the notice and shows the new preview.
  openResult.mockResolvedValueOnce({ content: "报价第 2 版正文（再次授权）" });
  await click(button("Open"));
  expect(previews()).toEqual(["报价第 2 版正文（再次授权）"]);
  expect(container.querySelector('[role="alert"]')).toBeNull();
});

it("keeps the preview it had when an open fails on the way, and lets the viewer retry", async () => {
  const { openResult } = spies();
  await show(<GoalResult {...props({ openResult })} />);
  await click(button("Open"));

  openResult.mockRejectedValueOnce(new Error("offline"));
  await click(button("Open"));
  expect(container.querySelector('[role="alert"]')?.textContent).toBe(
    "Could not open this result. Check your connection and try again.",
  );
  expect(previews()).toEqual(["报价第 2 版正文"]);

  await click(button("Open"));
  expect(openResult).toHaveBeenCalledTimes(3);
  expect(container.querySelector('[role="alert"]')).toBeNull();
});

it("offers an action only when its handler is wired", async () => {
  await show(<GoalResult {...props({ openResult: spies().openResult })} />);
  expect(labels()).toEqual(["Open"]);

  const { onReview, onMarkRead } = spies();
  await show(<GoalResult {...props({ onReview })} />);
  expect(labels()).toEqual(["Check"]);
  await show(<GoalResult {...props({ onMarkRead })} />);
  expect(labels()).toEqual(["Mark as read"]);

  await show(<GoalResult {...props()} />);
  expect(labels()).toEqual([]);
});

it("turns a host answer that breaks its promise into the retry path", async () => {
  const { openResult } = spies();
  await show(<GoalResult {...props({ openResult })} />);

  // A host that throws before returning a promise takes the retry path too.
  openResult.mockImplementationOnce(() => {
    throw new Error("boom");
  });
  await click(button("Open"));
  expect(container.querySelector('[role="alert"]')?.textContent).toBe(
    "Could not open this result. Check your connection and try again.",
  );
  expect(previews()).toEqual([]);
  expect(disabled(button("Open"))).toBe(false);

  // A host that resolves nothing still ends the open with the retry notice.
  openResult.mockResolvedValueOnce(undefined as unknown as GoalResultOpened);
  await click(button("Open"));
  expect(container.querySelector('[role="alert"]')?.textContent).toBe(
    "Could not open this result. Check your connection and try again.",
  );
  expect(previews()).toEqual([]);
  expect(disabled(button("Open"))).toBe(false);

  // A host that answers without a promise is still handled, not left pending.
  openResult.mockImplementationOnce(
    () => ({ content: "报价第 2 版正文" }) as unknown as Promise<GoalResultOpened>,
  );
  await click(button("Open"));
  expect(previews()).toEqual(["报价第 2 版正文"]);
  expect(disabled(button("Open"))).toBe(false);

  // A host that resolves some other shape fails on the retry path and keeps the preview.
  openResult.mockImplementationOnce(() => ({}) as unknown as Promise<GoalResultOpened>);
  await click(button("Open"));
  expect(container.querySelector('[role="alert"]')?.textContent).toBe(
    "Could not open this result. Check your connection and try again.",
  );
  expect(previews()).toEqual(["报价第 2 版正文"]);
  expect(disabled(button("Open"))).toBe(false);
});

it("drops the preview and the way to open when a re-read no longer finds the goal", async () => {
  const { openResult } = spies();
  const shown = props({ openResult });
  await show(<GoalResult {...shown} />);
  await click(button("Open"));
  expect(previews()).toEqual(["报价第 2 版正文"]);

  // The permission is revoked and the host reads the goal again.
  await show(<GoalResult {...props({ openResult, view: NOT_FOUND })} />);
  expect(pageText()).toBe("");
  expect(buttons()).toEqual([]);

  // The goal is readable again: what was read under the old permission stays gone.
  await show(<GoalResult {...shown} />);
  expect(previews()).toEqual([]);
  expect(openResult).toHaveBeenCalledTimes(1);
});

it("drops an open that lands after the permission was revoked", async () => {
  const { openResult } = spies();
  const pending = deferred<GoalResultOpened>();
  openResult.mockImplementationOnce(() => pending.promise);
  await show(<GoalResult {...props({ openResult })} />);
  await click(button("Open"));

  await show(<GoalResult {...props({ openResult, view: NOT_FOUND })} />);
  await act(async () => {
    pending.resolve({ content: "报价第 2 版正文" });
  });
  expect(pageText()).toBe("");
  expect(buttons()).toEqual([]);
  expect(container.innerHTML).toBe("");

  // Access restored: the viewer can open again under a fresh authorization.
  await show(<GoalResult {...props({ openResult })} />);
  expect(disabled(button("Open"))).toBe(false);
  openResult.mockResolvedValueOnce({ content: "报价第 2 版正文（再授权）" });
  await click(button("Open"));
  expect(openResult).toHaveBeenCalledTimes(2);
  expect(previews()).toEqual(["报价第 2 版正文（再授权）"]);
});

it("replaces the preview with a newer result version", async () => {
  const { openResult, onMarkRead } = spies();
  await show(<GoalResult {...props({ openResult, onMarkRead })} />);
  await click(button("Open"));
  await click(button("Mark as read"));

  await show(
    <GoalResult
      {...props(
        { openResult, onMarkRead },
        stored({ latestResult: { version: "3", title: "报价（修订）", artifactId: ARTIFACT } }),
      )}
    />,
  );
  expect([heading(), versionText(), ...paragraphs()]).toEqual([
    "报价（修订）",
    "Version 3",
    "Needs a check",
  ]);
  expect(previews()).toEqual([]);
  expect(disabled(button("Mark as read"))).toBe(false);
});

it("asks anew when the same version points to another artifact", async () => {
  const { openResult } = spies();
  await show(<GoalResult {...props({ openResult })} />);
  await click(button("Open"));
  expect(previews()).toEqual(["报价第 2 版正文"]);

  openResult.mockResolvedValueOnce({ content: "报价第 2 版正文（新引用）" });
  await show(
    <GoalResult
      {...props(
        { openResult },
        stored({ latestResult: { version: "2", title: "报价", artifactId: "artifact-quote-3" } }),
      )}
    />,
  );
  expect(previews()).toEqual([]);
  await click(button("Open"));
  expect(openResult).toHaveBeenLastCalledWith({
    goalId: GOAL,
    artifactRef: "artifact-quote-3",
    resultVersion: "2",
  });
  expect(previews()).toEqual(["报价第 2 版正文（新引用）"]);
});

it("keeps a refusal notice only for the scope it belongs to", async () => {
  const { openResult, onReview, onMarkRead } = spies();
  const shared = { openResult, onReview, onMarkRead };
  await show(<GoalResult {...props(shared)} />);
  openResult.mockResolvedValueOnce(null);
  await click(button("Open"));
  expect(container.querySelector('[role="alert"]')?.textContent).toBe(
    "You no longer have access to this result.",
  );

  // The same scope read again keeps the notice; another account starts without it.
  await show(<GoalResult {...props(shared)} />);
  expect(container.querySelector('[role="alert"]')?.textContent).toBe(
    "You no longer have access to this result.",
  );
  await show(<GoalResult {...props({ ...shared, viewer: OTHER_VIEWER })} />);
  expect(container.querySelector('[role="alert"]')).toBeNull();
});

it("starts clean when the projection is for another goal", async () => {
  const { openResult, onMarkRead } = spies();
  const shared = { openResult, onMarkRead };
  await show(<GoalResult {...props(shared)} />);
  await click(button("Open"));
  await click(button("Mark as read"));
  expect(previews()).toEqual(["报价第 2 版正文"]);
  expect(disabled(button("Mark as read"))).toBe(true);

  const other = "1b2c3d4e-5f6a-4b7c-8d9e-0f1a2b3c4d5e";
  await show(<GoalResult {...props(shared, stored({ id: other }))} />);
  expect(previews()).toEqual([]);
  expect(disabled(button("Mark as read"))).toBe(false);
  await click(button("Mark as read"));
  expect(onMarkRead.mock.calls[1]![0]).toMatchObject({ goalId: other, resultVersion: "2" });
});

it("shows text literally and carries a long version", async () => {
  const { openResult } = spies();
  const title = "<b>报价</b> & 备注";
  await show(
    <GoalResult
      {...props(
        { openResult },
        stored({
          latestResult: { version: "9223372036854775807", title, artifactId: ARTIFACT },
        }),
      )}
    />,
  );
  expect(heading()).toBe(title);
  expect(versionText()).toBe("Version 9223372036854775807");
  expect(container.querySelector("b")).toBeNull();
});

it("keeps nothing from another account, even for the same goal", async () => {
  const { openResult, onMarkRead, onReview } = spies();
  const first = deferred<GoalResultOpened>();
  const second = deferred<GoalResultOpened>();
  openResult.mockImplementationOnce(() => first.promise);
  const mine = props({ openResult, onMarkRead, onReview });
  await show(<GoalResult {...mine} />);
  await click(button("Open"));
  await click(button("Mark as read"));
  await click(button("Check"));
  expect(onReview).toHaveBeenCalledTimes(1);
  const theirs = props({ openResult, onMarkRead, onReview, viewer: OTHER_VIEWER });

  // The account switches while the first open is still out; what the first account asked
  // for does not hold the second one back, and its late answer lands nowhere.
  await show(<GoalResult {...theirs} />);
  expect(disabled(button("Mark as read"))).toBe(false);
  expect(disabled(button("Check"))).toBe(false);
  await click(button("Check"));
  expect(onReview).toHaveBeenCalledTimes(2);
  expect(onReview.mock.calls[1]![0].commandId).not.toBe(onReview.mock.calls[0]![0].commandId);
  await act(async () => {
    first.resolve({ content: "报价第 2 版正文" });
  });
  expect(previews()).toEqual([]);
  expect(disabled(button("Open"))).toBe(false);

  // The second account opens for itself and waits for its own answer.
  openResult.mockImplementationOnce(() => second.promise);
  await click(button("Open"));
  expect(disabled(button("Open"))).toBe(true);

  // Returning to the first account drops the second account's late answer too.
  await show(<GoalResult {...mine} />);
  await act(async () => {
    second.resolve({ content: "报价第 2 版正文（第二个账号）" });
  });
  expect(previews()).toEqual([]);
  expect(disabled(button("Open"))).toBe(false);

  // The first account's next open is its own; another switch clears it again.
  openResult.mockResolvedValueOnce({ content: "报价第 2 版正文" });
  await click(button("Open"));
  expect(previews()).toEqual(["报价第 2 版正文"]);
  await show(<GoalResult {...theirs} />);
  expect(previews()).toEqual([]);
  expect(shownWords()).not.toContain(VIEWER);

  // The second account's read is spent on its own; the first account's commands stay spent
  // when the window returns to it.
  await click(button("Mark as read"));
  expect(onMarkRead).toHaveBeenCalledTimes(2);
  await show(<GoalResult {...mine} />);
  expect(disabled(button("Check"))).toBe(true);
  expect(disabled(button("Mark as read"))).toBe(true);
  await click(button("Check"));
  await click(button("Mark as read"));
  expect(onReview).toHaveBeenCalledTimes(2);
  expect(onMarkRead).toHaveBeenCalledTimes(2);
});

it("keeps a scope spent across goals and a revoked read", async () => {
  const { openResult, onReview, onMarkRead } = spies();
  const shared = { openResult, onReview, onMarkRead };
  const other = "1b2c3d4e-5f6a-4b7c-8d9e-0f1a2b3c4d5e";
  const mine = props(shared);
  await show(<GoalResult {...mine} />);
  await click(button("Check"));
  await click(button("Mark as read"));
  expect(onReview).toHaveBeenCalledTimes(1);
  expect(onMarkRead).toHaveBeenCalledTimes(1);

  // Another goal is offered its own commands, spent on its own.
  await show(<GoalResult {...props(shared, stored({ id: other }))} />);
  expect(disabled(button("Check"))).toBe(false);
  expect(disabled(button("Mark as read"))).toBe(false);
  await click(button("Mark as read"));
  expect(onMarkRead).toHaveBeenCalledTimes(2);

  // Coming back, or reading the goal as revoked and back, does not offer them again.
  await show(<GoalResult {...mine} />);
  expect(disabled(button("Check"))).toBe(true);
  expect(disabled(button("Mark as read"))).toBe(true);
  await click(button("Check"));
  await click(button("Mark as read"));
  expect(onReview).toHaveBeenCalledTimes(1);
  expect(onMarkRead).toHaveBeenCalledTimes(2);
  await show(<GoalResult {...props({ ...shared, view: NOT_FOUND })} />);
  expect(container.innerHTML).toBe("");
  await show(<GoalResult {...mine} />);
  expect(disabled(button("Check"))).toBe(true);
  expect(disabled(button("Mark as read"))).toBe(true);
});

it("checks the action that is unknown among other waits, and nothing a bad projection cannot name", async () => {
  const { onReview, onMarkRead, openResult } = spies();
  const shared = { onReview, onMarkRead, openResult };
  const mixed = stored({
    waiting: [
      { kind: "clarify", runId: "run-1", messageId: "message-1", question: "Which quote?" },
      { kind: "uncertain", actionId: ACTION, lastEvidence: null },
    ],
  });
  await show(<GoalResult {...props(shared, mixed)} />);
  await click(button("Check"));
  expect(onReview.mock.calls[0]![0]).toMatchObject({ actionId: ACTION, resolution: "query" });

  // Older projections without recipient numbers still offer each unknown action.
  const two = stored({
    waiting: [
      { kind: "uncertain", actionId: ACTION, lastEvidence: null },
      { kind: "uncertain", actionId: "action-quote-3", lastEvidence: null },
    ],
  });
  // A fresh window is a fresh scope, so the check is offered again for the first unknown action.
  await reopen(<GoalResult {...props(shared, two)} />);
  await click(button("Check recipient 1"));
  expect(disabled(button("Check recipient 2"))).toBe(false);
  expect(onReview.mock.calls[1]![0]).toMatchObject({ actionId: ACTION, resolution: "query" });

  // An approval waiting ahead of the unknown action is not the one the check names.
  const approval = {
    kind: "approval" as const,
    actionId: "action-approval-1",
    runId: "run-1",
    messageId: "message-1",
    approvalVersion: "2",
    previewDigest: "digest-1",
    expiresAt: "2026-12-26T00:00:00Z",
    preview: "Send the quote",
  };
  const approved = stored({
    waiting: [approval, { kind: "uncertain", actionId: ACTION, lastEvidence: null }],
  });
  await reopen(<GoalResult {...props(shared, approved)} />);
  await click(button("Check"));
  expect(onReview.mock.calls[2]![0]).toMatchObject({ actionId: ACTION, resolution: "query" });

  // A projection that cannot name a valid command sends none and breaks nothing on screen.
  const broken = { ...props(shared).view, id: "not-a-uuid" } as GoalView;
  await show(<GoalResult {...props({ ...shared, view: broken })} />);
  await click(button("Check"));
  await click(button("Mark as read"));
  expect(onReview).toHaveBeenCalledTimes(3);
  expect(onMarkRead).not.toHaveBeenCalled();
  expect(labels()).toEqual(["Open", "Check", "Mark as read"]);
});

it("validates a command before it counts as sent", async () => {
  const { onReview, onMarkRead } = spies();
  const invalid = { onReview, onMarkRead, newCommandId: () => "not-a-uuid" };
  await show(<GoalResult {...props(invalid)} />);
  await click(button("Check"));
  await click(button("Mark as read"));
  expect(onReview).not.toHaveBeenCalled();
  expect(onMarkRead).not.toHaveBeenCalled();
  expect(disabled(button("Check"))).toBe(false);
  expect(disabled(button("Mark as read"))).toBe(false);

  // The same controls work as soon as the host supplies a valid id for the same scope.
  const valid = { onReview, onMarkRead, newCommandId: () => ID_1 };
  await show(<GoalResult {...props(valid)} />);
  await click(button("Check"));
  await click(button("Mark as read"));
  expect(onReview).toHaveBeenCalledTimes(1);
  expect(onMarkRead).toHaveBeenCalledTimes(1);
});

it("does no work without an explicit click", async () => {
  const { openResult, onReview, onMarkRead } = spies();
  const shown = props({ openResult, onReview, onMarkRead });
  await show(<GoalResult {...shown} />);
  for (const event of ["focus", "blur", "online", "offline", "visibilitychange"])
    await act(async () => {
      window.dispatchEvent(new Event(event));
      document.dispatchEvent(new Event(event));
    });
  // Fresh objects with the same content, as every re-read of an unchanged goal gives.
  for (let read = 0; read < 3; read += 1)
    await show(<GoalResult {...props({ openResult, onReview, onMarkRead })} />);
  expect(openResult).not.toHaveBeenCalled();
  expect(onReview).not.toHaveBeenCalled();
  expect(onMarkRead).not.toHaveBeenCalled();
});

it("names each delivery as its recipient reads it, or not at all", async () => {
  const { openResult, onReview, onMarkRead } = spies();
  const states: ReadonlyArray<readonly [GoalView["delivery"], string | null]> = [
    ["accepted", "Sent"],
    ["confirmed", "Delivered"],
    ["uncertain", "Needs a check"],
    ["failed", "Delivery failed"],
    ["cancelled", "Cancelled"],
    ["pending", "Sending"],
    ["deferred", "Sending"],
    ["sending", "Sending"],
    ["silent", null],
    [null, null],
  ];
  for (const [delivery, label] of states) expect(deliveryStatusLabel(delivery)).toBe(label);

  // A delivery that asks nothing of the recipient leaves out the status line.
  const silent = stored({ delivery: "silent", waiting: [] });
  await show(<GoalResult {...props({ openResult, onReview, onMarkRead }, silent)} />);
  expect(paragraphs()).toEqual([]);
  expect(labels()).toEqual(["Open", "Mark as read"]);

  // The server says what is proven: a receipt for an older version leaves the check open.
  const stale = stored({
    delivery: "confirmed",
    deliveryReceipt: { version: "1", status: "confirmed" },
  });
  expect(projection(stale).delivery).toBe("uncertain");
  await show(<GoalResult {...props({ openResult, onReview, onMarkRead }, stale)} />);
  expect(paragraphs()).toEqual(["Needs a check"]);

  // A receipt for this version closes it; the check leaves with the unknown action.
  const proven = stored({
    delivery: "confirmed",
    deliveryReceipt: { version: "2", status: "confirmed" },
    waiting: [],
  });
  await show(<GoalResult {...props({ openResult, onReview, onMarkRead }, proven)} />);
  expect(paragraphs()).toEqual(["Delivered"]);
  expect(labels()).toEqual(["Open", "Mark as read"]);

  // A receipt that only says the recipient's service took it reads as sent, not delivered.
  const accepted = stored({
    delivery: "confirmed",
    deliveryReceipt: { version: "2", status: "accepted" },
    waiting: [],
  });
  expect(projection(accepted).delivery).toBe("accepted");
  await show(<GoalResult {...props({ openResult, onReview, onMarkRead }, accepted)} />);
  expect(paragraphs()).toEqual(["Sent"]);
});

it("shows no identifier, and no way to open a result without a reference", async () => {
  const { openResult, onReview, onMarkRead } = spies();
  await show(<GoalResult {...props({ openResult, onReview, onMarkRead })} />);
  await click(button("Open"));
  await click(button("Check"));
  const privateWords = [
    GOAL,
    OWNER,
    ENTRY,
    ACTION,
    EVIDENCE,
    ARTIFACT,
    VIEWER,
    ID_1,
    "7",
    "Weekly report",
  ];
  for (const word of privateWords) expect(shownWords(), word).not.toContain(word);

  await show(
    <GoalResult
      {...props(
        { openResult, onReview, onMarkRead },
        stored({ latestResult: { version: "2", title: "报价", artifactId: null } }),
      )}
    />,
  );
  expect(labels()).toEqual(["Check", "Mark as read"]);
  expect(openResult).toHaveBeenCalledTimes(1);

  await show(<GoalResult {...props({ openResult }, stored({ latestResult: null }))} />);
  expect(pageText()).toBe("");
  expect(buttons()).toEqual([]);
  expect(container.innerHTML).toBe("");
});

it("numbers a command with an id that works on plain HTTP when the host gives none", async () => {
  const { onReview } = spies();
  const { newCommandId: _injected, ...rest } = props({ onReview });
  // A plain-HTTP origin has getRandomValues but no randomUUID.
  const getRandomValues = globalThis.crypto.getRandomValues.bind(globalThis.crypto);
  vi.stubGlobal("crypto", { getRandomValues });
  await show(<GoalResult {...rest} />);
  await click(button("Check"));
  expect(onReview.mock.calls[0]![0].commandId).toMatch(UUID);
});
