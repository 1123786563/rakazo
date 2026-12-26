// @vitest-environment jsdom

import type { GoalRecord, GoalView } from "@rakazo/contracts";
import { projectGoalView, toGoalCommand } from "@rakazo/contracts";
import type { ClientCommandIntent, ClientScope, ClientSettlement } from "@rakazo/core";
import type { ComponentProps, ReactNode } from "react";
import { act, createContext, useContext } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const ui = vi.hoisted(() => ({
  /** Every render of the shared Button: its label and the variant it was given. */
  buttons: [] as { label?: string; variant?: string }[],
  /** The variant given to the dialog's action button, one entry per render. */
  actionVariants: [] as Array<string | undefined>,
}));

vi.mock("@rakazo/ui-web", () => {
  const OpenChange = createContext<(open: boolean) => void>(() => {});
  const Part = ({ children }: { children?: ReactNode }) => <div>{children}</div>;
  return {
    AlertDialog: ({
      open,
      onOpenChange,
      children,
    }: {
      open?: boolean;
      onOpenChange?: (open: boolean) => void;
      children?: ReactNode;
    }) =>
      open ? (
        <div role="alertdialog">
          <OpenChange.Provider value={onOpenChange ?? (() => {})}>{children}</OpenChange.Provider>
        </div>
      ) : null,
    AlertDialogAction: ({
      variant: _variant,
      ...props
    }: ComponentProps<"button"> & { variant?: string }) => {
      ui.actionVariants.push(_variant);
      return <button type="button" {...props} />;
    },
    AlertDialogCancel: ({ children, disabled }: ComponentProps<"button">) => {
      const onOpenChange = useContext(OpenChange);
      return (
        <button type="button" disabled={disabled} onClick={() => onOpenChange(false)}>
          {children}
        </button>
      );
    },
    AlertDialogContent: Part,
    AlertDialogDescription: ({ children }: { children?: ReactNode }) => <p>{children}</p>,
    AlertDialogFooter: Part,
    AlertDialogHeader: Part,
    AlertDialogTitle: ({ children }: { children?: ReactNode }) => <h2>{children}</h2>,
    Button: ({
      variant,
      size: _size,
      asChild: _asChild,
      children,
      ...props
    }: ComponentProps<"button"> & { variant?: string; size?: string; asChild?: boolean }) => {
      ui.buttons.push({ label: typeof children === "string" ? children : undefined, variant });
      return <button {...props}>{children}</button>;
    },
  };
});

import type { GoalControlReply, GoalControlsProps } from "./GoalControls";
import { GoalControls } from "./GoalControls";

const GOAL_ID = "6d1b3f0a-2c4e-4b8d-9f1a-7e5c3d2b1a09";
const SECOND_GOAL_ID = "1f0e9d8c-7b6a-4c5d-8e3f-2a1b0c9d8e7f";
const OWNER_ID = "a3b4c5d6-e7f8-4a9b-8c1d-2e3f4a5b6c7d";
const ENTRY_ID = "9c8b7a6d-5e4f-4a3b-9c2d-1e0f9a8b7c6d";
const OTHER_COMMAND_ID = "0f1e2d3c-4b5a-4968-8777-66554433a2b1";
const SCOPE: ClientScope = [
  "5c1d2e3f-0a4b-4c5d-9e6f-708192a3b4c5",
  "0d1e2f3a-4b5c-4d6e-8f9a-0b1c2d3e4f5a",
  "7a8b9c0d-1e2f-4a3b-8c4d-5e6f7a8b9c0d",
];
const TITLE = "Launch plan";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** A private goal its owner sees through their private chat, projected by the real projection. */
function projection(
  changes: Partial<
    Pick<
      GoalRecord,
      "id" | "revision" | "ownerId" | "entryId" | "phase" | "title" | "allowedCommands"
    >
  > = {},
): GoalView {
  const stored: GoalRecord = {
    id: GOAL_ID,
    revision: "1",
    ownerId: OWNER_ID,
    audience: "private",
    entryId: ENTRY_ID,
    phase: "running",
    title: TITLE,
    lastProgress: null,
    upcoming: null,
    waiting: [],
    latestResult: null,
    delivery: null,
    deliveryReceipt: null,
    budget: { unit: "credits", cap: "100", held: "0", spent: "12", unknownCalls: 0 },
    allowedCommands: ["pause", "resume", "stop"],
    ...changes,
  };
  const view = projectGoalView(stored, {
    accountId: stored.ownerId,
    entries: [{ kind: "private", id: stored.entryId }],
  });
  if ("code" in view) throw new Error(`The projection refused the fixture: ${view.code}`);
  return view;
}

