import { describe, expect, it, vi } from "vitest";
import {
  approvalPausedToolResult,
  createApprovedEffectReplayQueue,
} from "../../approvals/approval-effect.js";
import { refusalCode } from "../turn/tool-refusal.js";
import { gateToolCall } from "./run-tool-gate.js";
import type { ToolRequest } from "./run-tool-request.js";
import type { GoalToolScope, ToolGateOutcome } from "./run-tools.js";
import {
  applyTool,
  currentGoalToolScope,
  gateToolCallUnderGoal,
  narrowGoalToolScope,
  prepareToolRequest,
  runWithGoalToolScope,
} from "./run-tools.js";

const HELPER_EXECUTION = JSON.stringify(["pi-tool", "helper-1", "c1"]);
const MAIN_EXECUTION = JSON.stringify(["pi-tool", "main", "c1"]);

function toolRequest(name: string, args = {}): ToolRequest {
  return {
    name,
    args,
    heldForApproval: false,
    ignoresAllowRules: false,
    goalApproval: false,
  } as ToolRequest;
}

function allowingGate(request: ToolRequest) {
  const outcome = { call: { name: request.name, args: request.args } } as ToolGateOutcome;
  return { outcome, gate: vi.fn(async () => outcome) };
}

type ApprovalRule = { effect: "always_allow" | "deny"; matchKind: "tool"; matchValue: string };

/**
 * A run wired to the real approval gate: its store records every effect write, its lease holds
 * only when renew is asked for, its pause captures the card an ask would show, and a reviewer
 * passes any call it is asked about.
 */
function realGateRun(
  options: {
    auto: boolean;
    never?: boolean;
    rules?: ApprovalRule[];
    priorDeviceGrant?: boolean;
    renew?: boolean;
    /** A configured automatic reviewer that passes every call it is asked about. */
    review?: "pass";
  } = { auto: false },
) {
  const created: Record<string, unknown>[] = [];
  const updates: { where: Record<string, unknown>; data: Record<string, unknown> }[] = [];
  const renew = vi.fn(async () => ({ count: options.renew ? 1 : 0 }));
  const pause = vi.fn(async (_input: { blocks: unknown[] }) => ({ continuationRunId: null }));
  const review = vi.fn(async () => ({
    decision: "pass" as const,
    model: "test-reviewer",
    reason: "the owner asked for it",
  }));
  const ctx = {
    deps: {
      prisma: {
        attempt: { count: async () => 1 },
        run: { updateMany: renew },
        space: {
          findUniqueOrThrow: async () => ({
            organization: { allowPermanentApprovals: true },
          }),
        },
        externalEffect: {
          findUnique: async () => null,
          findMany: async () => [],
          findFirst: async () =>
            options.priorDeviceGrant ? { id: "earlier-device-approval" } : null,
          create: async ({ data }: { data: Record<string, unknown> }) => {
            const effect = { id: "effect-1", ...data };
            created.push(effect);
            return effect;
          },
          updateMany: async (call: {
            where: Record<string, unknown>;
            data: Record<string, unknown>;
          }) => {
            updates.push(call);
            return { count: 1 };
          },
          update: async (call: { data: Record<string, unknown> }) => {
            updates.push({ where: { id: "effect-1" }, data: call.data });
            return {};
          },
        },
      },
      userDevices: { pairedSince: async () => new Date(0) },
      events: { pauseRunForInput: pause },
      autoReview: options.review ? { describe: () => ({ id: "test-reviewer" }), review } : {},
    },
    run: {
      id: "run-1",
      userId: "user-1",
      spaceId: "space-1",
      threadId: "thread-1",
      botId: "bot-1",
      trigger: "user",
    },
    runId: "run-1",
    bot: { id: "bot-1", name: "Helper", description: "" },
    thread: { id: "thread-1" },
    task: { prompt: "Save the notes page" },
    workerId: "worker-1",
    fence: 1,
    attempt: { id: "attempt-1" },
    context: { signal: new AbortController().signal },
    computer: { checkpoint: { flush: async () => true } },
    settleRunningHelpers: async () => {},
    source: { ownerStartedRun: true },
    tools: {
      disabled: new Set<string>(),
      offered: [],
      builtins: [],
      connector: new Map(),
      connectedPlugins: [],
      approvedReplays: createApprovedEffectReplayQueue([]),
    },
    state: {
      approval: { pausePending: false },
      tainted: false,
      effects: {
        consumedIds: new Set<string>(),
        counts: new Map(),
        occurrences: [],
        pendingTurnCheckpoints: new Map(),
      },
    },
    trust: {
      loadApprovalRules: async () => options.rules ?? [],
      loadAutoReviewPreference: async () => ({
        enabled: options.auto,
        skipApprovals: Boolean(options.never),
      }),
      receivedOutsideMessage: async () => false,
      loadOwnerWords: async () => "Save the notes page",
      loadEarlierOwnerMessages: async () => [],
    },
    secrets: [],
  };
  return { ctx, created, updates, renew, pause, review, approval: ctx.state.approval };
}

