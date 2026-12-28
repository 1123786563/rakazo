// @vitest-environment jsdom

import { i18n } from "@lingui/core";
import type { GoalNotFound, GoalRecord, GoalView, GoalViewer, GoalWait } from "@rakazo/contracts";
import { projectGoalView } from "@rakazo/contracts";
import { deferred, flush } from "@rakazo/core/test-async";
import type * as UiWeb from "@rakazo/ui-web";
import type { ComponentProps, ReactElement } from "react";
import { Activity, act, StrictMode, Suspense, startTransition, useState } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  ApprovalWait,
  FrozenGoalWait,
  GoalDecisionProps,
  GoalDecisionSession,
} from "./GoalDecision";
import { frozenGoalWait, GoalDecision, goalAnswerIntent } from "./GoalDecision";

vi.mock("@rakazo/ui-web", async (importOriginal) => {
  const actual = await importOriginal<typeof UiWeb>();
  const RealButton = actual.Button;
  function Button({ variant = "default", ...props }: ComponentProps<typeof RealButton>) {
    const marker = { "data-variant": variant };
    return <RealButton variant={variant} {...props} {...marker} />;
  }
  return { ...actual, Button };
});

const goalId = "41d65634-4d33-40d6-882b-e658beac56ec";
const actionId = "a1";
const expiresAt = "2026-12-26T10:30:00.000Z";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const CHANGED = "This request changed. Review it again.";
const READ_ONLY = "You cannot answer this request.";
const NO_PREVIEW = "This request has no preview to review.";
const SENDING = "Sending your decision…";

const owner: GoalViewer = { accountId: "u1", entries: [{ kind: "private", id: "chat-1" }] };
const PREVIEW = "Send the quote to Group A.\nAmount: 10 USD";

type Answer = GoalDecisionSession["goals"]["answer"];
type CardProps = Omit<GoalDecisionProps, "frozenWait">;
type Frozen = FrozenGoalWait | null;
type Deferred<T> = ReturnType<typeof deferred<T>>;
type Mode = "hidden" | "visible";

let container: HTMLDivElement;
let root: Root;
let consoleErrors: string[];

function approvalWait(changes: Partial<ApprovalWait> = {}): ApprovalWait {
  return {
    kind: "approval",
    actionId,
    runId: "r1",
    messageId: "m1",
    approvalVersion: "2",
    previewDigest: "h1",
    expiresAt,
    preview: PREVIEW,
    ...changes,
  };
}

function frozenApproval(
  changes: { wait?: Partial<ApprovalWait>; canAnswer?: boolean; goalId?: string } = {},
): FrozenGoalWait {
  return {
    goalId: changes.goalId ?? goalId,
    wait: approvalWait(changes.wait),
    canAnswer: changes.canAnswer ?? true,
  };
}

function goalRecord(changes: Partial<GoalRecord> = {}): GoalRecord {
  return {
    id: goalId,
    revision: "7",
    ownerId: "u1",
    audience: "private",
    entryId: "chat-1",
    phase: "waiting_input",
    title: "Quote delivery",
    lastProgress: null,
    upcoming: null,
    waiting: [approvalWait()],
    latestResult: null,
    delivery: null,
    deliveryReceipt: null,
    budget: { unit: "USD", cap: "5000000", held: "0", spent: "0", unknownCalls: 0 },
    allowedCommands: ["answer"],
    ...changes,
  };
}

function viewOf(projected: GoalView | GoalNotFound): GoalView {
  if ("code" in projected) throw new Error("expected a visible goal");
  return projected;
}

function mustFrozen(found: FrozenGoalWait | null): FrozenGoalWait {
  if (!found) throw new Error("expected a frozen approval");
  return found;
}

function harness(overrides: Partial<GoalDecisionProps> = {}) {
  const pending = deferred<unknown>();
  const answer = vi.fn<GoalDecisionSession["goals"]["answer"]>(() => pending.promise);
  const onAnswered = vi.fn();
  const props: GoalDecisionProps = {
    frozenWait: frozenApproval(),
    session: { goals: { answer } },
    onAnswered,
    ...overrides,
  };
  const show = (next: Partial<GoalDecisionProps> = {}) =>
    act(async () => {
      root.render(<GoalDecision {...props} {...next} />);
    });
  return { answer, onAnswered, pending, props, show };
}

/** Puts a focusable control outside the card on the page; the caller removes it. */
function outsideControl(): HTMLButtonElement {
  const outside = document.createElement("button");
  outside.type = "button";
  outside.textContent = "Outside the card";
  document.body.append(outside);
  return outside;
}

/** Freezes one version of the approval; each call is a new object of that same version. */
function version(approvalVersion: string, preview: string): FrozenGoalWait {
  return frozenApproval({
    wait: { approvalVersion, previewDigest: `digest-${approvalVersion}`, preview },
  });
}

function first(): FrozenGoalWait {
  return version("1", "First quote.");
}

function second(): FrozenGoalWait {
  return version("2", "Second quote.");
}

function sessionOf(answer: Answer): GoalDecisionSession {
  return { goals: { answer } };
}

/** Answers calls in order from the test's own promises; a call past the last one never settles. */
function queued(outcomes: Deferred<unknown>[]) {
  let call = 0;
  return vi.fn<Answer>(() => outcomes[call++]?.promise ?? new Promise<never>(() => undefined));
}

async function mount(node: ReactElement) {
  await act(async () => {
    root.render(node);
  });
}

function statuses(): HTMLElement[] {
  return [...container.querySelectorAll<HTMLElement>('[role="status"]')];
}

function statusNode(label: string): HTMLElement {
  const found = statuses().find((node) => node.textContent === label);
  if (!found) throw new Error(`Missing ${label} status`);
  return found;
}

function alertText(): string | null {
  return container.querySelector('[role="alert"]')?.textContent ?? null;
}

function text(): string {
  return container.textContent ?? "";
}

async function settle(outcome: { resolve: (value: unknown) => void }, receipt: unknown) {
  await act(async () => {
    outcome.resolve(receipt);
    await flush();
  });
}

async function fail(outcome: { reject: (reason: unknown) => void }) {
  await act(async () => {
    outcome.reject(new Error("Failed to fetch"));
    await flush();
  });
}

/** A keydown as a browser delivers it to the focused control, with the click it activates. */
async function press(key: "Enter" | " ", repeat: boolean) {
  await act(async () => {
    const control = document.activeElement;
    control?.dispatchEvent(
      new KeyboardEvent("keydown", { key, repeat, bubbles: true, cancelable: true }),
    );
    if (control instanceof HTMLButtonElement && !control.disabled) control.click();
  });
}

/** The card behind a Suspense boundary whose sibling suspends on demand. */
function suspenseHost(initial: Frozen) {
  let held: Deferred<void> | null = null;
  let thrown: Deferred<void> | null = null;
  const control: { setFrozen: (next: Frozen) => void } = { setFrozen: () => {} };
  function Sibling() {
    if (held !== null) throw held.promise;
    return <p>sibling</p>;
  }
  function Host(props: CardProps) {
    const [frozen, setFrozen] = useState<Frozen>(initial);
    control.setFrozen = setFrozen;
    return (
      <Suspense fallback={<p>fallback</p>}>
        <GoalDecision frozenWait={frozen} {...props} />
        <Sibling />
      </Suspense>
    );
  }
  async function update(next: Frozen) {
    await act(async () => {
      control.setFrozen(next);
      await flush();
    });
  }
  return {
    /** Queues an update of what the owner lists; the surrounding `act` flushes it. */
    setFrozen: (next: Frozen) => control.setFrozen(next),
    /** An urgent update of what the owner lists. */
    update,
    mount: (props: CardProps) =>
      act(async () => {
        root.render(<Host {...props} />);
      }),
    /** An urgent render the sibling suspends: the fallback hides the card until `reveal`. */
    async hide(props: CardProps) {
      held = deferred<void>();
      await act(async () => {
        root.render(<Host {...props} />);
        await flush();
      });
    },
    async reveal() {
      const gate = held;
      held = null;
      await act(async () => {
        gate?.resolve();
        await flush();
      });
    },
    /** Starts a transition the sibling suspends: it renders the card but cannot commit. */
    async hold(next: Frozen) {
      const gate = deferred<void>();
      held = gate;
      thrown = gate;
      await act(async () => {
        startTransition(() => control.setFrozen(next));
        await flush();
      });
    },
    /** An urgent update that leaves the held transition pending. */
    async interrupt(next: Frozen) {
      held = null;
      await update(next);
    },
    /** Lets the held transition retry and commit. */
    async commitHeld() {
      const gate = thrown;
      thrown = null;
      held = null;
      await act(async () => {
        gate?.resolve();
        await flush();
      });
    },
  };
}

/** The card inside React Activity, which hides and shows it without unmounting it. */
function activityHost(props: CardProps, options: { strict?: boolean; initial?: Frozen } = {}) {
  const control: { setFrozen: (next: Frozen) => void } = { setFrozen: () => {} };
  function Host({ mode }: { mode: Mode }) {
    const [frozen, setFrozen] = useState<Frozen>(options.initial ?? frozenApproval());
    control.setFrozen = setFrozen;
    return (
      <Activity mode={mode}>
        <GoalDecision frozenWait={frozen} {...props} />
      </Activity>
    );
  }
  return {
    /** Queues an update of what the owner lists; the surrounding `act` flushes it. */
    setFrozen: (next: Frozen) => control.setFrozen(next),
    /** An update of what the owner lists, landing even while the card is hidden. */
    update: (next: Frozen) =>
      act(async () => {
        control.setFrozen(next);
        await flush();
      }),
    show: (mode: Mode) =>
      act(async () => {
        const host = <Host mode={mode} />;
        root.render(options.strict ? <StrictMode>{host}</StrictMode> : host);
      }),
  };
}

function queryButton(scope: ParentNode, name: string): HTMLButtonElement | undefined {
  return [...scope.querySelectorAll("button")].find(
    (candidate) => candidate.textContent?.trim() === name,
  );
}

function button(name: string): HTMLButtonElement | undefined {
  return queryButton(container, name);
}

function mustButton(name: string): HTMLButtonElement {
  const found = button(name);
  if (!found) throw new Error(`Missing ${name} button`);
  return found;
}

function mustGroup(): HTMLFieldSetElement {
  const group = container.querySelector("fieldset");
  if (!group) throw new Error("Missing decision group");
  return group;
}

async function clickIn(scope: ParentNode, name: string) {
  const found = queryButton(scope, name);
  if (!found) throw new Error(`Missing ${name} button`);
  await act(async () => {
    found.click();
  });
}

function click(name: string) {
  return clickIn(container, name);
}

function previewElement(preview = approvalWait().preview): HTMLElement {
  const found = [...container.querySelectorAll("p")].find(
    (candidate) => candidate.textContent === preview,
  );
  if (!found) throw new Error("Missing preview text");
  return found;
}

function statusTexts(): (string | null)[] {
  return [...container.querySelectorAll('[role="status"]')].map((node) => node.textContent);
}

function statusWithText(text: string): Element | null {
  return (
    [...container.querySelectorAll('[role="status"]')].find((node) => node.textContent === text) ??
    null
  );
}

async function blurFocused() {
  const focused = document.activeElement;
  if (!(focused instanceof HTMLElement)) throw new Error("expected a focused element");
  await act(async () => {
    focused.blur();
  });
}

function keyTarget(): HTMLElement {
  const focused = document.activeElement;
  return focused instanceof HTMLElement ? focused : document.body;
}

/** The browser's default activation for a key that reached `target`. */
async function nativeClick(target: HTMLElement) {
  if (!(target instanceof HTMLButtonElement) || target.disabled) return;
  await act(async () => {
    target.click();
  });
}

/** A keydown as the browser delivers it to the focused control; Enter clicks a button at once. */
async function keyDown(key: "Enter" | " ", repeat: boolean) {
  const target = keyTarget();
  await act(async () => {
    target.dispatchEvent(
      new KeyboardEvent("keydown", { key, repeat, bubbles: true, cancelable: true }),
    );
  });
  // jsdom performs no default activation for keys; the browser clicks the button that got the key.
  if (key === "Enter") await nativeClick(target);
}

/** The keyup that ends a held Space; a browser clicks the focused button when Space is released. */
async function keyUp() {
  const target = keyTarget();
  await act(async () => {
    target.dispatchEvent(new KeyboardEvent("keyup", { key: " ", bubbles: true, cancelable: true }));
  });
  await nativeClick(target);
}