function callbacks() {
  return {
    onCommand: vi.fn<(request: ClientCommandIntent) => void>(),
    onReadBack: vi.fn<() => void>(),
    onSettled: vi.fn<(settlement: ClientSettlement) => void>(),
  };
}
type Callbacks = ReturnType<typeof callbacks>;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  ui.buttons.length = 0;
  ui.actionVariants.length = 0;
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function mount(element: ReactNode) {
  act(() => {
    root.render(element);
  });
}

function show(view: GoalView, calls: Callbacks, reply?: GoalControlReply | null) {
  const props: GoalControlsProps = { view, scope: SCOPE, reply, ...calls };
  mount(<GoalControls {...props} />);
}

const controls = () => [...container.querySelectorAll("button")];
const labels = () => controls().map((control) => control.textContent?.trim());
const dialog = () => container.querySelector<HTMLElement>('[role="alertdialog"]');

function click(label: string) {
  const control = controls().find((candidate) => candidate.textContent?.trim() === label);
  if (!control) throw new Error(`No button "${label}" in ${JSON.stringify(labels())}`);
  act(() => control.click());
}

/** The request at `index` handed to the host, or an error when the host got fewer. */
function sent(calls: Callbacks, index = 0): ClientCommandIntent {
  const request = calls.onCommand.mock.calls[index]?.[0];
  if (!request) throw new Error(`The host received no request ${index}`);
  return request;
}

const variantOf = (label: string) => ui.buttons.find((button) => button.label === label)?.variant;

it("renders only the allowed controls: pause and stop, no resume", () => {
  show(projection({ allowedCommands: ["pause", "stop"] }), callbacks());
  expect(labels()).toEqual(["Pause", "Stop"]);
});

it("renders only resume when it is the only allowed control", () => {
  show(projection({ allowedCommands: ["resume"] }), callbacks());
  expect(labels()).toEqual(["Resume"]);
});

it("keeps the order pause, resume, stop whatever order the projection lists", () => {
  show(projection({ allowedCommands: ["stop", "resume", "pause"] }), callbacks());
  expect(labels()).toEqual(["Pause", "Resume", "Stop"]);
});

it("renders nothing for commands it does not control", () => {
  show(projection({ allowedCommands: ["review", "answer", "revise"] }), callbacks());
  expect(container.innerHTML).toBe("");
});

it("renders nothing when no command is allowed", () => {
  show(projection({ allowedCommands: [] }), callbacks());
  expect(container.innerHTML).toBe("");
});

it("shows nothing for a stopped goal even when resume and stop are allowed", () => {
  show(projection({ phase: "stopped", allowedCommands: ["resume", "stop"] }), callbacks());
  expect(container.innerHTML).toBe("");
});

it("renders one enabled button per control in one row, and nothing else", () => {
  show(projection(), callbacks());
  expect(labels()).toEqual(["Pause", "Resume", "Stop"]);
  for (const control of controls()) {
    expect(control.getAttribute("type")).toBe("button");
    expect(control.disabled).toBe(false);
  }
  const others = [...container.querySelectorAll<HTMLElement>("*")].filter(
    (node) => node.tagName !== "BUTTON",
  );
  expect(others).toHaveLength(1);
  const row = others[0];
  expect(controls().every((control) => control.parentElement === row)).toBe(true);
  expect(container.textContent?.replace(/\s+/g, "")).toBe("PauseResumeStop");
  expect(variantOf("Pause")).toBe("outline");
  expect(variantOf("Resume")).toBe("outline");
  expect(variantOf("Stop")).toMatch(/^destructive/);
});