/** A request as the tool request builder hands it to the gate for a built-in tool. */
function builtinRequest(
  name: string,
  executionId = MAIN_EXECUTION,
  args: Record<string, unknown> = {},
): ToolRequest {
  return {
    name,
    args,
    executionId,
    connectorCall: { tool: name, args, executionId },
    effectRequest: args,
    replayEffectToolName: name,
    heldForApproval: false,
    ignoresAllowRules: false,
    goalApproval: false,
  } as unknown as ToolRequest;
}

/** The ids of the buttons on the first ask block of a captured pause. */
function cardActionIds(pause: ReturnType<typeof vi.fn>): string[] {
  const input = pause.mock.calls[0]?.[0] as
    | { blocks: { actions?: { id: string }[] }[] }
    | undefined;
  return (input?.blocks[0]?.actions ?? []).map((action) => action.id);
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
          deleted,
          MAIN_EXECUTION,
          allowingGate(deleted).gate,
        );
        expect(refusalCode("result" in refused ? refused.result : undefined)).toBe(
          "goal_action_denied",
        );

        const sent = toolRequest("send");
        const asked = await gateToolCallUnderGoal(sent, MAIN_EXECUTION, allowingGate(sent).gate);
        expect(refusalCode("result" in asked ? asked.result : undefined)).toBe(
          "goal_action_needs_approval",
        );
        expect(sent.heldForApproval).toBe(true);
      });
      expect(nested).toEqual(taskBookScope);
      return gateToolCallUnderGoal(request, MAIN_EXECUTION, gate);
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
        expect(await gateToolCallUnderGoal(main, MAIN_EXECUTION, asking)).toBe(held);
        expect(main.heldForApproval).toBe(true);

        const helperGate = allowingGate(helper);
        const refused = await gateToolCallUnderGoal(helper, HELPER_EXECUTION, helperGate.gate);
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
        await gateToolCallUnderGoal(read, MAIN_EXECUTION, allowingGate(read).gate),
      ).toHaveProperty("call");
      const refused = await gateToolCallUnderGoal(deleteCall, MAIN_EXECUTION, refusing.gate);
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
      gateToolCallUnderGoal(request, MAIN_EXECUTION, gate),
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
      gateToolCallUnderGoal(request, MAIN_EXECUTION, gate),
    );

    expect(result).toBe(outcome);
    expect(gate).toHaveBeenCalledTimes(1);
  });

  it("refuses a send when the gate allows it without approval", async () => {
    const request = toolRequest("send");
    const { gate } = allowingGate(request);

    const result = await runWithGoalToolScope(taskBookScope, () =>
      gateToolCallUnderGoal(request, MAIN_EXECUTION, gate),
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
      gateToolCallUnderGoal(request, executionId, gate),
    );

    expect(refusalCode("result" in result ? result.result : undefined)).toBe("goal_action_denied");
    expect(gate).not.toHaveBeenCalled();
  });

  it("passes a helper's allowed read through the gate once", async () => {
    const request = toolRequest("read");
    const { outcome, gate } = allowingGate(request);

    const result = await runWithGoalToolScope(taskBookScope, () =>
      gateToolCallUnderGoal(request, HELPER_EXECUTION, gate),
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
        gateToolCallUnderGoal(request, MAIN_EXECUTION, gate),
      );
      expect(refusalCode("result" in refused ? refused.result : undefined)).toBe(
        "goal_action_denied",
      );
      expect(gate).not.toHaveBeenCalled();
      return gateToolCallUnderGoal(request, MAIN_EXECUTION, gate);
    });

    expect(result).toBe(outcome);
    expect(gate).toHaveBeenCalledTimes(1);
  });

  it("passes a call outside any goal scope through unchanged", async () => {
    const request = toolRequest("delete");
    const { outcome, gate } = allowingGate(request);

    expect(await gateToolCallUnderGoal(request, MAIN_EXECUTION, gate)).toBe(outcome);
    expect(gate).toHaveBeenCalledTimes(1);
    expect(request.heldForApproval).toBe(false);
  });

  it("passes the approved replay through without holding it again", async () => {
    const request = toolRequest("send");
    request.nextApprovedTool = "send";
    const { outcome, gate } = allowingGate(request);

    const result = await runWithGoalToolScope(taskBookScope, () =>
      gateToolCallUnderGoal(request, MAIN_EXECUTION, gate),
    );

    expect(result).toBe(outcome);
    expect(gate).toHaveBeenCalledTimes(1);
    expect(request.heldForApproval).toBe(false);
    expect(request.ignoresAllowRules).toBe(false);
    expect(request.goalApproval).toBe(false);
  });

  it("refuses a helper's action the goal lists both ways before an allowing gate", async () => {
    const bothWays = { allowed: ["read", "send"], requiresApproval: ["send"], disabled: [] };
    const request = toolRequest("send");
    const { gate } = allowingGate(request);

    const result = await runWithGoalToolScope(bothWays, () =>
      gateToolCallUnderGoal(request, HELPER_EXECUTION, gate),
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
        gateToolCallUnderGoal(request, MAIN_EXECUTION, gate, batchTool),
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
          gateToolCallUnderGoal(reads, MAIN_EXECUTION, gate, batchTool),
        ),
      ).toBe(outcome);

      const mixed = toolRequest("workspace_batch", {
        items: [{ action: "read" }, { action: "send" }],
      });
      const held = { result: { error: "Waiting for the owner's answer." } };
      const asking = vi.fn(async () => held);
      expect(
        await runWithGoalToolScope(taskBookScope, () =>
          gateToolCallUnderGoal(mixed, MAIN_EXECUTION, asking, batchTool),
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
        gateToolCallUnderGoal(request, MAIN_EXECUTION, gate, batchTool),
      );

      expect(refusalCode("result" in result ? result.result : undefined)).toBe(
        "goal_action_denied",
      );
      expect(gate).not.toHaveBeenCalled();
    });
  });

  it("marks the call as the goal's before the gate runs, keeping its request frozen for the answer", async () => {
    const request = toolRequest("save_page");
    const held = { result: { error: "Waiting for the owner's answer." } };
    const gate = vi.fn(async () => {
      expect(request.goalApproval).toBe(true);
      expect(request.heldForApproval).toBe(true);
      expect(request.ignoresAllowRules).toBe(true);
      return held;
    });

    const result = await runWithGoalToolScope(
      { allowed: [], requiresApproval: ["save_page"], disabled: [] },
      () => gateToolCallUnderGoal(request, MAIN_EXECUTION, gate),
    );

    expect(result).toBe(held);
    expect(gate).toHaveBeenCalledTimes(1);
    expect(gate).toHaveBeenCalledWith();
  });

  it.each([
    ["an allowed read", "read", MAIN_EXECUTION, false],
    ["a helper's allowed read", "read", HELPER_EXECUTION, false],
    ["the approved replay of an action needing a person", "send", MAIN_EXECUTION, true],
  ])(
    "leaves %s unmarked and hands the gate nothing of its own",
    async (_label, name, executionId, replay) => {
      const request = toolRequest(name);
      if (replay) request.nextApprovedTool = name;
      const { outcome, gate } = allowingGate(request);

      const result = await runWithGoalToolScope(taskBookScope, () =>
        gateToolCallUnderGoal(request, executionId, gate),
      );

      expect(result).toBe(outcome);
      expect(request.goalApproval).toBe(false);
      expect(gate).toHaveBeenCalledWith();
    },
  );

  it("takes the need for a person from the goal's scope alone, never from the call's arguments", async () => {
    const request = toolRequest("read", {
      goalApproval: true,
      heldForApproval: true,
      ignoresAllowRules: true,
      requiresApproval: "read",
    });
    const { outcome, gate } = allowingGate(request);

    const result = await runWithGoalToolScope(taskBookScope, () =>
      gateToolCallUnderGoal(request, MAIN_EXECUTION, gate),
    );

    expect(result).toBe(outcome);
    expect(request.goalApproval).toBe(false);
    expect(request.heldForApproval).toBe(false);
    expect(request.ignoresAllowRules).toBe(false);
  });

  it("completes an effect the gate claimed when it refuses the call that needed a person", async () => {
    const request = toolRequest("send");
    const finish = vi.fn(async (settled: unknown) => settled);
    const claimed = {
      call: { name: "send", args: request.args, claimedEffect: true, finish },
    } as unknown as ToolGateOutcome;
    const gate = vi.fn(async () => claimed);

    const result = await runWithGoalToolScope(taskBookScope, () =>
      gateToolCallUnderGoal(request, MAIN_EXECUTION, gate),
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
      gateToolCallUnderGoal(request, MAIN_EXECUTION, async () => unclaimed),
    );

    expect(finish).not.toHaveBeenCalled();
    expect(refusalCode("result" in result ? result.result : undefined)).toBe(
      "goal_action_needs_approval",
    );
  });

  it.each([
    { allowed: [], requiresApproval: ["send"], policy: "requires approval" },
    { allowed: ["send"], requiresApproval: [], policy: "allows execution" },
  ])("passes a verified renamed replay once when the original name $policy", async (policy) => {
    const args = { to: "a@example.test" };
    const request = toolRequest("send_v2", args);
    request.nextApprovedTool = "send";
    request.replayEffectToolName = "send";
    request.approvedEffectKey = "effect-1";
    const { outcome, gate } = allowingGate(request);
    const scope = {
      allowed: policy.allowed,
      requiresApproval: policy.requiresApproval,
      disabled: [],
    };

    const result = await runWithGoalToolScope(scope, () =>
      gateToolCallUnderGoal(request, MAIN_EXECUTION, gate),
    );

    expect(result).toBe(outcome);
    expect(gate).toHaveBeenCalledTimes(1);
    expect(request.args).toBe(args);
    expect(request).toMatchObject({
      name: "send_v2",
      goalApproval: false,
      heldForApproval: false,
      ignoresAllowRules: false,
    });
  });

  it.each([
    ["the current name is disabled", ["send_v2"], [], ["send"], true, "send"],
    ["the approved name is disabled", ["send"], [], ["send"], true, "send"],
    ["the approved name is outside scope", [], ["read"], [], true, "send"],
    ["only the current name is allowed", [], ["send_v2"], [], true, "send"],
    ["only the current name requires approval", [], [], ["send_v2"], true, "send"],
    ["there is only a string alias", [], [], ["send"], false, "send"],
    ["there is no approved replay", [], [], ["send"], false, undefined],
  ] as const)(
    "refuses a renamed call when %s",
    async (_label, disabled, allowed, requiresApproval, verified, nextApprovedTool) => {
      const request = toolRequest("send_v2");
      request.nextApprovedTool = nextApprovedTool;
      request.replayEffectToolName = verified ? "send" : "send_v2";
      request.approvedEffectKey = verified ? "effect-1" : undefined;
      const { gate } = allowingGate(request);
      const scope = {
        allowed: [...allowed],
        requiresApproval: [...requiresApproval],
        disabled: [...disabled],
      };

      const result = await runWithGoalToolScope(scope, () =>
        gateToolCallUnderGoal(request, MAIN_EXECUTION, gate),
      );

      expect(refusalCode("result" in result ? result.result : undefined)).toBe(
        "goal_action_denied",
      );
      expect(gate).not.toHaveBeenCalled();
    },
  );

  it("keeps approval available for the main execution when a different tool was approved", async () => {
    const request = toolRequest("send");
    request.nextApprovedTool = "read";
    const outcome = { result: { waitingForApproval: true } };
    const gate = vi.fn(async () => outcome);

    const result = await runWithGoalToolScope(taskBookScope, () =>
      gateToolCallUnderGoal(request, MAIN_EXECUTION, gate),
    );

    expect(result).toBe(outcome);
    expect(gate).toHaveBeenCalledTimes(1);
    expect(request.heldForApproval).toBe(true);
  });
});

