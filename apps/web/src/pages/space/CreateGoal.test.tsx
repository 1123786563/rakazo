// @vitest-environment jsdom

import { i18n } from "@lingui/core";
import type { CreateGoalIntent } from "@rakazo/contracts";
import type { ComponentProps, ReactNode } from "react";
import { act, createContext, useContext } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";

const ui = vi.hoisted(() => ({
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
    AlertDialogAction: ({ variant, ...props }: ComponentProps<"button"> & { variant?: string }) => {
      ui.actionVariants.push(variant);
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
  };
});

import type {
  CreateGoalCapabilities,
  CreateGoalConfirmation,
  CreateGoalDraft,
  CreateGoalProps,
  CreateGoalReply,
} from "./CreateGoal";
import { CreateGoal, PermittedCreateGoal } from "./CreateGoal";

const DRAFT: CreateGoalDraft = {
  botId: "bot-1",
  threadId: "thread-1",
  instruction: "Compare three quotes daily",
  schedule: { zone: "UTC", at: "09:00" },
};
const CAPABILITIES: CreateGoalCapabilities = {
  protocol: 1,
  sources: ["p1", "p2", "p3"],
  capMicros: "10",
  currency: "USD",
};
const CONFIRMATION: CreateGoalConfirmation = {
  sources: ["p1", "p2", "p3"],
  capMicros: "10",
  currency: "USD",
  audience: ["self"],
  endsAt: "2026-02-01T00:00:00Z",
};
const NAMES = { p1: "Quotes", p2: "Inbox", p3: "Rates", u9: "Dana" };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const OTHER_COMMAND_ID = "0f1e2d3c-4b5a-4968-8777-66554433a2b1";

function callbacks() {
  return {
    onCreate: vi.fn<(intent: CreateGoalIntent) => void>(),
    onCreated: vi.fn<() => void>(),
    onCancel: vi.fn<() => void>(),
  };
}
type Callbacks = ReturnType<typeof callbacks>;

let container: HTMLDivElement;
let root: Root;

beforeAll(() => {
  i18n.load("en", {});
  i18n.activate("en");
});

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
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

function show(
  overrides: Partial<CreateGoalProps>,
  calls: Callbacks,
  reply?: CreateGoalReply | null,
) {
  const props: CreateGoalProps = {
    draft: DRAFT,
    capabilities: CAPABILITIES,
    confirmation: CONFIRMATION,
    names: NAMES,
    reply,
    ...calls,
    ...overrides,
  };
  mount(<CreateGoal {...props} />);
}

const controls = () => [...container.querySelectorAll("button")];
const labels = () => controls().map((control) => control.textContent?.trim());

function control(label: string): HTMLButtonElement {
  const found = controls().find((candidate) => candidate.textContent?.trim() === label);
  if (!found) throw new Error(`No button "${label}" in ${JSON.stringify(labels())}`);
  return found as HTMLButtonElement;
}

function click(label: string) {
  const found = control(label);
  act(() => found.click());
}

const dialog = () => container.querySelector<HTMLElement>('[role="alertdialog"]');
const statusText = () => container.querySelector('[role="status"]')?.textContent ?? "";
const alertText = () => container.querySelector('[role="alert"]')?.textContent ?? "";

/** The request at `index` handed to the host, or an error when the host got fewer. */
function sent(calls: Callbacks, index = 0): CreateGoalIntent {
  const request = calls.onCreate.mock.calls[index]?.[0];
  if (!request) throw new Error(`The host received no request ${index}`);
  return request;
}

it("shows the confirmed scope and sends one E02 intent on explicit confirmation", () => {
  const calls = callbacks();
  show({}, calls);

  const text = container.textContent ?? "";
  expect(text).toContain("Create this goal?");
  expect(text).toContain("Quotes, Inbox, Rates");
  expect(text).toContain("Up to 10 microUSD");
  expect(text).toContain("Only me");
  expect(text).toContain("2026");
  expect(calls.onCreate).not.toHaveBeenCalled();

  click("Create goal");
  expect(calls.onCreate).toHaveBeenCalledTimes(1);
  expect(ui.actionVariants.at(-1)).toBe("default");
  expect(sent(calls)).toEqual({
    commandId: expect.stringMatching(UUID),
    botId: "bot-1",
    threadId: "thread-1",
    instruction: "Compare three quotes daily",
    sourceSelections: ["p1", "p2", "p3"],
    policySelection: { mode: "read" },
    budgetSelection: { capMicros: "10", currency: "USD" },
    schedule: { zone: "UTC", at: "09:00" },
  });
});

it("disables the button while waiting, keeps focus in the dialog, and closes on receipt", () => {
  const calls = callbacks();
  show({}, calls);
  click("Create goal");
  const intent = sent(calls);

  expect(control("Creating…").disabled).toBe(true);
  expect(control("Cancel").disabled).toBe(true);
  expect(labels()).not.toContain("Create goal");
  act(() => control("Creating…").click());
  expect(calls.onCreate).toHaveBeenCalledTimes(1);

  expect(statusText()).toContain("Waiting for the server.");
  expect(document.activeElement).toBe(container.querySelector('[role="status"]'));

  show({}, calls, { kind: "receipt", commandId: intent.commandId });
  expect(calls.onCreated).toHaveBeenCalledTimes(1);
  expect(dialog()).toBeNull();
  expect(container.textContent ?? "").toBe("");
});

it("reuses the same command number when a dropped attempt is retried", () => {
  const calls = callbacks();
  show({}, calls);
  click("Create goal");
  const first = sent(calls);

  show({}, calls, { kind: "dropped" });
  expect(statusText()).toContain("No answer arrived");
  expect(document.activeElement).toBe(container.querySelector('[role="status"]'));
  expect(control("Retry").disabled).toBe(false);
  expect(control("Cancel").disabled).toBe(false);
  click("Retry");
  expect(calls.onCreate).toHaveBeenCalledTimes(2);
  expect(document.activeElement).toBe(container.querySelector('[role="status"]'));
  const second = sent(calls, 1);
  expect(second.commandId).toBe(first.commandId);
  expect(second).toEqual(first);

  show({}, calls, { kind: "receipt", commandId: first.commandId });
  expect(calls.onCreated).toHaveBeenCalledTimes(1);
  expect(dialog()).toBeNull();
});

it("sends nothing before confirmation and nothing on cancel", () => {
  const calls = callbacks();
  show({ open: false }, calls);
  expect(dialog()).toBeNull();
  expect(calls.onCreate).not.toHaveBeenCalled();

  show({}, calls);
  expect(calls.onCreate).not.toHaveBeenCalled();
  click("Cancel");
  expect(calls.onCancel).toHaveBeenCalledTimes(1);
  expect(calls.onCreate).not.toHaveBeenCalled();
  expect(labels()).toContain("Create goal");
});

it("refuses to send when a confirmed source is no longer granted", () => {
  const calls = callbacks();
  show({ capabilities: { ...CAPABILITIES, sources: ["p1", "p3"] } }, calls);

  expect(control("Create goal").disabled).toBe(true);
  expect(alertText()).toContain("A selected source is no longer available.");
  click("Create goal");
  expect(calls.onCreate).not.toHaveBeenCalled();

  show({ confirmation: { ...CONFIRMATION, sources: [] } }, calls);
  expect(control("Create goal").disabled).toBe(true);
  expect(alertText()).toContain("A selected source is no longer available.");
  click("Create goal");
  expect(calls.onCreate).not.toHaveBeenCalled();
});

it("refuses to send when the server speaks another protocol", () => {
  const calls = callbacks();
  show({ capabilities: { ...CAPABILITIES, protocol: 0 } }, calls);

  expect(control("Create goal").disabled).toBe(true);
  expect(alertText()).toContain(
    "This server uses a create request version this app does not support.",
  );
  click("Create goal");
  expect(calls.onCreate).not.toHaveBeenCalled();
});

it("refuses outbound results without the outbound capability and allows them with it", () => {
  const calls = callbacks();
  const audience = ["self", "u9"];
  show({ confirmation: { ...CONFIRMATION, audience } }, calls);

  expect(control("Create goal").disabled).toBe(true);
  expect(alertText()).toContain(
    "Sending results to other people is not available for this account.",
  );
  click("Create goal");
  expect(calls.onCreate).not.toHaveBeenCalled();

  show(
    {
      confirmation: { ...CONFIRMATION, audience },
      capabilities: { ...CAPABILITIES, capabilities: ["outbound"] },
    },
    calls,
  );
  expect(control("Create goal").disabled).toBe(false);
  expect(container.textContent).toContain("Dana");
  click("Create goal");
  expect(sent(calls).policySelection).toEqual({ mode: "read", outbound: { recipients: ["u9"] } });
});

it("refuses a budget above what the account is granted", () => {
  const calls = callbacks();
  show({ confirmation: { ...CONFIRMATION, capMicros: "11" } }, calls);

  expect(control("Create goal").disabled).toBe(true);
  expect(alertText()).toContain("The budget cap is above what this account is allowed.");
  click("Create goal");
  expect(calls.onCreate).not.toHaveBeenCalled();

  show({ confirmation: { ...CONFIRMATION, capMicros: "abc" } }, calls);
  expect(control("Create goal").disabled).toBe(true);
  expect(alertText()).toContain("The budget cap is above what this account is allowed.");
  click("Create goal");
  expect(calls.onCreate).not.toHaveBeenCalled();

  show({ confirmation: { ...CONFIRMATION, currency: "EUR" } }, calls);
  expect(control("Create goal").disabled).toBe(true);
  expect(alertText()).toContain("The budget currency changed.");
  click("Create goal");
  expect(calls.onCreate).not.toHaveBeenCalled();
});

it("mints a new command number when the confirmation changes after a dropped attempt", () => {
  const calls = callbacks();
  show({}, calls);
  click("Create goal");
  const first = sent(calls);
  const dropped: CreateGoalReply = { kind: "dropped" };
  show({}, calls, dropped);
  expect(control("Retry").disabled).toBe(false);

  const changed = { ...CONFIRMATION, sources: ["p1", "p3"], capMicros: "5" };
  show({ confirmation: changed }, calls, dropped);
  expect(labels()).not.toContain("Retry");
  expect(statusText()).not.toContain("No answer arrived");
  click("Create goal");
  expect(calls.onCreate).toHaveBeenCalledTimes(2);
  const second = sent(calls, 1);
  expect(second.commandId).not.toBe(first.commandId);
  expect(second.commandId).toMatch(UUID);
  expect(second.sourceSelections).toEqual(["p1", "p3"]);
  expect(second.budgetSelection).toEqual({ capMicros: "5", currency: "USD" });
});

it("ignores a receipt for another command", () => {
  const calls = callbacks();
  show({}, calls);
  click("Create goal");
  const intent = sent(calls);

  show({}, calls, { kind: "receipt", commandId: OTHER_COMMAND_ID });
  expect(calls.onCreated).not.toHaveBeenCalled();
  expect(control("Creating…").disabled).toBe(true);

  show({}, calls, { kind: "receipt", commandId: intent.commandId });
  expect(calls.onCreated).toHaveBeenCalledTimes(1);
  expect(dialog()).toBeNull();
});

it("starts fresh after a receipt settles, and a receipt while closed still settles", () => {
  const calls = callbacks();
  show({}, calls);
  click("Create goal");
  const first = sent(calls);
  show({}, calls, { kind: "receipt", commandId: first.commandId });
  expect(calls.onCreated).toHaveBeenCalledTimes(1);
  expect(dialog()).toBeNull();

  show({ open: false }, calls);
  show({}, calls);
  expect(labels()).toContain("Create goal");
  expect(labels()).not.toContain("Retry");
  expect(statusText()).not.toContain("No answer arrived");
  click("Create goal");
  const second = sent(calls, 1);
  expect(second.commandId).not.toBe(first.commandId);

  // A receipt that lands while the host has closed the dialog settles it; the next open is fresh.
  show({ open: false }, calls, { kind: "receipt", commandId: second.commandId });
  expect(calls.onCreated).toHaveBeenCalledTimes(2);
  show({}, calls);
  expect(labels()).toContain("Create goal");
});

it("keeps a readable label and never shows a raw id for an unnamed source or recipient", () => {
  const calls = callbacks();
  show(
    {
      capabilities: { ...CAPABILITIES, capabilities: ["outbound"] },
      confirmation: {
        ...CONFIRMATION,
        sources: ["p1", "p2"],
        audience: ["self", "u9"],
      },
      names: { p1: "Quotes", p2: "" },
    },
    calls,
  );
  const text = container.textContent ?? "";
  expect(text).toContain("Quotes, Unnamed source");
  expect(text).toContain("Unnamed recipient");
  expect(text).not.toContain("p2");
  expect(text).not.toContain("u9");
  expect(control("Create goal").disabled).toBe(false);
});

it("ignores a second click before the dialog re-renders", () => {
  const calls = callbacks();
  show({}, calls);
  act(() => {
    const button = control("Create goal");
    button.click();
    button.click();
  });
  expect(calls.onCreate).toHaveBeenCalledTimes(1);
  expect(control("Creating…").disabled).toBe(true);
});

it("confirms a private zero-cost permit and retries the same versioned command", () => {
  vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-01-01T00:00:00Z"));
  const calls = callbacks();
  const props = {
    draft: DRAFT,
    scope: ["server", "user-one", "space-one"] as const,
    permitContext: {
      scope: ["server", "user-one", "space-one"] as const,
      botId: DRAFT.botId,
      threadId: DRAFT.threadId,
    },
    selection: ["p2", "p1", "p2"],
    names: NAMES,
    permit: {
      version: "2",
      sourceRefs: ["p1", "p2"],
      capMicros: "0" as const,
      currency: "USD",
      expiresAt: "2026-02-01T00:00:00Z",
    },
    ...calls,
  };
  mount(<PermittedCreateGoal {...props} />);
  expect(calls.onCreate).not.toHaveBeenCalled();
  click("Create goal");
  expect(sent(calls)).toMatchObject({
    draftPermitVersion: "2",
    sourceSelections: ["p1", "p2"],
    policySelection: { mode: "read" },
    budgetSelection: { capMicros: "0", currency: "USD" },
  });
  expect(sent(calls).policySelection).not.toHaveProperty("outbound");

  mount(<PermittedCreateGoal {...props} reply={{ kind: "dropped" }} />);
  click("Retry");
  expect(sent(calls, 1)).toEqual(sent(calls));

  mount(<PermittedCreateGoal {...props} permit={null} />);
  expect(dialog()).toBeNull();
  mount(<PermittedCreateGoal {...props} selection={["ungranted"]} />);
  expect(dialog()).toBeNull();
  const otherScope = ["server", "user-two", "space-one"] as const;
  mount(<PermittedCreateGoal {...props} scope={otherScope} />);
  expect(dialog()).toBeNull();
  mount(
    <PermittedCreateGoal
      {...props}
      scope={otherScope}
      permitContext={{ ...props.permitContext, scope: otherScope }}
    />,
  );
  click("Create goal");
  expect(sent(calls, 2).commandId).not.toBe(sent(calls).commandId);
});