it("hands the host one frozen, valid pause command for this goal", () => {
  const view = projection();
  const calls = callbacks();
  show(view, calls);
  click("Pause");
  expect(calls.onCommand).toHaveBeenCalledTimes(1);
  const request = sent(calls);
  expect(request).toMatchObject({
    goalId: view.id,
    op: "pause",
    expectedRevision: view.revision,
  });
  expect(request.commandId).toMatch(UUID);
  expect(Object.isFrozen(request)).toBe(true);
  expect(toGoalCommand(request)).toEqual({
    goalId: view.id,
    commandId: request.commandId,
    expectedRevision: view.revision,
    op: "pause",
  });
  expect(calls.onReadBack).not.toHaveBeenCalled();
  expect(calls.onSettled).not.toHaveBeenCalled();
});

it("repeats the first request when the same control is clicked again", () => {
  const calls = callbacks();
  show(projection(), calls);
  click("Pause");
  click("Pause");
  expect(calls.onCommand).toHaveBeenCalledTimes(2);
  expect(sent(calls, 1)).toBe(sent(calls, 0));
  expect(calls.onReadBack).not.toHaveBeenCalled();
});

it("stops only after a confirmation, and cancel sends nothing", () => {
  const view = projection();
  const calls = callbacks();
  show(view, calls);
  click("Stop");
  const copy = dialog()?.textContent ?? "";
  expect(copy).toContain(`Stop ${view.title}?`);
  expect(copy).toContain("This stops only this goal. A stopped goal cannot be resumed.");
  expect(copy).toContain("Cancel");
  expect(copy).toContain("Stop goal");
  expect(calls.onCommand).not.toHaveBeenCalled();
  expect(ui.actionVariants.at(-1)).toBe("destructive");

  click("Cancel");
  expect(dialog()).toBeNull();
  expect(calls.onCommand).not.toHaveBeenCalled();

  click("Stop");
  expect(dialog()).not.toBeNull();
  click("Stop goal");
  expect(dialog()).toBeNull();
  expect(calls.onCommand).toHaveBeenCalledTimes(1);
  const request = sent(calls);
  expect(request).toMatchObject({ goalId: view.id, op: "stop", expectedRevision: view.revision });
  expect(toGoalCommand(request)).toEqual({
    goalId: view.id,
    commandId: request.commandId,
    expectedRevision: view.revision,
    op: "stop",
  });
  expect(calls.onReadBack).not.toHaveBeenCalled();
});

it("hands valid command ids on a plain-HTTP page without crypto.randomUUID", () => {
  vi.stubGlobal("crypto", {
    getRandomValues: globalThis.crypto.getRandomValues.bind(globalThis.crypto),
  });
  expect("randomUUID" in globalThis.crypto).toBe(false);

  // The pending marker lives in the component, so every operation starts on a fresh one.
  const calls = callbacks();
  const fresh = (view: GoalView) => {
    act(() => root.unmount());
    root = createRoot(container);
    mount(<GoalControls view={view} scope={SCOPE} {...calls} />);
  };
  const valid = (request: ClientCommandIntent, op: string) => {
    expect(request.op).toBe(op);
    expect(request.commandId).toMatch(UUID);
    expect(toGoalCommand(request)).toEqual({
      goalId: request.goalId,
      commandId: request.commandId,
      expectedRevision: request.expectedRevision,
      op,
    });
  };

  fresh(projection());
  click("Pause");
  expect(calls.onCommand).toHaveBeenCalledTimes(1);
  valid(sent(calls, 0), "pause");

  fresh(projection({ phase: "paused", revision: "2", allowedCommands: ["resume", "stop"] }));
  click("Resume");
  expect(calls.onCommand).toHaveBeenCalledTimes(2);
  valid(sent(calls, 1), "resume");

  fresh(projection({ revision: "3", allowedCommands: ["stop"] }));
  click("Stop");
  expect(dialog()).not.toBeNull();
  click("Stop goal");
  expect(calls.onCommand).toHaveBeenCalledTimes(3);
  valid(sent(calls, 2), "stop");
  expect(calls.onReadBack).not.toHaveBeenCalled();
});

