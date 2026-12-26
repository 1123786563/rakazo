import {
  approvalModeFromPreference,
  planActionGate,
  toolRequiresExplicitApproval,
} from "@rakazo/core";
import { describe, expect, it, vi } from "vitest";
import type { RunContext } from "../assembly/run-context.js";
import { refusalCode } from "../turn/tool-refusal.js";
import type { ToolRequest } from "./run-tool-request.js";
import type { GoalToolScope, ToolGateOutcome } from "./run-tools.js";
import {
  currentGoalToolScope,
  gateToolCallUnderGoal,
  goalAskPreference,
  narrowGoalToolScope,
  prepareToolRequest,
  runWithGoalToolScope,
} from "./run-tools.js";

const HELPER_EXECUTION = JSON.stringify(["pi-tool", "helper-1", "c1"]);
const MAIN_EXECUTION = JSON.stringify(["pi-tool", "main", "c1"]);

function toolRequest(name: string, args = {}): ToolRequest {
  return { name, args, heldForApproval: false, ignoresAllowRules: false } as ToolRequest;
}

/** A run with the given approval preference; its rule loader only shows that it survives. */
function runContextWith(enabled: boolean, skipApprovals: boolean): RunContext {
  return {
    trust: {
      loadApprovalRules: async () => [],
      loadAutoReviewPreference: async () => ({ enabled, skipApprovals }),
      searchResultUrls: new Set<string>(),
    },
  } as unknown as RunContext;
}
const runContext = runContextWith(true, false);

function allowingGate(request: ToolRequest) {
  const outcome = { call: { name: request.name, args: request.args } } as ToolGateOutcome;
  return { outcome, gate: vi.fn(async () => outcome) };
}

/** The task book's §6 scenario, with plain action names. */
const taskBookScope: GoalToolScope = {
  allowed: ["read"],
  requiresApproval: ["send"],
  disabled: ["delete"],
};

describe("prepareToolRequest", () => {
  it.each([
    ["read", { outcome: "execute" }],
    ["send", { outcome: "ask", action: "send" }],
    ["delete", { outcome: "deny", reason: "explicit_deny" }],
  ])("decides the task book's %s action: %j", (action, expected) => {
    expect(prepareToolRequest(taskBookScope, { actions: [action], child: false })).toEqual(
      expected,
    );
  });

  it.each([
    ["delete", { outcome: "deny", reason: "explicit_deny" }],
    ["read", { outcome: "execute" }],
    ["send", { outcome: "deny", reason: "unknown_capability" }],
  ])("decides a helper's %s action without handing it anything to ask: %j", (action, expected) => {
    expect(prepareToolRequest(taskBookScope, { actions: [action], child: true })).toEqual(expected);
  });

  it("refuses an action the scope does not name", () => {
    expect(prepareToolRequest(taskBookScope, { actions: ["write"], child: false })).toEqual({
      outcome: "deny",
      reason: "unknown_capability",
    });
  });

  it("keeps an action listed both ways behind the person's answer, also for a helper", () => {
    const bothWays = { allowed: ["read", "send"], requiresApproval: ["send"], disabled: [] };
    expect(prepareToolRequest(bothWays, { actions: ["send"], child: false })).toEqual({
      outcome: "ask",
      action: "send",
    });
    expect(narrowGoalToolScope(bothWays).allowed).toEqual(["read"]);
    expect(prepareToolRequest(bothWays, { actions: ["send"], child: true })).toEqual({
      outcome: "deny",
      reason: "unknown_capability",
    });
  });

  it("narrows a scope to at most its parent and never widens it", () => {
    const narrowed = narrowGoalToolScope(taskBookScope, { allowed: ["read", "delete"] });
    expect(narrowed).toEqual({ allowed: ["read"], requiresApproval: [], disabled: ["delete"] });
    expect(prepareToolRequest(narrowed, { actions: ["delete"], child: false })).toEqual({
      outcome: "deny",
      reason: "explicit_deny",
    });
    expect(prepareToolRequest(narrowed, { actions: ["read"], child: false })).toEqual({
      outcome: "execute",
    });

    const refusedRead = narrowGoalToolScope(taskBookScope, { disabled: ["read"] });
    expect(prepareToolRequest(refusedRead, { actions: ["read"], child: false })).toEqual({
      outcome: "deny",
      reason: "explicit_deny",
    });

    expect(taskBookScope).toEqual({
      allowed: ["read"],
      requiresApproval: ["send"],
      disabled: ["delete"],
    });
  });
});

