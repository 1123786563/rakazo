// @vitest-environment jsdom

import { i18n } from "@lingui/core";
import type { GoalNotFound, GoalRecord, GoalView, GoalViewer, GoalWait } from "@rakazo/contracts";
import { projectGoalView } from "@rakazo/contracts";
import { deferred, flush } from "@rakazo/core/test-async";
import type * as UiWeb from "@rakazo/ui-web";
import type { ComponentProps } from "react";
import { act } from "react";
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

const owner: GoalViewer = { accountId: "u1", entries: [{ kind: "private", id: "chat-1" }] };

let container: HTMLDivElement;
let root: Root;

function approvalWait(changes: Partial<ApprovalWait> = {}): ApprovalWait {
  return {
    kind: "approval",
    actionId,
    runId: "r1",
    messageId: "m1",
    approvalVersion: "2",
    previewDigest: "h1",
    expiresAt,
    preview: "Send the quote to Group A.\nAmount: 10 USD",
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

beforeEach(() => {
  i18n.load("en", {});
  i18n.activate("en");
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe("GoalDecision", () => {
  it("opens collapsed with the frozen preview and its deadline and sends nothing", async () => {
    const { show, answer, onAnswered } = harness();
    const setTimeoutSpy = vi.spyOn(globalThis, "setTimeout");
    const setIntervalSpy = vi.spyOn(globalThis, "setInterval");
    await show();
    const review = mustButton("Review");
    expect(review.getAttribute("aria-expanded")).toBe("false");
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

  it("reveals the decision as a named group with one primary action and focuses Approve", async () => {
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
    const group = container.querySelector("fieldset");
    expect(group?.getAttribute("aria-label")).toBe("Decision for this approval");
    expect(group?.contains(approve)).toBe(true);
    expect(group?.contains(deny)).toBe(true);
    expect(group?.contains(cancel)).toBe(true);
    expect(document.activeElement).toBe(approve);
    expect(answer).not.toHaveBeenCalled();
    expect(onAnswered).not.toHaveBeenCalled();
  });

  it("cancels back to the collapsed card without answering and returns focus to Review", async () => {
    const { show, answer, onAnswered } = harness();
    await show();
    await click("Review");
    expect(mustButton("Approve")).toBeDefined();
    await click("Cancel");
    expect(button("Approve")).toBeUndefined();
    expect(button("Deny")).toBeUndefined();
    expect(button("Cancel")).toBeUndefined();
    const review = mustButton("Review");
    expect(review.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(review);
    expect(answer).not.toHaveBeenCalled();
    expect(onAnswered).not.toHaveBeenCalled();
    await click("Review");
    expect(mustButton("Approve")).toBeDefined();
    expect(document.activeElement).toBe(mustButton("Approve"));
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
    const status = container.querySelector('[role="status"]');
    expect(status?.textContent).toBe("Approved");
    expect(status?.getAttribute("tabindex")).toBe("-1");
    expect(document.activeElement).toBe(status);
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
    expect(mustButton("Review").getAttribute("aria-expanded")).toBe("false");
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
    expect(mustButton("Review")).toBeDefined();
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
    expect(document.activeElement).toBe(mustButton("Approve"));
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
    expect(answer).not.toHaveBeenCalled();
    expect(onAnswered).not.toHaveBeenCalled();
    await click("Review");
    expect(document.activeElement).toBe(mustButton("Approve"));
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
    expect(button("Review")).toBeDefined();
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
    expect(mustButton("Review").getAttribute("aria-expanded")).toBe("false");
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
    expect(mustButton("Review").getAttribute("aria-expanded")).toBe("false");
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
    await click("Review");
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
    expect(statusTexts()).toContain(CHANGED);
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
    expect(container.querySelector('[role="status"]')).toBeNull();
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
    expect(container.querySelector('[role="status"]')).toBeNull();
    // A click on the removed control cannot answer for the withdrawn grant.
    await act(async () => staleApprove.click());
    expect(answer).not.toHaveBeenCalled();
    expect(onAnswered).not.toHaveBeenCalled();
    // A returning grant does not revive the confirmation the user had open.
    await show({ frozenWait: frozenApproval() });
    expect(mustButton("Review").getAttribute("aria-expanded")).toBe("false");
    expect(button("Approve")).toBeUndefined();
    expect(container.querySelector('[role="status"]')).toBeNull();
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
    expect(previewNode.childNodes).toHaveLength(1);
    expect(previewNode.firstChild?.nodeType).toBe(Node.TEXT_NODE);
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

  it("sends nothing when the frozen approval cannot make a valid decision", async () => {
    const { show, answer, onAnswered } = harness({
      frozenWait: frozenApproval({ wait: { approvalVersion: "0" } }),
    });
    await show();
    await click("Review");
    await click("Approve");
    expect(answer).not.toHaveBeenCalled();
    expect(onAnswered).not.toHaveBeenCalled();
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(
      "Could not send your decision",
    );
    expect(mustButton("Approve").disabled).toBe(false);
    expect(container.querySelector('[role="status"]')).toBeNull();
  });

  it("keeps the receipt when the owner's refresh fails", async () => {
    const { show, pending, answer } = harness({
      onAnswered: () => {
        throw new Error("The refresh failed");
      },
    });
    await show();
    await click("Review");
    await click("Approve");
    await act(async () => {
      pending.resolve({ receiptId: "receipt-owner-failed" });
      await flush();
    });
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
    expect(mustButton("Review").getAttribute("aria-expanded")).toBe("false");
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
    expect(mustButton("Review").getAttribute("aria-expanded")).toBe("false");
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

  it("activates Review and Approve through native buttons from Enter and Space", async () => {
    const { show, answer } = harness();
    await show();
    const review = mustButton("Review");
    expect(review.tagName).toBe("BUTTON");
    expect(review.type).toBe("button");
    await act(async () => {
      review.focus();
      review.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
      );
      // jsdom runs no default activation for keys; a browser activates the focused native button.
      if (!review.disabled) review.click();
    });
    const approve = mustButton("Approve");
    expect(document.activeElement).toBe(approve);
    expect(approve.type).toBe("button");
    expect(mustButton("Deny").type).toBe("button");
    expect(mustButton("Cancel").type).toBe("button");
    await act(async () => {
      approve.focus();
      approve.dispatchEvent(
        new KeyboardEvent("keydown", { key: " ", bubbles: true, cancelable: true }),
      );
      approve.dispatchEvent(
        new KeyboardEvent("keyup", { key: " ", bubbles: true, cancelable: true }),
      );
      if (!approve.disabled) approve.click();
    });
    expect(answer).toHaveBeenCalledTimes(1);
    expect(answer.mock.calls[0]?.[0].decision).toBe("approve");
  });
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
    expect(answer).not.toHaveBeenCalled();
    expect(onAnswered).not.toHaveBeenCalled();
    expect(projectGoalView(goalRecord(), { accountId: "u2", entries: [] })).toEqual({
      code: "not_found",
    });
  });
});