beforeEach(() => {
  i18n.load("en", {});
  i18n.activate("en");
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  consoleErrors = [];
  vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
    consoleErrors.push(args.map(String).join(" "));
  });
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("GoalDecision", () => {
  it("explains a missing frozen approval without exposing or submitting the incomplete payload", async () => {
    const { show, answer } = harness({
      frozenWait: frozenApproval({
        wait: { previewDigest: "ap1:digest", preview: '{"destination":{"id":"hidden"}}' },
      }),
    });
    await show();
    expect(statusTexts()).toEqual([NO_PREVIEW]);
    expect(container.textContent).not.toContain("hidden");
    expect(button("Review")).toBeUndefined();
    expect(answer).not.toHaveBeenCalled();
  });

  it.each(["[Finance] Send quote", "{Finance} Send quote"])(
    "keeps a readable legacy approval %s",
    async (preview) => {
      const { show, answer } = harness({ frozenWait: frozenApproval({ wait: { preview } }) });
      await show();
      expect(previewElement(preview).textContent).toBe(preview);
      await click("Review");
      expect(mustButton("Approve").disabled).toBe(false);
      expect(answer).not.toHaveBeenCalled();
    },
  );
  it.each([" ", "Travel (private-key)", "Travel\nCost 999 USD"])(
    "offers only declining when the frozen destination is ambiguous: %s",
    async (label) => {
      const preview = JSON.stringify({
        destination: { id: "private-key", label },
        impact: { kind: "destination", label },
        artifact: { name: "Fares", version: 1 },
        amount: { micros: "1", currency: "GBP" },
        expiresAt,
        reversible: false,
      });
      const { show, answer } = harness({
        frozenWait: frozenApproval({ wait: { previewDigest: "ap1:original", preview } }),
      });
      await show();
      expect(container.textContent).not.toContain("private-key");
      expect(container.textContent).not.toContain("999 USD");
      expect(container.textContent).toContain("0.000001 GBP");
      await click("Review");
      expect(button("Approve")).toBeUndefined();
      await click("Deny");
      expect(answer).toHaveBeenCalledOnce();
      expect(answer.mock.calls[0]?.[0]).toMatchObject({
        previewDigest: "ap1:original",
        decision: "deny",
      });
    },
  );

  it("opens collapsed with the frozen preview and its deadline and sends nothing", async () => {
    const { show, answer, onAnswered } = harness();
    const setTimeoutSpy = vi.spyOn(globalThis, "setTimeout");
    const setIntervalSpy = vi.spyOn(globalThis, "setInterval");
    await show();
    const review = mustButton("Review");
    expect(review.hasAttribute("aria-expanded")).toBe(false);
    expect(button("Approve")).toBeUndefined();
    expect(button("Deny")).toBeUndefined();
    expect(button("Cancel")).toBeUndefined();
    expect(previewElement().textContent).toBe(approvalWait().preview);
    const time = container.querySelector("time");
    expect(time?.getAttribute("datetime")).toBe(expiresAt);
    expect(time?.textContent).toBe(new Date(expiresAt).toLocaleString("en"));
    await click("Review");
    expect(answer).not.toHaveBeenCalled();
    expect(onAnswered).not.toHaveBeenCalled();
    expect(setTimeoutSpy).not.toHaveBeenCalled();
    expect(setIntervalSpy).not.toHaveBeenCalled();
  });

  it("reveals the decision as a named group that takes focus, with one primary action", async () => {
    const { show, answer, onAnswered } = harness();
    await show();
    await click("Review");
    const approve = mustButton("Approve");
    const deny = mustButton("Deny");
    const cancel = mustButton("Cancel");
    expect(approve.getAttribute("data-variant")).toBe("default");
    expect(deny.getAttribute("data-variant")).toBe("secondary");
    expect(cancel.getAttribute("data-variant")).toBe("ghost");
    expect(container.querySelectorAll('[data-variant="default"]')).toHaveLength(1);
    for (const control of [approve, deny, cancel]) expect(control.type).toBe("button");
    const group = mustGroup();
    expect(group.getAttribute("aria-label")).toBe("Decision for this approval");
    expect(group.getAttribute("tabindex")).toBe("-1");
    expect(group.contains(approve)).toBe(true);
    expect(group.contains(deny)).toBe(true);
    expect(group.contains(cancel)).toBe(true);
    expect(document.activeElement).toBe(group);
    expect(answer).not.toHaveBeenCalled();
    expect(onAnswered).not.toHaveBeenCalled();
  });

  it("cancels back to the collapsed card without answering and returns focus to Review", async () => {
    const { show, answer, onAnswered } = harness();
    await show();
    await click("Review");
    expect(mustButton("Approve")).toBeDefined();
    await blurFocused();
    expect(document.activeElement).toBe(document.body);
    await click("Cancel");
    expect(button("Approve")).toBeUndefined();
    expect(button("Deny")).toBeUndefined();
    expect(button("Cancel")).toBeUndefined();
    const review = mustButton("Review");
    expect(review.hasAttribute("aria-expanded")).toBe(false);
    expect(document.activeElement).toBe(review);
    expect(answer).not.toHaveBeenCalled();
    expect(onAnswered).not.toHaveBeenCalled();
    await click("Review");
    expect(mustButton("Approve")).toBeDefined();
    expect(document.activeElement).toBe(mustGroup());
  });

  it("drops a shown failure when the decision is cancelled and when it opens again", async () => {
    const first = deferred<unknown>();
    const answer = vi
      .fn<GoalDecisionSession["goals"]["answer"]>()
      .mockImplementationOnce(() => first.promise);
    const onAnswered = vi.fn();
    const { show } = harness({ session: { goals: { answer } }, onAnswered });
    await show();
    await click("Review");
    await click("Approve");
    await act(async () => {
      first.reject(new Error("Failed to fetch"));
      await flush();
    });
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(
      "Could not reach the server",
    );
    await click("Cancel");
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(document.activeElement).toBe(mustButton("Review"));
    await click("Review");
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(mustButton("Approve").disabled).toBe(false);
    expect(answer).toHaveBeenCalledTimes(1);
    expect(onAnswered).not.toHaveBeenCalled();
  });

  it("approves once with the frozen binding, reports the receipt and refuses a second decision", async () => {
    const { show, answer, onAnswered, pending } = harness();
    await show();
    await click("Review");
    await click("Approve");
    expect(answer).toHaveBeenCalledTimes(1);
    const intent = answer.mock.calls[0]?.[0];
    if (!intent) throw new Error("Missing approve intent");
    expect(intent).toEqual({
      kind: "answer",
      goalId,
      commandId: expect.stringMatching(UUID),
      runId: "r1",
      messageId: "m1",
      actionId: "a1",
      approvalVersion: "2",
      previewDigest: "h1",
      decision: "approve",
    });
    expect(intent.commandId).toMatch(UUID);
    expect(Object.keys(intent).sort()).toEqual([
      "actionId",
      "approvalVersion",
      "commandId",
      "decision",
      "goalId",
      "kind",
      "messageId",
      "previewDigest",
      "runId",
    ]);
    expect(mustButton("Approve").disabled).toBe(true);
    expect(mustButton("Deny").disabled).toBe(true);
    expect(mustButton("Cancel").disabled).toBe(true);
    const sending = statusWithText(SENDING);
    expect(sending?.getAttribute("tabindex")).toBe("-1");
    expect(document.activeElement).toBe(sending);
    expect(statusTexts()).toEqual([SENDING]);
    expect(onAnswered).not.toHaveBeenCalled();
    const receipt = { receiptId: "receipt-1" };
    await act(async () => {
      pending.resolve(receipt);
      await flush();
    });
    expect(onAnswered).toHaveBeenCalledTimes(1);
    expect(onAnswered).toHaveBeenCalledWith(receipt);
    expect(button("Approve")).toBeUndefined();
    expect(button("Deny")).toBeUndefined();
    expect(button("Cancel")).toBeUndefined();
    expect(button("Review")).toBeUndefined();
    const status = statusWithText("Approved");
    expect(status?.getAttribute("tabindex")).toBe("-1");
    expect(document.activeElement).toBe(status);
    expect(statusTexts()).toEqual(["Approved"]);
    expect(answer).toHaveBeenCalledTimes(1);
  });

  it("keeps the answered state only while the same approval is still listed", async () => {
    const { show, answer, pending } = harness();
    await show();
    await click("Review");
    await click("Approve");
    await act(async () => {
      pending.resolve({ receiptId: "receipt-2" });
      await flush();
    });
    await show({ frozenWait: frozenApproval() });
    expect(container.querySelector('[role="status"]')?.textContent).toBe("Approved");
    expect(button("Approve")).toBeUndefined();
    expect(button("Review")).toBeUndefined();
    expect(answer).toHaveBeenCalledTimes(1);
    await show({
      frozenWait: frozenApproval({ wait: { approvalVersion: "3", previewDigest: "h3" } }),
    });
    expect(statusTexts()).not.toContain("Approved");
    expect(statusTexts()).toContain(CHANGED);
    expect(mustButton("Review").hasAttribute("aria-expanded")).toBe(false);
    expect(button("Approve")).toBeUndefined();
    await show({ frozenWait: null });
    expect(container.childElementCount).toBe(0);
    expect(container.textContent).toBe("");
  });

  it("sends one command when Approve is clicked twice in the same tick", async () => {
    const { show, answer, onAnswered, pending } = harness();
    await show();
    await click("Review");
    const approve = mustButton("Approve");
    await act(async () => {
      approve.click();
      approve.click();
    });
    expect(answer).toHaveBeenCalledTimes(1);
    expect(mustButton("Approve").disabled).toBe(true);
    expect(mustButton("Deny").disabled).toBe(true);
    expect(mustButton("Cancel").disabled).toBe(true);
    expect(statusTexts()).toEqual([SENDING]);
    await act(async () => {
      pending.resolve({ receiptId: "receipt-3" });
      await flush();
    });
    expect(answer).toHaveBeenCalledTimes(1);
    expect(onAnswered).toHaveBeenCalledTimes(1);
    expect(container.querySelector('[role="status"]')?.textContent).toBe("Approved");
  });

  it("shows a failure notice and retries with the identical command", async () => {
    const first = deferred<unknown>();
    const second = deferred<unknown>();
    const answer = vi
      .fn<GoalDecisionSession["goals"]["answer"]>()
      .mockImplementationOnce(() => first.promise)
      .mockImplementationOnce(() => second.promise);
    const onAnswered = vi.fn();
    const { show } = harness({ session: { goals: { answer } }, onAnswered });
    await show();
    await click("Review");
    await click("Approve");
    expect(answer).toHaveBeenCalledTimes(1);
    await act(async () => {
      first.reject(new Error("Failed to fetch"));
      await flush();
    });
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(
      "Could not reach the server",
    );
    expect(mustButton("Approve").disabled).toBe(false);
    expect(mustButton("Deny").disabled).toBe(false);
    expect(document.activeElement).toBe(mustButton("Approve"));
    expect(container.querySelector('[role="status"]')).toBeNull();
    expect(onAnswered).not.toHaveBeenCalled();
    await click("Approve");
    expect(answer).toHaveBeenCalledTimes(2);
    const firstIntent = answer.mock.calls[0]?.[0];
    const retryIntent = answer.mock.calls[1]?.[0];
    expect(firstIntent).toBeDefined();
    expect(retryIntent).toEqual(firstIntent);
    expect(retryIntent?.commandId).toBe(firstIntent?.commandId);
    expect(container.querySelector('[role="alert"]')).toBeNull();
    const receipt = { receiptId: "receipt-4" };
    await act(async () => {
      second.resolve(receipt);
      await flush();
    });
    expect(onAnswered).toHaveBeenCalledTimes(1);
    expect(onAnswered).toHaveBeenCalledWith(receipt);
    expect(container.querySelector('[role="status"]')?.textContent).toBe("Approved");
  });

  it("drops a shown failure when a new version of the approval arrives", async () => {
    const first = deferred<unknown>();
    const answer = vi
      .fn<GoalDecisionSession["goals"]["answer"]>()
      .mockImplementationOnce(() => first.promise);
    const { show } = harness({ session: { goals: { answer } } });
    await show();
    await click("Review");
    await click("Approve");
    await act(async () => {
      first.reject(new Error("Failed to fetch"));
      await flush();
    });
    expect(container.querySelector('[role="alert"]')).not.toBeNull();
    await show({
      frozenWait: frozenApproval({ wait: { approvalVersion: "3", previewDigest: "h3" } }),
    });
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(statusTexts()).toContain(CHANGED);
    expect(document.activeElement).toBe(mustButton("Review"));
  });

  it("treats Deny as an independent decision with its own command id", async () => {
    const first = deferred<unknown>();
    const second = deferred<unknown>();
    const answer = vi
      .fn<GoalDecisionSession["goals"]["answer"]>()
      .mockImplementationOnce(() => first.promise)
      .mockImplementationOnce(() => second.promise);
    const onAnswered = vi.fn();
    const { show } = harness({ session: { goals: { answer } }, onAnswered });
    await show();
    await click("Review");
    await click("Approve");
    await act(async () => {
      first.reject(new Error("Failed to fetch"));
      await flush();
    });
    await click("Deny");
    expect(answer).toHaveBeenCalledTimes(2);
    const approve = answer.mock.calls[0]?.[0];
    const deny = answer.mock.calls[1]?.[0];
    expect(approve?.decision).toBe("approve");
    expect(deny?.decision).toBe("deny");
    expect(deny?.commandId).toMatch(UUID);
    expect(deny?.commandId).not.toBe(approve?.commandId);
    expect(deny).toMatchObject({
      kind: "answer",
      goalId,
      runId: "r1",
      messageId: "m1",
      actionId: "a1",
      approvalVersion: "2",
      previewDigest: "h1",
    });
    await act(async () => {
      second.resolve({ receiptId: "receipt-deny" });
      await flush();
    });
    expect(onAnswered).toHaveBeenCalledTimes(1);
    expect(container.querySelector('[role="status"]')?.textContent).toBe("Denied");
    expect(document.activeElement).toBe(container.querySelector('[role="status"]'));
  });

  it("drops the confirmation when the approval changes and approves only the new version", async () => {
    const { show, answer, onAnswered, pending } = harness();
    await show({
      frozenWait: frozenApproval({
        wait: { approvalVersion: "1", previewDigest: "h1", preview: "Send the first quote." },
      }),
    });
    await click("Review");
    expect(document.activeElement).toBe(mustGroup());
    await show({
      frozenWait: frozenApproval({
        wait: { approvalVersion: "2", previewDigest: "h2", preview: "Send the second quote." },
      }),
    });
    expect(button("Approve")).toBeUndefined();
    expect(button("Deny")).toBeUndefined();
    expect(button("Cancel")).toBeUndefined();
    expect(previewElement("Send the second quote.")).toBeDefined();
    expect(container.textContent).not.toContain("Send the first quote.");
    expect(statusTexts()).toContain(CHANGED);
    expect(document.activeElement).toBe(mustButton("Review"));
    expect(answer).not.toHaveBeenCalled();
    expect(onAnswered).not.toHaveBeenCalled();
    await click("Review");
    expect(document.activeElement).toBe(mustGroup());
    await click("Approve");
    expect(answer).toHaveBeenCalledTimes(1);
    const intent = answer.mock.calls[0]?.[0];
    expect(intent?.approvalVersion).toBe("2");
    expect(intent?.previewDigest).toBe("h2");
    await act(async () => {
      pending.resolve({ receiptId: "receipt-new" });
      await flush();
    });
    expect(onAnswered).toHaveBeenCalledTimes(1);
    expect(statusTexts()).not.toContain(CHANGED);
    expect(container.querySelector('[role="status"]')?.textContent).toBe("Approved");
    for (const call of answer.mock.calls) expect(call[0].approvalVersion).toBe("2");
  });

  it.each([
    ["approvalVersion", { approvalVersion: "3" }],
    ["previewDigest", { previewDigest: "h3" }],
    ["runId", { runId: "r3" }],
    ["messageId", { messageId: "m3" }],
    ["actionId", { actionId: "a3" }],
  ] as const)("drops the confirmation when %s changes", async (_field, change) => {
    const { show, answer, onAnswered } = harness();
    await show();
    await click("Review");
    expect(mustButton("Approve")).toBeDefined();
    await show({ frozenWait: frozenApproval({ wait: change }) });
    expect(button("Approve")).toBeUndefined();
    expect(button("Deny")).toBeUndefined();
    expect(button("Cancel")).toBeUndefined();
    expect(mustButton("Review").hasAttribute("aria-expanded")).toBe(false);
    expect(statusTexts()).toContain(CHANGED);
    expect(answer).not.toHaveBeenCalled();
    expect(onAnswered).not.toHaveBeenCalled();
  });

  it.each([
    ["preview", { preview: "Send the revised quote.\nAmount: 20 USD" }],
    ["expiresAt", { expiresAt: "2026-12-27T10:30:00.000Z" }],
  ] as const)("drops the confirmation when the shown %s changes", async (_field, change) => {
    const { show, answer, onAnswered } = harness();
    await show();
    await click("Review");
    expect(mustButton("Approve")).toBeDefined();
    await show({ frozenWait: frozenApproval({ wait: change }) });
    expect(button("Approve")).toBeUndefined();
    expect(button("Deny")).toBeUndefined();
    expect(button("Cancel")).toBeUndefined();
    expect(mustButton("Review").hasAttribute("aria-expanded")).toBe(false);
    expect(statusTexts()).toContain(CHANGED);
    expect(answer).not.toHaveBeenCalled();
    expect(onAnswered).not.toHaveBeenCalled();
  });

  it("drops the confirmation when the same wait belongs to another goal", async () => {
    const { show, answer, onAnswered } = harness();
    await show();
    await click("Review");
    await show({
      frozenWait: frozenApproval({ goalId: "9b1f0a2c-3d4e-4f5a-8b6c-7d8e9f0a1b2c" }),
    });
    expect(button("Approve")).toBeUndefined();
    expect(mustButton("Review").hasAttribute("aria-expanded")).toBe(false);
    expect(statusTexts()).toContain(CHANGED);
    expect(answer).not.toHaveBeenCalled();
    expect(onAnswered).not.toHaveBeenCalled();
  });

  it("notifies a late receipt for a replaced approval without settling the new preview", async () => {
    const first = deferred<unknown>();
    const second = deferred<unknown>();
    const answer = vi
      .fn<GoalDecisionSession["goals"]["answer"]>()
      .mockImplementationOnce(() => first.promise)
      .mockImplementationOnce(() => second.promise);
    const onAnswered = vi.fn();
    const { show } = harness({ session: { goals: { answer } }, onAnswered });
    await show({
      frozenWait: frozenApproval({ wait: { approvalVersion: "1", previewDigest: "h1" } }),
    });
    await click("Review");
    await click("Approve");
    expect(answer).toHaveBeenCalledTimes(1);
    await show({
      frozenWait: frozenApproval({
        wait: { approvalVersion: "2", previewDigest: "h2", preview: "Send the second quote." },
      }),
    });
    await act(async () => {
      first.resolve({ receiptId: "receipt-old" });
      await flush();
    });
    expect(onAnswered).toHaveBeenCalledTimes(1);
    expect(onAnswered).toHaveBeenCalledWith({ receiptId: "receipt-old" });
    expect(statusTexts()).not.toContain("Approved");
    expect(previewElement("Send the second quote.")).toBeDefined();
    expect(button("Review")).toBeDefined();
    expect(button("Approve")).toBeUndefined();
    expect(answer).toHaveBeenCalledTimes(1);
    await click("Review");
    await click("Approve");
    expect(answer).toHaveBeenCalledTimes(2);
    const oldIntent = answer.mock.calls[0]?.[0];
    const newIntent = answer.mock.calls[1]?.[0];
    expect(newIntent?.approvalVersion).toBe("2");
    expect(newIntent?.previewDigest).toBe("h2");
    expect(newIntent?.commandId).not.toBe(oldIntent?.commandId);
    await act(async () => {
      second.resolve({ receiptId: "receipt-new" });
      await flush();
    });
    expect(onAnswered).toHaveBeenCalledTimes(2);
    expect(container.querySelector('[role="status"]')?.textContent).toBe("Approved");
  });

  it("notifies a late receipt from the old version even after the new version was sent", async () => {
    const first = deferred<unknown>();
    const second = deferred<unknown>();
    const answer = vi
      .fn<GoalDecisionSession["goals"]["answer"]>()
      .mockImplementationOnce(() => first.promise)
      .mockImplementationOnce(() => second.promise);
    const onAnswered = vi.fn();
    const { show } = harness({ session: { goals: { answer } }, onAnswered });
    await show({
      frozenWait: frozenApproval({ wait: { approvalVersion: "1", previewDigest: "h1" } }),
    });
    await click("Review");
    await click("Approve");
    await show({
      frozenWait: frozenApproval({
        wait: { approvalVersion: "2", previewDigest: "h2", preview: "Send the second quote." },
      }),
    });
    await click("Review");
    await click("Approve");
    expect(answer).toHaveBeenCalledTimes(2);
    await act(async () => {
      first.resolve({ receiptId: "receipt-old" });
      await flush();
    });
    expect(onAnswered).toHaveBeenCalledTimes(1);
    expect(onAnswered).toHaveBeenCalledWith({ receiptId: "receipt-old" });
    expect(statusTexts()).not.toContain("Approved");
    expect(mustButton("Approve").disabled).toBe(true);
    const receipt = { receiptId: "receipt-new" };
    await act(async () => {
      second.resolve(receipt);
      await flush();
    });
    expect(onAnswered).toHaveBeenCalledTimes(2);
    expect(onAnswered).toHaveBeenLastCalledWith(receipt);
    expect(container.querySelector('[role="status"]')?.textContent).toBe("Approved");
  });

  it("ignores a late failure for a replaced approval while the new approval is in flight", async () => {
    const first = deferred<unknown>();
    const second = deferred<unknown>();
    const answer = vi
      .fn<GoalDecisionSession["goals"]["answer"]>()
      .mockImplementationOnce(() => first.promise)
      .mockImplementationOnce(() => second.promise);
    const onAnswered = vi.fn();
    const { show } = harness({ session: { goals: { answer } }, onAnswered });
    await show({
      frozenWait: frozenApproval({ wait: { approvalVersion: "1", previewDigest: "h1" } }),
    });
    await click("Review");
    await click("Approve");
    await show({
      frozenWait: frozenApproval({
        wait: { approvalVersion: "2", previewDigest: "h2", preview: "Send the second quote." },
      }),
    });
    expect(statusTexts()).toContain(CHANGED);
    await click("Review");
    expect(statusTexts()).not.toContain(CHANGED);
    await click("Approve");
    expect(answer).toHaveBeenCalledTimes(2);
    expect(mustButton("Approve").disabled).toBe(true);
    await act(async () => {
      first.reject(new Error("Failed to fetch"));
      await flush();
    });
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(onAnswered).not.toHaveBeenCalled();
    expect(mustButton("Approve").disabled).toBe(true);
    expect(mustButton("Deny").disabled).toBe(true);
    expect(statusTexts()).toEqual([SENDING]);
    await act(async () => {
      second.resolve({ receiptId: "receipt-new" });
      await flush();
    });
    expect(onAnswered).toHaveBeenCalledTimes(1);
    expect(onAnswered).toHaveBeenCalledWith({ receiptId: "receipt-new" });
    expect(container.querySelector('[role="status"]')?.textContent).toBe("Approved");
  });

  it("is read-only without answer permission and never sends", async () => {
    const { show, answer, onAnswered } = harness({
      frozenWait: frozenApproval({ canAnswer: false }),
    });
    await show();
    expect(container.querySelectorAll("button")).toHaveLength(0);
    expect(previewElement()).toBeDefined();
    expect(container.querySelector("time")?.getAttribute("datetime")).toBe(expiresAt);
    expect(statusTexts()).toEqual([READ_ONLY]);
    expect(answer).not.toHaveBeenCalled();
    expect(onAnswered).not.toHaveBeenCalled();
    await show({ frozenWait: null });
    expect(container.childElementCount).toBe(0);
  });

  it("removes the decision area when permission is withdrawn while reviewing", async () => {
    const { show, answer, onAnswered } = harness();
    await show();
    await click("Review");
    const staleApprove = mustButton("Approve");
    await show({ frozenWait: frozenApproval({ canAnswer: false }) });
    expect(container.querySelectorAll("button")).toHaveLength(0);
    expect(previewElement()).toBeDefined();
    expect(statusTexts()).toEqual([READ_ONLY]);
    // A click on the removed control cannot answer for the withdrawn grant.
    await act(async () => staleApprove.click());
    expect(answer).not.toHaveBeenCalled();
    expect(onAnswered).not.toHaveBeenCalled();
    // A returning grant does not revive the confirmation the user had open.
    await show({ frozenWait: frozenApproval() });
    const review = mustButton("Review");
    expect(review.hasAttribute("aria-expanded")).toBe(false);
    expect(button("Approve")).toBeUndefined();
    expect(statusTexts()).toEqual([]);
    await click("Review");
    expect(mustButton("Approve")).toBeDefined();
    expect(answer).not.toHaveBeenCalled();
  });

  it("shows only the failure when an in-flight answer is rejected after permission is withdrawn", async () => {
    const { show, answer, onAnswered, pending } = harness();
    await show();
    await click("Review");
    await click("Approve");
    expect(answer).toHaveBeenCalledTimes(1);
    await show({ frozenWait: frozenApproval({ canAnswer: false }) });
    expect(container.querySelectorAll("button")).toHaveLength(0);
    expect(statusTexts()).toEqual([READ_ONLY, SENDING]);
    // A grant that returns mid-flight finds the same submission, still disabled.
    await show({ frozenWait: frozenApproval() });
    expect(button("Review")).toBeUndefined();
    expect(mustButton("Approve").disabled).toBe(true);
    await show({ frozenWait: frozenApproval({ canAnswer: false }) });
    expect(container.querySelectorAll("button")).toHaveLength(0);
    await act(async () => {
      pending.reject(new Error("Failed to fetch"));
      await flush();
    });
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(
      "Could not reach the server",
    );
    expect(container.querySelectorAll("button")).toHaveLength(0);
    expect(answer).toHaveBeenCalledTimes(1);
    expect(onAnswered).not.toHaveBeenCalled();
  });

  it("shows the frozen preview as literal text and keeps raw ids and versions off the screen", async () => {
    const preview = "Approve <b>quote.pdf</b>?\n<script>alert('x')</script>\nAmount: 10 USD";
    const hidden = [
      "action-secret-7f3a",
      "run-secret-7f3a",
      "message-secret-7f3a",
      "digest-secret-7f3a",
      "314159265358979323",
      "approvalVersion",
      "previewDigest",
      goalId,
    ];
    const wait = approvalWait({
      actionId: "action-secret-7f3a",
      runId: "run-secret-7f3a",
      messageId: "message-secret-7f3a",
      approvalVersion: "314159265358979323",
      previewDigest: "digest-secret-7f3a",
      preview,
    });
    const { show, answer } = harness({ frozenWait: frozenApproval({ wait }) });
    await show();
    const previewNode = previewElement(preview);
    const isolation = previewNode.querySelector("bdi");
    expect(previewNode.children).toHaveLength(1);
    expect(previewNode.children[0]).toBe(isolation);
    expect(isolation?.childNodes).toHaveLength(1);
    expect(isolation?.firstChild?.nodeType).toBe(Node.TEXT_NODE);
    expect(previewNode.textContent).toBe(preview);
    expect(container.querySelector("b")).toBeNull();
    expect(container.querySelector("script")).toBeNull();
    for (const value of hidden) {
      expect(container.textContent).not.toContain(value);
      expect(container.innerHTML).not.toContain(value);
    }
    await click("Review");
    for (const value of hidden) {
      expect(container.textContent).not.toContain(value);
      expect(container.innerHTML).not.toContain(value);
    }
    expect(answer).not.toHaveBeenCalled();
  });

  it("ignores a late receipt once the wait leaves the projection", async () => {
    const { show, answer, onAnswered, pending } = harness();
    await show();
    await click("Review");
    await click("Approve");
    await show({ frozenWait: null });
    expect(container.childElementCount).toBe(0);
    await act(async () => {
      pending.resolve({ receiptId: "receipt-late" });
      await flush();
    });
    expect(onAnswered).not.toHaveBeenCalled();
    expect(answer).toHaveBeenCalledTimes(1);
    expect(container.childElementCount).toBe(0);
  });

  it("ignores a late failure once the wait leaves the projection", async () => {
    const { show, answer, onAnswered, pending } = harness();
    await show();
    await click("Review");
    await click("Approve");
    await show({ frozenWait: null });
    await act(async () => {
      pending.reject(new Error("Failed to fetch"));
      await flush();
    });
    expect(onAnswered).not.toHaveBeenCalled();
    expect(answer).toHaveBeenCalledTimes(1);
    expect(container.childElementCount).toBe(0);
  });

  it("ignores a late receipt after the card unmounts", async () => {
    const pending = deferred<unknown>();
    const answer = vi.fn<GoalDecisionSession["goals"]["answer"]>(() => pending.promise);
    const onAnswered = vi.fn();
    const host = document.createElement("div");
    document.body.append(host);
    const localRoot = createRoot(host);
    try {
      await act(async () => {
        localRoot.render(
          <GoalDecision
            frozenWait={frozenApproval()}
            session={{ goals: { answer } }}
            onAnswered={onAnswered}
          />,
        );
      });
      await clickIn(host, "Review");
      await clickIn(host, "Approve");
      expect(answer).toHaveBeenCalledTimes(1);
      await act(async () => {
        localRoot.unmount();
      });
      await act(async () => {
        pending.resolve({ receiptId: "receipt-unmounted" });
        await flush();
      });
      expect(onAnswered).not.toHaveBeenCalled();
    } finally {
      host.remove();
    }
  });

  it("settles without a callback when onAnswered is omitted", async () => {
    const { show, pending } = harness({ onAnswered: undefined });
    await show();
    await click("Review");
    await click("Approve");
    await act(async () => {
      pending.resolve({ receiptId: "receipt-5" });
      await flush();
    });
    expect(container.querySelector('[role="status"]')?.textContent).toBe("Approved");
    expect(button("Approve")).toBeUndefined();
  });

  it("ignores another decision while Approve is in flight", async () => {
    const { show, answer, onAnswered, pending } = harness();
    await show();
    await click("Review");
    await click("Approve");
    const deny = mustButton("Deny");
    expect(deny.disabled).toBe(true);
    await act(async () => {
      deny.click();
      deny.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(answer).toHaveBeenCalledTimes(1);
    expect(answer.mock.calls[0]?.[0].decision).toBe("approve");
    await act(async () => {
      pending.resolve({ receiptId: "receipt-approve" });
      await flush();
    });
    expect(answer).toHaveBeenCalledTimes(1);
    expect(onAnswered).toHaveBeenCalledTimes(1);
    expect(container.querySelector('[role="status"]')?.textContent).toBe("Approved");
    expect(button("Deny")).toBeUndefined();
  });

  it("keeps Deny's own command id across a retry", async () => {
    const first = deferred<unknown>();
    const second = deferred<unknown>();
    const third = deferred<unknown>();
    const answer = vi
      .fn<GoalDecisionSession["goals"]["answer"]>()
      .mockImplementationOnce(() => first.promise)
      .mockImplementationOnce(() => second.promise)
      .mockImplementationOnce(() => third.promise);
    const onAnswered = vi.fn();
    const { show } = harness({ session: { goals: { answer } }, onAnswered });
    await show();
    await click("Review");
    await click("Approve");
    await act(async () => {
      first.reject(new Error("Failed to fetch"));
      await flush();
    });
    await click("Deny");
    expect(answer).toHaveBeenCalledTimes(2);
    const denyFirst = answer.mock.calls[1]?.[0];
    expect(denyFirst?.decision).toBe("deny");
    expect(denyFirst?.commandId).not.toBe(answer.mock.calls[0]?.[0].commandId);
    expect(container.querySelector('[role="alert"]')).toBeNull();
    await act(async () => {
      second.reject(new Error("Server is unavailable"));
      await flush();
    });
    expect(container.querySelector('[role="alert"]')?.textContent).toBe("Server is unavailable");
    await click("Deny");
    expect(answer).toHaveBeenCalledTimes(3);
    const denyRetry = answer.mock.calls[2]?.[0];
    expect(denyRetry).toEqual(denyFirst);
    expect(denyRetry?.commandId).toBe(denyFirst?.commandId);
    const receipt = { receiptId: "receipt-deny-retry" };
    await act(async () => {
      third.resolve(receipt);
      await flush();
    });
    expect(onAnswered).toHaveBeenCalledTimes(1);
    expect(onAnswered).toHaveBeenCalledWith(receipt);
    const status = container.querySelector('[role="status"]');
    expect(status?.textContent).toBe("Denied");
    expect(document.activeElement).toBe(status);
  });

  it("sends nothing when the frozen approval cannot make a valid decision and returns focus to Approve", async () => {
    const { show, answer, onAnswered } = harness({
      frozenWait: frozenApproval({ wait: { approvalVersion: "0" } }),
    });
    await show();
    await click("Review");
    await blurFocused();
    expect(document.activeElement).toBe(document.body);
    await click("Approve");
    expect(answer).not.toHaveBeenCalled();
    expect(onAnswered).not.toHaveBeenCalled();
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(
      "Could not send your decision",
    );
    expect(mustButton("Approve").disabled).toBe(false);
    expect(document.activeElement).toBe(mustButton("Approve"));
    expect(container.querySelector('[role="status"]')).toBeNull();
  });

  it("keeps the receipt when the owner's refresh fails", async () => {
    const unhandled: unknown[] = [];
    const record = (reason: unknown) => {
      unhandled.push(reason);
    };
    process.on("unhandledRejection", record);
    const { show, pending, answer } = harness({
      onAnswered: () => {
        throw new Error("The refresh failed");
      },
    });
    try {
      await show();
      await click("Review");
      await click("Approve");
      await act(async () => {
        pending.resolve({ receiptId: "receipt-owner-failed" });
        await flush();
      });
    } finally {
      process.off("unhandledRejection", record);
    }
    expect(unhandled).toEqual([]);
    expect(container.querySelector('[role="status"]')?.textContent).toBe("Approved");
    expect(button("Approve")).toBeUndefined();
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(answer).toHaveBeenCalledTimes(1);
  });

  it("ignores a late receipt from a command sent before the wait left and came back", async () => {
    const { show, answer, onAnswered, pending } = harness();
    await show();
    await click("Review");
    await click("Approve");
    await show({ frozenWait: null });
    await show({ frozenWait: frozenApproval() });
    expect(mustButton("Review").hasAttribute("aria-expanded")).toBe(false);
    await act(async () => {
      pending.resolve({ receiptId: "receipt-came-back" });
      await flush();
    });
    expect(onAnswered).not.toHaveBeenCalled();
    expect(answer).toHaveBeenCalledTimes(1);
    expect(statusTexts()).not.toContain("Approved");
    expect(button("Approve")).toBeUndefined();
  });

  it("ignores a late failure from a command sent before the wait left and came back", async () => {
    const { show, answer, onAnswered, pending } = harness();
    await show();
    await click("Review");
    await click("Approve");
    await show({ frozenWait: null });
    await show({ frozenWait: frozenApproval() });
    await act(async () => {
      pending.reject(new Error("Failed to fetch"));
      await flush();
    });
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(onAnswered).not.toHaveBeenCalled();
    expect(answer).toHaveBeenCalledTimes(1);
    expect(statusTexts()).not.toContain(CHANGED);
    expect(mustButton("Review")).toBeDefined();
    expect(button("Approve")).toBeUndefined();
  });

  it("answers freshly after the wait left and came back", async () => {
    const first = deferred<unknown>();
    const second = deferred<unknown>();
    const answer = vi
      .fn<GoalDecisionSession["goals"]["answer"]>()
      .mockImplementationOnce(() => first.promise)
      .mockImplementationOnce(() => second.promise);
    const onAnswered = vi.fn();
    const { show } = harness({ session: { goals: { answer } }, onAnswered });
    await show();
    await click("Review");
    await click("Approve");
    const oldIntent = answer.mock.calls[0]?.[0];
    await show({ frozenWait: null });
    await show({ frozenWait: frozenApproval() });
    // The returned card starts folded; the old outcome stays void.
    expect(mustButton("Review").hasAttribute("aria-expanded")).toBe(false);
    await act(async () => {
      first.resolve({ receiptId: "receipt-before-return" });
      await flush();
    });
    expect(onAnswered).not.toHaveBeenCalled();
    await click("Review");
    await click("Approve");
    expect(answer).toHaveBeenCalledTimes(2);
    const newIntent = answer.mock.calls[1]?.[0];
    expect(newIntent?.decision).toBe("approve");
    expect(newIntent?.commandId).not.toBe(oldIntent?.commandId);
    const receipt = { receiptId: "receipt-after-return" };
    await act(async () => {
      second.resolve(receipt);
      await flush();
    });
    expect(onAnswered).toHaveBeenCalledTimes(1);
    expect(onAnswered).toHaveBeenCalledWith(receipt);
    expect(container.querySelector('[role="status"]')?.textContent).toBe("Approved");
  });

  it("voids the command when the wait leaves and returns while the card is hidden", async () => {
    const pending = deferred<unknown>();
    const answer = vi.fn<Answer>(() => pending.promise);
    const onAnswered = vi.fn();
    const host = activityHost({ session: sessionOf(answer), onAnswered });
    await host.show("visible");
    await click("Review");
    await click("Approve");
    expect(document.activeElement).toBe(statusWithText(SENDING));
    await host.show("hidden");
    await host.update(null);
    await host.update(frozenApproval());
    await settle(pending, { receiptId: "receipt-during-hidden-absence" });
    await host.show("visible");
    expect(statusTexts()).toEqual([]);
    expect(container.querySelectorAll("button")).toHaveLength(1);
    expect(mustButton("Review")).toBeDefined();
    expect(onAnswered).not.toHaveBeenCalled();
    expect(answer).toHaveBeenCalledTimes(1);
  });

  it("ignores a receipt that lands after the wait left and returned while the card was hidden", async () => {
    const oldOutcome = deferred<unknown>();
    const newOutcome = deferred<unknown>();
    const answer = queued([oldOutcome, newOutcome]);
    const onAnswered = vi.fn();
    const host = activityHost({ session: sessionOf(answer), onAnswered });
    await host.show("visible");
    await click("Review");
    await click("Approve");
    const oldIntent = answer.mock.calls[0]?.[0];
    await host.show("hidden");
    await host.update(null);
    await host.update(frozenApproval());
    await host.show("visible");
    expect(statusTexts()).toEqual([]);
    await settle(oldOutcome, { receiptId: "receipt-after-hidden-return" });
    expect(onAnswered).not.toHaveBeenCalled();
    expect(statusTexts()).toEqual([]);
    await click("Review");
    await click("Approve");
    expect(answer).toHaveBeenCalledTimes(2);
    const newIntent = answer.mock.calls[1]?.[0];
    expect(newIntent?.commandId).not.toBe(oldIntent?.commandId);
    const receipt = { receiptId: "receipt-fresh-visit" };
    await settle(newOutcome, receipt);
    expect(onAnswered).toHaveBeenCalledTimes(1);
    expect(onAnswered).toHaveBeenCalledWith(receipt);
    expect(statusTexts()).toEqual(["Approved"]);
  });

  it("starts clean when another approval replaced the wait while the card was hidden", async () => {
    const pending = deferred<unknown>();
    const answer = vi.fn<Answer>(() => pending.promise);
    const onAnswered = vi.fn();
    const host = activityHost({ session: sessionOf(answer), onAnswered });
    await host.show("visible");
    await click("Review");
    await click("Approve");
    await host.show("hidden");
    await host.update(null);
    await host.update(
      frozenApproval({
        wait: { approvalVersion: "3", previewDigest: "h3", preview: "Revised quote." },
      }),
    );
    await host.show("visible");
    // The user never saw the card leave, so the replacement reads as a changed request.
    expect(container.textContent).toContain("Revised quote.");
    expect(statusTexts()).toEqual([CHANGED]);
    expect(container.querySelectorAll("button")).toHaveLength(1);
    await fail(pending);
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(onAnswered).not.toHaveBeenCalled();
    expect(answer).toHaveBeenCalledTimes(1);
  });

  it("reports the receipt through the callback the owner set while the card was hidden", async () => {
    const pending = deferred<unknown>();
    const answer = vi.fn<Answer>(() => pending.promise);
    const earlier = vi.fn();
    const latest = vi.fn();
    const own: CardProps = { session: sessionOf(answer), onAnswered: earlier };
    const host = activityHost(own);
    await host.show("visible");
    await click("Review");
    await click("Approve");
    await host.show("hidden");
    own.onAnswered = latest;
    await host.update(frozenApproval());
    await settle(pending, { receiptId: "receipt-hidden" });
    expect(earlier).not.toHaveBeenCalled();
    expect(latest).toHaveBeenCalledTimes(1);
    expect(latest).toHaveBeenCalledWith({ receiptId: "receipt-hidden" });
  });

  it("ignores a late failure after the card unmounts", async () => {
    const pending = deferred<unknown>();
    const answer = vi.fn<GoalDecisionSession["goals"]["answer"]>(() => pending.promise);
    const onAnswered = vi.fn();
    const host = document.createElement("div");
    document.body.append(host);
    const localRoot = createRoot(host);
    try {
      await act(async () => {
        localRoot.render(
          <GoalDecision
            frozenWait={frozenApproval()}
            session={{ goals: { answer } }}
            onAnswered={onAnswered}
          />,
        );
      });
      await clickIn(host, "Review");
      await clickIn(host, "Approve");
      await act(async () => {
        localRoot.unmount();
      });
      await act(async () => {
        pending.reject(new Error("Failed to fetch"));
        await flush();
      });
      expect(onAnswered).not.toHaveBeenCalled();
      expect(answer).toHaveBeenCalledTimes(1);
    } finally {
      host.remove();
    }
  });

  it("settles a receipt while the card is mounted outside the document", async () => {
    const pending = deferred<unknown>();
    const answer = vi.fn<GoalDecisionSession["goals"]["answer"]>(() => pending.promise);
    const onAnswered = vi.fn();
    const host = document.createElement("div");
    const localRoot = createRoot(host);
    try {
      await act(async () => {
        localRoot.render(
          <GoalDecision
            frozenWait={frozenApproval()}
            session={{ goals: { answer } }}
            onAnswered={onAnswered}
          />,
        );
      });
      expect(host.isConnected).toBe(false);
      await clickIn(host, "Review");
      await clickIn(host, "Approve");
      expect(answer).toHaveBeenCalledTimes(1);
      const receipt = { receiptId: "receipt-detached" };
      await act(async () => {
        pending.resolve(receipt);
        await flush();
      });
      expect(onAnswered).toHaveBeenCalledTimes(1);
      expect(onAnswered).toHaveBeenCalledWith(receipt);
      expect(host.querySelector('[role="status"]')?.textContent).toBe("Approved");
    } finally {
      await act(async () => {
        localRoot.unmount();
      });
    }
  });

  it("sends nothing while Enter is held on Review: the decision group takes focus, not Approve", async () => {
    const { show, answer, onAnswered } = harness();
    await show();
    const review = mustButton("Review");
    expect(review.tagName).toBe("BUTTON");
    expect(review.type).toBe("button");
    review.focus();
    await keyDown("Enter", false);
    const group = mustGroup();
    expect(group.getAttribute("tabindex")).toBe("-1");
    expect(document.activeElement).toBe(group);
    // The repeats land on the group, which no key activates.
    for (const key of ["Enter", "Enter", " ", "Enter"] as const) await keyDown(key, true);
    await keyUp();
    expect(document.activeElement).toBe(group);
    expect(answer).not.toHaveBeenCalled();
    expect(onAnswered).not.toHaveBeenCalled();
    expect(statusTexts()).toEqual([]);
  });

  it("opens Review on a Space release and sends nothing while a Space is held", async () => {
    const { show, answer } = harness();
    await show();
    mustButton("Review").focus();
    await keyDown(" ", false);
    await keyDown(" ", true);
    expect(button("Approve")).toBeUndefined();
    await keyUp();
    const group = mustGroup();
    expect(document.activeElement).toBe(group);
    await keyDown(" ", true);
    await keyUp();
    expect(document.activeElement).toBe(group);
    expect(answer).not.toHaveBeenCalled();
  });

  it("sends exactly once when Approve is focused and Enter is pressed, and nothing for keys repeated while sending", async () => {
    const { show, answer, pending, onAnswered } = harness();
    await show();
    await click("Review");
    const approve = mustButton("Approve");
    expect(approve.type).toBe("button");
    expect(mustButton("Deny").type).toBe("button");
    expect(mustButton("Cancel").type).toBe("button");
    approve.focus();
    expect(document.activeElement).toBe(approve);
    await keyDown("Enter", false);
    expect(answer).toHaveBeenCalledTimes(1);
    expect(answer.mock.calls[0]?.[0].decision).toBe("approve");
    // Focus moved to the announced sending status; the decision buttons are disabled too.
    expect(document.activeElement).toBe(statusWithText(SENDING));
    for (const key of ["Enter", " ", "Enter", "Enter"] as const) await keyDown(key, true);
    await keyUp();
    expect(answer).toHaveBeenCalledTimes(1);
    await act(async () => {
      mustButton("Approve").click();
      mustButton("Deny").click();
    });
    expect(answer).toHaveBeenCalledTimes(1);
    await act(async () => {
      pending.resolve({ receiptId: "receipt-held" });
      await flush();
    });
    expect(answer).toHaveBeenCalledTimes(1);
    expect(onAnswered).toHaveBeenCalledTimes(1);
    expect(statusTexts()).toEqual(["Approved"]);
  });

  it("sends once when Space is released on a focused Approve", async () => {
    const { show, answer } = harness();
    await show();
    await click("Review");
    const approve = mustButton("Approve");
    approve.focus();
    await keyDown(" ", false);
    await keyDown(" ", true);
    expect(answer).not.toHaveBeenCalled();
    await keyUp();
    expect(answer).toHaveBeenCalledTimes(1);
    expect(answer.mock.calls[0]?.[0].decision).toBe("approve");
    expect(document.activeElement).toBe(statusWithText(SENDING));
  });

  it("moves focus to the new version's Review when the version changes under an open decision", async () => {
    const { show, answer } = harness();
    await show({
      frozenWait: frozenApproval({
        wait: { approvalVersion: "1", previewDigest: "h1", preview: "Send the first quote." },
      }),
    });
    await click("Review");
    mustButton("Deny").focus();
    expect(document.activeElement).toBe(mustButton("Deny"));
    await show({
      frozenWait: frozenApproval({
        wait: { approvalVersion: "2", previewDigest: "h2", preview: "Send the second quote." },
      }),
    });
    expect(button("Deny")).toBeUndefined();
    expect(statusTexts()).toEqual([CHANGED]);
    expect(document.activeElement).toBe(mustButton("Review"));
    expect(answer).not.toHaveBeenCalled();
  });

  it("moves focus to the read-only notice when the grant is withdrawn and back to Review when it returns", async () => {
    const { show, answer } = harness();
    await show();
    await click("Review");
    mustButton("Approve").focus();
    await show({ frozenWait: frozenApproval({ canAnswer: false }) });
    const notice = document.activeElement;
    if (!(notice instanceof HTMLElement)) throw new Error("expected a focused read-only notice");
    expect(container.contains(notice)).toBe(true);
    expect(notice.tagName).toBe("DIV");
    expect(notice.getAttribute("tabindex")).toBe("-1");
    expect(notice.textContent).toBe(READ_ONLY);
    expect(container.querySelectorAll("button")).toHaveLength(0);
    await show({ frozenWait: frozenApproval() });
    expect(container.textContent).not.toContain(READ_ONLY);
    expect(statusTexts()).toEqual([]);
    expect(document.activeElement).toBe(mustButton("Review"));
    expect(answer).not.toHaveBeenCalled();
  });

  it("never moves focus that sits outside the card", async () => {
    const outside = document.createElement("button");
    outside.type = "button";
    outside.textContent = "Outside the card";
    document.body.append(outside);
    try {
      const { show, answer } = harness();
      const revised = { approvalVersion: "3", previewDigest: "h3", preview: "Revised quote." };
      await show();
      await click("Review");
      outside.focus();
      await show({ frozenWait: frozenApproval({ wait: revised }) });
      expect(statusTexts()).toEqual([CHANGED]);
      expect(document.activeElement).toBe(outside);
      await show({ frozenWait: frozenApproval({ canAnswer: false, wait: revised }) });
      expect(statusTexts()).toEqual([READ_ONLY]);
      expect(document.activeElement).toBe(outside);
      await show({ frozenWait: frozenApproval({ wait: revised }) });
      expect(statusTexts()).toEqual([CHANGED]);
      expect(document.activeElement).toBe(outside);
      expect(answer).not.toHaveBeenCalled();
    } finally {
      outside.remove();
    }
  });

  it("recovers focus after it left the card and came back", async () => {
    const outside = document.createElement("button");
    outside.type = "button";
    outside.textContent = "Outside the card";
    document.body.append(outside);
    try {
      const { show } = harness();
      await show();
      await click("Review");
      outside.focus();
      expect(document.activeElement).toBe(outside);
      mustButton("Deny").focus();
      expect(document.activeElement).toBe(mustButton("Deny"));
      await show({
        frozenWait: frozenApproval({
          wait: { approvalVersion: "3", previewDigest: "h3", preview: "Revised quote." },
        }),
      });
      expect(document.activeElement).toBe(mustButton("Review"));
    } finally {
      outside.remove();
    }
  });

  it("does not pull focus back when the wait leaves and returns after focus was lost with it", async () => {
    const { show, answer, pending } = harness();
    await show();
    await click("Review");
    await click("Approve");
    expect(document.activeElement).toBe(statusWithText(SENDING));
    await show({ frozenWait: null });
    expect(document.activeElement).toBe(document.body);
    await show({ frozenWait: frozenApproval() });
    expect(mustButton("Review")).toBeDefined();
    expect(document.activeElement).toBe(document.body);
    await act(async () => {
      pending.resolve({ receiptId: "receipt-after-leave" });
      await flush();
    });
    expect(answer).toHaveBeenCalledTimes(1);
  });

  it("keeps focus on the announced sending status until the receipt lands", async () => {
    const { show, answer, onAnswered, pending } = harness();
    await show();
    await click("Review");
    mustButton("Approve").focus();
    expect(document.activeElement).toBe(mustButton("Approve"));
    await click("Approve");
    const sending = statusWithText(SENDING);
    expect(sending?.getAttribute("tabindex")).toBe("-1");
    expect(document.activeElement).toBe(sending);
    expect(statusTexts()).toEqual([SENDING]);
    expect(answer).toHaveBeenCalledTimes(1);
    await act(async () => {
      pending.resolve({ receiptId: "receipt-sending" });
      await flush();
    });
    const status = statusWithText("Approved");
    expect(status?.getAttribute("tabindex")).toBe("-1");
    expect(document.activeElement).toBe(status);
    expect(onAnswered).toHaveBeenCalledTimes(1);
  });

  it("moves focus to the answer when the receipt lands with nothing focused", async () => {
    const { show, onAnswered, pending } = harness();
    await show();
    await click("Review");
    mustButton("Approve").focus();
    await click("Approve");
    expect(document.activeElement).toBe(statusWithText(SENDING));
    await blurFocused();
    expect(document.activeElement).toBe(document.body);
    await act(async () => {
      pending.resolve({ receiptId: "receipt-unfocused" });
      await flush();
    });
    expect(statusTexts()).toEqual(["Approved"]);
    expect(document.activeElement).toBe(statusWithText("Approved"));
    expect(onAnswered).toHaveBeenCalledTimes(1);
  });

  it("returns focus to the decision that failed even after focus left the card", async () => {
    const { show, answer, onAnswered, pending } = harness();
    await show();
    await click("Review");
    mustButton("Deny").focus();
    await click("Deny");
    expect(document.activeElement).toBe(statusWithText(SENDING));
    await blurFocused();
    expect(document.activeElement).toBe(document.body);
    await act(async () => {
      pending.reject(new Error("Failed to fetch"));
      await flush();
    });
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(
      "Could not reach the server",
    );
    const deny = mustButton("Deny");
    expect(document.activeElement).toBe(deny);
    expect(deny.disabled).toBe(false);
    expect(statusTexts()).toEqual([]);
    expect(answer).toHaveBeenCalledTimes(1);
    expect(onAnswered).not.toHaveBeenCalled();
  });

  it("leaves focus on a control outside the card when Review is opened", async () => {
    const outside = outsideControl();
    try {
      const { show, answer } = harness();
      await show();
      outside.focus();
      await click("Review");
      expect(mustGroup()).toBeDefined();
      expect(document.activeElement).toBe(outside);
      expect(answer).not.toHaveBeenCalled();
    } finally {
      outside.remove();
    }
  });

  it("leaves focus on a control outside the card when the receipt lands", async () => {
    const outside = outsideControl();
    try {
      const { show, onAnswered, pending } = harness();
      await show();
      await click("Review");
      mustButton("Approve").focus();
      await click("Approve");
      expect(document.activeElement).toBe(statusWithText(SENDING));
      outside.focus();
      await act(async () => {
        pending.resolve({ receiptId: "receipt-elsewhere" });
        await flush();
      });
      expect(statusTexts()).toEqual(["Approved"]);
      expect(document.activeElement).toBe(outside);
      expect(onAnswered).toHaveBeenCalledTimes(1);
    } finally {
      outside.remove();
    }
  });

  it("leaves focus on a control outside the card when the decision fails", async () => {
    const outside = outsideControl();
    try {
      const { show, onAnswered, pending } = harness();
      await show();
      await click("Review");
      mustButton("Deny").focus();
      await click("Deny");
      expect(document.activeElement).toBe(statusWithText(SENDING));
      outside.focus();
      await act(async () => {
        pending.reject(new Error("Failed to fetch"));
        await flush();
      });
      expect(container.querySelector('[role="alert"]')?.textContent).toBe(
        "Could not reach the server",
      );
      expect(mustButton("Deny").disabled).toBe(false);
      expect(document.activeElement).toBe(outside);
      expect(onAnswered).not.toHaveBeenCalled();
    } finally {
      outside.remove();
    }
  });

  it("leaves focus on a control outside the card when a decision failed while it was hidden", async () => {
    const outside = outsideControl();
    try {
      const pending = deferred<unknown>();
      const answer = vi.fn<Answer>(() => pending.promise);
      const host = activityHost({ session: sessionOf(answer) });
      await host.show("visible");
      await click("Review");
      mustButton("Approve").focus();
      await click("Approve");
      expect(document.activeElement).toBe(statusWithText(SENDING));
      await host.show("hidden");
      await fail(pending);
      outside.focus();
      await host.show("visible");
      expect(alertText()).toBe("Could not reach the server");
      expect(mustButton("Approve").disabled).toBe(false);
      expect(document.activeElement).toBe(outside);
      expect(answer).toHaveBeenCalledTimes(1);
    } finally {
      outside.remove();
    }
  });

  it("leaves no focus request behind when a late failure belongs to a replaced approval", async () => {
    const first = deferred<unknown>();
    const second = deferred<unknown>();
    const answer = vi
      .fn<GoalDecisionSession["goals"]["answer"]>()
      .mockImplementationOnce(() => first.promise)
      .mockImplementationOnce(() => second.promise);
    const onAnswered = vi.fn();
    const { show } = harness({ session: { goals: { answer } }, onAnswered });
    const replaced = frozenApproval({
      wait: { approvalVersion: "1", previewDigest: "h1", preview: "Send the first quote." },
    });
    const current = frozenApproval({
      wait: { approvalVersion: "2", previewDigest: "h2", preview: "Send the second quote." },
    });
    await show({ frozenWait: replaced });
    await click("Review");
    await click("Approve");
    await show({ frozenWait: current });
    await click("Review");
    mustButton("Deny").focus();
    expect(document.activeElement).toBe(mustButton("Deny"));
    await act(async () => {
      first.reject(new Error("Failed to fetch"));
      await flush();
    });
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(document.activeElement).toBe(mustButton("Deny"));
    await show({ frozenWait: current });
    expect(document.activeElement).toBe(mustButton("Deny"));
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(onAnswered).not.toHaveBeenCalled();
    expect(answer).toHaveBeenCalledTimes(1);
  });

  it("leaves no focus request behind when a late receipt belongs to a replaced approval", async () => {
    const outside = document.createElement("button");
    outside.type = "button";
    outside.textContent = "Outside the card";
    document.body.append(outside);
    const first = deferred<unknown>();
    const second = deferred<unknown>();
    const answer = vi
      .fn<GoalDecisionSession["goals"]["answer"]>()
      .mockImplementationOnce(() => first.promise)
      .mockImplementationOnce(() => second.promise);
    const onAnswered = vi.fn();
    const { show } = harness({ session: { goals: { answer } }, onAnswered });
    const replaced = frozenApproval({
      wait: { approvalVersion: "1", previewDigest: "h1", preview: "Send the first quote." },
    });
    const current = frozenApproval({
      wait: { approvalVersion: "2", previewDigest: "h2", preview: "Send the second quote." },
    });
    try {
      await show({ frozenWait: replaced });
      await click("Review");
      await click("Approve");
      await show({ frozenWait: current });
      await click("Review");
      await click("Approve");
      await act(async () => {
        second.resolve({ receiptId: "receipt-new" });
        await flush();
      });
      expect(statusTexts()).toEqual(["Approved"]);
      outside.focus();
      await act(async () => {
        first.resolve({ receiptId: "receipt-old" });
        await flush();
      });
      expect(onAnswered).toHaveBeenCalledTimes(2);
      expect(statusTexts()).toEqual(["Approved"]);
      await show({ frozenWait: current });
      expect(document.activeElement).toBe(outside);
    } finally {
      outside.remove();
    }
  });

  it("shows a read-only viewer the read-only notice instead of the change notice", async () => {
    const revised = { approvalVersion: "3", previewDigest: "h3", preview: "Revised quote." };
    const { show, answer, onAnswered } = harness({
      frozenWait: frozenApproval({ canAnswer: false }),
    });
    await show();
    expect(statusTexts()).toEqual([READ_ONLY]);
    await show({ frozenWait: frozenApproval({ canAnswer: false, wait: revised }) });
    expect(previewElement("Revised quote.")).toBeDefined();
    expect(statusTexts()).toEqual([READ_ONLY]);
    expect(container.textContent).not.toContain(CHANGED);
    expect(container.querySelectorAll("button")).toHaveLength(0);
    // Once the viewer can answer, the change becomes theirs to review.
    await show({ frozenWait: frozenApproval({ wait: revised }) });
    expect(statusTexts()).toEqual([CHANGED]);
    expect(mustButton("Review")).toBeDefined();
    expect(answer).not.toHaveBeenCalled();
    expect(onAnswered).not.toHaveBeenCalled();
  });

  it("clears the change notice when Review is opened again and never stacks it on a failure", async () => {
    const { show, answer, pending } = harness();
    await show();
    await show({
      frozenWait: frozenApproval({ wait: { approvalVersion: "3", previewDigest: "h3" } }),
    });
    expect(statusTexts()).toEqual([CHANGED]);
    await click("Review");
    expect(statusTexts()).toEqual([]);
    await click("Approve");
    expect(statusTexts()).toEqual([SENDING]);
    await act(async () => {
      pending.reject(new Error("Failed to fetch"));
      await flush();
    });
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(
      "Could not reach the server",
    );
    expect(statusTexts()).toEqual([]);
    expect(answer).toHaveBeenCalledTimes(1);
  });

  it("lists Cancel, Deny and Approve in that order with Approve as the only primary action", async () => {
    const { show } = harness();
    await show();
    const review = mustButton("Review");
    expect(review.getAttribute("data-variant")).toBe("secondary");
    expect(review.hasAttribute("aria-expanded")).toBe(false);
    expect(
      [...container.querySelectorAll("button")].map((candidate) => candidate.textContent?.trim()),
    ).toEqual(["Review"]);
    await click("Review");
    const controls = [...container.querySelectorAll("button")];
    expect(controls.map((candidate) => candidate.textContent?.trim())).toEqual([
      "Cancel",
      "Deny",
      "Approve",
    ]);
    expect(controls.map((candidate) => candidate.getAttribute("data-variant"))).toEqual([
      "ghost",
      "secondary",
      "default",
    ]);
    expect(container.querySelectorAll('[data-variant="default"]')).toHaveLength(1);
  });

  it("shows an expiry that is not a date exactly as the projection sent it", async () => {
    const { show } = harness({ frozenWait: frozenApproval({ wait: { expiresAt: "soon" } }) });
    await show();
    const time = container.querySelector("time");
    expect(time?.getAttribute("datetime")).toBe("soon");
    expect(time?.textContent).toBe("soon");
    expect(container.textContent).not.toContain("Invalid Date");
  });

  it("formats the deadline in the active locale", async () => {
    const { show } = harness();
    i18n.load("de-DE", {});
    i18n.activate("de-DE");
    try {
      await show();
      const time = container.querySelector("time");
      expect(i18n.locale).toBe("de-DE");
      expect(time?.textContent).toBe(new Date(expiresAt).toLocaleString("de-DE"));
      expect(time?.textContent).not.toBe(new Date(expiresAt).toLocaleString("en"));
    } finally {
      i18n.activate("en");
    }
  });

  it("shows a notice instead of Review for a blank preview and sends nothing", async () => {
    const { show, answer, onAnswered } = harness({
      frozenWait: frozenApproval({ wait: { preview: "  \n " } }),
    });
    await show();
    expect(container.querySelectorAll("button")).toHaveLength(0);
    expect(container.querySelector("fieldset")).toBeNull();
    expect(statusTexts()).toEqual([NO_PREVIEW]);
    expect(container.querySelector("bdi")?.textContent).toBe("  \n ");
    await show({ frozenWait: frozenApproval({ wait: { preview: "" } }) });
    expect(container.querySelectorAll("button")).toHaveLength(0);
    expect(statusTexts()).toEqual([NO_PREVIEW]);
    expect(container.querySelector("time")?.getAttribute("datetime")).toBe(expiresAt);
    // Without the grant the read-only notice stands in for it.
    await show({ frozenWait: frozenApproval({ canAnswer: false, wait: { preview: "" } }) });
    expect(statusTexts()).toEqual([READ_ONLY]);
    expect(container.querySelectorAll("button")).toHaveLength(0);
    expect(answer).not.toHaveBeenCalled();
    expect(onAnswered).not.toHaveBeenCalled();
  });

  it("isolates the preview text as one bidi-isolated text run", async () => {
    const preview = "שלח Group A: 10 USD\nSecond line";
    const { show } = harness({ frozenWait: frozenApproval({ wait: { preview } }) });
    await show();
    const element = previewElement(preview);
    expect(element.children).toHaveLength(1);
    const isolation = element.children[0];
    if (!(isolation instanceof HTMLElement)) throw new Error("expected a bdi element");
    expect(isolation.tagName).toBe("BDI");
    expect(isolation.childNodes).toHaveLength(1);
    expect(isolation.firstChild?.nodeType).toBe(Node.TEXT_NODE);
    expect(isolation.textContent).toBe(preview);
    expect(container.querySelectorAll("bdi")).toHaveLength(1);
  });

  it("reports the receipt through the newest onAnswered callback", async () => {
    const first = vi.fn();
    const latest = vi.fn();
    const { show, pending } = harness({ onAnswered: first });
    await show();
    await click("Review");
    await click("Approve");
    await show({ onAnswered: latest });
    const receipt = { receiptId: "receipt-latest" };
    await act(async () => {
      pending.resolve(receipt);
      await flush();
    });
    expect(first).not.toHaveBeenCalled();
    expect(latest).toHaveBeenCalledTimes(1);
    expect(latest).toHaveBeenCalledWith(receipt);
    expect(statusTexts()).toEqual(["Approved"]);
  });
});

describe("GoalDecision while React hides the card without unmounting it", () => {
  it("settles a receipt that lands behind a Suspense fallback and shows the answer once the card returns", async () => {
    const pending = deferred<unknown>();
    const answer = vi.fn<Answer>(() => pending.promise);
    const onAnswered = vi.fn();
    const props = { session: sessionOf(answer), onAnswered };
    const host = suspenseHost(frozenApproval());
    const receipt = { receiptId: "receipt-behind-fallback" };
    await host.mount(props);
    await click("Review");
    await click("Approve");
    await host.hide(props);
    expect(text()).toContain("fallback");
    await settle(pending, receipt);
    expect(onAnswered).toHaveBeenCalledExactlyOnceWith(receipt);
    await host.reveal();
    expect(statusTexts()).toEqual(["Approved"]);
    expect(container.querySelector("button")).toBeNull();
    expect(alertText()).toBeNull();
    expect(consoleErrors).toEqual([]);
  });

  it("returns from a Suspense fallback still sending, then settles the receipt", async () => {
    const pending = deferred<unknown>();
    const answer = vi.fn<Answer>(() => pending.promise);
    const onAnswered = vi.fn();
    const props = { session: sessionOf(answer), onAnswered };
    const host = suspenseHost(frozenApproval());
    const receipt = { receiptId: "receipt-after-return" };
    await host.mount(props);
    await click("Review");
    await click("Approve");
    await host.hide(props);
    await host.reveal();
    expect(statusTexts()).toContain(SENDING);
    expect(statusTexts()).not.toContain("Approved");
    expect(mustButton("Approve").disabled).toBe(true);
    expect(mustButton("Deny").disabled).toBe(true);
    await settle(pending, receipt);
    expect(statusTexts()).toEqual(["Approved"]);
    expect(document.activeElement).toBe(statusNode("Approved"));
    expect(onAnswered).toHaveBeenCalledExactlyOnceWith(receipt);
    expect(container.querySelector("button")).toBeNull();
    expect(consoleErrors).toEqual([]);
  });

  it("explains a failure that landed behind a Suspense fallback once the card returns, and retries with the same command", async () => {
    const attempt = deferred<unknown>();
    const retry = deferred<unknown>();
    const answer = queued([attempt, retry]);
    const onAnswered = vi.fn();
    const props = { session: sessionOf(answer), onAnswered };
    const host = suspenseHost(frozenApproval());
    await host.mount(props);
    await click("Review");
    await click("Deny");
    await host.hide(props);
    await fail(attempt);
    expect(onAnswered).not.toHaveBeenCalled();
    await host.reveal();
    expect(alertText()).toBe("Could not reach the server");
    expect(statusTexts()).toEqual([]);
    expect(mustButton("Deny").disabled).toBe(false);
    expect(document.activeElement).toBe(mustButton("Deny"));
    await click("Deny");
    expect(answer).toHaveBeenCalledTimes(2);
    expect(answer.mock.calls[1]?.[0]).toEqual(answer.mock.calls[0]?.[0]);
    expect(alertText()).toBeNull();
    const receipt = { receiptId: "receipt-retried" };
    await settle(retry, receipt);
    expect(statusTexts()).toEqual(["Denied"]);
    expect(onAnswered).toHaveBeenCalledExactlyOnceWith(receipt);
    expect(consoleErrors).toEqual([]);
  });

  it("shows the new version, not the old answer, when the approval changed behind a Suspense fallback", async () => {
    const pending = deferred<unknown>();
    const answer = vi.fn<Answer>(() => pending.promise);
    const onAnswered = vi.fn();
    const props = { session: sessionOf(answer), onAnswered };
    const host = suspenseHost(first());
    const receipt = { receiptId: "receipt-old-version" };
    await host.mount(props);
    await click("Review");
    await click("Approve");
    await host.hide(props);
    await host.update(second());
    await settle(pending, receipt);
    expect(onAnswered).toHaveBeenCalledExactlyOnceWith(receipt);
    await host.reveal();
    expect(text()).toContain("Second quote.");
    expect(text()).not.toContain("First quote.");
    expect(statusTexts()).toEqual([CHANGED]);
    expect(button("Review")).toBeDefined();
    expect(button("Approve")).toBeUndefined();
    expect(consoleErrors).toEqual([]);
  });

  it("reports the receipt once while Activity hides the card and shows the answer on return", async () => {
    const pending = deferred<unknown>();
    const answer = vi.fn<Answer>(() => pending.promise);
    const onAnswered = vi.fn();
    const host = activityHost({ session: sessionOf(answer), onAnswered });
    const receipt = { receiptId: "receipt-behind-activity" };
    await host.show("visible");
    await click("Review");
    await click("Approve");
    expect(answer).toHaveBeenCalledTimes(1);
    await host.show("hidden");
    await settle(pending, receipt);
    expect(onAnswered).toHaveBeenCalledExactlyOnceWith(receipt);
    await host.show("visible");
    expect(statusTexts()).toEqual(["Approved"]);
    expect(container.querySelector("button")).toBeNull();
    await host.show("hidden");
    await host.show("visible");
    expect(statusTexts()).toEqual(["Approved"]);
    expect(onAnswered).toHaveBeenCalledTimes(1);
    expect(consoleErrors).toEqual([]);
  });

  it("explains a failure that landed while Activity hid the card and retries with the same command", async () => {
    const attempt = deferred<unknown>();
    const retry = deferred<unknown>();
    const answer = queued([attempt, retry]);
    const onAnswered = vi.fn();
    const host = activityHost({ session: sessionOf(answer), onAnswered });
    await host.show("visible");
    await click("Review");
    await click("Deny");
    await host.show("hidden");
    await fail(attempt);
    expect(onAnswered).not.toHaveBeenCalled();
    expect(consoleErrors).toEqual([]);
    await host.show("visible");
    expect(alertText()).toBe("Could not reach the server");
    expect(statusTexts()).toEqual([]);
    expect(mustButton("Deny").disabled).toBe(false);
    expect(document.activeElement).toBe(mustButton("Deny"));
    await click("Deny");
    expect(answer).toHaveBeenCalledTimes(2);
    expect(answer.mock.calls[1]?.[0]).toEqual(answer.mock.calls[0]?.[0]);
    expect(alertText()).toBeNull();
    const receipt = { receiptId: "receipt-retried" };
    await settle(retry, receipt);
    expect(statusTexts()).toEqual(["Denied"]);
    expect(onAnswered).toHaveBeenCalledExactlyOnceWith(receipt);
  });

  it("reports the old receipt once and shows the new version after the approval changed behind a hidden Activity", async () => {
    const attempt = deferred<unknown>();
    const retry = deferred<unknown>();
    const answer = queued([attempt, retry]);
    const onAnswered = vi.fn();
    const host = activityHost({ session: sessionOf(answer), onAnswered }, { initial: first() });
    const receipt = { receiptId: "receipt-first-version" };
    await host.show("visible");
    await click("Review");
    await click("Approve");
    await host.show("hidden");
    await host.update(second());
    await settle(attempt, receipt);
    expect(onAnswered).toHaveBeenCalledExactlyOnceWith(receipt);
    await host.show("visible");
    expect(text()).toContain("Second quote.");
    expect(statusTexts()).toEqual([CHANGED]);
    expect(button("Review")).toBeDefined();
    await click("Review");
    expect(text()).not.toContain(CHANGED);
    await click("Approve");
    expect(answer).toHaveBeenCalledTimes(2);
    const sent = answer.mock.calls.map((call) => call[0]);
    expect(sent.map((intent) => intent.approvalVersion)).toEqual(["1", "2"]);
    expect(sent[0]?.commandId).toMatch(UUID);
    expect(sent[1]?.commandId).toMatch(UUID);
    expect(sent[1]?.commandId).not.toBe(sent[0]?.commandId);
    expect(onAnswered).toHaveBeenCalledTimes(1);
  });

  it("drops a late failure of the replaced version that lands behind a hidden Activity", async () => {
    const pending = deferred<unknown>();
    const answer = vi.fn<Answer>(() => pending.promise);
    const host = activityHost({ session: sessionOf(answer) });
    await host.show("visible");
    await click("Review");
    await click("Approve");
    await host.show("hidden");
    await host.update(second());
    await fail(pending);
    await host.show("visible");
    expect(text()).toContain("Second quote.");
    expect(alertText()).toBeNull();
    expect(statusTexts()).toEqual([CHANGED]);
    expect(button("Review")).toBeDefined();
    // The card lost its focus when it was hidden; a replacement is nothing to pull it back for.
    expect(document.activeElement).toBe(document.body);
  });

  it.each([
    [
      "receipt",
      (outcome: Deferred<unknown>) => settle(outcome, { receiptId: "receipt-after-unmount" }),
    ],
    ["failure", (outcome: Deferred<unknown>) => fail(outcome)],
  ] as const)(
    "ignores a late %s after the card unmounts out of a hidden Activity",
    async (_kind, land) => {
      const pending = deferred<unknown>();
      const answer = vi.fn<Answer>(() => pending.promise);
      const onAnswered = vi.fn();
      const host = activityHost({ session: sessionOf(answer), onAnswered });
      await host.show("visible");
      await click("Review");
      await click("Approve");
      await host.show("hidden");
      await act(async () => {
        root.unmount();
      });
      await land(pending);
      expect(onAnswered).not.toHaveBeenCalled();
      expect(consoleErrors).toEqual([]);
    },
  );

  it("leaves nothing behind when the owner drops the wait on a receipt that lands behind a hidden Activity", async () => {
    const pending = deferred<unknown>();
    const answer = vi.fn<Answer>(() => pending.promise);
    const host = activityHost({
      session: sessionOf(answer),
      onAnswered: (): void => host.setFrozen(null),
    });
    await host.show("visible");
    await click("Review");
    await click("Approve");
    await host.show("hidden");
    await settle(pending, { receiptId: "receipt-dropped" });
    await host.show("visible");
    expect(container.childElementCount).toBe(0);
    expect(text()).toBe("");
    expect(consoleErrors).toEqual([]);
  });

  it("ignores a receipt that lands after the approval left the projection behind a hidden Activity", async () => {
    const pending = deferred<unknown>();
    const answer = vi.fn<Answer>(() => pending.promise);
    const onAnswered = vi.fn();
    const host = activityHost({ session: sessionOf(answer), onAnswered });
    await host.show("visible");
    await click("Review");
    await click("Approve");
    await host.show("hidden");
    await host.update(null);
    await settle(pending, { receiptId: "receipt-after-leaving" });
    expect(onAnswered).not.toHaveBeenCalled();
    await host.show("visible");
    expect(container.childElementCount).toBe(0);
    expect(consoleErrors).toEqual([]);
  });
});

describe("GoalDecision while a transition is interrupted before it can commit", () => {
  it("does not void the in-flight command when a transition off the projection is interrupted", async () => {
    const pending = deferred<unknown>();
    const answer = vi.fn<Answer>(() => pending.promise);
    const onAnswered = vi.fn();
    const props = { session: sessionOf(answer), onAnswered };
    const host = suspenseHost(frozenApproval());
    const receipt = { receiptId: "receipt-interrupted" };
    await host.mount(props);
    await click("Review");
    await click("Approve");
    await host.hold(null);
    expect(text()).toContain(PREVIEW);
    expect(text()).not.toContain("fallback");
    expect(mustButton("Approve").disabled).toBe(true);
    await host.interrupt(frozenApproval());
    expect(text()).not.toContain("fallback");
    expect(text()).not.toContain(CHANGED);
    expect(mustButton("Approve").disabled).toBe(true);
    await settle(pending, receipt);
    expect(statusTexts()).toEqual(["Approved"]);
    expect(onAnswered).toHaveBeenCalledExactlyOnceWith(receipt);
    expect(text()).not.toContain(CHANGED);
    expect(consoleErrors).toEqual([]);
  });

  it("explains a failure that lands after a transition off the projection is interrupted", async () => {
    const pending = deferred<unknown>();
    const answer = vi.fn<Answer>(() => pending.promise);
    const host = suspenseHost(frozenApproval());
    await host.mount({ session: sessionOf(answer) });
    await click("Review");
    await click("Approve");
    await host.hold(null);
    await host.interrupt(frozenApproval());
    await fail(pending);
    expect(alertText()).toBe("Could not reach the server");
    expect(statusTexts()).toEqual([]);
    expect(mustButton("Approve").disabled).toBe(false);
    expect(mustButton("Deny").disabled).toBe(false);
    expect(mustButton("Cancel").disabled).toBe(false);
    expect(document.activeElement).toBe(mustButton("Approve"));
    expect(consoleErrors).toEqual([]);
  });

  it("reports the old receipt once and leaves the new version unanswered when the interrupting update brings a new version", async () => {
    const pending = deferred<unknown>();
    const answer = vi.fn<Answer>(() => pending.promise);
    const onAnswered = vi.fn();
    const props = { session: sessionOf(answer), onAnswered };
    const host = suspenseHost(first());
    const receipt = { receiptId: "receipt-old-version" };
    await host.mount(props);
    await click("Review");
    await click("Approve");
    await host.hold(null);
    await host.interrupt(second());
    expect(button("Approve")).toBeUndefined();
    expect(button("Review")).toBeDefined();
    expect(text()).toContain("Second quote.");
    expect(statusTexts()).toEqual([CHANGED]);
    await settle(pending, receipt);
    expect(onAnswered).toHaveBeenCalledExactlyOnceWith(receipt);
    expect(statusTexts()).toEqual([CHANGED]);
    expect(answer).toHaveBeenCalledTimes(1);
    expect(button("Review")).toBeDefined();
    expect(consoleErrors).toEqual([]);
  });

  it("keeps one in-flight command through two interrupted transitions", async () => {
    const pending = deferred<unknown>();
    const answer = vi.fn<Answer>(() => pending.promise);
    const onAnswered = vi.fn();
    const props = { session: sessionOf(answer), onAnswered };
    const host = suspenseHost(first());
    const receipt = { receiptId: "receipt-twice-interrupted" };
    await host.mount(props);
    await click("Review");
    await click("Approve");
    await host.hold(second());
    await host.interrupt(first());
    await host.hold(null);
    await host.interrupt(first());
    expect(text()).toContain("First quote.");
    expect(text()).not.toContain(CHANGED);
    expect(mustButton("Approve").disabled).toBe(true);
    await settle(pending, receipt);
    expect(statusTexts()).toEqual(["Approved"]);
    expect(onAnswered).toHaveBeenCalledExactlyOnceWith(receipt);
    expect(answer).toHaveBeenCalledTimes(1);
  });

  it("leaks nothing from an interrupted transition to another version: the approval still shown settles once", async () => {
    const attempt = deferred<unknown>();
    const answer = queued([attempt]);
    const onAnswered = vi.fn();
    const props = { session: sessionOf(answer), onAnswered };
    const host = suspenseHost(first());
    const receipt = { receiptId: "receipt-first-version" };
    await host.mount(props);
    await click("Review");
    await click("Approve");
    expect(answer).toHaveBeenCalledTimes(1);
    await host.hold(second());
    expect(text()).toContain("First quote.");
    expect(text()).not.toContain("Second quote.");
    expect(mustButton("Approve").disabled).toBe(true);
    expect(text()).not.toContain(CHANGED);
    await host.interrupt(first());
    expect(text()).toContain("First quote.");
    expect(text()).not.toContain("Second quote.");
    expect(mustButton("Approve").disabled).toBe(true);
    expect(text()).not.toContain(CHANGED);
    expect(button("Review")).toBeUndefined();
    await click("Approve");
    expect(answer).toHaveBeenCalledTimes(1);
    await settle(attempt, receipt);
    expect(statusTexts()).toEqual(["Approved"]);
    expect(onAnswered).toHaveBeenCalledExactlyOnceWith(receipt);
    expect(text()).not.toContain(CHANGED);
    expect(container.querySelector("button")).toBeNull();
    await host.interrupt(first());
    expect(statusTexts()).toEqual(["Approved"]);
    expect(text()).not.toContain(CHANGED);
    expect(container.querySelector("button")).toBeNull();
    expect(answer).toHaveBeenCalledTimes(1);
    expect(consoleErrors).toEqual([]);
  });

  it("keeps an open confirmation, and the focus in it, untouched by an interrupted transition to another version", async () => {
    const answer = vi.fn<Answer>(() => new Promise<never>(() => undefined));
    const host = suspenseHost(first());
    await host.mount({ session: sessionOf(answer) });
    await click("Review");
    const group = mustGroup();
    expect(group.getAttribute("aria-label")).toBe("Decision for this approval");
    expect(document.activeElement).toBe(group);
    await host.hold(second());
    expect(text()).toContain("First quote.");
    expect(text()).not.toContain("Second quote.");
    expect(mustButton("Approve")).toBeDefined();
    expect(text()).not.toContain(CHANGED);
    expect(document.activeElement).toBe(group);
    await host.interrupt(first());
    expect(mustButton("Approve")).toBeDefined();
    expect(text()).not.toContain(CHANGED);
    expect(document.activeElement).toBe(group);
    await host.interrupt(first());
    expect(button("Approve")).toBeDefined();
    expect(button("Review")).toBeUndefined();
    expect(text()).not.toContain(CHANGED);
    expect(document.activeElement).toBe(group);
    await click("Approve");
    expect(answer.mock.calls.map((call) => call[0].approvalVersion)).toEqual(["1"]);
  });

  it("settles the approval the user still sees when a receipt lands while a transition off the projection is pending", async () => {
    const pending = deferred<unknown>();
    const answer = vi.fn<Answer>(() => pending.promise);
    const onAnswered = vi.fn();
    const props = { session: sessionOf(answer), onAnswered };
    const host = suspenseHost(frozenApproval());
    const receipt = { receiptId: "receipt-pending-transition" };
    await host.mount(props);
    await click("Review");
    await click("Approve");
    await host.hold(null);
    expect(text()).toContain(PREVIEW);
    expect(text()).not.toContain("fallback");
    expect(statusTexts()).toContain(SENDING);
    await settle(pending, receipt);
    expect(statusTexts()).toEqual(["Approved"]);
    expect(onAnswered).toHaveBeenCalledExactlyOnceWith(receipt);
    expect(text()).toContain(PREVIEW);
    expect(container.querySelector("button")).toBeNull();
    expect(consoleErrors).toEqual([]);
  });

  it("explains a failure that lands while a transition off the projection is pending", async () => {
    const pending = deferred<unknown>();
    const answer = vi.fn<Answer>(() => pending.promise);
    const host = suspenseHost(frozenApproval());
    await host.mount({ session: sessionOf(answer) });
    await click("Review");
    await click("Approve");
    await host.hold(null);
    await fail(pending);
    expect(alertText()).toBe("Could not reach the server");
    expect(statusTexts()).toEqual([]);
    expect(mustButton("Approve").disabled).toBe(false);
    expect(document.activeElement).toBe(mustButton("Approve"));
    expect(text()).toContain(PREVIEW);
    expect(consoleErrors).toEqual([]);
  });

  it("does not turn the receipt's own re-read into a second approval of the same version", async () => {
    const pending = deferred<unknown>();
    const answer = vi.fn<Answer>(() => pending.promise);
    const host = suspenseHost(first());
    // The owner's refresh after a receipt re-reads the goal; the approval is still listed.
    const onAnswered = vi.fn((): void => host.setFrozen(first()));
    await host.mount({ session: sessionOf(answer), onAnswered });
    await click("Review");
    await click("Approve");
    expect(answer).toHaveBeenCalledTimes(1);
    await host.hold(second());
    expect(text()).toContain("First quote.");
    expect(mustButton("Approve").disabled).toBe(true);
    expect(text()).not.toContain(CHANGED);
    await host.interrupt(first());
    expect(text()).not.toContain(CHANGED);
    expect(mustButton("Approve").disabled).toBe(true);
    const receipt = { receiptId: "receipt-reread" };
    await settle(pending, receipt);
    expect(onAnswered).toHaveBeenCalledExactlyOnceWith(receipt);
    expect(answer).toHaveBeenCalledTimes(1);
    expect(statusTexts()).toEqual(["Approved"]);
    expect(text()).not.toContain(CHANGED);
    expect(button("Review")).toBeUndefined();
    expect(button("Approve")).toBeUndefined();
    expect(text()).toContain("First quote.");
    expect(text()).not.toContain("Second quote.");
    expect(consoleErrors).toEqual([]);
  });

  it("retries with the same command id after an interrupted transition to another version", async () => {
    const attempt = deferred<unknown>();
    const retry = deferred<unknown>();
    const answer = queued([attempt, retry]);
    const onAnswered = vi.fn();
    const host = suspenseHost(first());
    await host.mount({ session: sessionOf(answer), onAnswered });
    await click("Review");
    await click("Approve");
    await host.hold(second());
    await host.interrupt(first());
    await fail(attempt);
    expect(alertText()).toBe("Could not reach the server");
    expect(mustButton("Approve").disabled).toBe(false);
    expect(text()).not.toContain(CHANGED);
    await host.update(first());
    expect(alertText()).toBe("Could not reach the server");
    expect(button("Approve")).toBeDefined();
    expect(mustButton("Approve").disabled).toBe(false);
    expect(button("Review")).toBeUndefined();
    expect(text()).not.toContain(CHANGED);
    await click("Approve");
    expect(answer).toHaveBeenCalledTimes(2);
    const sent = answer.mock.calls.map((call) => call[0]);
    expect(sent[0]?.approvalVersion).toBe("1");
    expect(sent[1]?.approvalVersion).toBe("1");
    expect(sent[1]?.commandId).toBe(sent[0]?.commandId);
    expect(sent[0]?.commandId).toMatch(UUID);
    const receipt = { receiptId: "receipt-retried-after-interruption" };
    await settle(retry, receipt);
    expect(statusTexts()).toEqual(["Approved"]);
    expect(alertText()).toBeNull();
    expect(onAnswered).toHaveBeenCalledExactlyOnceWith(receipt);
    expect(consoleErrors).toEqual([]);
  });

  it("drops the confirmation when a version update commits inside a transition", async () => {
    const answer = vi.fn<Answer>(() => new Promise<never>(() => undefined));
    const session = sessionOf(answer);
    let advance: () => Promise<void> = async () => undefined;
    function Host() {
      const [step, setStep] = useState(1);
      advance = async () => {
        await act(async () => {
          startTransition(() => setStep(2));
          await flush();
        });
      };
      return <GoalDecision frozenWait={step === 1 ? first() : second()} session={session} />;
    }
    await mount(<Host />);
    await click("Review");
    await advance();
    expect(button("Approve")).toBeUndefined();
    expect(button("Review")).toBeDefined();
    expect(text()).toContain("Second quote.");
    expect(statusTexts()).toEqual([CHANGED]);
    expect(document.activeElement).toBe(mustButton("Review"));
    expect(answer).not.toHaveBeenCalled();
    expect(consoleErrors).toEqual([]);
  });

  it("leaves the card when a held transition off the projection commits after the receipt", async () => {
    const pending = deferred<unknown>();
    const answer = vi.fn<Answer>(() => pending.promise);
    const onAnswered = vi.fn();
    const props = { session: sessionOf(answer), onAnswered };
    const host = suspenseHost(frozenApproval());
    const receipt = { receiptId: "receipt-before-leaving" };
    await host.mount(props);
    await click("Review");
    await click("Approve");
    await host.hold(null);
    await settle(pending, receipt);
    expect(statusTexts()).toEqual(["Approved"]);
    expect(onAnswered).toHaveBeenCalledExactlyOnceWith(receipt);
    expect(container.querySelector("button")).toBeNull();
    await host.commitHeld();
    expect(text()).not.toContain(PREVIEW);
    expect(container.querySelector('[role="status"]')).toBeNull();
    expect(onAnswered).toHaveBeenCalledTimes(1);
    expect(consoleErrors).toEqual([]);
  });

  it("shows the version a held transition commits after the receipt, without answering it", async () => {
    const pending = deferred<unknown>();
    const answer = vi.fn<Answer>(() => pending.promise);
    const onAnswered = vi.fn();
    const props = { session: sessionOf(answer), onAnswered };
    const host = suspenseHost(first());
    const receipt = { receiptId: "receipt-replaced-by-commit" };
    await host.mount(props);
    await click("Review");
    await click("Approve");
    expect(statusTexts()).toContain(SENDING);
    await host.hold(second());
    expect(text()).toContain("First quote.");
    await settle(pending, receipt);
    expect(onAnswered).toHaveBeenCalledExactlyOnceWith(receipt);
    expect(statusTexts()).toEqual(["Approved"]);
    await host.commitHeld();
    expect(button("Approve")).toBeUndefined();
    expect(button("Review")).toBeDefined();
    expect(text()).toContain("Second quote.");
    expect(statusTexts()).toEqual([CHANGED]);
    expect(document.activeElement).toBe(mustButton("Review"));
    expect(onAnswered).toHaveBeenCalledTimes(1);
    expect(answer).toHaveBeenCalledTimes(1);
    expect(consoleErrors).toEqual([]);
  });

  it("sends nothing from repeated Enter or Space after Review opened, even across an interrupted transition", async () => {
    const answer = vi.fn<Answer>(() => new Promise<never>(() => undefined));
    const host = suspenseHost(frozenApproval());
    await host.mount({ session: sessionOf(answer) });
    const review = mustButton("Review");
    await act(async () => {
      review.focus();
    });
    await press("Enter", false);
    expect(document.activeElement).toBe(mustGroup());
    await press("Enter", true);
    await press("Enter", true);
    await press(" ", true);
    await press(" ", true);
    expect(answer).not.toHaveBeenCalled();
    await host.hold(second());
    await host.interrupt(frozenApproval());
    expect(document.activeElement).toBe(mustGroup());
    await press("Enter", true);
    await press(" ", true);
    expect(answer).not.toHaveBeenCalled();
    await act(async () => {
      mustButton("Approve").focus();
    });
    await press("Enter", false);
    expect(answer).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(statusNode(SENDING));
    await press("Enter", true);
    await press(" ", true);
    expect(answer).toHaveBeenCalledTimes(1);
  });

  it("leaves focus outside the card alone when a committing transition replaces the approval", async () => {
    const answer = vi.fn<Answer>(() => new Promise<never>(() => undefined));
    const outside = document.createElement("button");
    outside.textContent = "Outside";
    document.body.append(outside);
    try {
      const host = suspenseHost(first());
      await host.mount({ session: sessionOf(answer) });
      await click("Review");
      await act(async () => {
        outside.focus();
      });
      await host.hold(second());
      await host.commitHeld();
      expect(button("Approve")).toBeUndefined();
      expect(button("Review")).toBeDefined();
      expect(document.activeElement).toBe(outside);
      expect(answer).not.toHaveBeenCalled();
    } finally {
      outside.remove();
    }
  });
});

describe("GoalDecision with late results, StrictMode and the owner", () => {
  it("sends one command and reports one receipt under StrictMode double rendering", async () => {
    const attempt = deferred<unknown>();
    const denyAttempt = deferred<unknown>();
    const answer = queued([attempt, denyAttempt]);
    const onAnswered = vi.fn();
    const session = sessionOf(answer);
    const card = (frozen: FrozenGoalWait) => (
      <StrictMode>
        <GoalDecision frozenWait={frozen} session={session} onAnswered={onAnswered} />
      </StrictMode>
    );
    await mount(card(version("2", "Second quote.")));
    await click("Review");
    await click("Approve");
    expect(answer).toHaveBeenCalledTimes(1);
    expect(statusTexts()).toContain(SENDING);
    await mount(card(version("3", "Third quote.")));
    const receipt = { receiptId: "receipt-for-old" };
    await settle(attempt, receipt);
    expect(answer).toHaveBeenCalledTimes(1);
    expect(onAnswered).toHaveBeenCalledExactlyOnceWith(receipt);
    expect(statusTexts()).toEqual([CHANGED]);
    await click("Review");
    await click("Deny");
    expect(answer).toHaveBeenCalledTimes(2);
    const sent = answer.mock.calls.map((call) => call[0]);
    expect(sent.map((intent) => [intent.decision, intent.approvalVersion])).toEqual([
      ["approve", "2"],
      ["deny", "3"],
    ]);
    expect(sent[0]?.commandId).toMatch(UUID);
    expect(sent[1]?.commandId).toMatch(UUID);
    expect(sent[0]?.commandId).not.toBe(sent[1]?.commandId);
    expect(onAnswered).toHaveBeenCalledTimes(1);
    expect(consoleErrors).toEqual([]);
  });

  it("reports one receipt under StrictMode while Activity hides the card", async () => {
    const pending = deferred<unknown>();
    const answer = vi.fn<Answer>(() => pending.promise);
    const onAnswered = vi.fn();
    const host = activityHost({ session: sessionOf(answer), onAnswered }, { strict: true });
    const receipt = { receiptId: "receipt-strict-activity" };
    await host.show("visible");
    await click("Review");
    await click("Approve");
    expect(answer).toHaveBeenCalledTimes(1);
    await host.show("hidden");
    await settle(pending, receipt);
    expect(onAnswered).toHaveBeenCalledExactlyOnceWith(receipt);
    await host.show("visible");
    expect(statusTexts()).toEqual(["Approved"]);
    expect(onAnswered).toHaveBeenCalledTimes(1);
    expect(consoleErrors).toEqual([]);
  });

  it("leaves nothing behind and logs nothing when the owner drops the wait on receipt", async () => {
    const pending = deferred<unknown>();
    const answer = vi.fn<Answer>(() => pending.promise);
    const session = sessionOf(answer);
    let drop: (next: Frozen) => void = () => {};
    function Host() {
      const [frozen, setFrozen] = useState<Frozen>(frozenApproval());
      drop = setFrozen;
      return <GoalDecision frozenWait={frozen} session={session} onAnswered={() => drop(null)} />;
    }
    await mount(<Host />);
    await click("Review");
    await click("Approve");
    await settle(pending, { receiptId: "receipt-dropped" });
    expect(container.childElementCount).toBe(0);
    expect(text()).toBe("");
    expect(consoleErrors).toEqual([]);
  });

  it.each([
    ["withdrawn", false, "You cannot answer this request."],
    ["blank", true, "This request has no preview to review."],
  ] as const)(
    "restores focus inside the card when the grant or preview makes a focused Review go away (%s)",
    async (_kind, canAnswer, notice) => {
      const answer = vi.fn<Answer>(() => new Promise<never>(() => undefined));
      const session = sessionOf(answer);
      await mount(<GoalDecision frozenWait={frozenApproval()} session={session} />);
      // Focus enters between commits, as it does when the user tabs to Review.
      await act(async () => {
        mustButton("Review").focus();
      });
      await mount(
        <GoalDecision
          frozenWait={frozenApproval({ canAnswer, wait: { preview: canAnswer ? "  " : PREVIEW } })}
          session={session}
        />,
      );
      expect(button("Review")).toBeUndefined();
      const target = container.querySelector('[tabindex="-1"]');
      expect(target?.textContent).toContain(notice);
      expect(document.activeElement).toBe(target);
      expect(answer).not.toHaveBeenCalled();
    },
  );
});

describe("goalAnswerIntent", () => {
  it("builds a strictly valid answer from the frozen wait and mints a fresh command id", () => {
    const frozen = frozenApproval();
    const first = goalAnswerIntent(frozen, "approve");
    expect(first).toEqual({
      kind: "answer",
      goalId,
      commandId: expect.stringMatching(UUID),
      runId: "r1",
      messageId: "m1",
      actionId: "a1",
      approvalVersion: "2",
      previewDigest: "h1",
      decision: "approve",
    });
    const second = goalAnswerIntent(frozen, "approve");
    expect(second.commandId).not.toBe(first.commandId);
    const fixed = "451c1563-b4a7-4f4c-9ad5-a8b06c31144c";
    expect(goalAnswerIntent(frozen, "deny", fixed)).toEqual({
      ...first,
      commandId: fixed,
      decision: "deny",
    });
  });

  it("refuses a frozen approval that the decision schema rejects", () => {
    expect(() =>
      goalAnswerIntent(frozenApproval({ wait: { approvalVersion: "0" } }), "approve"),
    ).toThrow();
    expect(() => goalAnswerIntent(frozenApproval({ wait: { actionId: "" } }), "approve")).toThrow();
    expect(() =>
      goalAnswerIntent(frozenApproval({ wait: { previewDigest: "" } }), "deny"),
    ).toThrow();
    expect(() => goalAnswerIntent(frozenApproval({ goalId: "goal-1" }), "approve")).toThrow();
  });
});

describe("frozenGoalWait", () => {
  it("wires a projected approval into the card without following the live revision", async () => {
    const view = viewOf(
      projectGoalView(
        goalRecord({
          revision: "7",
          waiting: [
            { kind: "clarify", runId: "run-9", messageId: "message-9", question: "Which quote?" },
            approvalWait({ approvalVersion: "2", previewDigest: "h1" }),
          ],
        }),
        owner,
      ),
    );
    const frozen = mustFrozen(frozenGoalWait(view, actionId));
    expect(frozen).toEqual({
      goalId,
      wait: approvalWait({ approvalVersion: "2", previewDigest: "h1" }),
      canAnswer: true,
    });
    expect(frozen.wait.approvalVersion).toBe("2");
    expect(view.revision).toBe("7");
    const pending = deferred<unknown>();
    const answer = vi.fn<GoalDecisionSession["goals"]["answer"]>(() => pending.promise);
    const onAnswered = vi.fn();
    const { show } = harness({
      frozenWait: frozen,
      session: { goals: { answer } },
      onAnswered,
    });
    await show();
    await click("Review");
    await click("Approve");
    expect(answer).toHaveBeenCalledTimes(1);
    const intent = answer.mock.calls[0]?.[0];
    expect(intent?.goalId).toBe(goalId);
    expect(intent?.approvalVersion).toBe("2");
    expect(intent?.previewDigest).toBe("h1");
    await act(async () => {
      pending.resolve({ receiptId: "receipt-projected" });
      await flush();
    });
    expect(onAnswered).toHaveBeenCalledTimes(1);
    expect(container.querySelector('[role="status"]')?.textContent).toBe("Approved");
  });

  it("finds no approval for other action ids or non-approval waits", () => {
    const clarify: GoalWait = {
      kind: "clarify",
      runId: actionId,
      messageId: "message-9",
      question: "Which quote?",
    };
    const clarifyOnly = viewOf(projectGoalView(goalRecord({ waiting: [clarify] }), owner));
    expect(frozenGoalWait(clarifyOnly, actionId)).toBeNull();
    expect(frozenGoalWait(clarifyOnly, "run-9")).toBeNull();
    const otherApproval = viewOf(
      projectGoalView(goalRecord({ waiting: [approvalWait({ actionId: "a2" })] }), owner),
    );
    expect(frozenGoalWait(otherApproval, actionId)).toBeNull();
    // An uncertain action shares the approval's action id but is not one to decide.
    const uncertain: GoalWait = { kind: "uncertain", actionId, lastEvidence: null };
    const mixed = viewOf(
      projectGoalView(
        goalRecord({ waiting: [uncertain, approvalWait({ actionId: "a2" })] }),
        owner,
      ),
    );
    expect(frozenGoalWait(mixed, actionId)).toBeNull();
    expect(frozenGoalWait(mixed, "a2")?.wait.actionId).toBe("a2");
  });

  it("marks an approval read-only when the projection drops answer and hides it when the viewer cannot see the goal", async () => {
    const readOnlyView = viewOf(projectGoalView(goalRecord({ allowedCommands: ["pause"] }), owner));
    const frozen = mustFrozen(frozenGoalWait(readOnlyView, actionId));
    expect(frozen.canAnswer).toBe(false);
    const { show, answer, onAnswered } = harness({ frozenWait: frozen });
    await show();
    expect(container.querySelectorAll("button")).toHaveLength(0);
    expect(statusTexts()).toEqual([READ_ONLY]);
    expect(answer).not.toHaveBeenCalled();
    expect(onAnswered).not.toHaveBeenCalled();
    expect(projectGoalView(goalRecord(), { accountId: "u2", entries: [] })).toEqual({
      code: "not_found",
    });
  });
});