describe("goalAskPreference", () => {
  it("reads Auto as Ask, so the gate asks a person instead of letting a review answer", () => {
    expect(goalAskPreference({ enabled: true, skipApprovals: false })).toEqual({
      enabled: false,
      skipApprovals: false,
    });
  });

  it.each([
    ["Ask", { enabled: false, skipApprovals: false }],
    ["Never ask", { enabled: true, skipApprovals: true }],
  ])("leaves %s as the owner set it", (_label, saved) => {
    expect(goalAskPreference(saved)).toBe(saved);
  });
});

describe("goal tool scope boundaries", () => {
  it("uses the strictest decision in a batch and names the action that needs approval", () => {
    expect(
      prepareToolRequest(taskBookScope, { actions: ["read", "send", "delete"], child: false }),
    ).toEqual({ outcome: "deny", reason: "explicit_deny" });
    expect(prepareToolRequest(taskBookScope, { actions: ["read", "send"], child: false })).toEqual({
      outcome: "ask",
      action: "send",
    });
  });

  it("leaves the scope and narrowing input arrays intact", () => {
    const parent = { allowed: ["read", "list"], requiresApproval: ["send"], disabled: ["delete"] };
    const requested = { allowed: ["read", "write"], disabled: ["list"] };

    narrowGoalToolScope(parent, requested);

    expect(parent).toEqual({
      allowed: ["read", "list"],
      requiresApproval: ["send"],
      disabled: ["delete"],
    });
    expect(requested).toEqual({ allowed: ["read", "write"], disabled: ["list"] });
  });

  it("keeps a nested binding at most as wide as the outer scope and never lifts its asks", async () => {
    const request = toolRequest("read");
    const { outcome, gate } = allowingGate(request);
    const wider = {
      allowed: ["read", "delete"],
      requiresApproval: ["send"],
      disabled: [],
    };

    const result = await runWithGoalToolScope(taskBookScope, async () => {
      const nested = currentGoalToolScope();
      await runWithGoalToolScope(wider, async () => {
        expect(currentGoalToolScope()).toEqual({
          allowed: ["read"],
          requiresApproval: ["send"],
          disabled: ["delete"],
        });
        const deleted = toolRequest("delete");
        const refused = await gateToolCallUnderGoal(
          runContext,
          deleted,
          MAIN_EXECUTION,
          allowingGate(deleted).gate,
        );
        expect(refusalCode("result" in refused ? refused.result : undefined)).toBe(
          "goal_action_denied",
        );

        const sent = toolRequest("send");
        const asked = await gateToolCallUnderGoal(
          runContext,
          sent,
          MAIN_EXECUTION,
          allowingGate(sent).gate,
        );
        expect(refusalCode("result" in asked ? asked.result : undefined)).toBe(
          "goal_action_needs_approval",
        );
        expect(sent.heldForApproval).toBe(true);
      });
      expect(nested).toEqual(taskBookScope);
      return gateToolCallUnderGoal(runContext, request, MAIN_EXECUTION, gate);
    });

    expect(result).toBe(outcome);
    expect(gate).toHaveBeenCalledTimes(1);
  });

  it("keeps an approval a nested binding adds: the main run asks and a helper is refused", async () => {
    const parent = { allowed: ["read"], requiresApproval: [], disabled: [] };
    const nested = { allowed: ["read"], requiresApproval: ["read"], disabled: [] };
    const main = toolRequest("read");
    const helper = toolRequest("read");
    const held = { result: { error: "Waiting for the owner's answer." } };

    await runWithGoalToolScope(parent, async () => {
      await runWithGoalToolScope(nested, async () => {
        const bound = currentGoalToolScope();
        expect(bound).toEqual({ allowed: [], requiresApproval: ["read"], disabled: [] });
        expect(prepareToolRequest(bound!, { actions: ["read"], child: true })).toEqual({
          outcome: "deny",
          reason: "unknown_capability",
        });

        const asking = vi.fn(async () => held);
        expect(await gateToolCallUnderGoal(runContext, main, MAIN_EXECUTION, asking)).toBe(held);
        expect(main.heldForApproval).toBe(true);

        const helperGate = allowingGate(helper);
        const refused = await gateToolCallUnderGoal(
          runContext,
          helper,
          HELPER_EXECUTION,
          helperGate.gate,
        );
        expect(refusalCode("result" in refused ? refused.result : undefined)).toBe(
          "goal_action_denied",
        );
        expect(helperGate.gate).not.toHaveBeenCalled();
      });
      expect(currentGoalToolScope()).toEqual(parent);
    });
  });

  it("binds its own copies of the lists, so later changes to the caller's arrays do not reach it", async () => {
    const allowed = ["read"];
    const disabled: string[] = [];
    const scope = { allowed, requiresApproval: [], disabled };

    const result = await runWithGoalToolScope(scope, async () => {
      allowed.push("delete");
      disabled.push("read");
      const read = toolRequest("read");
      const deleteCall = toolRequest("delete");
      const refusing = { gate: vi.fn(async () => ({ result: { error: "not reached" } })) };
      expect(
        await gateToolCallUnderGoal(runContext, read, MAIN_EXECUTION, allowingGate(read).gate),
      ).toHaveProperty("call");
      const refused = await gateToolCallUnderGoal(
        runContext,
        deleteCall,
        MAIN_EXECUTION,
        refusing.gate,
      );
      expect(refusalCode("result" in refused ? refused.result : undefined)).toBe(
        "goal_action_denied",
      );
      expect(refusing.gate).not.toHaveBeenCalled();
      expect(scope).toEqual({
        allowed: ["read", "delete"],
        requiresApproval: [],
        disabled: ["read"],
      });
    });

    expect(result).toBeUndefined();
  });

  it("keeps overlapping asynchronous goal scopes isolated", async () => {
    const otherScope = narrowGoalToolScope(taskBookScope, { allowed: [] });
    const first = runWithGoalToolScope(taskBookScope, async () => {
      await Promise.resolve();
      expect(currentGoalToolScope()).toEqual(taskBookScope);
    });
    const second = runWithGoalToolScope(otherScope, async () => {
      await Promise.resolve();
      expect(currentGoalToolScope()).toEqual(otherScope);
    });
    expect(currentGoalToolScope()).toBeUndefined();
    await Promise.all([first, second]);
  });
});

