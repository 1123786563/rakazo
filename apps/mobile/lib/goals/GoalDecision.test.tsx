// @vitest-environment jsdom

import { i18n } from "@lingui/core";
import type { GoalAnswer, GoalRecord, GoalView, GoalViewer } from "@rakazo/contracts";
import { projectGoalView, toGoalDecision } from "@rakazo/contracts";
import type { Deferred } from "@rakazo/core/test-async";
import { deferred } from "@rakazo/core/test-async";
import { act, createElement } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ZodError } from "zod";
import type {
  ActiveWait,
  ApprovalWait,
  GoalDecisionOutcome,
  GoalDecisionProps,
  GoalDecisionRefusal,
  NativeConfirmation,
  NativeConfirmationChoice,
  NativeConfirmationRequest,
} from "./GoalDecision.js";
import { GoalDecision, goalAnswer, isExpired, pendingApproval } from "./GoalDecision.js";

const session = vi.hoisted(() => {
  let account = 1;
  const listeners = new Set<() => void>();
  const notify = () => {
    for (const listener of [...listeners]) listener();
  };
  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    current: () => account,
    reset(next: number) {
      account = next;
    },
    switchTo(next: number) {
      account = next;
      notify();
    },
    rotate() {
      notify();
    },
  };
});

const foreground = vi.hoisted(() => {
  let visible = true;
  const listeners = new Set<() => void>();
  const notify = () => {
    for (const listener of [...listeners]) listener();
  };
  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    current: () => visible,
    reset(next: boolean) {
      visible = next;
    },
    set(next: boolean) {
      if (visible === next) return;
      visible = next;
      notify();
    },
  };
});

vi.mock("../api/session", () => ({
  subscribeSessionGeneration: session.subscribe,
  currentSessionAccountGeneration: session.current,
}));

vi.mock("../platform/app-foreground", async () => {
  const { useSyncExternalStore } = await import("react");
  return {
    currentForeground: foreground.current,
    useAppForeground: () =>
      useSyncExternalStore(foreground.subscribe, foreground.current, foreground.current),
  };
});

const GOAL_ID = "41d65634-4d33-40d6-882b-e658beac56ec";
const OTHER_GOAL_ID = "451c1563-b4a7-4f4c-9ad5-a8b06c31144c";
const COMMAND_ID = "0d9f4a62-1c3b-4e8d-9a70-5b2c8f1e6a31";
const EXPIRES_AT = "2026-01-15T12:00:00Z";
const EXPIRES_MS = Date.parse(EXPIRES_AT);
const NOW = Date.parse("2026-01-15T11:00:00Z");
const PREVIEW = "向 甲组 发送 10";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const owner: GoalViewer = { accountId: "u1", entries: [{ kind: "private", id: "chat-1" }] };
const stranger: GoalViewer = { accountId: "u2", entries: [{ kind: "private", id: "other-chat" }] };

const baseWait: ApprovalWait = {
  kind: "approval",
  actionId: "action-1",
  runId: "run-1",
  messageId: "message-1",
  approvalVersion: "2",
  previewDigest: "digest-1",
  expiresAt: EXPIRES_AT,
  preview: PREVIEW,
};

function storedGoal(changes: Partial<GoalRecord> = {}): GoalRecord {
  return {
    id: GOAL_ID,
    revision: "2",
    ownerId: "u1",
    audience: "private",
    entryId: "chat-1",
    phase: "waiting_input",
    title: "报价比较",
    lastProgress: { summary: "已收集三份报价", at: "2026-12-24T10:00:00.000Z" },
    upcoming: { at: "2026-12-25T09:00", timezone: "Asia/Shanghai" },
    waiting: [{ ...baseWait }],
    latestResult: null,
    delivery: null,
    deliveryReceipt: null,
    budget: { unit: "USD", cap: "5000000", held: "0", spent: "1200000", unknownCalls: 0 },
    allowedCommands: ["answer"],
    ...changes,
  };
}

