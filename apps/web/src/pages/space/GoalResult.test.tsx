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
    onReview: vi.fn<(intent: GoalReview) => void>(),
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

  await show(<GoalResult {...props({ ...shared, view: NOT_FOUND })} />);
  expect(buttons()).toEqual([]);
  expect(pageText()).toBe("");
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
  expect(pageText()).not.toContain("报价第 2 版正文");

  await click(button("Open"));
  expect(openResult).toHaveBeenCalledTimes(1);
  expect(openResult).toHaveBeenCalledWith({
    goalId: GOAL,
    artifactRef: ARTIFACT,
    resultVersion: "2",
  });
  expect(pageText()).not.toContain("报价第 2 版正文");
  // While that answer is out, a repeated click asks nothing more.
  expect(disabled(button("Open"))).toBe(true);
  await click(button("Open"));
  expect(openResult).toHaveBeenCalledTimes(1);

  await act(async () => {
    pending.resolve({ content: "报价第 2 版正文" });
  });
  expect(pageText()).toContain("报价第 2 版正文");
  expect(disabled(button("Open"))).toBe(false);

  // Opening again asks again: access is judged at the request, never kept from before.
  openResult.mockResolvedValueOnce({ content: "报价第 2 版正文（重新授权）" });
  await click(button("Open"));
  expect(openResult).toHaveBeenCalledTimes(2);
  expect(pageText()).toContain("报价第 2 版正文（重新授权）");
  expect(pageText()).not.toContain("报价第 2 版正文 ");
  expect(onReview).not.toHaveBeenCalled();
  expect(onMarkRead).not.toHaveBeenCalled();
});

it("removes the preview and refuses when the fresh authorization says no", async () => {
  const { openResult, onReview, onMarkRead } = spies();
  const shown = props({ openResult, onReview, onMarkRead });
  await show(<GoalResult {...shown} />);
  await click(button("Open"));
  expect(pageText()).toContain("报价第 2 版正文");

  openResult.mockResolvedValueOnce(null);
  await click(button("Open"));
  expect(pageText()).not.toContain("报价第 2 版正文");
  expect(container.querySelector('[role="alert"]')?.textContent).toBe(
    "You no longer have access to this result.",
  );
  expect(onReview).not.toHaveBeenCalled();
  expect(onMarkRead).not.toHaveBeenCalled();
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
  expect(pageText()).toContain("报价第 2 版正文");

  await click(button("Open"));
  expect(openResult).toHaveBeenCalledTimes(3);
  expect(container.querySelector('[role="alert"]')).toBeNull();
});

it("drops the preview and the way to open when a re-read no longer finds the goal", async () => {
  const { openResult } = spies();
  const shown = props({ openResult });
  await show(<GoalResult {...shown} />);
  await click(button("Open"));
  expect(pageText()).toContain("报价第 2 版正文");

  // The permission is revoked and the host reads the goal again.
  await show(<GoalResult {...props({ openResult, view: NOT_FOUND })} />);
  expect(pageText()).toBe("");
  expect(buttons()).toEqual([]);

  // The goal is readable again: what was read under the old permission stays gone.
  await show(<GoalResult {...shown} />);
  expect(pageText()).not.toContain("报价第 2 版正文");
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
  expect(pageText()).not.toContain("报价第 2 版正文");
  expect(disabled(button("Mark as read"))).toBe(false);
});

it("keeps nothing from another account, even for the same goal", async () => {
  const { openResult, onMarkRead } = spies();
  const pending = deferred<GoalResultOpened>();
  openResult.mockImplementationOnce(() => pending.promise);
  const mine = props({ openResult, onMarkRead });
  await show(<GoalResult {...mine} />);
  await click(button("Open"));
  await click(button("Mark as read"));
  const theirs = props({ openResult, onMarkRead, viewer: OTHER_VIEWER });

  // The account switches while the first open is still out.
  await show(<GoalResult {...theirs} />);
  expect(disabled(button("Mark as read"))).toBe(false);
  await act(async () => {
    pending.resolve({ content: "报价第 2 版正文" });
  });
  expect(pageText()).not.toContain("报价第 2 版正文");

  // The first account's preview, once read, does not follow into the second one either.
  await show(<GoalResult {...mine} />);
  openResult.mockResolvedValueOnce({ content: "报价第 2 版正文" });
  await click(button("Open"));
  expect(pageText()).toContain("报价第 2 版正文");
  await show(<GoalResult {...theirs} />);
  expect(pageText()).not.toContain("报价第 2 版正文");
  expect(shownWords()).not.toContain(VIEWER);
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
    ["accepted", "Delivered"],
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
});

it("shows no identifier, and no way to open a result without a reference", async () => {
  const { openResult } = spies();
  await show(<GoalResult {...props({ openResult })} />);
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
        { openResult },
        stored({ latestResult: { version: "2", title: "报价", artifactId: null } }),
      )}
    />,
  );
  expect(labels()).toEqual(["Check", "Mark as read"]);
  expect(openResult).toHaveBeenCalledTimes(1);

  await show(<GoalResult {...props({ openResult }, stored({ latestResult: null }))} />);
  expect(pageText()).toBe("");
  expect(buttons()).toEqual([]);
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
