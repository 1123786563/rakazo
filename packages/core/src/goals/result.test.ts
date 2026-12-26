import { describe, expect, it } from "vitest";
import type {
  GoalResultAccess,
  GoalResultAction,
  GoalResultDisplay,
  GoalResultState,
  GoalResultView,
} from "./result.js";
import { projectGoalResult } from "./result.js";

const budget = {
  unit: "USD",
  cap: "5000000",
  held: "2",
  spent: "8",
  unknownCalls: 0,
} satisfies GoalResultView["budget"];

/** The card's sample: a stored quote whose recipient accepted result version 2. */
const view = (fields: Partial<GoalResultView> = {}): GoalResultView => ({
  latestResult: { version: "2", title: "报价对比", artifactRef: "f1" },
  delivery: "accepted",
  budget,
  lastProgress: null,
  allowedCommands: ["review"],
  ...fields,
});
const allowed: GoalResultAccess = { canRead: true };
const revoked: GoalResultAccess = { canRead: false };
const kinds = (display: GoalResultDisplay | null): GoalResultAction["kind"][] =>
  (display?.actions ?? []).map((action) => action.kind);
const state = (display: GoalResultDisplay | null): GoalResultState | undefined => display?.state;

describe("goal result display", () => {
  it("tells an accepted result from a delivered one and shows its scoped open and costs", () => {
    const display = projectGoalResult(view(), allowed);

    expect(display).toEqual({
      version: "2",
      title: "报价对比",
      state: "accepted",
      lastProgress: null,
      cost: budget,
      actions: [{ kind: "open", version: "2", artifactRef: "f1" }],
    });
    // Accepted is not delivered: nothing in the model says so.
    expect(state(display)).not.toBe("confirmed");
  });

  it.each<GoalResultView["delivery"]>([null, "silent", "pending", "deferred", "sending"])(
    "keeps a saved quote that is not accepted yet (%s) on its own version",
    (delivery) => {
      const display = projectGoalResult(view({ delivery }), allowed);

      expect(display).toMatchObject({
        version: "2",
        state: "saved",
        cost: budget,
        actions: [{ kind: "open", version: "2", artifactRef: "f1" }],
      });
    },
  );

  it.each<[string, GoalResultView["delivery"], GoalResultState]>([
    ["accepted", "accepted", "accepted"],
    ["confirmed", "confirmed", "confirmed"],
    ["unknown", "uncertain", "unknown"],
    // A failed or cancelled send leaves the stored result in place.
    ["failed", "failed", "saved"],
    ["cancelled", "cancelled", "saved"],
  ])("shows the same result version 7 whether delivery is %s", (_, delivery, expected) => {
    const display = projectGoalResult(
      view({ delivery, latestResult: { version: "7", title: "日报", artifactRef: "f7" } }),
      allowed,
    );

    expect(display?.version).toBe("7");
    expect(state(display)).toBe(expected);
  });

  it("gives no open action or address once the artifact is revoked, and none without a grant", () => {
    for (const access of [revoked, undefined, null, {}]) {
      const display = projectGoalResult(view(), access);

      expect(kinds(display)).toEqual([]);
      expect(JSON.stringify(display)).not.toContain("f1");
      expect(display).toMatchObject({ version: "2", state: "accepted", cost: budget });
    }
  });

  it("offers a check instead of a silent resend for an unknown send, and no success marker", () => {
    const display = projectGoalResult(view({ delivery: "uncertain" }), allowed);

    expect(kinds(display)).toEqual(["open", "verify"]);
    expect(display?.actions[1]).toEqual({ kind: "verify", version: "2" });
    expect(state(display)).toBe("unknown");
    // The card's manual check: no read right and an unknown send.
    const blind = projectGoalResult(view({ delivery: "uncertain" }), revoked);
    expect(kinds(blind)).toEqual(["verify"]);
    expect(JSON.stringify(blind)).not.toContain("f1");
    expect(blind).not.toMatchObject({ state: "confirmed", delivered: expect.anything() });
  });

  it("does not offer verification when the server has not allowed review", () => {
    const display = projectGoalResult(
      view({ delivery: "uncertain", allowedCommands: ["pause"] }),
      revoked,
    );
    expect(display).toMatchObject({ version: "2", state: "unknown", actions: [] });
  });

  it("projects only public progress and precise budget fields", () => {
    const lastProgress = {
      summary: "已保存报价",
      at: "2026-12-26T00:00:00Z",
      internalId: "run-99",
    };
    const scopedBudget = {
      ...budget,
      spent: "9007199254740993",
      held: "2",
      unknownCalls: 3,
      payerRef: "internal-payer",
    };
    expect(projectGoalResult(view({ lastProgress, budget: scopedBudget }), allowed)).toMatchObject({
      lastProgress: { summary: lastProgress.summary, at: lastProgress.at },
      cost: { ...budget, spent: scopedBudget.spent, unknownCalls: 3 },
    });
    const display = projectGoalResult(view({ lastProgress, budget: scopedBudget }), allowed);
    expect(display?.lastProgress).not.toHaveProperty("internalId");
    expect(display?.cost).not.toHaveProperty("payerRef");
  });

  it("opens nothing for a result without an artifact", () => {
    const bare = { version: "3", title: "对比表", artifactRef: null };
    expect(kinds(projectGoalResult(view({ latestResult: bare }), allowed))).toEqual([]);
    expect(
      projectGoalResult(view({ latestResult: bare, delivery: "uncertain" }), allowed)?.actions,
    ).toEqual([{ kind: "verify", version: "3" }]);
  });

  it("has nothing to show before a result is stored or a view is reported", () => {
    expect(projectGoalResult(view({ latestResult: null, delivery: null }), allowed)).toBeNull();
    expect(projectGoalResult(undefined, allowed)).toBeNull();
    expect(projectGoalResult(null, allowed)).toBeNull();
  });

  it("passes the cost through as it stands, with unknown calls kept visible", () => {
    const unknown = { ...budget, unknownCalls: 3 };
    const display = projectGoalResult(view({ budget: unknown }), allowed);

    expect(display?.cost.spent).toBe("8");
    expect(display?.cost.held).toBe("2");
    expect(display?.cost.unit).toBe("USD");
    expect(display?.cost.unknownCalls).toBe(3);
  });
});
