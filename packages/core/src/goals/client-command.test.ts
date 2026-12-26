import { describe, expect, it } from "vitest";
import type {
  ClientCommandIntent,
  ClientCommandPlan,
  ClientReply,
  ClientScope,
  ClientSettlement,
  PendingClientCommand,
} from "./client-command.js";
import { prepareClientCommand, settleClientCommand } from "./client-command.js";
import type { GoalScope, GoalSnapshot } from "./revision.js";

const scope: ClientScope = ["server1", "u1", "s1"];
const otherAccount: ClientScope = ["server1", "u2", "s1"];
const otherServer: ClientScope = ["server2", "u1", "s1"];

const pause: ClientCommandIntent = {
  goalId: "41d65634-4d33-40d6-882b-e658beac56ec",
  commandId: "451c1563-b4a7-4f4c-9ad5-a8b06c31144c",
  expectedRevision: "1",
  op: "pause",
};
const laterCommand = "0d9f4a62-1c3b-4e8d-9a70-5b2c8f1e6a31";
const goalScope: GoalScope = [...scope, pause.goalId];

const held = (revision: string, at: GoalScope = goalScope): GoalSnapshot => ({
  scope: at,
  revision,
});
const receipt = (revision: string, commandId = pause.commandId) => ({
  kind: "receipt" as const,
  commandId,
  revision,
});

function pendingOf(plan: ClientCommandPlan): PendingClientCommand {
  if (plan.action === "refresh") throw new Error("expected a pending command");
  return plan.pending;
}

function requestOf(plan: ClientCommandPlan): ClientCommandIntent {
  if (plan.action === "refresh") throw new Error("expected a request");
  return plan.request;
}