function goalView(stored: GoalRecord = storedGoal(), viewer: GoalViewer = owner): GoalView {
  const view = projectGoalView(stored, viewer);
  if ("code" in view) throw new Error("expected a visible goal");
  return view;
}

type ActiveWaitOptions = {
  account?: number;
  wait?: Partial<ApprovalWait>;
  goal?: Partial<GoalRecord>;
};

function activeWaitOf(options: ActiveWaitOptions = {}): ActiveWait {
  const goal = goalView(
    storedGoal({ waiting: [{ ...baseWait, ...options.wait }], ...options.goal }),
  );
  const wait = goal.waiting.find((item): item is ApprovalWait => item.kind === "approval");
  if (!wait) throw new Error("expected an approval wait");
  return { account: options.account ?? 1, goal, wait };
}

function refusal(reason: GoalDecisionRefusal): GoalDecisionOutcome {
  return { kind: "refused", reason };
}

function expectAnswered(outcomes: readonly GoalDecisionOutcome[], index: number): GoalAnswer {
  const outcome = outcomes[index];
  if (outcome?.kind !== "answered") throw new Error(`expected an answered outcome at ${index}`);
  return outcome.answer;
}

// toGoalDecision takes the intent, not the answer's own `kind` field, and strict objects reject it.
function expectDecisionRoundTrip(answer: GoalAnswer): void {
  const { kind, ...intent } = answer;
  expect(kind).toBe("answer");
  expect(toGoalDecision(intent)).toEqual(answer);
}

function expectBinding(answer: GoalAnswer, goalId: string, wait: ApprovalWait): void {
  expect(answer.goalId).toBe(goalId);
  expect(answer.actionId).toBe(wait.actionId);
  expect(answer.runId).toBe(wait.runId);
  expect(answer.messageId).toBe(wait.messageId);
  expect(answer.approvalVersion).toBe(wait.approvalVersion);
  expect(answer.previewDigest).toBe(wait.previewDigest);
  expect(answer.commandId).toMatch(UUID);
}

type ConfirmationCall = {
  request: NativeConfirmationRequest;
  choice: Deferred<NativeConfirmationChoice>;
};

type Harness = {
  container: HTMLDivElement;
  outcomes: GoalDecisionOutcome[];
  confirmations: ConfirmationCall[];
  render: (activeWait: ActiveWait | null) => Promise<void>;
  settle: (index: number, choice: NativeConfirmationChoice) => Promise<void>;
};

let root: Root | undefined;
let container: HTMLDivElement | undefined;

async function mount(activeWait: ActiveWait | null): Promise<Harness> {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  const outcomes: GoalDecisionOutcome[] = [];
  const confirmations: ConfirmationCall[] = [];
  const nativeConfirmation: NativeConfirmation = {
    confirm: (request) => {
      const choice = deferred<NativeConfirmationChoice>();
      confirmations.push({ request, choice });
      return choice.promise;
    },
  };
  const onDecision = (outcome: GoalDecisionOutcome) => {
    outcomes.push(outcome);
  };
  const render = async (next: ActiveWait | null) => {
    const props: GoalDecisionProps = { nativeConfirmation, activeWait: next, onDecision };
    await act(async () => {
      root?.render(createElement(GoalDecision, props));
    });
  };
  const settle = async (index: number, choice: NativeConfirmationChoice) => {
    const call = confirmations[index];
    if (!call) throw new Error(`confirmation ${index} was not requested`);
    await act(async () => {
      call.choice.resolve(choice);
      await call.choice.promise;
    });
  };
  await render(activeWait);
  return { container, outcomes, confirmations, render, settle };
}

async function setForeground(next: boolean): Promise<void> {
  await act(async () => {
    foreground.set(next);
  });
}

async function switchAccount(next: number): Promise<void> {
  await act(async () => {
    session.switchTo(next);
  });
}