describe("gateToolCallUnderGoal", () => {
  it("passes an allowed read through the gate once without holding it", async () => {
    const request = toolRequest("read", { id: "r-1" });
    const { outcome, gate } = allowingGate(request);

    const result = await runWithGoalToolScope(taskBookScope, () =>
      gateToolCallUnderGoal(runContext, request, MAIN_EXECUTION, gate),
    );

    expect(result).toBe(outcome);
    expect(gate).toHaveBeenCalledTimes(1);
    expect(request.heldForApproval).toBe(false);
  });

  it("holds the exact approval request before calling the gate and returns its result", async () => {
    const args = { to: "a@example.test" };
    const request = toolRequest("send", args);
    const outcome = { result: { error: "Waiting for the owner's answer." } };
    const gate = vi.fn(async () => {
      expect(request).toMatchObject({
        name: "send",
        heldForApproval: true,
        ignoresAllowRules: true,
      });
      expect(request.args).toBe(args);
      return outcome;
    });

    const result = await runWithGoalToolScope(taskBookScope, () =>
      gateToolCallUnderGoal(runContext, request, MAIN_EXECUTION, gate),
    );

    expect(result).toBe(outcome);
    expect(gate).toHaveBeenCalledTimes(1);
  });

  it("refuses a send when the gate allows it without approval", async () => {
    const request = toolRequest("send");
    const { gate } = allowingGate(request);

    const result = await runWithGoalToolScope(taskBookScope, () =>
      gateToolCallUnderGoal(runContext, request, MAIN_EXECUTION, gate),
    );

    expect(refusalCode("result" in result ? result.result : undefined)).toBe(
      "goal_action_needs_approval",
    );
    expect(gate).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["disabled action", "delete", MAIN_EXECUTION],
    ["helper's disabled action", "delete", HELPER_EXECUTION],
    ["helper's approval-only action", "send", HELPER_EXECUTION],
  ])("refuses the %s before an allowing gate", async (_label, name, executionId) => {
    const request = toolRequest(name);
    const { gate } = allowingGate(request);

    const result = await runWithGoalToolScope(taskBookScope, () =>
      gateToolCallUnderGoal(runContext, request, executionId, gate),
    );

    expect(refusalCode("result" in result ? result.result : undefined)).toBe("goal_action_denied");
    expect(gate).not.toHaveBeenCalled();
  });

  it("passes a helper's allowed read through the gate once", async () => {
    const request = toolRequest("read");
    const { outcome, gate } = allowingGate(request);

    const result = await runWithGoalToolScope(taskBookScope, () =>
      gateToolCallUnderGoal(runContext, request, HELPER_EXECUTION, gate),
    );

    expect(result).toBe(outcome);
    expect(gate).toHaveBeenCalledTimes(1);
  });

  it("refuses a read in a narrowed nested scope and restores the outer scope after it", async () => {
    const request = toolRequest("read");
    const { outcome, gate } = allowingGate(request);

    const result = await runWithGoalToolScope(taskBookScope, async () => {
      const narrowed = narrowGoalToolScope(taskBookScope, { allowed: [] });
      const refused = await runWithGoalToolScope(narrowed, () =>
        gateToolCallUnderGoal(runContext, request, MAIN_EXECUTION, gate),
      );
      expect(refusalCode("result" in refused ? refused.result : undefined)).toBe(
        "goal_action_denied",
      );
      expect(gate).not.toHaveBeenCalled();
      return gateToolCallUnderGoal(runContext, request, MAIN_EXECUTION, gate);
    });

    expect(result).toBe(outcome);
    expect(gate).toHaveBeenCalledTimes(1);
  });

  it("passes a call outside any goal scope through unchanged", async () => {
    const request = toolRequest("delete");
    const { outcome, gate } = allowingGate(request);

    expect(await gateToolCallUnderGoal(runContext, request, MAIN_EXECUTION, gate)).toBe(outcome);
    expect(gate).toHaveBeenCalledTimes(1);
    expect(request.heldForApproval).toBe(false);
  });

  it("passes the approved replay through without holding it again", async () => {
    const request = toolRequest("send");
    request.nextApprovedTool = "send";
    const { outcome, gate } = allowingGate(request);

    const result = await runWithGoalToolScope(taskBookScope, () =>
      gateToolCallUnderGoal(runContext, request, MAIN_EXECUTION, gate),
    );

    expect(result).toBe(outcome);
    expect(gate).toHaveBeenCalledTimes(1);
    expect(request.heldForApproval).toBe(false);
    expect(request.ignoresAllowRules).toBe(false);
  });

  it("refuses a helper's action the goal lists both ways before an allowing gate", async () => {
    const bothWays = { allowed: ["read", "send"], requiresApproval: ["send"], disabled: [] };
    const request = toolRequest("send");
    const { gate } = allowingGate(request);

    const result = await runWithGoalToolScope(bothWays, () =>
      gateToolCallUnderGoal(runContext, request, HELPER_EXECUTION, gate),
    );

    expect(refusalCode("result" in result ? result.result : undefined)).toBe("goal_action_denied");
    expect(gate).not.toHaveBeenCalled();
  });

  describe("a connector batch tool", () => {
    const batchTool = {
      name: "workspace_batch",
      batch: { items: "items", action: "action" },
    } as unknown as NonNullable<ToolRequest["resolvedTool"]>;

    it("is judged by each action it runs, not by its own name", async () => {
      const request = toolRequest("workspace_batch", {
        items: [{ action: "read" }, { action: "delete" }],
      });
      const { gate } = allowingGate(request);

      const result = await runWithGoalToolScope(taskBookScope, () =>
        gateToolCallUnderGoal(runContext, request, MAIN_EXECUTION, gate, batchTool),
      );

      expect(refusalCode("result" in result ? result.result : undefined)).toBe(
        "goal_action_denied",
      );
      expect(gate).not.toHaveBeenCalled();
    });

    it("passes a batch of allowed actions and holds one that names an action needing a person", async () => {
      const reads = toolRequest("workspace_batch", {
        items: [{ action: "read" }, { action: "read" }],
      });
      const { outcome, gate } = allowingGate(reads);
      expect(
        await runWithGoalToolScope(taskBookScope, () =>
          gateToolCallUnderGoal(runContext, reads, MAIN_EXECUTION, gate, batchTool),
        ),
      ).toBe(outcome);

      const mixed = toolRequest("workspace_batch", {
        items: [{ action: "read" }, { action: "send" }],
      });
      const held = { result: { error: "Waiting for the owner's answer." } };
      const asking = vi.fn(async () => held);
      expect(
        await runWithGoalToolScope(taskBookScope, () =>
          gateToolCallUnderGoal(runContext, mixed, MAIN_EXECUTION, asking, batchTool),
        ),
      ).toBe(held);
      expect(mixed.heldForApproval).toBe(true);
    });

    it("refuses a batch that fails to name one of its actions", async () => {
      const request = toolRequest("workspace_batch", {
        items: [{ action: "read" }, { label: "unnamed" }],
      });
      const { gate } = allowingGate(request);

      const result = await runWithGoalToolScope(taskBookScope, () =>
        gateToolCallUnderGoal(runContext, request, MAIN_EXECUTION, gate, batchTool),
      );

      expect(refusalCode("result" in result ? result.result : undefined)).toBe(
        "goal_action_denied",
      );
      expect(gate).not.toHaveBeenCalled();
    });
  });

  it("hands the gate a context that asks a person for an action the goal reserves for one", async () => {
    const request = toolRequest("save_page");
    const held = { result: { error: "Waiting for the owner's answer." } };
    const gate = vi.fn(async (gated: RunContext) => {
      expect(await gated.trust.loadAutoReviewPreference()).toEqual({
        enabled: false,
        skipApprovals: false,
      });
      expect(gated.trust.loadApprovalRules).toBe(runContext.trust.loadApprovalRules);
      expect(gated.trust.searchResultUrls).toBe(runContext.trust.searchResultUrls);
      return held;
    });

    const result = await runWithGoalToolScope(
      { allowed: [], requiresApproval: ["save_page"], disabled: [] },
      () => gateToolCallUnderGoal(runContext, request, MAIN_EXECUTION, gate),
    );

    expect(result).toBe(held);
    expect(request.heldForApproval).toBe(true);
    expect(request.ignoresAllowRules).toBe(true);
    expect(gate).toHaveBeenCalledTimes(1);
    expect(gate.mock.calls[0]?.[0]).not.toBe(runContext);
    expect(runContext.trust.loadAutoReviewPreference).not.toBe(
      gate.mock.calls[0]?.[0].trust.loadAutoReviewPreference,
    );
  });

  it.each([
    ["an allowed read", "read", MAIN_EXECUTION, false],
    ["a helper's allowed read", "read", HELPER_EXECUTION, false],
    ["the approved replay of an action needing a person", "send", MAIN_EXECUTION, true],
  ])("hands the gate the run's own context for %s", async (_label, name, executionId, replay) => {
    const request = toolRequest(name);
    if (replay) request.nextApprovedTool = name;
    const gate = vi.fn(
      async (gated: RunContext) =>
        ({ call: { name, args: gated ? request.args : {} } }) as unknown as ToolGateOutcome,
    );

    await runWithGoalToolScope(taskBookScope, () =>
      gateToolCallUnderGoal(runContext, request, executionId, gate),
    );

    expect(gate).toHaveBeenCalledWith(runContext);
  });

  it("turns an Auto review into a person's ask for a built-in write the goal reserves", async () => {
    const name = "save_page";
    const request = toolRequest(name);
    const gate = vi.fn(async (gated: RunContext) => {
      const mode = approvalModeFromPreference(await gated.trust.loadAutoReviewPreference());
      const plan = planActionGate({
        resolved: {
          decision: "allow",
          source: "default",
          matchingRules: [],
          decisiveRules: [],
        },
        mode,
        mandatory: toolRequiresExplicitApproval(name),
        consequential: request.heldForApproval,
        checkerConfigured: mode === "auto",
      });
      return (plan === "ask"
        ? { result: { waitingForApproval: true } }
        : { call: { name } }) as unknown as ToolGateOutcome;
    });

    const result = await runWithGoalToolScope(
      { allowed: [], requiresApproval: [name], disabled: [] },
      () => gateToolCallUnderGoal(runContext, request, MAIN_EXECUTION, gate),
    );

    expect(result).toEqual({ result: { waitingForApproval: true } });
    expect(gate).toHaveBeenCalledTimes(1);
  });

  it("leaves Never ask as the owner set it, and still refuses the call that needed a person", async () => {
    const request = toolRequest("save_page");
    const never = runContextWith(true, true);
    const gate = vi.fn(
      async (gated: RunContext) =>
        ({ call: { name: gated ? "save_page" : "" } }) as unknown as ToolGateOutcome,
    );

    const result = await runWithGoalToolScope(
      { allowed: [], requiresApproval: ["save_page"], disabled: [] },
      () => gateToolCallUnderGoal(never, request, MAIN_EXECUTION, gate),
    );

    const gated = gate.mock.calls[0]?.[0] as RunContext;
    expect(await gated.trust.loadAutoReviewPreference()).toEqual({
      enabled: true,
      skipApprovals: true,
    });
    expect(refusalCode("result" in result ? result.result : undefined)).toBe(
      "goal_action_needs_approval",
    );
  });

  it("completes an effect the gate claimed when it refuses the call that needed a person", async () => {
    const request = toolRequest("send");
    const finish = vi.fn(async (settled: unknown) => settled);
    const claimed = {
      call: { name: "send", args: request.args, claimedEffect: true, finish },
    } as unknown as ToolGateOutcome;
    const gate = vi.fn(async () => claimed);

    const result = await runWithGoalToolScope(taskBookScope, () =>
      gateToolCallUnderGoal(runContext, request, MAIN_EXECUTION, gate),
    );

    expect(gate).toHaveBeenCalledTimes(1);
    expect(finish).toHaveBeenCalledTimes(1);
    expect(refusalCode("result" in result ? result.result : undefined)).toBe(
      "goal_action_needs_approval",
    );
    expect(refusalCode(finish.mock.calls[0]?.[0])).toBe("goal_action_needs_approval");
  });

  it("refuses without settling anything when the gate claimed no effect", async () => {
    const request = toolRequest("send");
    const finish = vi.fn(async (settled: unknown) => settled);
    const unclaimed = {
      call: { name: "send", args: request.args, claimedEffect: false, finish },
    } as unknown as ToolGateOutcome;

    const result = await runWithGoalToolScope(taskBookScope, () =>
      gateToolCallUnderGoal(runContext, request, MAIN_EXECUTION, async () => unclaimed),
    );

    expect(finish).not.toHaveBeenCalled();
    expect(refusalCode("result" in result ? result.result : undefined)).toBe(
      "goal_action_needs_approval",
    );
  });

  it("passes the approved replay of a renamed connector tool through without holding it again", async () => {
    const request = toolRequest("send_v2");
    request.nextApprovedTool = "send";
    request.approvedEffectKey = "effect-1";
    const { outcome, gate } = allowingGate(request);
    const scope = {
      allowed: ["read"],
      requiresApproval: ["send", "send_v2"],
      disabled: [],
    };

    const result = await runWithGoalToolScope(scope, () =>
      gateToolCallUnderGoal(runContext, request, MAIN_EXECUTION, gate),
    );

    expect(result).toBe(outcome);
    expect(gate).toHaveBeenCalledTimes(1);
    expect(request.heldForApproval).toBe(false);
    expect(request.ignoresAllowRules).toBe(false);
  });

  it("keeps approval available for the main execution when a different tool was approved", async () => {
    const request = toolRequest("send");
    request.nextApprovedTool = "read";
    const outcome = { result: { waitingForApproval: true } };
    const gate = vi.fn(async () => outcome);

    const result = await runWithGoalToolScope(taskBookScope, () =>
      gateToolCallUnderGoal(runContext, request, MAIN_EXECUTION, gate),
    );

    expect(result).toBe(outcome);
    expect(gate).toHaveBeenCalledTimes(1);
    expect(request.heldForApproval).toBe(true);
  });
});