it("targets the view that opened the dialog, not a goal with the same title", () => {
  const title = "Weekly digest";
  const first = projection({ id: GOAL_ID, title, revision: "4", allowedCommands: ["stop"] });
  const second = projection({
    id: SECOND_GOAL_ID,
    title,
    revision: "9",
    allowedCommands: ["stop"],
  });
  const firstCalls = callbacks();
  const secondCalls = callbacks();
  const firstProps: GoalControlsProps = { view: first, scope: SCOPE, ...firstCalls };
  const secondProps: GoalControlsProps = { view: second, scope: SCOPE, ...secondCalls };
  mount(
    <>
      <GoalControls {...firstProps} />
      <GoalControls {...secondProps} />
    </>,
  );
  const stops = controls().filter((control) => control.textContent?.trim() === "Stop");
  expect(stops).toHaveLength(2);
  act(() => stops[1]?.click());
  expect(dialog()).not.toBeNull();
  click("Stop goal");
  expect(dialog()).toBeNull();
  expect(firstCalls.onCommand).not.toHaveBeenCalled();
  expect(secondCalls.onCommand).toHaveBeenCalledTimes(1);
  expect(sent(secondCalls)).toMatchObject({
    goalId: SECOND_GOAL_ID,
    op: "stop",
    expectedRevision: "9",
  });
});

it("stops the projection that opened the dialog after the host re-rendered another one", () => {
  const opener = projection({ id: GOAL_ID, revision: "4", allowedCommands: ["stop"] });
  const calls = callbacks();
  show(opener, calls);
  click("Stop");
  expect(dialog()?.textContent).toContain(`Stop ${opener.title}?`);
  const next = projection({
    id: SECOND_GOAL_ID,
    title: "Another plan",
    revision: "9",
    allowedCommands: ["stop"],
  });
  show(next, calls);
  const title = dialog()?.querySelector("h2")?.textContent ?? "";
  expect(title).toContain(opener.title);
  expect(title).not.toContain(next.title);
  click("Stop goal");
  expect(dialog()).toBeNull();
  expect(calls.onCommand).toHaveBeenCalledTimes(1);
  expect(sent(calls)).toEqual({
    goalId: GOAL_ID,
    op: "stop",
    expectedRevision: "4",
    commandId: expect.stringMatching(UUID),
  });
});

it("does not bring the confirmation back once the view could not be stopped: another goal", () => {
  const calls = callbacks();
  show(projection({ revision: "4", allowedCommands: ["stop"] }), calls);
  click("Stop");
  expect(dialog()).not.toBeNull();

  show(projection({ revision: "4", allowedCommands: ["pause"] }), calls);
  expect(labels()).toEqual(["Pause"]);
  expect(dialog()).toBeNull();

  const next = projection({
    id: SECOND_GOAL_ID,
    title: "Another plan",
    revision: "9",
    allowedCommands: ["stop"],
  });
  show(next, calls);
  expect(dialog()).toBeNull();
  click("Stop");
  expect(dialog()?.querySelector("h2")?.textContent).toBe(`Stop ${next.title}?`);
  click("Stop goal");
  expect(dialog()).toBeNull();
  expect(calls.onCommand).toHaveBeenCalledTimes(1);
  expect(sent(calls)).toEqual({
    goalId: SECOND_GOAL_ID,
    op: "stop",
    expectedRevision: "9",
    commandId: expect.stringMatching(UUID),
  });
  expect(calls.onReadBack).not.toHaveBeenCalled();
});

it("does not bring the confirmation back once the view could not be stopped: the same goal at a newer revision", () => {
  const calls = callbacks();
  show(projection({ revision: "4", allowedCommands: ["stop"] }), calls);
  click("Stop");
  expect(dialog()).not.toBeNull();

  show(projection({ revision: "5", phase: "stopped" }), calls);
  expect(container.innerHTML).toBe("");
  expect(dialog()).toBeNull();

  show(projection({ revision: "6", allowedCommands: ["stop"] }), calls);
  expect(dialog()).toBeNull();
  click("Stop");
  expect(dialog()?.querySelector("h2")?.textContent).toBe(`Stop ${TITLE}?`);
  click("Stop goal");
  expect(dialog()).toBeNull();
  expect(calls.onCommand).toHaveBeenCalledTimes(1);
  expect(sent(calls)).toEqual({
    goalId: GOAL_ID,
    op: "stop",
    expectedRevision: "6",
    commandId: expect.stringMatching(UUID),
  });
  expect(calls.onReadBack).not.toHaveBeenCalled();
});