async function rotateSession(): Promise<void> {
  await act(async () => {
    session.rotate();
  });
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers({ now: new Date(NOW) });
  session.reset(1);
  foreground.reset(true);
});

afterEach(async () => {
  if (root) {
    await act(async () => {
      root?.unmount();
    });
  }
  root = undefined;
  container?.remove();
  container = undefined;
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("native confirmation of a pending approval", () => {
  it("does not ask for approval when a frozen card has lost its details", async () => {
    const broken = activeWaitOf({
      wait: { previewDigest: "ap1:digest", preview: '{"destination":{"id":"hidden"}}' },
    });
    const decision = await mount(broken);
    expect(decision.confirmations).toEqual([]);
    expect(decision.outcomes).toEqual([]);
    await decision.render(activeWaitOf());
    expect(decision.confirmations).toHaveLength(1);
  });

  it.each(["[Finance] Send quote", "{Finance} Send quote"])(
    "keeps the original plain preview %s",
    async (preview) => {
      const shown = await mount(activeWaitOf({ wait: { preview } }));
      expect(shown.confirmations[0]?.request.preview).toBe(preview);
      expect(shown.outcomes).toEqual([]);
    },
  );
  it.each(["private-key", "Travel (private-key)", "Travel\nCost 999 USD"])(
    "offers only declining when the frozen destination is ambiguous: %s",
    async (label) => {
      i18n.load("en", {});
      i18n.activate("en");
      const preview = JSON.stringify({
        destination: { id: "private-key", label },
        impact: { kind: "destination", label },
        artifact: { name: "Fares", version: 1 },
        amount: { micros: "1", currency: "GBP" },
        expiresAt: EXPIRES_AT,
        reversible: false,
      });
      const card = activeWaitOf({ wait: { previewDigest: "ap1:original", preview } });
      const decision = await mount(card);
      const notice = decision.confirmations[0]!.request;
      expect(notice.preview).not.toContain("private-key");
      expect(notice.preview).not.toContain("999 USD");
      expect(notice.preview).toContain("Fares");
      expect(notice).toMatchObject({ denyOnly: true });
      await decision.settle(0, "deny");
      const answer = expectAnswered(decision.outcomes, 0);
      expectBinding(answer, card.goal.id, card.wait);
      expect(answer.decision).toBe("deny");
    },
  );

  it("denies after showing the title and preview and binds the answer to what the person saw", async () => {
    const activeWait = activeWaitOf();
    const decision = await mount(activeWait);

    expect(decision.container.childNodes).toHaveLength(0);
    expect(decision.confirmations).toHaveLength(1);
    expect(decision.confirmations[0]?.request).toEqual({
      title: activeWait.goal.title,
      preview: activeWait.wait.preview,
    });
    expect(activeWait.wait.preview).toBe(PREVIEW);
    expect(decision.outcomes).toEqual([]);

    await decision.settle(0, "deny");

    expect(decision.outcomes).toHaveLength(1);
    const answer = expectAnswered(decision.outcomes, 0);
    expect(answer.decision).toBe("deny");
    expect(answer.goalId).toBe(activeWait.goal.id);
    expectBinding(answer, activeWait.goal.id, activeWait.wait);
    expectDecisionRoundTrip(answer);

    await decision.render(activeWaitOf());
    expect(decision.confirmations).toHaveLength(1);
    expect(decision.outcomes).toHaveLength(1);
  });

  it("approves with the shown version and digest", async () => {
    const activeWait = activeWaitOf();
    const decision = await mount(activeWait);
    expect(decision.confirmations).toHaveLength(1);

    await decision.settle(0, "approve");

    expect(decision.outcomes).toHaveLength(1);
    const answer = expectAnswered(decision.outcomes, 0);
    expect(answer.decision).toBe("approve");
    expect(answer.approvalVersion).toBe("2");
    expect(answer.previewDigest).toBe("digest-1");
    expectBinding(answer, activeWait.goal.id, activeWait.wait);
    expectDecisionRoundTrip(answer);
  });

  it("opens one confirmation across repeated reads of the same approval and after it settles", async () => {
    const activeWait = activeWaitOf();
    const decision = await mount(activeWait);
    expect(decision.confirmations).toHaveLength(1);

    await decision.render(activeWait);
    await decision.render(activeWaitOf());
    await decision.render(activeWaitOf());
    expect(decision.confirmations).toHaveLength(1);
    expect(decision.outcomes).toEqual([]);

    await decision.settle(0, "approve");
    expect(decision.outcomes).toHaveLength(1);

    await decision.render(activeWaitOf());
    await decision.render(activeWait);
    expect(decision.confirmations).toHaveLength(1);
    expect(decision.outcomes).toHaveLength(1);
  });

  it("records cancellation without answering and never re-presents that approval", async () => {
    const activeWait = activeWaitOf();
    const decision = await mount(activeWait);
    expect(decision.confirmations).toHaveLength(1);

    await decision.settle(0, "cancel");

    expect(decision.outcomes).toEqual([refusal("cancelled")]);
    await decision.render(activeWait);
    await decision.render(activeWaitOf());
    expect(decision.confirmations).toHaveLength(1);
    expect(decision.outcomes).toEqual([refusal("cancelled")]);
  });

  it("keeps an open confirmation across a token rotation while the account generation stays", async () => {
    const activeWait = activeWaitOf();
    const decision = await mount(activeWait);
    expect(decision.confirmations).toHaveLength(1);

    await rotateSession();
    await decision.render(activeWaitOf());
    expect(decision.confirmations).toHaveLength(1);
    expect(decision.outcomes).toEqual([]);

    await decision.settle(0, "approve");
    expect(decision.outcomes).toHaveLength(1);
    expectDecisionRoundTrip(expectAnswered(decision.outcomes, 0));
  });
});

describe("expiry", () => {
  it.each([
    ["approve", EXPIRES_MS],
    ["deny", EXPIRES_MS],
    ["approve", EXPIRES_MS + 1000],
    ["deny", EXPIRES_MS + 1000],
  ] as const)(
    "refuses a late %s at the expiry boundary as expired without answering (clock %i ms)",
    async (choice, at) => {
      const activeWait = activeWaitOf();
      const decision = await mount(activeWait);
      expect(decision.confirmations).toHaveLength(1);

      vi.setSystemTime(new Date(at));
      await decision.settle(0, choice);

      expect(decision.outcomes).toEqual([refusal("expired")]);
      await decision.render(activeWait);
      expect(decision.confirmations).toHaveLength(1);
    },
  );

  const expiredReads: Array<[string, Partial<ApprovalWait>, number]> = [
    ["at the expiry instant", { expiresAt: EXPIRES_AT }, EXPIRES_MS],
    ["after the expiry", { expiresAt: EXPIRES_AT }, EXPIRES_MS + 1000],
    ["with an unparseable expiry", { expiresAt: "not-a-date" }, NOW],
  ];

  it.each(expiredReads)(
    "never presents a read that is already expired %s",
    async (_label, wait, now) => {
      vi.setSystemTime(new Date(now));
      const activeWait = activeWaitOf({ wait });
      expect(isExpired(activeWait.wait, now)).toBe(true);

      const decision = await mount(activeWait);
      expect(decision.confirmations).toEqual([]);
      expect(decision.outcomes).toEqual([]);

      await decision.render(activeWaitOf({ wait }));
      expect(decision.confirmations).toEqual([]);
      expect(decision.outcomes).toEqual([]);
    },
  );
});

describe("invalidation while a confirmation is open", () => {
  it("voids the open confirmation when a new version arrives and confirms the new preview", async () => {
    const first = activeWaitOf();
    const decision = await mount(first);
    expect(decision.confirmations).toHaveLength(1);

    const next = activeWaitOf({
      wait: { approvalVersion: "3", previewDigest: "digest-2", preview: "向 乙组 发送 20" },
    });
    await decision.render(next);

    expect(decision.outcomes).toEqual([refusal("changed")]);
    expect(decision.confirmations).toHaveLength(2);
    expect(decision.confirmations[1]?.request).toEqual({
      title: next.goal.title,
      preview: "向 乙组 发送 20",
    });
    expect(decision.confirmations[1]?.request.preview).not.toBe(first.wait.preview);

    await decision.settle(0, "approve");
    expect(decision.outcomes).toEqual([refusal("changed")]);

    await decision.settle(1, "deny");
    expect(decision.outcomes).toHaveLength(2);
    const answer = expectAnswered(decision.outcomes, 1);
    expect(answer.decision).toBe("deny");
    expect(answer.approvalVersion).toBe("3");
    expect(answer.previewDigest).toBe("digest-2");
    expectBinding(answer, next.goal.id, next.wait);
    expectDecisionRoundTrip(answer);
  });

  const identityMoves: Array<[string, () => ActiveWait]> = [
    ["actionId", () => activeWaitOf({ wait: { actionId: "action-2" } })],
    ["runId", () => activeWaitOf({ wait: { runId: "run-2" } })],
    ["messageId", () => activeWaitOf({ wait: { messageId: "message-2" } })],
    ["approvalVersion", () => activeWaitOf({ wait: { approvalVersion: "3" } })],
    ["previewDigest", () => activeWaitOf({ wait: { previewDigest: "digest-2" } })],
    ["preview", () => activeWaitOf({ wait: { preview: "Another amount" } })],
    [
      "expiresAt",
      () => activeWaitOf({ wait: { expiresAt: new Date(EXPIRES_MS + 60_000).toISOString() } }),
    ],
    ["goalId", () => activeWaitOf({ goal: { id: OTHER_GOAL_ID } })],
  ];

  it.each(identityMoves)(
    "treats a changed %s as a different approval and confirms the new one",
    async (_field, build) => {
      const first = activeWaitOf();
      const decision = await mount(first);
      expect(decision.confirmations).toHaveLength(1);

      const next = build();
      await decision.render(next);
      expect(decision.outcomes).toEqual([refusal("changed")]);
      expect(decision.confirmations).toHaveLength(2);

      await decision.settle(0, "approve");
      expect(decision.outcomes).toEqual([refusal("changed")]);

      await decision.settle(1, "approve");
      expect(decision.outcomes).toHaveLength(2);
      const answer = expectAnswered(decision.outcomes, 1);
      expect(answer.decision).toBe("approve");
      expectBinding(answer, next.goal.id, next.wait);
      expectDecisionRoundTrip(answer);
    },
  );

  it("voids the open confirmation when answer is revoked or the goal is no longer visible", async () => {
    const first = activeWaitOf();
    const decision = await mount(first);
    expect(decision.confirmations).toHaveLength(1);

    const revoked = activeWaitOf({ goal: { allowedCommands: ["pause"] } });
    await decision.render(revoked);
    expect(decision.outcomes).toEqual([refusal("changed")]);

    await decision.settle(0, "approve");
    expect(decision.outcomes).toEqual([refusal("changed")]);

    await decision.render(revoked);
    await decision.render(activeWaitOf({ goal: { allowedCommands: [] } }));
    await decision.render(first);
    expect(decision.confirmations).toHaveLength(1);

    const reopened = activeWaitOf({ wait: { actionId: "action-2" } });
    await decision.render(reopened);
    expect(decision.confirmations).toHaveLength(2);

    expect(projectGoalView(storedGoal(), stranger)).toEqual({ code: "not_found" });
    await decision.render(null);
    expect(decision.outcomes).toEqual([refusal("changed"), refusal("changed")]);

    await decision.settle(1, "approve");
    expect(decision.outcomes).toEqual([refusal("changed"), refusal("changed")]);
  });

  it("voids the open confirmation on an account switch and confirms only a read for the new account", async () => {
    const first = activeWaitOf();
    const decision = await mount(first);
    expect(decision.confirmations).toHaveLength(1);

    await switchAccount(2);
    expect(decision.outcomes).toEqual([refusal("account")]);

    await decision.settle(0, "approve");
    expect(decision.outcomes).toEqual([refusal("account")]);

    await decision.render(first);
    expect(decision.confirmations).toHaveLength(1);

    const next = activeWaitOf({ account: 2 });
    await decision.render(next);
    expect(decision.confirmations).toHaveLength(2);
    expect(decision.confirmations[1]?.request).toEqual({
      title: next.goal.title,
      preview: next.wait.preview,
    });

    await decision.settle(1, "approve");
    expect(decision.outcomes).toHaveLength(2);
    const answer = expectAnswered(decision.outcomes, 1);
    expect(answer.decision).toBe("approve");
    expectBinding(answer, next.goal.id, next.wait);
    expectDecisionRoundTrip(answer);

    await switchAccount(1);
    await decision.render(first);
    expect(decision.confirmations).toHaveLength(2);
    expect(decision.outcomes).toHaveLength(2);
  });

  it("ignores a late approval after the screen unmounts", async () => {
    const decision = await mount(activeWaitOf());
    await act(async () => {
      root?.unmount();
      root = undefined;
    });
    await decision.settle(0, "approve");
    expect(decision.outcomes).toEqual([]);
  });

  it("refuses an approval that resolves while backgrounded", async () => {
    const decision = await mount(activeWaitOf());
    await setForeground(false);
    await decision.settle(0, "approve");
    await setForeground(true);
    expect(decision.outcomes).toEqual([refusal("foreground")]);
  });

  it("checks the account even before a session change reaches React", async () => {
    const decision = await mount(activeWaitOf());
    session.reset(2);
    await decision.settle(0, "approve");
    expect(decision.outcomes).toEqual([refusal("account")]);
  });

  it("voids an open confirmation when the app returns from background and confirms only a fresh read", async () => {
    const first = activeWaitOf();
    const decision = await mount(first);
    expect(decision.confirmations).toHaveLength(1);

    await setForeground(false);
    expect(decision.outcomes).toEqual([]);
    await setForeground(true);
    expect(decision.outcomes).toEqual([refusal("foreground")]);

    await decision.settle(0, "approve");
    expect(decision.outcomes).toEqual([refusal("foreground")]);

    await decision.render(first);
    expect(decision.confirmations).toHaveLength(1);

    const fresh = activeWaitOf();
    await decision.render(fresh);
    expect(decision.confirmations).toHaveLength(2);
    expect(decision.outcomes).toEqual([refusal("foreground")]);

    await decision.settle(1, "deny");
    expect(decision.outcomes).toHaveLength(2);
    const answer = expectAnswered(decision.outcomes, 1);
    expect(answer.decision).toBe("deny");
    expectBinding(answer, fresh.goal.id, fresh.wait);
    expectDecisionRoundTrip(answer);
  });

  it("waits to present a background read until the app is in the foreground and still needs a choice", async () => {
    foreground.reset(false);
    const activeWait = activeWaitOf();
    const decision = await mount(activeWait);
    expect(decision.confirmations).toEqual([]);
    expect(decision.outcomes).toEqual([]);

    await setForeground(true);
    expect(decision.outcomes).toEqual([]);
    expect(decision.confirmations).toHaveLength(1);
    expect(decision.confirmations[0]?.request).toEqual({
      title: activeWait.goal.title,
      preview: activeWait.wait.preview,
    });

    expect(decision.outcomes).toEqual([]);
    await decision.settle(0, "approve");
    expect(decision.outcomes).toHaveLength(1);
    expectDecisionRoundTrip(expectAnswered(decision.outcomes, 0));
  });

  it("answers two different approvals with distinct command ids", async () => {
    const first = activeWaitOf();
    const decision = await mount(first);
    await decision.settle(0, "approve");

    const second = activeWaitOf({ wait: { actionId: "action-2" } });
    await decision.render(second);
    expect(decision.confirmations).toHaveLength(2);
    expect(decision.outcomes).toHaveLength(1);

    await decision.settle(1, "deny");
    expect(decision.outcomes).toHaveLength(2);
    const firstAnswer = expectAnswered(decision.outcomes, 0);
    const secondAnswer = expectAnswered(decision.outcomes, 1);
    expect(firstAnswer.commandId).not.toBe(secondAnswer.commandId);
    expect(secondAnswer.actionId).toBe("action-2");
    expectBinding(secondAnswer, second.goal.id, second.wait);
    expectDecisionRoundTrip(firstAnswer);
    expectDecisionRoundTrip(secondAnswer);
  });
});

describe("goal decision helpers", () => {
  it("returns the approval only for the current account with answer allowed", () => {
    const activeWait = activeWaitOf();
    expect(pendingApproval(null, 1)).toBeNull();
    expect(pendingApproval(activeWaitOf({ account: 2 }), 1)).toBeNull();
    expect(
      pendingApproval(activeWaitOf({ goal: { allowedCommands: ["pause", "stop"] } }), 1),
    ).toBeNull();
    expect(pendingApproval(activeWaitOf({ goal: { allowedCommands: [] } }), 1)).toBeNull();
    expect(pendingApproval(activeWait, 1)).toBe(activeWait.wait);
  });

  it("builds an answer the decision contract accepts", () => {
    const answer = goalAnswer(GOAL_ID, COMMAND_ID, baseWait, "approve");
    expect(answer).toEqual({
      kind: "answer",
      goalId: GOAL_ID,
      commandId: COMMAND_ID,
      runId: baseWait.runId,
      messageId: baseWait.messageId,
      actionId: baseWait.actionId,
      approvalVersion: baseWait.approvalVersion,
      previewDigest: baseWait.previewDigest,
      decision: "approve",
    });
    expectDecisionRoundTrip(answer);

    const denied = goalAnswer(GOAL_ID, COMMAND_ID, baseWait, "deny");
    expect(denied.decision).toBe("deny");
    expectDecisionRoundTrip(denied);
  });

  it("lets the decision schema reject an invalid approval version or digest", () => {
    expect(() =>
      goalAnswer(GOAL_ID, COMMAND_ID, { ...baseWait, approvalVersion: "0" }, "approve"),
    ).toThrow(ZodError);
    expect(() =>
      goalAnswer(GOAL_ID, COMMAND_ID, { ...baseWait, approvalVersion: "abc" }, "deny"),
    ).toThrow(ZodError);
    expect(() =>
      goalAnswer(GOAL_ID, COMMAND_ID, { ...baseWait, previewDigest: "" }, "approve"),
    ).toThrow(ZodError);
    expect(() => goalAnswer("not-a-uuid", COMMAND_ID, baseWait, "approve")).toThrow(ZodError);
  });

  it("treats the expiry instant and anything later as expired, failing closed when unparseable", () => {
    expect(isExpired(baseWait, NOW)).toBe(false);
    expect(isExpired(baseWait, EXPIRES_MS - 1)).toBe(false);
    expect(isExpired(baseWait, EXPIRES_MS)).toBe(true);
    expect(isExpired(baseWait, EXPIRES_MS + 1)).toBe(true);
    expect(isExpired({ ...baseWait, expiresAt: "not-a-date" }, NOW)).toBe(true);
    expect(isExpired({ ...baseWait, expiresAt: "" }, NOW)).toBe(true);
  });
});
