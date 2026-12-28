import { describe, expect, it } from "vitest";
import * as z from "zod";
import * as root from "../index.js";
import { toGoalCommand } from "./commands.js";
import { normalizeCreateGoal } from "./create.js";
import { toGoalDecision } from "./decisions.js";
import type { GoalOperation, RoutedGoalCall, RoutedGoalWrite } from "./goals-rpc.js";
import {
  acceptGoalRevision,
  classifyGoalRetry,
  goalOperationKind,
  goalReadRpc,
  goalsRpcFragment,
  goalWire,
  goalWriteRpc,
  routeGoalCall,
} from "./goals-rpc.js";
import { projectGoalView } from "./view.js";

const goalId = "41d65634-4d33-40d6-882b-e658beac56ec";
const commandId = "451c1563-b4a7-4f4c-9ad5-a8b06c31144c";
const laterId = "0d9f4a62-1c3b-4e8d-9a70-5b2c8f1e6a31";
const pause = { goalId, commandId, expectedRevision: "1", op: "pause" } as const;
const revise = {
  goalId,
  commandId,
  expectedRevision: "1",
  op: "revise",
  instruction: "改跟踪三份",
} as const;
const answer = {
  goalId,
  commandId,
  runId: "run-1",
  messageId: "m-1",
  actionId: "a1",
  approvalVersion: "1",
  previewDigest: "h1",
  decision: "approve",
} as const;
const review = {
  goalId,
  commandId,
  expectedRevision: "1",
  actionId: "a1",
  resolution: "query",
} as const;
const markRead = { goalId, commandId, resultVersion: "2" } as const;
const create = {
  commandId,
  botId: "bot-1",
  threadId: "thread-1",
  instruction: "跟踪四份报价",
  sourceSelections: ["s1", "s2"],
  policySelection: { mode: "read" },
  budgetSelection: { capMicros: "5000000", currency: "USD" },
  schedule: { zone: "Asia/Shanghai", at: "09:00" },
} as const;

const write = (op: unknown, input: unknown): RoutedGoalWrite => {
  const routed = routeGoalCall(op, input);
  if (routed.kind !== "write") throw new Error("expected a write route");
  return routed;
};