it("reads back instead of sending a different intent while a command is pending", () => {
  const view = projection();
  const calls = callbacks();
  show(view, calls);
  click("Pause");
  const first = sent(calls);
  click("Stop");
  click("Stop goal");
  expect(dialog()).toBeNull();
  expect(calls.onReadBack).toHaveBeenCalledTimes(1);
  expect(calls.onCommand).toHaveBeenCalledTimes(1);

  click("Pause");
  expect(calls.onCommand).toHaveBeenCalledTimes(2);
  const again = sent(calls, 1);
  expect(again).toMatchObject({ goalId: view.id, op: "pause", expectedRevision: view.revision });
  expect(again.commandId).not.toBe(first.commandId);
  expect(calls.onReadBack).toHaveBeenCalledTimes(1);
});

it("reads back rather than replaying the first goal's request for another goal", () => {
  const calls = callbacks();
  show(projection({ id: GOAL_ID }), calls);
  click("Pause");
  const forFirst = sent(calls);
  show(projection({ id: SECOND_GOAL_ID, title: "Another plan" }), calls);
  click("Pause");
  expect(calls.onReadBack).toHaveBeenCalledTimes(1);
  expect(calls.onCommand).toHaveBeenCalledTimes(1);
  expect(forFirst.goalId).toBe(GOAL_ID);

  click("Pause");
  expect(calls.onCommand).toHaveBeenCalledTimes(2);
  expect(sent(calls, 1)).toMatchObject({ goalId: SECOND_GOAL_ID, op: "pause" });
  expect(sent(calls, 1).commandId).not.toBe(forFirst.commandId);
});

it("reads back rather than replaying a request made at an older revision", () => {
  const calls = callbacks();
  show(projection({ revision: "1" }), calls);
  click("Pause");
  const atFirst = sent(calls);
  show(projection({ revision: "2" }), calls);
  click("Pause");
  expect(calls.onReadBack).toHaveBeenCalledTimes(1);
  expect(calls.onCommand).toHaveBeenCalledTimes(1);
  expect(atFirst.expectedRevision).toBe("1");

  click("Pause");
  expect(calls.onCommand).toHaveBeenCalledTimes(2);
  expect(sent(calls, 1)).toMatchObject({ op: "pause", expectedRevision: "2" });
  expect(sent(calls, 1).commandId).not.toBe(atFirst.commandId);
});

it("reads back when the account changes while a command is pending", () => {
  const view = projection();
  const calls = callbacks();
  show(view, calls);
  click("Pause");
  const first = sent(calls);

  const otherAccount: ClientScope = [SCOPE[0], "another-login", SCOPE[2]];
  const switched: GoalControlsProps = { view, scope: otherAccount, ...calls };
  mount(<GoalControls {...switched} />);
  click("Pause");
  expect(calls.onReadBack).toHaveBeenCalledTimes(1);
  expect(calls.onCommand).toHaveBeenCalledTimes(1);

  click("Pause");
  expect(calls.onCommand).toHaveBeenCalledTimes(2);
  const request = sent(calls, 1);
  expect(request).toMatchObject({ goalId: view.id, op: "pause", expectedRevision: view.revision });
  expect(request.commandId).not.toBe(first.commandId);
  expect(request.commandId).toMatch(UUID);
  expect(toGoalCommand(request)).toEqual({
    goalId: view.id,
    commandId: request.commandId,
    expectedRevision: view.revision,
    op: "pause",
  });
  expect(calls.onReadBack).toHaveBeenCalledTimes(1);
});

