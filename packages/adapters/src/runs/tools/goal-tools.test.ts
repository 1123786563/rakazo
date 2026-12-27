import { describe, expect, it, vi } from "vitest";
import {
  approvalPausedToolResult,
  boundDirectApprovalRequest,
  createApprovedEffectReplayQueue,
} from "../../approvals/approval-effect.js";
import { CATALOG_APPROVAL_TOOL } from "../lifecycle/run-effects.js";
import { refusalCode } from "../turn/tool-refusal.js";
import { gateToolCall } from "./run-tool-gate.js";
import type { ToolRequest } from "./run-tool-request.js";
import { resolveToolRequest } from "./run-tool-request.js";
import { selectBuiltinToolsForRun } from "./run-tool-selection.js";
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
  const run = {
    id: "run-1",
    userId: "user-1",
    spaceId: "space-1",
    threadId: "thread-1",
    botId: "bot-1",
    trigger: "user",
  };
  const batch = {
    goalId: "goal-1",
    batchId: "batch-1",
    generation: 1n,
    runId: run.id,
    state: "open",
  };
  const ctx = {
    deps: {
      prisma: {
        attempt: { count: async () => 1 },
        run: { updateMany: renew },
        $transaction: async (work: (tx: unknown) => Promise<unknown>) =>
          work({
            // Goal renewals read the locked owner, chat, batch and lease before extending them.
            $queryRaw: async () => [
              {
                ...batch,
                ...run,
                id: run.threadId,
                ownerId: run.userId,
                phase: "running",
                status: "running",
                leaseOwner: "worker-1",
                leaseFence: 1,
                leaseExpiresAt: new Date(options.renew ? 60_000 : 0),
                now: new Date(0),
              },
            ],
            run: { update: renew },
            space: { findUnique: async () => ({ deletingAt: null, pausedAt: null }) },
            goalBatch: { findUnique: async () => batch },
          }),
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
      jobs: { enqueueIn: async () => undefined },
      userDevices: { pairedSince: async () => new Date(0) },
      events: { pauseRunForInput: pause },
      autoReview: options.review ? { describe: () => ({ id: "test-reviewer" }), review } : {},
    },
    run,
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

describe("goal decisions before the tool gate", () => {
  const route = {
    connectorId: "fixture",
    resourceId: "resource",
    toolName: "send",
    connectionId: "binding",
    resourceRevision: "r1",
  };
  const cases: (Partial<GoalToolScope> & {
    label: string;
    renamed?: boolean;
    replay?: "keyed" | "unkeyed";
    batch?: "complete" | "incomplete";
    child?: boolean;
    nestedDeny?: boolean;
    expected: "allow" | "ask" | "deny";
  })[] = [
    { label: "same name allowed", allowed: ["send"], expected: "allow" },
    { label: "same name needs approval", requiresApproval: ["send"], expected: "ask" },
    { label: "same name disabled", allowed: ["send"], disabled: ["send"], expected: "deny" },
    {
      label: "renamed replay with original allowance",
      renamed: true,
      replay: "keyed",
      allowed: ["send"],
      expected: "allow",
    },
    {
      label: "renamed replay with original approval",
      renamed: true,
      replay: "keyed",
      requiresApproval: ["send"],
      expected: "allow",
    },
    {
      label: "renamed replay with original name disabled",
      renamed: true,
      replay: "keyed",
      requiresApproval: ["send"],
      disabled: ["send"],
      expected: "deny",
    },
    {
      label: "renamed replay with current name disabled",
      renamed: true,
      replay: "keyed",
      requiresApproval: ["send"],
      disabled: ["send_v2"],
      expected: "deny",
    },
    {
      label: "renamed replay with original name outside scope",
      renamed: true,
      replay: "keyed",
      allowed: ["read"],
      expected: "deny",
    },
    {
      label: "renamed replay with only current name allowed",
      renamed: true,
      replay: "keyed",
      allowed: ["send_v2"],
      expected: "deny",
    },
    {
      label: "renamed replay with only current name requiring approval",
      renamed: true,
      replay: "keyed",
      requiresApproval: ["send_v2"],
      expected: "deny",
    },
    {
      label: "renamed replay with only a string alias",
      renamed: true,
      replay: "unkeyed",
      requiresApproval: ["send"],
      expected: "deny",
    },
    {
      label: "fresh renamed call with only original approval",
      renamed: true,
      requiresApproval: ["send"],
      expected: "deny",
    },
    { label: "fresh current name allowed", renamed: true, allowed: ["send_v2"], expected: "allow" },
    {
      label: "fresh current name needs approval",
      renamed: true,
      requiresApproval: ["send_v2"],
      expected: "ask",
    },
    {
      label: "fresh current name disabled",
      renamed: true,
      allowed: ["send_v2"],
      disabled: ["send_v2"],
      expected: "deny",
    },
    {
      label: "fresh current name outside scope",
      renamed: true,
      allowed: ["read"],
      expected: "deny",
    },
    {
      label: "same-name trusted replay allowed",
      replay: "keyed",
      allowed: ["send"],
      expected: "allow",
    },
    {
      label: "same-name trusted replay with approval",
      replay: "keyed",
      requiresApproval: ["send"],
      expected: "allow",
    },
    {
      label: "same-name trusted replay disabled",
      replay: "keyed",
      allowed: ["send"],
      disabled: ["send"],
      expected: "deny",
    },
    {
      label: "same-name replay without an effect key",
      replay: "unkeyed",
      requiresApproval: ["send"],
      expected: "allow",
    },
    { label: "helper allowed", child: true, allowed: ["send"], expected: "allow" },
    {
      label: "helper with an action requiring approval",
      child: true,
      allowed: ["send"],
      requiresApproval: ["send"],
      expected: "deny",
    },
    { label: "helper with a disabled action", child: true, disabled: ["send"], expected: "deny" },
    {
      label: "batch authorized solely by its items",
      batch: "complete",
      allowed: ["read", "write"],
      expected: "allow",
    },
    {
      label: "batch wrapper allowed",
      batch: "complete",
      allowed: ["read", "write", "send"],
      expected: "allow",
    },
    {
      label: "batch wrapper needs approval, items allowed",
      batch: "complete",
      allowed: ["read", "write"],
      requiresApproval: ["send"],
      expected: "allow",
    },
    {
      label: "fresh batch wrapper disabled",
      batch: "complete",
      allowed: ["read", "write"],
      disabled: ["send"],
      expected: "deny",
    },
    {
      label: "same-name batch replay wrapper disabled",
      batch: "complete",
      replay: "keyed",
      allowed: ["read", "write"],
      disabled: ["send"],
      expected: "deny",
    },
    {
      label: "renamed batch replay wrapper disabled",
      batch: "complete",
      renamed: true,
      replay: "keyed",
      allowed: ["read", "write"],
      requiresApproval: ["send"],
      disabled: ["send_v2"],
      expected: "deny",
    },
    {
      label: "helper batch wrapper disabled",
      batch: "complete",
      child: true,
      allowed: ["read", "write"],
      disabled: ["send"],
      expected: "deny",
    },
    {
      label: "fresh batch item disabled over another item's approval",
      batch: "complete",
      allowed: ["write"],
      requiresApproval: ["read"],
      disabled: ["write"],
      expected: "deny",
    },
    {
      label: "same-name batch replay item disabled",
      batch: "complete",
      replay: "keyed",
      allowed: ["read", "write"],
      disabled: ["write"],
      expected: "deny",
    },
    {
      label: "renamed batch replay item disabled",
      batch: "complete",
      renamed: true,
      replay: "keyed",
      allowed: ["read", "write", "send"],
      disabled: ["write"],
      expected: "deny",
    },
    {
      label: "fresh batch item needs approval",
      batch: "complete",
      allowed: ["read"],
      requiresApproval: ["write"],
      expected: "ask",
    },
    {
      label: "same-name batch replay item needs approval",
      batch: "complete",
      replay: "keyed",
      allowed: ["read"],
      requiresApproval: ["write"],
      expected: "allow",
    },
    {
      label: "renamed batch replay item needs approval",
      batch: "complete",
      renamed: true,
      replay: "keyed",
      allowed: ["read"],
      requiresApproval: ["send", "write"],
      expected: "allow",
    },
    {
      label: "helper batch item needs approval",
      batch: "complete",
      child: true,
      allowed: ["read"],
      requiresApproval: ["write"],
      expected: "deny",
    },
    {
      label: "incomplete batch wrapper outside scope",
      batch: "incomplete",
      allowed: ["read"],
      expected: "deny",
    },
    {
      label: "incomplete batch wrapper needs approval",
      batch: "incomplete",
      allowed: ["read"],
      requiresApproval: ["send"],
      expected: "ask",
    },
    {
      label: "incomplete batch item disabled despite allowed wrapper",
      batch: "incomplete",
      allowed: ["read", "send"],
      disabled: ["read"],
      expected: "deny",
    },
    {
      label: "nested scope disables batch wrapper",
      batch: "complete",
      allowed: ["read", "write", "send"],
      nestedDeny: true,
      expected: "deny",
    },
    {
      label: "nested scope disables single tool",
      allowed: ["send"],
      nestedDeny: true,
      expected: "deny",
    },
  ];

  it.each(cases)(
    "$label",
    async ({
      allowed = [],
      requiresApproval = [],
      disabled = [],
      renamed,
      replay,
      batch,
      child,
      nestedDeny,
      expected,
    }) => {
      const name = renamed ? "send_v2" : "send";
      const args = batch
        ? { items: [{ action: "read" }, batch === "complete" ? { action: "write" } : {}] }
        : { note: "frozen" };
      const connector = {
        name,
        route,
        batch: batch ? { items: "items", action: "action" } : undefined,
      };
      const effectKey = replay === "keyed" ? "approved-fixture" : undefined;
      const ctx = {
        deps: {},
        context: {},
        tools: {
          connector: new Map([[name, connector]]),
          approvedReplays: createApprovedEffectReplayQueue(
            replay
              ? [
                  {
                    kind: "send",
                    request: boundDirectApprovalRequest(route, args, CATALOG_APPROVAL_TOOL),
                    idempotencyKey: effectKey,
                  },
                ]
              : [],
          ),
        },
      };
      const executionId = child ? HELPER_EXECUTION : MAIN_EXECUTION;
      const request = await resolveToolRequest(
        ctx as never,
        name,
        replay ? { note: "replacement input" } : args,
        executionId,
      );
      if ("error" in request) throw new Error(String(request.error));
      expect(request.args).toEqual(args);
      expect(request.approvedEffectKey).toBe(effectKey);
      expect(request.nextApprovedTool ?? undefined).toBe(replay ? "send" : undefined);

      const marked = expected === "ask";
      const markers = {
        goalApproval: marked,
        heldForApproval: marked,
        ignoresAllowRules: marked,
      };
      const gateOutcome = { result: "entered gate" };
      const gate = vi.fn(async () => {
        expect(request).toMatchObject(markers);
        expect(request.args).toEqual(args);
        return gateOutcome;
      });
      const call = () => gateToolCallUnderGoal(request, executionId, gate, connector as never);
      const scope = { allowed, requiresApproval, disabled };
      const result = await runWithGoalToolScope(scope, () =>
        nestedDeny ? runWithGoalToolScope({ ...scope, disabled: [name] }, call) : call(),
      );

      expect(gate).toHaveBeenCalledTimes(expected === "deny" ? 0 : 1);
      if (expected === "deny") {
        expect(refusalCode("result" in result ? result.result : undefined)).toBe(
          "goal_action_denied",
        );
      } else {
        expect(result).toBe(gateOutcome);
        expect(gate).toHaveBeenCalledWith();
      }
      expect(request).toMatchObject(markers);
    },
  );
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

  it("offers only the gated group proposal to a member's goal with a destination", () => {
    const offered = (extra: Partial<Parameters<typeof selectBuiltinToolsForRun>[0]>) =>
      selectBuiltinToolsForRun({
        graphicalToolsAllowed: false,
        groupId: null,
        trigger: "goal",
        semanticMemoryEnabled: false,
        messagingChannelRun: false,
        privateChat: true,
        hasGroups: true,
        ...extra,
      }).map((tool) => tool.name);
    const ordinary = offered({});
    expect(ordinary).not.toContain("post_to_group");
    expect(offered({ goalGroupProposal: true }).filter((name) => !ordinary.includes(name))).toEqual(
      ["post_to_group"],
    );
    expect(offered({ goalGroupProposal: true, hasGroups: false })).not.toContain("post_to_group");
    expect(offered({ goalGroupProposal: true, trigger: "user" })).not.toContain("post_to_group");
  });

  it("refuses a private goal's group call with only a generic ask grant", async () => {
    const { ctx, created, pause } = realGateRun({ auto: true, renew: true });
    ctx.run.trigger = "goal";
    Object.assign(ctx, { privateMemberUserId: ctx.run.userId });
    Object.assign(ctx.deps, {
      resolveGoalTool: async () => ({
        scope: { allowed: [], requiresApproval: ["post_to_group"], disabled: [] },
      }),
    });
    const result = await applyTool(
      ctx as never,
      "post_to_group",
      { group_id: "group", message: "hello" },
      MAIN_EXECUTION,
    );
    expect(refusalCode(result)).toBe("private_chat_tool_unavailable");
    expect(created).toEqual([]);
    expect(pause).not.toHaveBeenCalled();
  });

  it("refuses a goal without a server grant even if the arguments claim one", async () => {
    const run = realGateRun({ auto: true, renew: true });
    run.ctx.run.trigger = "goal";
    const result = await applyTool(
      run.ctx as never,
      "save_page",
      { allowed: ["save_page"] },
      MAIN_EXECUTION,
    );
    expect(refusalCode(result)).toBe("goal_action_denied");
    expect(run.created).toHaveLength(0);
    expect(run.pause).not.toHaveBeenCalled();
  });

  it("uses the server scope at dispatch and refuses a helper the owner's reserved write", async () => {
    const run = realGateRun({ auto: true, rules: [alwaysAllowSavePage], renew: true });
    run.ctx.run.trigger = "goal";
    Object.assign(run.ctx.deps, { resolveGoalTool: async () => ({ scope: savePageScope }) });
    const nested = await applyTool(run.ctx as never, "save_page", {}, HELPER_EXECUTION);
    expect(refusalCode(nested)).toBe("goal_action_denied");
    expect(run.pause).not.toHaveBeenCalled();
    const result = await applyTool(run.ctx as never, "save_page", {}, MAIN_EXECUTION);
    expect(result).toEqual(approvalPausedToolResult());
    expect(run.pause).toHaveBeenCalledTimes(1);
    expect(run.created).toMatchObject([{ status: "intended" }]);
    expect(run.updates).toEqual([]);
    expect(currentGoalToolScope()).toBeUndefined();
  });

  it("does not post an approval card after the goal lease expires", async () => {
    const run = realGateRun({ auto: true, rules: [alwaysAllowSavePage], renew: false });
    run.ctx.run.trigger = "goal";
    Object.assign(run.ctx.deps, { resolveGoalTool: async () => ({ scope: savePageScope }) });
    const result = await applyTool(run.ctx as never, "save_page", {}, MAIN_EXECUTION);
    expect(result).toEqual(approvalPausedToolResult());
    expect(run.renew).not.toHaveBeenCalled();
    expect(run.pause).not.toHaveBeenCalled();
    expect(run.updates).toEqual([]);
  });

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
