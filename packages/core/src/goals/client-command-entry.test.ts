import type {
  ClientCommandIntent,
  ClientCommandPlan,
  ClientReply,
  ClientScope,
  ClientSettlement,
  GoalScope,
  GoalSnapshot,
  GoalSnapshotDecision,
  PendingClientCommand,
} from "@rakazo/core";
import { prepareClientCommand, settleClientCommand } from "@rakazo/core";
import { describe, expect, it } from "vitest";
import {
  prepareClientCommand as prepareImplementation,
  settleClientCommand as settleImplementation,
} from "./client-command.js";

const scope: ClientScope = ["server1", "u1", "s1"];
const otherAccount: ClientScope = ["server1", "u2", "s1"];
const pause: ClientCommandIntent = {
  goalId: "41d65634-4d33-40d6-882b-e658beac56ec",
  commandId: "451c1563-b4a7-4f4c-9ad5-a8b06c31144c",
  expectedRevision: "1",
  op: "pause",
};
const goalScope: GoalScope = [...scope, pause.goalId];
const snapshot: GoalSnapshot = { scope: goalScope, revision: "1" };

function pendingOf(plan: ClientCommandPlan): PendingClientCommand {
  if (plan.action === "refresh") throw new Error("expected a pending command");
  return plan.pending;
}

function requestOf(plan: ClientCommandPlan): ClientCommandIntent {
  if (plan.action === "refresh") throw new Error("expected a request");
  return plan.request;
}

describe("shared goal command strategy behind @rakazo/core", () => {
  it("is the E25 strategy itself, not a copy", () => {
    expect(prepareClientCommand).toBe(prepareImplementation);
    expect(settleClientCommand).toBe(settleImplementation);
  });

  it("sends the first submit and holds a frozen pending marker for its command id", () => {
    const plan: ClientCommandPlan = prepareClientCommand(scope, pause);
    expect(plan.action).toBe("send");
    expect(requestOf(plan).commandId).toBe(pause.commandId);
    expect(plan.pending).not.toBeNull();
    expect(Object.isFrozen(pendingOf(plan))).toBe(true);
    expect(Object.isFrozen(pendingOf(plan).request)).toBe(true);
  });

  it("replays while pending and keeps the first command id", () => {
    const plan: ClientCommandPlan = prepareClientCommand(scope, pause);
    const replay = prepareClientCommand(scope, { ...pause }, plan.pending);
    expect(replay.action).toBe("replay");
    expect(requestOf(replay).commandId).toBe(pause.commandId);
    expect(requestOf(replay)).toBe(pendingOf(plan).request);
  });

  it("asks for a read-back on a different intent or a different account while pending", () => {
    const plan: ClientCommandPlan = prepareClientCommand(scope, pause);
    const changed = prepareClientCommand(scope, { ...pause, op: "stop" }, plan.pending);
    expect(changed.action).toBe("refresh");
    expect(changed.pending).toBeNull();
    const elsewhere = prepareClientCommand(otherAccount, pause, plan.pending);
    expect(elsewhere.action).toBe("refresh");
    expect(elsewhere.pending).toBeNull();
  });

  it("settles the first receipt through the entry and accepts the reply's revision", () => {
    const plan: ClientCommandPlan = prepareClientCommand(scope, pause);
    const pending: PendingClientCommand = pendingOf(plan);
    const reply: ClientReply = { kind: "receipt", commandId: pause.commandId, revision: "2" };
    const settlement: ClientSettlement = settleClientCommand(goalScope, pending, reply, snapshot);
    expect(settlement.pending).toBeNull();
    expect(settlement.readBack).toBe(false);
    const decision: GoalSnapshotDecision | null = settlement.decision;
    expect(decision).toBe("accept");
  });

  it("asks for a read-back when the answer to the pending command is stale", () => {
    const plan: ClientCommandPlan = prepareClientCommand(scope, pause);
    const stale: ClientReply = { kind: "stale" };
    const settlement: ClientSettlement = settleClientCommand(
      goalScope,
      pendingOf(plan),
      stale,
      snapshot,
    );
    expect(settlement.pending).toBeNull();
    expect(settlement.readBack).toBe(true);
    expect(settlement.decision).toBeNull();
  });
});