it("reads back after a stale answer and does not retry it", () => {
  const view = projection({ revision: "1" });
  const calls = callbacks();
  show(view, calls);
  click("Pause");
  const first = sent(calls);
  const stale: GoalControlReply = { reply: { kind: "stale" } };
  show(view, calls, stale);
  expect(calls.onSettled).toHaveBeenCalledTimes(1);
  expect(calls.onSettled.mock.calls[0]?.[0]).toEqual({
    pending: null,
    readBack: true,
    decision: null,
  });
  expect(calls.onReadBack).toHaveBeenCalledTimes(1);
  expect(calls.onCommand).toHaveBeenCalledTimes(1);

  show(view, calls, stale);
  expect(calls.onSettled).toHaveBeenCalledTimes(1);
  expect(calls.onReadBack).toHaveBeenCalledTimes(1);
  expect(calls.onCommand).toHaveBeenCalledTimes(1);

  const fresh = projection({ revision: "2" });
  show(fresh, calls, stale);
  expect(calls.onCommand).toHaveBeenCalledTimes(1);
  click("Pause");
  expect(calls.onCommand).toHaveBeenCalledTimes(2);
  const request = sent(calls, 1);
  expect(request).toMatchObject({ goalId: fresh.id, op: "pause", expectedRevision: "2" });
  expect(request.commandId).not.toBe(first.commandId);
  expect(request.commandId).toMatch(UUID);
  expect(calls.onReadBack).toHaveBeenCalledTimes(1);
});

it("shows Resume at the new revision once a receipt clears the pending command", () => {
  const view = projection({ revision: "1" });
  const calls = callbacks();
  show(view, calls);
  click("Pause");
  const first = sent(calls);
  const receipt: GoalControlReply = {
    reply: { kind: "receipt", commandId: first.commandId, revision: "2" },
  };
  show(view, calls, receipt);
  expect(calls.onSettled).toHaveBeenCalledTimes(1);
  expect(calls.onSettled.mock.calls[0]?.[0]).toEqual({
    pending: null,
    readBack: false,
    decision: "accept",
  });
  expect(calls.onReadBack).not.toHaveBeenCalled();

  const paused = projection({
    phase: "paused",
    revision: "2",
    allowedCommands: ["resume", "stop"],
  });
  show(paused, calls, receipt);
  expect(labels()).toEqual(["Resume", "Stop"]);
  expect(calls.onSettled).toHaveBeenCalledTimes(1);

  click("Resume");
  expect(calls.onCommand).toHaveBeenCalledTimes(2);
  const request = sent(calls, 1);
  expect(request).toMatchObject({ goalId: paused.id, op: "resume", expectedRevision: "2" });
  expect(request.commandId).not.toBe(first.commandId);
  expect(request.commandId).toMatch(UUID);
  expect(toGoalCommand(request)).toEqual({
    goalId: paused.id,
    commandId: request.commandId,
    expectedRevision: "2",
    op: "resume",
  });
  expect(calls.onReadBack).not.toHaveBeenCalled();
});

it("keeps the pending command when the receipt is for another command", () => {
  const view = projection({ revision: "1" });
  const calls = callbacks();
  show(view, calls);
  click("Pause");
  const first = sent(calls);
  const other: GoalControlReply = {
    reply: { kind: "receipt", commandId: OTHER_COMMAND_ID, revision: "2" },
  };
  show(view, calls, other);
  expect(calls.onSettled).toHaveBeenCalledTimes(1);
  const settlement = calls.onSettled.mock.calls[0]?.[0];
  expect(settlement).toMatchObject({ readBack: false, decision: "discard" });
  expect(settlement?.pending?.request).toBe(first);
  expect(calls.onReadBack).not.toHaveBeenCalled();

  click("Pause");
  expect(calls.onCommand).toHaveBeenCalledTimes(2);
  expect(sent(calls, 1)).toBe(first);
});