describe("declaring the goals RPC operations", () => {
  it("declares four reads and six writes and sorts every operation into one of them", () => {
    expect(Object.keys(goalReadRpc)).toEqual(["get", "preview", "list", "history"]);
    expect(Object.keys(goalWriteRpc)).toEqual([
      "create",
      "command",
      "revise",
      "answer",
      "review",
      "markRead",
    ]);
    expect(Object.keys(goalWire)).toEqual([
      "get",
      "preview",
      "list",
      "history",
      "create",
      "command",
      "revise",
      "answer",
      "review",
      "markRead",
    ]);
    const all: GoalOperation[] = [
      "get",
      "preview",
      "list",
      "history",
      "create",
      "command",
      "revise",
      "answer",
      "review",
      "markRead",
    ];
    expect(all.map(goalOperationKind)).toEqual([
      "read",
      "read",
      "read",
      "read",
      "write",
      "write",
      "write",
      "write",
      "write",
      "write",
    ]);
    expect(Object.keys(goalsRpcFragment(all).goals)).toEqual(all);
    for (const unknown of ["goals.get", "pause", "", undefined, "__proto__", "constructor"]) {
      expect(() => goalOperationKind(unknown), String(unknown)).toThrow(z.ZodError);
    }
  });

  it("routes the four reads without a command id and refuses to carry one", () => {
    const got: RoutedGoalCall = routeGoalCall("get", { goalId });
    expect(got).toEqual({ kind: "read", op: "get", input: { goalId } });
    expect(JSON.stringify(got)).not.toContain("commandId");
    expect(routeGoalCall("get", { goalId, revision: "2" })).toEqual({
      kind: "read",
      op: "get",
      input: { goalId, revision: "2" },
    });
    expect(routeGoalCall("list", { limit: 20 })).toEqual({
      kind: "read",
      op: "list",
      input: { limit: 20 },
    });
    expect(routeGoalCall("list", { filter: "review", after: "cursor1", limit: 1 })).toEqual({
      kind: "read",
      op: "list",
      input: { filter: "review", after: "cursor1", limit: 1 },
    });
    expect(routeGoalCall("history", { goalId, limit: 50 })).toEqual({
      kind: "read",
      op: "history",
      input: { goalId, limit: 50 },
    });

    for (const [op, input] of [
      ["preview", { goalId, artifactRef: "file", resultVersion: "1", commandId }],
      ["get", { goalId, commandId }],
      ["list", { limit: 5, commandId }],
      ["history", { goalId, limit: 5, commandId }],
    ] as Array<[string, unknown]>) {
      expect(() => routeGoalCall(op, input), op).toThrow(z.ZodError);
    }
    for (const bad of [0, 51, 1.5, "10"]) {
      expect(() => routeGoalCall("list", { limit: bad })).toThrow(z.ZodError);
    }
    expect(() => routeGoalCall("list", { limit: 5, filter: "everything" })).toThrow(z.ZodError);
    expect(() => routeGoalCall("get", { goalId, revision: "0" })).toThrow(z.ZodError);
    expect(() => routeGoalCall("goals.get", { goalId })).toThrow(z.ZodError);
  });

  it("keeps the caller's command id on every write and replays only an identical retry", () => {
    const cases: Array<[string, Record<string, unknown>, Record<string, unknown>]> = [
      ["create", create, { ...create, instruction: "改指令" }],
      ["command", pause, { ...pause, op: "stop" }],
      ["revise", revise, { ...revise, instruction: "再改" }],
      ["answer", answer, { ...answer, decision: "deny" }],
      ["review", review, { ...review, resolution: "verify", evidenceRef: "e1" }],
      ["markRead", markRead, { ...markRead, resultVersion: "3" }],
    ];
    for (const [op, intent, changed] of cases) {
      const before = structuredClone(intent);
      const first = write(op, intent);
      const retry = write(op, { ...intent });

      expect(first.commandId, op).toBe(commandId);
      expect(first.input, op).toEqual(intent);
      expect(classifyGoalRetry(first, retry), op).toBe("replay");
      expect(classifyGoalRetry(first, write(op, changed)), op).toBe("conflict");
      expect(classifyGoalRetry(first, write(op, { ...intent, commandId: laterId })), op).toBe(
        "new",
      );
      expect(intent, op).toEqual(before);
    }

    const first = write("command", pause);
    const shuffled = write("command", {
      op: "pause",
      expectedRevision: "1",
      commandId,
      goalId,
    });
    expect(classifyGoalRetry(first, shuffled)).toBe("replay");
    expect(shuffled.commandId).toBe(first.commandId);
    expect(classifyGoalRetry(first, write("answer", answer))).toBe("conflict");

    const { commandId: _, ...noCommandId } = pause;
    expect(() => routeGoalCall("command", noCommandId)).toThrow(z.ZodError);
    const { commandId: __, ...noCreateId } = create;
    expect(() => routeGoalCall("create", noCreateId)).toThrow(z.ZodError);
  });

  it("replays a routed write with reordered object keys but conflicts on reordered array items", () => {
    const first = write("create", create);
    if (first.op !== "create") throw new Error("expected a create route");

    const { capMicros, currency } = first.input.budgetSelection;
    const shuffled = {
      ...first,
      input: { ...first.input, budgetSelection: { currency, capMicros } },
    };
    expect(classifyGoalRetry(first, shuffled)).toBe("replay");
    expect(
      classifyGoalRetry(first, write("create", { ...create, sourceSelections: ["s2", "s1"] })),
    ).toBe("conflict");
  });

  it("replays undefined optional changes but conflicts on an explicit schedule removal", () => {
    const first = write("revise", revise);
    expect(classifyGoalRetry(first, write("revise", { ...revise, schedule: undefined }))).toBe(
      "replay",
    );
    expect(classifyGoalRetry(first, write("revise", { ...revise, schedule: null }))).toBe(
      "conflict",
    );
  });

  it("keeps an answer, a check and a read receipt out of the command branch and apart from each other", () => {
    expect(() => routeGoalCall("command", answer)).toThrow(z.ZodError);
    expect(() => routeGoalCall("command", { ...pause, op: "answer" })).toThrow(z.ZodError);
    expect(() => routeGoalCall("command", { ...pause, decision: "approve" })).toThrow(z.ZodError);
    expect(() => routeGoalCall("command", { ...pause, resultVersion: "2" })).toThrow(z.ZodError);
    expect(() => routeGoalCall("command", revise)).toThrow(z.ZodError);
    expect(() => routeGoalCall("revise", pause)).toThrow(z.ZodError);
    expect(() =>
      routeGoalCall("revise", { goalId, commandId, expectedRevision: "1", op: "revise" }),
    ).toThrow(z.ZodError);
    for (const extra of [
      { policySelection: { mode: "read" } },
      { ownerId: "u2" },
      { botId: "bot-2" },
      { threadId: "thread-2" },
    ]) {
      expect(() => routeGoalCall("revise", { ...revise, ...extra })).toThrow(z.ZodError);
    }

    expect(() => routeGoalCall("answer", pause)).toThrow(z.ZodError);
    expect(() => routeGoalCall("answer", { ...answer, op: "pause" })).toThrow(z.ZodError);
    expect(() => routeGoalCall("answer", { ...answer, resolution: "query" })).toThrow(z.ZodError);
    expect(() => routeGoalCall("answer", { ...answer, decision: "always" })).toThrow(z.ZodError);
    expect(() => routeGoalCall("review", answer)).toThrow(z.ZodError);
    expect(() => routeGoalCall("review", { ...review, decision: "approve" })).toThrow(z.ZodError);
    expect(() => routeGoalCall("review", { ...review, resolution: "verify" })).toThrow(z.ZodError);
    expect(() => routeGoalCall("markRead", { ...markRead, decision: "approve" })).toThrow(
      z.ZodError,
    );
    expect(() => routeGoalCall("markRead", pause)).toThrow(z.ZodError);

    const answerRoute = write("answer", answer);
    expect(answerRoute).toEqual({ kind: "write", op: "answer", commandId, input: answer });
    expect("op" in answerRoute.input).toBe(false);
    expect(write("review", { ...review, resolution: "verify", evidenceRef: "e1" }).op).toBe(
      "review",
    );
  });

  it("hands each operation's input to its own shared converter", () => {
    const createRoute = routeGoalCall("create", create);
    expect(normalizeCreateGoal(createRoute.input, [])).toEqual(create);
    expect(toGoalCommand(routeGoalCall("command", pause).input)).toEqual(pause);
    expect(toGoalCommand(routeGoalCall("revise", revise).input)).toEqual({
      goalId,
      commandId,
      expectedRevision: "1",
      op: "revise",
      patch: { instruction: "改跟踪三份" },
    });
    expect(toGoalDecision(routeGoalCall("answer", answer).input)).toMatchObject({
      kind: "answer",
      decision: "approve",
    });
    expect(toGoalDecision(routeGoalCall("review", review).input)).toEqual({
      kind: "review",
      ...review,
    });
    expect(toGoalDecision(routeGoalCall("markRead", markRead).input)).toEqual({
      kind: "markRead",
      ...markRead,
    });
  });

  it("refuses to let a replayed old revision replace a newer snapshot on screen", () => {
    expect(acceptGoalRevision(null, "2")).toBe(true);
    expect(acceptGoalRevision("3", "4")).toBe(true);
    expect(acceptGoalRevision("3", "2")).toBe(false);
    expect(acceptGoalRevision("3", "3")).toBe(false);
    expect(acceptGoalRevision("9007199254740993", "9007199254740992")).toBe(false);
    expect(acceptGoalRevision("9007199254740992", "9007199254740993")).toBe(true);
    // A malformed offered revision is never adopted, matching the client's snapshot rule.
    for (const bad of ["0", "01", "1.0", "x", "9223372036854775808"]) {
      expect(acceptGoalRevision("1", bad), bad).toBe(false);
      expect(acceptGoalRevision(null, bad), bad).toBe(false);
    }

    const sent = write("command", pause);
    const resent = write("command", { ...pause });
    expect(classifyGoalRetry(sent, resent)).toBe("replay");
    expect(resent.commandId).toBe(sent.commandId);
    expect(acceptGoalRevision("3", "2")).toBe(false);
  });

  it("declares only operations a server has wired, never handlers or placeholders", () => {
    const fragment = goalsRpcFragment(["get", "answer"]);
    expect(Object.keys(fragment.goals)).toEqual(["get", "answer"]);
    expect(fragment.goals.get).toBe(goalReadRpc.get);
    expect(fragment.goals.answer).toBe(goalWriteRpc.answer);
    expect(fragment.goals).not.toHaveProperty("create");
    expect(goalsRpcFragment([])).toEqual({ goals: {} });
    expect(Object.keys(goalsRpcFragment(["get", "get"]).goals)).toEqual(["get"]);
    expect(() => goalsRpcFragment(["goals.get"] as never)).toThrow(z.ZodError);

    for (const procedure of [...Object.values(goalReadRpc), ...Object.values(goalWriteRpc)]) {
      expect(Object.hasOwn(procedure, "handler")).toBe(false);
    }
    expect("goalReadRpc" in root).toBe(false);
    expect("goalWriteRpc" in root).toBe(false);
    expect("goalsRpcFragment" in root).toBe(false);
  });

  it("binds each output to the projection or receipt shape and refuses extra fields", () => {
    const view = projectGoalView(
      {
        id: goalId,
        revision: "2",
        ownerId: "u1",
        audience: "private",
        entryId: "chat-1",
        phase: "waiting_input",
        title: "报价比较",
        lastProgress: { summary: "已收集三份报价", at: "2026-12-24T10:00:00.000Z" },
        upcoming: { at: "2026-12-25T09:00", timezone: "Asia/Shanghai" },
        waiting: [
          {
            kind: "uncertain",
            actionId: "a1",
            recipientNumber: 1,
            lastEvidence: null,
            address: "private",
          },
          { kind: "uncertain", actionId: "a3", recipientNumber: 3, lastEvidence: null },
        ],
        latestResult: { version: "2", title: "对比表", artifactId: "artifact-1" },
        delivery: "silent",
        deliveryReceipt: null,
        budget: { unit: "USD", cap: "5000000", held: "0", spent: "1200000", unknownCalls: 0 },
        allowedCommands: ["answer"],
      },
      { accountId: "u1", entries: [{ kind: "private", id: "chat-1" }] },
    );
    if ("code" in view) throw new Error("expected a visible goal");

    expect(view.waiting).toEqual([
      { kind: "uncertain", actionId: "a1", recipientNumber: 1, lastEvidence: null },
      { kind: "uncertain", actionId: "a3", recipientNumber: 3, lastEvidence: null },
    ]);
    expect(goalWire.get.output.parse(view)).toEqual(view);
    expect(goalWire.create.output.parse(view)).toEqual(view);
    expect(goalWire.revise.output.parse(view)).toEqual(view);
    expect(goalWire.list.output.parse({ items: [view], nextCursor: null })).toEqual({
      items: [view],
      nextCursor: null,
    });
    expect(goalWire.get.output.parse({ unchanged: true })).toEqual({ unchanged: true });
    expect(
      goalWire.command.output.parse({ code: "replayed", revision: "2", phase: "paused" }),
    ).toEqual({ code: "replayed", revision: "2", phase: "paused" });
    expect(
      goalWire.answer.output.parse({ runId: "run-1", decision: "approve", pendingRevision: "3" }),
    ).toEqual({ runId: "run-1", decision: "approve", pendingRevision: "3" });
    expect(
      goalWire.review.output.parse({ actionId: "a1", resolution: "query", revision: "4" }),
    ).toEqual({ actionId: "a1", resolution: "query", revision: "4" });
    expect(goalWire.markRead.output.parse({ resultVersion: "2" })).toEqual({ resultVersion: "2" });
    const historyEntry = {
      at: "2026-12-24T10:00:00.000Z",
      step: "collect",
      reason: "source",
      evidenceRef: "receipt1",
    };
    expect(goalWire.history.output.parse({ items: [historyEntry], nextCursor: "c2" })).toEqual({
      items: [historyEntry],
      nextCursor: "c2",
    });

    for (const forged of [
      { ...view, internal: { trace: "fixture-trace" } },
      { ...view, ownerId: "u1" },
      { unchanged: false },
      { unchanged: true, title: "报价比较" },
    ]) {
      expect(() => goalWire.get.output.parse(forged)).toThrow(z.ZodError);
    }
    expect(() =>
      goalWire.command.output.parse({ code: "ok", revision: "2", phase: "paused" }),
    ).toThrow(z.ZodError);
    expect(() =>
      goalWire.command.output.parse({ code: "applied", revision: "0", phase: "paused" }),
    ).toThrow(z.ZodError);
    expect(() =>
      goalWire.answer.output.parse({ runId: "run-1", decision: "always", pendingRevision: "3" }),
    ).toThrow(z.ZodError);
  });
});