describe("preparing a goal command on a client", () => {
  it("sends a new intent and keeps a frozen copy of exactly what it sent", () => {
    const live: ClientCommandIntent = {
      ...pause,
      op: "revise",
      previewDigest: "h1",
      patch: { instruction: "跟踪四份报价", schedule: null },
    };
    const plan = prepareClientCommand(scope, live);

    expect(plan.action).toBe("send");
    expect(requestOf(plan)).toEqual(live);
    expect(requestOf(plan).commandId).toBe(pause.commandId);
    expect(pendingOf(plan).request).toBe(requestOf(plan));
    expect(pendingOf(plan).scope).toEqual(scope);
    expect(prepareClientCommand(scope, pause, null).action).toBe("send");

    (live as Record<string, unknown>).op = "stop";
    (live.patch as Record<string, unknown>).instruction = "改主意";
    expect(requestOf(plan).op).toBe("revise");
    expect(requestOf(plan)).toEqual({
      ...pause,
      op: "revise",
      previewDigest: "h1",
      patch: { instruction: "跟踪四份报价", schedule: null },
    });
    expect(Object.isFrozen(requestOf(plan))).toBe(true);
    expect(Object.isFrozen(requestOf(plan).patch)).toBe(true);
    expect(Object.isFrozen(pendingOf(plan))).toBe(true);
    expect(Object.isFrozen(pendingOf(plan).scope)).toBe(true);
  });

  it("replays the identical command when the reply to a pause was lost", () => {
    const first = prepareClientCommand(scope, pause);
    const shuffled: ClientCommandIntent = {
      op: "pause",
      expectedRevision: "1",
      commandId: pause.commandId,
      goalId: pause.goalId,
    };

    const retry = prepareClientCommand(scope, shuffled, pendingOf(first));
    expect(retry.action).toBe("replay");
    expect(requestOf(retry)).toBe(requestOf(first));
    expect(requestOf(retry).commandId).toBe(pause.commandId);
    expect(requestOf(retry)).toEqual(requestOf(first));
    expect(pendingOf(retry)).toBe(pendingOf(first));

    const again = prepareClientCommand(scope, pause, pendingOf(retry));
    expect(again.action).toBe("replay");
    expect(requestOf(again).commandId).toBe(pause.commandId);
    expect(
      prepareClientCommand(scope, { ...pause, previewDigest: undefined }, pendingOf(again)).action,
    ).toBe("replay");
  });

  it("refuses to replay a pending command for another account or server", () => {
    const first = prepareClientCommand(scope, pause);

    for (const elsewhere of [otherAccount, otherServer]) {
      const plan = prepareClientCommand(elsewhere, pause, pendingOf(first));
      expect(plan).toEqual({ action: "refresh", pending: null });
    }
    expect(prepareClientCommand(otherAccount, pause, pendingOf(first)).action).toBe("refresh");
  });

  it("refuses to reuse the command id when the intent, its revision or its preview changes", () => {
    const first = prepareClientCommand(scope, pause);
    const pending = pendingOf(first);
    const changed: ClientCommandIntent[] = [
      { ...pause, op: "stop" },
      { ...pause, expectedRevision: "2" },
      { ...pause, commandId: laterCommand },
      { ...pause, goalId: "6f0f4a8e-6a1b-4c4f-9d28-2a6e7c1b9d55" },
      { ...pause, previewDigest: "h1" },
      { ...pause, op: "revise", patch: { schedule: null } },
    ];
    for (const intent of changed) {
      expect(prepareClientCommand(scope, intent, pending), JSON.stringify(intent)).toEqual({
        action: "refresh",
        pending: null,
      });
    }

    const withPreview: ClientCommandIntent = { ...pause, op: "revise", previewDigest: "h1" };
    const waiting = pendingOf(prepareClientCommand(scope, withPreview));
    expect(prepareClientCommand(scope, { ...withPreview, previewDigest: "h2" }, waiting)).toEqual({
      action: "refresh",
      pending: null,
    });
    expect(
      prepareClientCommand(scope, { ...withPreview, patch: { at: "08:00" } }, waiting).action,
    ).toBe("refresh");
    expect(prepareClientCommand(scope, { ...withPreview }, waiting).action).toBe("replay");
  });

  it("clears the pending marker on the first receipt and sends the next intent afresh", () => {
    const first = prepareClientCommand(scope, pause);
    const settled = settleClientCommand(goalScope, pendingOf(first), receipt("2"), held("1"));

    expect(settled).toEqual({ pending: null, readBack: false, decision: "accept" });
    expect(
      prepareClientCommand(
        scope,
        { ...pause, commandId: laterCommand, expectedRevision: "2" },
        settled.pending,
      ).action,
    ).toBe("send");
    expect(prepareClientCommand(scope, pause, settled.pending).action).toBe("send");
  });

  it("never lets an older receipt or a late reply roll the projection back", () => {
    const first = prepareClientCommand(scope, pause);
    const pending = pendingOf(first);

    expect(settleClientCommand(goalScope, pending, receipt("2"), held("3"))).toEqual({
      pending: null,
      readBack: false,
      decision: "discard",
    });
    expect(settleClientCommand(goalScope, null, receipt("2"), held("3"))).toEqual({
      pending: null,
      readBack: false,
      decision: "discard",
    });
    const orphan: ClientSettlement = settleClientCommand(goalScope, null, receipt("2"), null);
    expect(orphan).toEqual({ pending: null, readBack: false, decision: "discard" });
    expect(settleClientCommand(goalScope, pending, receipt("2"), held("2"))).toEqual({
      pending: null,
      readBack: false,
      decision: "discard",
    });
    expect(settleClientCommand(goalScope, pending, receipt("4"), held("3"))).toEqual({
      pending: null,
      readBack: false,
      decision: "accept",
    });

    const newer = prepareClientCommand(scope, { ...pause, commandId: laterCommand });
    expect(
      settleClientCommand(goalScope, pendingOf(newer), receipt("4", pause.commandId), held("1")),
    ).toEqual({
      pending: pendingOf(newer),
      readBack: false,
      decision: "discard",
    });
  });

  it("treats a stale answer as a read-back request and clears the marker", () => {
    const first = prepareClientCommand(scope, pause);
    const stale: ClientReply = { kind: "stale" };

    expect(settleClientCommand(goalScope, pendingOf(first), stale, held("1"))).toEqual({
      pending: null,
      readBack: true,
      decision: null,
    });
    expect(settleClientCommand(goalScope, null, stale, held("1"))).toEqual({
      pending: null,
      readBack: true,
      decision: null,
    });
    expect(prepareClientCommand(scope, pause, null).action).toBe("send");
  });

  it("drops a receipt for another account's pending instead of applying it", () => {
    const first = prepareClientCommand(scope, pause);
    const otherGoalScope: GoalScope = [...otherAccount, pause.goalId];

    expect(settleClientCommand(otherGoalScope, pendingOf(first), receipt("2"), null)).toEqual({
      pending: null,
      readBack: false,
      decision: "discard",
    });
    expect(
      settleClientCommand(
        otherGoalScope,
        pendingOf(first),
        receipt("2"),
        held("5", otherGoalScope),
      ),
    ).toEqual({ pending: null, readBack: false, decision: "discard" });
  });

  it("leaves the caller's intent and scope untouched", () => {
    const live: ClientCommandIntent = { ...pause, op: "revise", patch: { instruction: "x" } };
    const before = structuredClone(live);
    const scopeBefore = [...scope];
    const plan = prepareClientCommand(scope, live);
    prepareClientCommand(scope, { ...live, op: "stop" }, pendingOf(plan));

    expect(live).toEqual(before);
    expect(scope).toEqual(scopeBefore);
    expect(plan.action).toBe("send");
  });
});