describe("a goal's action at the real gate", () => {
  const savePageScope: GoalToolScope = {
    allowed: [],
    requiresApproval: ["save_page"],
    disabled: ["delete"],
  };
  const deviceScope: GoalToolScope = {
    allowed: [],
    requiresApproval: ["user_computer_shell"],
    disabled: [],
  };
  const alwaysAllowSavePage: ApprovalRule = {
    effect: "always_allow",
    matchKind: "tool",
    matchValue: "save_page",
  };

  it("asks a person in Auto for a reserved write over a saved Always allow rule, before any claim", async () => {
    const run = realGateRun({ auto: true, rules: [alwaysAllowSavePage], renew: true });

    const result = await runWithGoalToolScope(savePageScope, () =>
      applyTool(run.ctx as never, "save_page", {}, MAIN_EXECUTION),
    );

    expect(result).toEqual(approvalPausedToolResult());
    expect(run.approval.pausePending).toBe(true);
    expect(run.renew).toHaveBeenCalledTimes(1);
    expect(run.created).toHaveLength(1);
    expect(run.updates).toEqual([]);
    expect(cardActionIds(run.pause)).toEqual(["allow", "deny"]);
  });

  it("asks a person in Auto with no saved rule: the automatic reviewer never answers for a goal", async () => {
    const run = realGateRun({ auto: true, renew: true, review: "pass" });

    const result = await runWithGoalToolScope(savePageScope, () =>
      applyTool(run.ctx as never, "save_page", {}, MAIN_EXECUTION),
    );

    expect(result).toEqual(approvalPausedToolResult());
    expect(run.review).not.toHaveBeenCalled();
    expect(run.updates).toEqual([]);
    expect(cardActionIds(run.pause)).toEqual(["allow", "deny"]);
  });

  it("asks a person in Ask for a reserved write, offering only Allow once and Deny", async () => {
    const run = realGateRun({ auto: false, renew: true });

    const result = await runWithGoalToolScope(savePageScope, () =>
      applyTool(run.ctx as never, "save_page", {}, MAIN_EXECUTION),
    );

    expect(result).toEqual(approvalPausedToolResult());
    expect(run.renew).toHaveBeenCalledTimes(1);
    expect(run.updates).toEqual([]);
    expect(cardActionIds(run.pause)).toEqual(["allow", "deny"]);
  });

  it("asks a person in Never ask for a reserved write instead of running it", async () => {
    const run = realGateRun({ auto: true, never: true, renew: true });

    const result = await runWithGoalToolScope(savePageScope, () =>
      applyTool(run.ctx as never, "save_page", {}, MAIN_EXECUTION),
    );

    expect(result).toEqual(approvalPausedToolResult());
    expect(run.approval.pausePending).toBe(true);
    expect(run.renew).toHaveBeenCalledTimes(1);
    expect(run.created).toHaveLength(1);
    expect(run.updates).toEqual([]);
  });

  it.each([true, false])(
    "asks a person for a reserved device command in Auto, prior space grant: %s, before any claim",
    async (priorDeviceGrant) => {
      const run = realGateRun({ auto: true, priorDeviceGrant, renew: true });
      const request = builtinRequest(
        "user_computer_shell",
        JSON.stringify(["pi-tool", "main", "device"]),
        { command: "pwd" },
      );

      const result = await runWithGoalToolScope(deviceScope, () =>
        gateToolCallUnderGoal(request, request.executionId, () =>
          gateToolCall(run.ctx as never, request, undefined),
        ),
      );

      expect(result).toEqual({ result: approvalPausedToolResult() });
      expect(run.approval.pausePending).toBe(true);
      expect(run.renew).toHaveBeenCalledTimes(1);
      expect(run.created).toHaveLength(1);
      expect(run.updates).toEqual([]);
      expect(cardActionIds(run.pause)).toEqual(["allow", "deny"]);
    },
  );

  it("still refuses a reserved write the space blocks, with no card and no effect", async () => {
    const run = realGateRun({
      auto: true,
      rules: [{ effect: "deny", matchKind: "tool", matchValue: "save_page" }],
      renew: true,
    });

    const result = await runWithGoalToolScope(savePageScope, () =>
      applyTool(run.ctx as never, "save_page", {}, MAIN_EXECUTION),
    );

    expect(refusalCode(result)).toBe("approval_denied");
    expect(run.approval.pausePending).toBe(false);
    expect(run.renew).not.toHaveBeenCalled();
    expect(run.created).toEqual([]);
    expect(run.updates).toEqual([]);
  });

  it("keeps an ordinary run's saved rule, device grant and card options working as before", async () => {
    const write = realGateRun({ auto: true, rules: [alwaysAllowSavePage], renew: true });
    const writeOutcome = await gateToolCall(
      write.ctx as never,
      builtinRequest("save_page"),
      undefined,
    );
    expect("call" in writeOutcome).toBe(true);
    expect(write.approval.pausePending).toBe(false);
    expect(write.created).toHaveLength(1);

    const device = realGateRun({ auto: true, priorDeviceGrant: true, renew: true });
    const request = builtinRequest(
      "user_computer_shell",
      JSON.stringify(["pi-tool", "main", "device"]),
      { command: "pwd" },
    );
    const deviceOutcome = await gateToolCall(device.ctx as never, request, undefined);
    expect("call" in deviceOutcome).toBe(true);
    expect(device.approval.pausePending).toBe(false);
    expect(device.updates).toHaveLength(1);

    const ordinaryAsk = realGateRun({ auto: false, renew: true });
    const askOutcome = await gateToolCall(
      ordinaryAsk.ctx as never,
      builtinRequest("generate_image", MAIN_EXECUTION, { prompt: "a cat" }),
      undefined,
    );
    expect(askOutcome).toEqual({ result: approvalPausedToolResult() });
    expect(cardActionIds(ordinaryAsk.pause)).toEqual(["allow", "always", "deny"]);
  });

  it("offers no standing Allow on a reserved tool's card that already needs approval", async () => {
    const run = realGateRun({ auto: false, renew: true });
    const request = builtinRequest("generate_image", MAIN_EXECUTION, { prompt: "a cat" });

    const result = await runWithGoalToolScope(
      { allowed: [], requiresApproval: ["generate_image"], disabled: [] },
      () =>
        gateToolCallUnderGoal(request, MAIN_EXECUTION, () =>
          gateToolCall(run.ctx as never, request, undefined),
        ),
    );

    expect(result).toEqual({ result: approvalPausedToolResult() });
    expect(cardActionIds(run.pause)).toEqual(["allow", "deny"]);
  });
});