it("keeps the view when the receipt's revision is older than the view", () => {
  const calls = callbacks();
  show(projection({ revision: "1" }), calls);
  click("Pause");
  const first = sent(calls);

  const newer = projection({ revision: "5" });
  show(newer, calls);
  expect(calls.onSettled).not.toHaveBeenCalled();
  const older: GoalControlReply = {
    reply: { kind: "receipt", commandId: first.commandId, revision: "2" },
  };
  show(newer, calls, older);
  expect(calls.onSettled).toHaveBeenCalledTimes(1);
  expect(calls.onSettled.mock.calls[0]?.[0]).toEqual({
    pending: null,
    readBack: false,
    decision: "discard",
  });
  expect(calls.onReadBack).not.toHaveBeenCalled();
  expect(calls.onCommand).toHaveBeenCalledTimes(1);
});

it("settles a second stale reply object for a later command", () => {
  const view = projection();
  const calls = callbacks();
  show(view, calls);
  click("Pause");
  const first = sent(calls);
  const firstStale: GoalControlReply = { reply: { kind: "stale" } };
  show(view, calls, firstStale);
  expect(calls.onSettled).toHaveBeenCalledTimes(1);
  expect(calls.onReadBack).toHaveBeenCalledTimes(1);

  click("Pause");
  expect(calls.onCommand).toHaveBeenCalledTimes(2);
  expect(sent(calls, 1).commandId).not.toBe(first.commandId);
  expect(sent(calls, 1).commandId).toMatch(UUID);

  const secondStale: GoalControlReply = { reply: { kind: "stale" } };
  expect(secondStale).not.toBe(firstStale);
  show(view, calls, secondStale);
  expect(calls.onSettled).toHaveBeenCalledTimes(2);
  expect(calls.onSettled.mock.calls[1]?.[0]).toEqual({
    pending: null,
    readBack: true,
    decision: null,
  });
  expect(calls.onReadBack).toHaveBeenCalledTimes(2);
  expect(calls.onCommand).toHaveBeenCalledTimes(2);
});

it("leaves no raw identifier in the DOM", () => {
  const view = projection({ revision: "9" });
  const calls = callbacks();
  show(view, calls);
  click("Pause");
  const request = sent(calls);
  click("Stop");
  expect(dialog()).not.toBeNull();

  const secrets = [GOAL_ID, SECOND_GOAL_ID, OWNER_ID, ENTRY_ID, ...SCOPE, request.commandId];
  const leaks: string[] = [];
  const check = (where: string, value: string | null) => {
    if (value === null) return;
    for (const secret of secrets) {
      if (value.includes(secret)) leaks.push(`${where} carries ${secret}`);
    }
    if (value.split(/[^A-Za-z0-9]+/).includes(view.revision)) {
      leaks.push(`${where} carries the revision ${view.revision}`);
    }
  };
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    check("a text node", node.nodeValue);
  }
  for (const element of container.querySelectorAll("*")) {
    for (const attribute of element.attributes) {
      if (["class", "style", "tabindex"].includes(attribute.name)) continue;
      check(`<${element.tagName.toLowerCase()} ${attribute.name}>`, attribute.value);
    }
  }
  expect(leaks).toEqual([]);
});

it("starts no timer, request or storage write while rendering, clicking, confirming and settling", () => {
  const timers = [vi.spyOn(globalThis, "setTimeout"), vi.spyOn(globalThis, "setInterval")];
  const requests = typeof globalThis.fetch === "function" ? [vi.spyOn(globalThis, "fetch")] : [];
  const storage = [
    vi.spyOn(Storage.prototype, "setItem"),
    vi.spyOn(Storage.prototype, "removeItem"),
  ];
  const view = projection({ revision: "1" });
  const calls = callbacks();
  show(view, calls);
  click("Pause");
  click("Stop");
  click("Cancel");
  click("Stop");
  click("Stop goal");
  expect(calls.onReadBack).toHaveBeenCalledTimes(1);
  expect(calls.onCommand).toHaveBeenCalledTimes(1);
  click("Stop");
  click("Stop goal");
  const stop = sent(calls, 1);
  expect(stop.op).toBe("stop");
  show(view, calls, { reply: { kind: "receipt", commandId: stop.commandId, revision: "2" } });
  expect(calls.onSettled).toHaveBeenCalledTimes(1);
  for (const spy of [...timers, ...requests, ...storage]) {
    expect(spy.mock.calls, `${spy.getMockName()} was called`).toEqual([]);
  }
});
