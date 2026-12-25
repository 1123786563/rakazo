import { describe, expect, it } from "vitest";
import { ZodError } from "zod";
import * as root from "../index.js";
import type { GoalAnswer, GoalDecision, GoalMarkRead, GoalReview } from "./decisions.js";
import { toGoalDecision } from "./decisions.js";

const approval = {
  goalId: "41d65634-4d33-40d6-882b-e658beac56ec",
  commandId: "451c1563-b4a7-4f4c-9ad5-a8b06c31144c",
  runId: "r1",
  messageId: "m1",
  actionId: "a1",
  approvalVersion: "2",
  previewDigest: "h1",
  decision: "approve",
};

const read = {
  goalId: approval.goalId,
  commandId: "0d9f4a62-1c3b-4e8d-9a70-5b2c8f1e6a31",
  resultVersion: "3",
};

const check = {
  goalId: approval.goalId,
  commandId: "7c1e2b90-3d4a-4f6b-8a95-c2d7e9f0b123",
  expectedRevision: "3",
  actionId: "a1",
  resolution: "verify",
  evidenceRef: "receipt1",
};

function answerOf(intent: unknown): GoalAnswer {
  const decision: GoalDecision = toGoalDecision(intent);
  if (decision.kind !== "answer") throw new Error("expected an answer");
  return decision;
}

function reviewOf(intent: unknown): GoalReview {
  const decision: GoalDecision = toGoalDecision(intent);
  if (decision.kind !== "review") throw new Error("expected a review");
  return decision;
}

function readOf(intent: unknown): GoalMarkRead {
  const decision: GoalDecision = toGoalDecision(intent);
  if (decision.kind !== "markRead") throw new Error("expected a markRead");
  return decision;
}

