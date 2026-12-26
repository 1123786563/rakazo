import { describe, expect, it } from "vitest";
import type {
  GoalActionDecision,
  GoalActionPolicy,
  GoalActionReason,
  GoalActionResult,
  GoalActionScope,
} from "./permission.js";
import { decideGoalAction, decideGoalActions } from "./permission.js";

/** The synthetic scenario from TASK-0004 section 6. */
const scenario = {
  goal: ["read", "write"],
  member: ["read", "write"],
  connection: ["read", "write"],
  tool: ["read", "write"],
  confirm: ["write"],
  request: "read",
} as const;

const fullScope = (overrides: Partial<GoalActionScope> = {}): GoalActionScope => ({
  goal: scenario.goal,
  member: scenario.member,
  connection: scenario.connection,
  tool: scenario.tool,
  ...overrides,
});

const allow = (reason: GoalActionReason = "allowed"): GoalActionResult => ({
  decision: "allow",
  reason,
});
const approval = (): GoalActionResult => ({
  decision: "approval",
  reason: "confirmation_required",
});
const deny = (reason: GoalActionReason): GoalActionResult => ({ decision: "deny", reason });

describe("decideGoalAction", () => {
  it("maps the section 6 scenario onto scope, capability and policy", () => {
    expect(decideGoalAction(fullScope(), scenario.request, { confirm: scenario.confirm })).toEqual(
      allow(),
    );
  });

  it("allows a read when only reading is delegated and the current connection can read", () => {
    const scope = fullScope({ goal: ["read"], member: ["read"], connection: ["read"] });
    expect(decideGoalAction(scope, "read", { confirm: ["write"] })).toEqual(allow());
  });

  it("asks a person for an authorized write that is listed in confirm", () => {
    expect(decideGoalAction(fullScope(), "write", { confirm: scenario.confirm })).toEqual(
      approval(),
    );
  });

  it("denies a write after the connection is revoked while the prior approval stays on record", () => {
    const policy: GoalActionPolicy = { approved: ["write"] };
    // Before the fault the recorded approval lets the write run.
    expect(decideGoalAction(fullScope(), "write", policy)).toEqual(allow("approved"));
    // Only the connection's capabilities change; the approval is untouched.
    expect(decideGoalAction(fullScope({ connection: [] }), "write", policy)).toEqual(
      deny("connection_revoked"),
    );
  });

  it("denies an action missing from a connection that is still connected", () => {
    expect(
      decideGoalAction(fullScope({ connection: ["read"] }), "write", {
        confirm: ["write"],
        approved: ["write"],
      }),
    ).toEqual(deny("connection_not_authorized"));
  });

  it.each([
    { party: "goal", reason: "not_delegated" },
    { party: "member", reason: "member_not_authorized" },
    { party: "connection", reason: "connection_revoked" },
    { party: "tool", reason: "tool_not_allowed" },
  ] as const)("denies a known capability when the $party capability set is empty", (row) => {
    expect(decideGoalAction(fullScope({ [row.party]: [] }), "read", {})).toEqual(deny(row.reason));
  });

  it.each([
    { party: "goal", reason: "not_delegated" },
    { party: "member", reason: "member_not_authorized" },
    { party: "connection", reason: "connection_not_authorized" },
    { party: "tool", reason: "tool_not_allowed" },
  ] as const)(
    "denies write when only $party grants read, with confirmation pending and approval on record",
    (row) => {
      expect(
        decideGoalAction(fullScope({ [row.party]: ["read"] }), "write", {
          confirm: ["write"],
          approved: ["write"],
        }),
      ).toEqual(deny(row.reason));
    },
  );

  it.each(["teleport", "__proto__", "constructor", "toString", ""])(
    "denies the unknown capability %j and names that reason",
    (capability) => {
      expect(decideGoalAction(fullScope(), capability, {})).toEqual(deny("unknown_capability"));
      expect(decideGoalAction(fullScope(), capability, { approved: [capability] })).toEqual(
        deny("unknown_capability"),
      );
    },
  );

  it("never lets confirmation or a prior approval grant an action the goal does not delegate", () => {
    expect(
      decideGoalAction(fullScope({ goal: ["read"] }), "write", {
        confirm: ["write"],
        approved: ["write"],
      }),
    ).toEqual(deny("not_delegated"));
  });

  it("keeps mandatory confirmation ahead of a prior approval for the same action", () => {
    expect(
      decideGoalAction(fullScope(), "write", { confirm: ["write"], approved: ["write"] }),
    ).toEqual(approval());
  });

  it("applies a prior approval to the action it names and to no other action", () => {
    const policy: GoalActionPolicy = { confirm: ["write"], approved: ["read"] };
    expect(decideGoalAction(fullScope(), "read", policy)).toEqual(allow("approved"));
    expect(decideGoalAction(fullScope(), "write", policy)).toEqual(approval());
  });

  it("lets an explicit deny win over delegation, capabilities, confirmation and approval", () => {
    expect(
      decideGoalAction(fullScope(), "write", {
        deny: ["write"],
        confirm: ["write"],
        approved: ["write"],
      }),
    ).toEqual(deny("explicit_deny"));
  });

  it("is not relaxed by never-ask or review-model flags carried inside a policy object", () => {
    const bypassFlags = { mode: "never", skipApprovals: true, judge: "pass", autoReview: "allow" };
    const policy: GoalActionPolicy = { confirm: ["write"], approved: ["write"], ...bypassFlags };
    expect(decideGoalAction(fullScope(), "write", policy)).toEqual(approval());
    expect(decideGoalAction(fullScope({ connection: [] }), "read", policy)).toEqual(
      deny("connection_revoked"),
    );
    expect(decideGoalAction(fullScope(), "teleport", policy)).toEqual(deny("unknown_capability"));
  });

  it("allows a capability only when all four capability sets contain it", () => {
    const sets: readonly (readonly string[])[] = [["read", "write"], ["write"], ["read"]];
    for (const goal of sets)
      for (const member of sets)
        for (const connection of sets)
          for (const tool of sets) {
            const decision = decideGoalAction({ goal, member, connection, tool }, "write", {});
            const granted = [goal, member, connection, tool].every((set) => set.includes("write"));
            expect(decision.decision).toBe(granted ? "allow" : "deny");
          }
  });

  it("never reaches a more permissive decision on a narrowed scope", () => {
    const strictness: Record<GoalActionDecision, number> = { allow: 0, approval: 1, deny: 2 };
    const policy: GoalActionPolicy = { confirm: ["write"], approved: ["write"] };
    for (const party of ["goal", "member", "connection", "tool"] as const)
      for (const narrowedSet of [["read"], []] as const)
        for (const capability of ["read", "write"]) {
          const wider = decideGoalAction(fullScope(), capability, policy).decision;
          const narrowed = decideGoalAction(
            fullScope({ [party]: narrowedSet }),
            capability,
            policy,
          ).decision;
          expect(strictness[narrowed]).toBeGreaterThanOrEqual(strictness[wider]);
        }
  });

  it("leaves frozen inputs intact and returns a fresh result on every call", () => {
    const scope: GoalActionScope = Object.freeze({
      goal: Object.freeze(["read", "write"]),
      member: Object.freeze(["read", "write"]),
      connection: Object.freeze(["read", "write"]),
      tool: Object.freeze(["read", "write"]),
    });
    const policy: GoalActionPolicy = Object.freeze({ confirm: Object.freeze(["write"]) });
    const first = decideGoalAction(scope, "write", policy);
    const second = decideGoalAction(scope, "write", policy);
    expect(first).toEqual(approval());
    expect(second).not.toBe(first);
    expect(second).toEqual(approval());
  });
});

describe("decideGoalActions", () => {
  const policy: GoalActionPolicy = { confirm: ["write"] };

  it("takes deny over approval and allow when the actions are mixed", () => {
    expect(decideGoalActions(fullScope(), ["read", "write"], policy)).toEqual(approval());
    expect(decideGoalActions(fullScope(), ["read", "write", "teleport"], policy)).toEqual(
      deny("unknown_capability"),
    );
  });

  it("denies a batch once the connection is revoked, even for an approved write", () => {
    expect(
      decideGoalActions(fullScope({ connection: [] }), ["read", "write"], { approved: ["write"] }),
    ).toEqual(deny("connection_revoked"));
  });

  it("allows a batch only when every capability is allowed and says why", () => {
    expect(decideGoalActions(fullScope(), ["read"], { approved: ["read"] })).toEqual(
      allow("approved"),
    );
    expect(decideGoalActions(fullScope(), ["read", "write"], { approved: ["read"] })).toEqual(
      allow(),
    );
  });

  it("does not allow an empty batch", () => {
    expect(decideGoalActions(fullScope(), [], policy)).toEqual(deny("empty_batch"));
  });
});