describe("turning an intent into a goal decision", () => {
  it("maps an approval to an answer that keeps the card binding and the decision", () => {
    const first = answerOf(approval);
    expect(first).toEqual({ kind: "answer", ...approval });
    expect(answerOf(structuredClone(approval))).toEqual(first);
    expect(answerOf({ ...approval, decision: "deny" })).toEqual({
      kind: "answer",
      ...approval,
      decision: "deny",
    });
    expect(Object.keys(first).sort()).toEqual([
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
  });

  it("maps a read receipt to markRead with only the command, the goal and the result version", () => {
    const marked = readOf(read);
    expect(marked).toEqual({ kind: "markRead", ...read });
    expect(Object.keys(marked).sort()).toEqual(["commandId", "goalId", "kind", "resultVersion"]);
    expect(readOf(structuredClone(read))).toEqual(marked);
    expect(() => toGoalDecision({ goalId: read.goalId, commandId: read.commandId })).toThrow(
      ZodError,
    );
  });

  it("maps a check to a review that never carries an approval", () => {
    const verified = reviewOf(check);
    expect(verified).toEqual({ kind: "review", ...check });
    expect(Object.keys(verified).sort()).toEqual([
      "actionId",
      "commandId",
      "evidenceRef",
      "expectedRevision",
      "goalId",
      "kind",
      "resolution",
    ]);
    const query = reviewOf({ ...check, resolution: "query", evidenceRef: undefined });
    expect(query).toEqual({
      kind: "review",
      goalId: check.goalId,
      commandId: check.commandId,
      expectedRevision: "3",
      actionId: "a1",
      resolution: "query",
    });
    expect("evidenceRef" in query).toBe(false);
    for (const review of [verified, query]) {
      expect(review).not.toHaveProperty("decision");
      expect(review).not.toHaveProperty("approvalVersion");
      expect(review).not.toHaveProperty("previewDigest");
    }
  });

  it("refuses an approval without its preview digest or without any part of the card binding", () => {
    const without = (field: string) => {
      const intent = { ...approval } as Record<string, unknown>;
      delete intent[field];
      return intent;
    };
    for (const field of [
      "previewDigest",
      "runId",
      "messageId",
      "actionId",
      "approvalVersion",
      "decision",
    ]) {
      expect(() => toGoalDecision(without(field)), field).toThrow(ZodError);
    }
    expect(() => toGoalDecision({ ...approval, previewDigest: "" })).toThrow(ZodError);
    expect(() => toGoalDecision({ ...approval, runId: "" })).toThrow(ZodError);
    expect(() => toGoalDecision({ ...approval, actionId: "" })).toThrow(ZodError);
    expect(() => toGoalDecision({ ...approval, runId: "r\u0000" })).toThrow(ZodError);
  });

  it("refuses approval fields riding on a read receipt", () => {
    for (const riding of [
      { decision: "approve" },
      { decision: "deny" },
      { runId: "r1" },
      { actionId: "a1" },
      { approvalVersion: "2" },
      { previewDigest: "h1" },
      { resolution: "verify" },
    ]) {
      expect(() => readOf({ ...read, ...riding })).toThrow(ZodError);
    }
    expect(() => answerOf({ ...approval, resultVersion: "3" })).toThrow(ZodError);
    expect(() => reviewOf({ ...check, decision: "approve" })).toThrow(ZodError);
  });

  it("refuses a review that asks to resend, claims success or verifies without evidence", () => {
    for (const resolution of ["resend", "approve", "sent", "success", "Verify", ""]) {
      expect(() => toGoalDecision({ ...check, resolution }), resolution).toThrow(ZodError);
    }
    expect(() => toGoalDecision({ ...check, resend: true })).toThrow(ZodError);
    expect(() => toGoalDecision({ ...check, retry: true })).toThrow(ZodError);
    for (const field of ["expectedRevision", "actionId", "resolution", "evidenceRef"]) {
      const intent = { ...check } as Record<string, unknown>;
      delete intent[field];
      expect(() => toGoalDecision(intent), field).toThrow(ZodError);
    }
    expect(() => toGoalDecision({ ...check, evidenceRef: "" })).toThrow(ZodError);
    expect(() => toGoalDecision({ ...check, evidenceRef: "r\u0000" })).toThrow(ZodError);
    const query = { ...check, resolution: "query" } as Record<string, unknown>;
    delete query.evidenceRef;
    expect(reviewOf(query).resolution).toBe("query");
  });

  it("keeps an ordinary clarification from granting anything", () => {
    for (const decision of ["clarify", "always", "allow", "approved"]) {
      expect(() => toGoalDecision({ ...approval, decision }), decision).toThrow(ZodError);
    }
    for (const extra of [
      { answer: "用第二份报价" },
      { preview: "报告正文" },
      { args: { units: 2 } },
    ]) {
      expect(() => toGoalDecision({ ...approval, ...extra })).toThrow(ZodError);
    }
  });

  it("keeps versions exact positive 64-bit decimals and the goal and command ids real", () => {
    for (const version of [
      "0",
      "9223372036854775808",
      "-1",
      "01",
      "1.0",
      "",
      "1\n2",
      "\uff11",
      "+1",
      2,
      null,
    ]) {
      expect(() => answerOf({ ...approval, approvalVersion: version }), String(version)).toThrow(
        ZodError,
      );
      expect(() => readOf({ ...read, resultVersion: version }), String(version)).toThrow(ZodError);
      expect(() => reviewOf({ ...check, expectedRevision: version }), String(version)).toThrow(
        ZodError,
      );
    }
    expect(answerOf({ ...approval, approvalVersion: "9007199254740993" }).approvalVersion).toBe(
      "9007199254740993",
    );
    expect(readOf({ ...read, resultVersion: "9223372036854775807" }).resultVersion).toBe(
      "9223372036854775807",
    );
    expect(reviewOf({ ...check, expectedRevision: "9007199254740993" }).expectedRevision).toBe(
      "9007199254740993",
    );
    for (const intent of [
      { ...approval, goalId: "goal-1" },
      { ...approval, commandId: "cmd-1" },
      { ...read, goalId: "" },
    ]) {
      expect(() => toGoalDecision(intent)).toThrow(ZodError);
    }
  });

  it("leaves the intent as the caller wrote it and offers the converter at the package root", () => {
    const intent = structuredClone(approval);
    const before = structuredClone(intent);
    expect(toGoalDecision(intent)).toEqual({ kind: "answer", ...approval });
    expect(intent).toEqual(before);
    for (const notAnIntent of [
      null,
      undefined,
      "approve",
      1,
      [],
      {},
      { goalId: approval.goalId },
    ]) {
      expect(() => toGoalDecision(notAnIntent)).toThrow(ZodError);
    }
    expect(Object.keys(root)).toContain("toGoalDecision");
    expect(root.toGoalDecision(read)).toEqual({ kind: "markRead", ...read });
  });
});
