import { AsyncLocalStorage } from "node:async_hooks";
import type { AgentToolExecutionObserver, ConnectorTool } from "@rakazo/adapter-kit";
import type { GoalActionPolicy, GoalActionReason, GoalActionScope } from "@rakazo/core";
import {
  BACKGROUND_HELPER_TRIGGER,
  batchActions,
  decideGoalActions,
  toolResultTaintsRun,
} from "@rakazo/core";
import { finishQueryTiming, withQueryTiming } from "@rakazo/db";
import { getLogger } from "@rakazo/logging";
import {
  isInternalTermination,
  isTerminatingReplyResult,
} from "../../approvals/approval-effect.js";
import { isOwnUsageChat, readUsage, readUsageRefusal } from "../../billing/read-usage.js";
import {
  READ_USAGE,
  READ_USAGE_ARGS_ERROR,
  readUsageArgs,
} from "../../billing/read-usage.tool-definition.js";
import { argumentGiven } from "../../bots/update-bot-patch.js";
import {
  credentialProxySignUpHeld,
  credentialProxyTools,
} from "../../credential-proxy/credential-proxy-tools.js";
import { phoneAppUsage } from "../../devices/tools/phone-app-usage.js";
import { PHONE_APP_USAGE_TOOL } from "../../devices/tools/phone-app-usage.tool-definition.js";
import type { GroupDecision } from "../../goals/approved-attempt.js";
import type { ApprovedGroupTool } from "../../goals/approved-group-tool.js";
import type { ApprovedToolResume } from "../../goals/tool-execution.js";
import { listChatTranscripts, readChatMeeting } from "../../meetings/meeting-chat.js";
import {
  meetingTranscriptArgs,
  READ_MEETING_TRANSCRIPT,
} from "../../meetings/meeting-chat.tool-definition.js";
import { teamChatTools } from "../../messaging/team-chat/team-chat-tools.js";
import { BROADCAST_TEAM_CHAT_REPLY } from "../../messaging/team-chat/team-chat-tools.tool-definition.js";
import { IMAGE_RETURNING_COMPUTER_TOOLS } from "../../models/model-vision.js";
import { MODEL_CANNOT_SEE_MESSAGE } from "../../models/model-vision.prompt.js";
import { personalCalendarTools } from "../../personal-calendar/personal-calendar.tool-definition.js";
import { calendarTool } from "../../personal-calendar/run-calendar-tool.js";
import { macAppTool } from "../../personal-calendar/run-mac-app-tool.js";
import {
  replayRoutineItemResult,
  runRoutineItemsTool,
} from "../../routines/items/routine-items.js";
import { ROUTINE_ITEMS_TOOL } from "../../routines/items/routine-items.tool-definition.js";
import { strategicInitiativeToolAllowed } from "../../routines/strategic-initiative.js";
import { macAppTools } from "../../tools/builtin.tool-definition.js";
import { EMAIL_ADDRESS_SETUP } from "../../tools/builtin-memory.tool-definition.js";
import type { RunContext } from "../assembly/run-context.js";
import { markReadOutsideContent } from "../assembly/run-context.js";
import type { GoalToolBinding } from "../executor/executor-deps.js";
import type { RunHold } from "../lifecycle/run-attempt.js";
import { isSubagentToolExecution } from "../lifecycle/run-effects.js";
import { noteComputerTaskStep } from "../lifecycle/run-progress.js";
import { logToolRefusal } from "../turn/tool-completion-audit.js";
import { locationInputRefusal, refusal, refusalCode } from "../turn/tool-refusal.js";
import { auditToolCall } from "./run-tool-audit.js";
import type { ToolCall, ToolHandler } from "./run-tool-gate.js";
import { gateToolCall } from "./run-tool-gate.js";
import type { ToolRequest } from "./run-tool-request.js";
import {
  prepareToolRequest as prepareRunToolRequest,
  resolveToolRequest,
} from "./run-tool-request.js";
import {
  BUILTIN_AGENT_TOOL_NAMES,
  COMPUTER_TOOL_NAMES,
  PAGE_BROWSER_TOOL_NAMES,
  PRIVATE_CHAT_HIDDEN_TOOLS,
  SUBAGENT_HIDDEN_TOOLS,
} from "./run-tool-selection.js";
import { computerUnavailableToolReason } from "./run-tool-selection.prompt.js";
import { approvalRuleTools } from "./run-tools-approval-rules.js";
import { collectionTools } from "./run-tools-collections.js";
import { computerTools, pageBrowserTool } from "./run-tools-computer.js";
import { devSandboxTools } from "./run-tools-dev-sandbox.js";
import { emailTools } from "./run-tools-email.js";
import { feedbackTools } from "./run-tools-feedback.js";
import { fileTools } from "./run-tools-files.js";
import { fleetTools } from "./run-tools-fleet.js";
import { cloudAgentTool, connectorTool, integrationTools } from "./run-tools-integrations.js";
import { memoryTools } from "./run-tools-memory.js";
import { messagingTools } from "./run-tools-messaging.js";
import { pageTools } from "./run-tools-pages.js";
import { phoneCallTools } from "./run-tools-phone-calls.js";
import { preferenceTools } from "./run-tools-preferences.js";
import { purchaseTools } from "./run-tools-purchases.js";
import { secretTools } from "./run-tools-secrets.js";
import { taskTools } from "./run-tools-tasks.js";
import {
  USER_COMPUTER_ACT_TOOL,
  USER_COMPUTER_OBSERVE_TOOL,
  USER_COMPUTER_SHELL_TOOL,
  USER_COMPUTER_TOOLS,
  userComputerAct,
  userComputerList,
  userComputerObserve,
  userComputerShell,
} from "./run-tools-user-computer.js";

/** The owner's own computer: its shell, screen and computer list. */
const ownComputerResult = (tool: string) =>
  USER_COMPUTER_TOOLS.has(tool) || tool === "user_computer_list";

const TOOL_HANDLERS = new Map<string, ToolHandler>([
  ...Object.entries(computerTools),
  ...Object.entries(devSandboxTools),
  ...Object.entries(fileTools),
  ...Object.entries(pageTools),
  ...Object.entries(memoryTools),
  [ROUTINE_ITEMS_TOOL, runRoutineItemsTool],
  [
    READ_MEETING_TRANSCRIPT,
    async (ctx, call) => {
      const input = meetingTranscriptArgs.safeParse(call.args);
      if (!input.success || !ctx.source.meetingChat || (await ctx.trust.receivedOutsideMessage())) {
        return call.finish({ error: "A meeting in this bot’s chat is required." });
      }
      const { meeting_id, offset, before } = input.data;
      if (!meeting_id)
        return call.finish(await listChatTranscripts(ctx.deps.prisma, ctx.run, before));
      const transcript = await readChatMeeting(ctx.deps.prisma, ctx.run, meeting_id, offset);
      return call.finish(transcript ?? { error: "The meeting transcript is unavailable." });
    },
  ],
  ...Object.entries(integrationTools),
  ...Object.entries(taskTools),
  ...Object.entries(collectionTools),
  ...Object.entries(messagingTools),
  ...Object.entries(teamChatTools),
  ...Object.entries(phoneCallTools),
  ...Object.entries(secretTools),
  ...Object.entries(credentialProxyTools),
  ...Object.entries(fleetTools),
  ["user_computer_list", userComputerList],
  [USER_COMPUTER_SHELL_TOOL, userComputerShell],
  [USER_COMPUTER_OBSERVE_TOOL, userComputerObserve],
  [USER_COMPUTER_ACT_TOOL, userComputerAct],
  ...Object.entries(purchaseTools),
  ...Object.entries(preferenceTools),
  ...Object.entries(feedbackTools),
  ...Object.entries(approvalRuleTools),
  ...Object.entries(emailTools),
  ...personalCalendarTools.map(({ name }) => [name, calendarTool] as const),
  [PHONE_APP_USAGE_TOOL, phoneAppUsage],
  [
    READ_USAGE,
    async (ctx, call) => {
      const input = readUsageArgs.safeParse(call.args);
      if (!input.success) return call.finish({ error: READ_USAGE_ARGS_ERROR });
      const refused = readUsageRefusal(
        ctx.source,
        await isOwnUsageChat(ctx.deps.prisma, ctx),
        await ctx.trust.receivedOutsideMessage(),
      );
      if (refused) return call.finish({ error: refused });
      return call.finish(await readUsage(ctx.deps.prisma, ctx.fleetRun, input.data));
    },
  ],
  ...macAppTools.map(({ name }) => [name, macAppTool] as const),
  ...[...PAGE_BROWSER_TOOL_NAMES].map((name) => [name, pageBrowserTool] as const),
]);

function toolHandler(name: string): ToolHandler {
  return (
    TOOL_HANDLERS.get(name) ?? (name.startsWith("cloud_agent_") ? cloudAgentTool : connectorTool)
  );
}

/**
 * What a goal's tools may do, as the server resolved it. It never comes from the model, a prompt
 * or tool arguments: only the code that starts a goal's work binds one to the run.
 */
export type GoalToolScope = {
  /** Actions the goal may take on its own. */
  readonly allowed: readonly string[];
  /** Actions that wait for a person's answer each time. */
  readonly requiresApproval: readonly string[];
  /** Actions refused outright. No preference, review, approval or nested call lifts them. */
  readonly disabled: readonly string[];
};

/** What a proposed tool call does, and whether a nested helper made it. */
type ProposedToolCall = {
  /** Actions the call takes; the strictest of them decides. */
  readonly actions: readonly string[];
  readonly child: boolean;
};

/** What the dispatch entry does with a proposed call. */
type PreparedToolCall =
  | { readonly outcome: "execute" }
  | { readonly outcome: "ask"; readonly action: string }
  | { readonly outcome: "deny"; readonly reason: GoalActionReason };

/**
 * The scope a nested execution may have: at most the parent's. A request can only drop allowed
 * actions or add refusals, never add an allowed action, and an action that needs a person's answer
 * is not handed down: a helper cannot wait for one, so such an action is refused to it even where
 * the parent lists it both ways.
 */
export function narrowGoalToolScope(
  scope: GoalToolScope,
  requested: { readonly allowed?: readonly string[]; readonly disabled?: readonly string[] } = {},
): GoalToolScope {
  return {
    allowed: scope.allowed.filter(
      (action) =>
        !scope.requiresApproval.includes(action) &&
        (!requested.allowed || requested.allowed.includes(action)),
    ),
    requiresApproval: [],
    disabled: [...new Set([...scope.disabled, ...(requested.disabled ?? [])])],
  };
}

/**
 * Judge one proposed tool call the way a goal's own actions are judged (decideGoalActions): a
 * refusal wins, then a person's answer, then what runs on its own. A nested call is judged against
 * the narrowed scope it may have, so delegating never widens what the goal allows.
 */
export function prepareToolRequest(
  goalContext: GoalToolScope,
  proposedCall: ProposedToolCall,
): PreparedToolCall {
  const scope = proposedCall.child ? narrowGoalToolScope(goalContext) : goalContext;
  const granted = [...new Set([...scope.allowed, ...scope.requiresApproval])];
  const actionScope: GoalActionScope = {
    goal: granted,
    member: granted,
    connection: granted,
    tool: granted,
  };
  const policy: GoalActionPolicy = { confirm: scope.requiresApproval, deny: scope.disabled };
  const decided = decideGoalActions(actionScope, proposedCall.actions, policy);
  if (decided.decision === "deny") return { outcome: "deny", reason: decided.reason };
  if (decided.decision === "approval") {
    const action = proposedCall.actions.find((one) => scope.requiresApproval.includes(one));
    return { outcome: "ask", action: action ?? proposedCall.actions[0]! };
  }
  return { outcome: "execute" };
}

const goalToolScopes = new AsyncLocalStorage<GoalToolScope>();

/**
 * The scope a binding inside another scope holds: at most its parent's and never looser. It can
 * drop allowed actions, add refusals or add actions that wait for a person's answer. An action
 * the parent makes wait keeps waiting, and an action a binding makes wait is not allowed on its
 * own: the main run is asked and a helper is refused.
 */
function bindGoalToolScope(parent: GoalToolScope, scope: GoalToolScope): GoalToolScope {
  const granted = new Set([...parent.allowed, ...parent.requiresApproval]);
  const disabled = [...new Set([...parent.disabled, ...scope.disabled])];
  const kept = (action: string) => granted.has(action) && !disabled.includes(action);
  const requiresApproval = [
    ...new Set([...parent.requiresApproval, ...scope.requiresApproval]),
  ].filter(kept);
  return {
    allowed: parent.allowed.filter(
      (action) =>
        kept(action) && scope.allowed.includes(action) && !requiresApproval.includes(action),
    ),
    requiresApproval,
    disabled,
  };
}

/**
 * Runs `work` with the goal's tool scope in force: every tool call it dispatches is judged
 * against the scope before it is gated. A nested helper call inside that work inherits the scope,
 * narrowed. Bind it only from server code that starts a goal's work. A scope bound inside another
 * is narrowed from it, so no nested binding widens what the outer one allows or lifts an approval
 * it requires, and it holds its own copies of the lists: a caller changing its arrays later
 * cannot widen or narrow the scope.
 */
export function runWithGoalToolScope<T>(scope: GoalToolScope, work: () => T): T {
  const parent = goalToolScopes.getStore();
  const bound: GoalToolScope = parent
    ? bindGoalToolScope(parent, scope)
    : {
        allowed: [...scope.allowed],
        requiresApproval: [...scope.requiresApproval],
        disabled: [...scope.disabled],
      };
  return goalToolScopes.run(bound, work);
}

/** The goal tool scope in force for the code that calls it, or undefined outside goal work. */
export function currentGoalToolScope(): GoalToolScope | undefined {
  return goalToolScopes.getStore();
}

/** What the approval gate hands back for one call: the call to run, or the result that ends it. */
export type ToolGateOutcome = { result: unknown; replayed?: true } | { call: ToolCall };

/** What one proposed call does: the actions of a batch, or else the name of the tool called. */
function goalCallActions(
  request: ToolRequest,
  connectorTool: ConnectorTool | undefined,
  renamedReplay: string | undefined,
) {
  const batch = connectorTool?.batch ? batchActions(connectorTool.batch, request.args) : undefined;
  if (!batch) return [renamedReplay ?? request.name];
  // A batch is judged by each action it runs. One that fails to name an action everywhere cannot
  // be shown to be allowed, so it is judged by the batch tool's own name too.
  return [
    ...new Set([
      ...(renamedReplay ? [renamedReplay] : batch.complete ? [] : [request.name]),
      ...batch.actions,
    ]),
  ];
}

/**
 * Runs one call's approval gate under the goal's own decision. The decision sits before the gate:
 * a refusal returns here, so neither the gate nor the tool handler sees the call, and no automatic
 * review or saved rule can lift it. An action that needs a person's answer marks the request as
 * the goal's and holds it with the frozen request: the gate asks the owner through its ordinary
 * card before any effect is claimed, whatever the approval mode, a standing consent or a saved
 * rule would have decided, whether the tool is built in or a connector's. An approved replay of
 * exactly this request is the one call that may run after that answer. If the gate still lets
 * such a call through without asking, it is refused here, and an effect the gate had claimed is
 * settled with the refusal: nothing runs and no tool is reached. A nested helper call is judged
 * against the narrowed scope, so delegating never widens what the goal allows.
 */
export async function gateToolCallUnderGoal(
  request: ToolRequest,
  executionId: string,
  gate: () => Promise<ToolGateOutcome>,
  connectorTool: ConnectorTool | undefined = request.resolvedTool,
): Promise<ToolGateOutcome> {
  const goalScope = currentGoalToolScope();
  // The resolver returns the key for a renamed replay only after checking the target and
  // restoring the approved arguments.
  const { nextApprovedTool, approvedEffectKey } = request;
  const renamedReplay =
    approvedEffectKey && nextApprovedTool !== request.name ? nextApprovedTool : undefined;
  const goalCall = goalScope
    ? prepareToolRequest(goalScope, {
        actions: goalCallActions(request, connectorTool, renamedReplay),
        child: isSubagentToolExecution(executionId),
      })
    : undefined;
  if (goalScope?.disabled.includes(request.name) || goalCall?.outcome === "deny") {
    return {
      result: refusal("goal_action_denied", `This goal does not allow ${request.name}.`),
    };
  }
  // An approved replay of exactly this request is the one call that may run after the ask. A
  // renamed connector tool answers by the approved effect, not only by the tool name.
  const approvedReplay =
    request.nextApprovedTool === request.name || Boolean(request.approvedEffectKey);
  const goalNeedsAnswer = goalCall?.outcome === "ask" && !approvedReplay;
  if (goalNeedsAnswer) {
    request.goalApproval = true;
    request.heldForApproval = true;
    request.ignoresAllowRules = true;
  }
  const outcome = await gate();
  // The gate let the call through without asking: the goal still needs the person's answer, so
  // nothing runs and no tool is reached. An effect the gate claimed for the call is completed
  // with the refusal, so it does not stay claimed.
  if (goalNeedsAnswer && "call" in outcome) {
    const refused = refusal(
      "goal_action_needs_approval",
      `This goal needs the owner's approval to run ${request.name}.`,
    );
    return { result: outcome.call.claimedEffect ? await outcome.call.finish(refused) : refused };
  }
  return outcome;
}

/** Run one tool call of this run's model: gate it, then hand it to its tool family. */
export async function applyTool(
  ctx: RunContext,
  name: string,
  args: Record<string, unknown>,
  executionId: string,
  _route?: unknown,
  observer?: AgentToolExecutionObserver,
) {
  ctx.state.toolStarted = true;
  // Resolve before approval and effect recording. A remote server is a write even
  // though asking to sign in to a catalog app only posts a card.
  if (
    name === "connect_app" &&
    typeof args.app === "string" &&
    /^https?:\/\//i.test(args.app.trim()) &&
    URL.canParse(args.app)
  ) {
    if (
      !["connect_app", "add_mcp_server"].every((required) =>
        ctx.tools.offered.some((tool) => tool.name === required),
      )
    )
      return { error: "Remote app connections are unavailable." };
    const endpoint = args.app.trim();
    name = "add_mcp_server";
    args = {
      endpoint,
      name: args.name ?? new URL(endpoint).hostname,
      transport: args.transport ?? "streamable_http",
    };
  }
  // Refused there: a routine with its owner's computer is never offered update_bot.
  if (ctx.source.ownerComputerRoutine) return dispatchTool(ctx, name, args, executionId, observer);
  // A bot naming itself in bot_id means its own settings. Dropping it here sends the call down
  // the own path everywhere: preparation, the stored approval, the handler and its taint check.
  if (
    name === "update_bot" &&
    typeof args.bot_id === "string" &&
    args.bot_id.trim() === ctx.bot.id
  ) {
    const { bot_id: _self, ...own } = args;
    args = own;
  }
  if (name === "update_bot" && ownFieldsBesideInstructions(args).length)
    return applyOwnUpdateWithInstructions(ctx, args, executionId, observer);
  return dispatchTool(ctx, name, args, executionId, observer);
}

/** The other fields an own update_bot call changes along with its instructions, if it does. */
function ownFieldsBesideInstructions(args: Record<string, unknown>): string[] {
  const { instructions, instructions_offset, instructionsOffset, bot_id, ...rest } = args;
  if (
    argumentGiven(bot_id) ||
    !argumentGiven(instructions) ||
    // Zero is the default offset, which the update drops, so only a later page makes this a read.
    ((instructions_offset ?? instructionsOffset) !== 0 &&
      argumentGiven(instructions_offset ?? instructionsOffset))
  )
    return [];
  // Only the gate sets these; a model sending them is ignored.
  const { previousInstructions, previousInstructionsFromBaseline, reason, ...fields } = rest;
  return Object.keys(fields).filter((key) => argumentGiven(fields[key]));
}

/**
 * An own update_bot call that changes instructions along with other fields runs as two calls:
 * the other fields first, as they would alone, then the instructions, which may be held for
 * approval. An approval therefore only ever covers the instructions it shows.
 */
async function applyOwnUpdateWithInstructions(
  ctx: RunContext,
  args: Record<string, unknown>,
  executionId: string,
  observer: AgentToolExecutionObserver | undefined,
) {
  const others = ownFieldsBesideInstructions(args);
  const { approvedReplays } = ctx.tools;
  // Resuming after the instructions were approved: the other fields were saved before they
  // were held, so only the instructions replay.
  const resumingInstructions =
    approvedReplays.nextToolName() === "update_bot" &&
    typeof (approvedReplays.nextRequest() as { previousInstructions?: unknown } | undefined)
      ?.previousInstructions === "string";
  const profile = resumingInstructions
    ? undefined
    : await dispatchTool(
        ctx,
        "update_bot",
        Object.fromEntries(others.map((key) => [key, args[key]])),
        executionId,
        observer,
      );
  if (profile && isInternalTermination(profile)) return profile;
  if (profile && isToolError(profile))
    return wrapError(profile, `${errorText(profile)} Your instructions were not saved either.`);
  const set = await dispatchTool(
    ctx,
    "update_bot",
    { instructions: args.instructions },
    executionId,
    observer,
  );
  if (isInternalTermination(set)) return set;
  // A profile part that only repeated current values was answered as a read; it saved nothing.
  // When resuming, it was saved before the instructions were held.
  const changed =
    profile && "ok" in (profile as object) ? (profile as Record<string, unknown>) : {};
  const saved = !profile || "ok" in changed ? others : [];
  if (isToolError(set))
    return wrapError(
      set,
      `${saved.length ? `Your ${saved.join(", ")} changes were saved, but your instructions were not: ` : ""}${errorText(set)}`,
    );
  return { ...changed, ...(set as Record<string, unknown>), saved: [...saved, "instructions"] };
}

function wrapError(result: unknown, error: string): { error: string } {
  const code = refusalCode(result);
  return code ? refusal(code, error) : { error };
}

function errorText(result: unknown): string {
  const error = (result as { error?: unknown }).error;
  return typeof error === "string" ? error : "it was refused.";
}

async function dispatchTool(
  ctx: RunContext,
  name: string,
  args: Record<string, unknown>,
  executionId: string,
  observer: AgentToolExecutionObserver | undefined,
) {
  return withQueryTiming(async () => {
    const started = performance.now();
    let last = started;
    const phases: Record<string, number> = {};
    let phase = "prepare";
    function advance(next: string) {
      const now = performance.now();
      phases[`tool.${phase}_ms`] = Math.round(now - last);
      phase = next;
      last = now;
    }
    try {
      const dispatch = (binding?: GoalToolBinding) =>
        dispatchTimedTool(ctx, name, args, executionId, observer, advance, binding);
      if (ctx.run.trigger !== "goal") return await dispatch();
      const binding = await ctx.deps.resolveGoalTool?.({
        runId: ctx.runId,
        attemptId: ctx.attempt.id,
        workerId: ctx.workerId,
        fence: ctx.fence,
        executionId,
        name,
        args,
      });
      if (!binding) return refusal("goal_action_denied", "This goal has no active tool grant.");
      return await runWithGoalToolScope(binding.scope, () => dispatch(binding));
    } finally {
      advance("done");
      const queries = finishQueryTiming();
      getLogger().info("run.tool_timing", {
        "run.id": ctx.runId,
        ...phases,
        "tool.total_ms": Math.round(last - started),
        "tool.driver_calls": queries?.["run.setup_driver_calls"],
        "tool.driver_active_ms": queries?.["run.setup_driver_active_ms"],
        "tool.pool_max_wait_ms": queries?.["run.pool_max_wait_ms"],
        "tool.pool_max_session_ms": queries?.["run.pool_max_session_ms"],
      });
    }
  });
}

async function dispatchTimedTool(
  ctx: RunContext,
  name: string,
  args: Record<string, unknown>,
  executionId: string,
  observer: AgentToolExecutionObserver | undefined,
  advance: (phase: string) => void,
  binding?: GoalToolBinding,
) {
  ctx.context.signal.throwIfAborted();
  // A call turned away before its tool runs is logged by its refusal code. `target` is the
  // connector tool a catalog call resolved to.
  const logRefusal = <T>(refused: T, target?: string): T => {
    const logged = logToolRefusal(
      {
        spaceId: ctx.run.spaceId,
        threadId: ctx.thread.id,
        botId: ctx.bot.id,
        runId: ctx.runId,
        trigger: ctx.run.trigger,
      },
      name,
      refused,
      ctx.secrets,
      target === name ? undefined : target,
    );
    if (logged) {
      ctx.state.toolRefusals ??= new Map();
      ctx.state.toolRefusals.set(executionId, logged);
    }
    return refused;
  };
  const refuse = logRefusal;
  if (!strategicInitiativeToolAllowed(name, ctx.run)) {
    return refuse(
      refusal(
        "daily_check_in_tool_not_allowed",
        "Daily check-ins can only ask the user. Put any reminder in your final reply.",
      ),
    );
  }
  if (ctx.state.handedOff) {
    return refuse(
      refusal(
        "stage_handed_off",
        "This stage was handed off. End the turn without more tool calls.",
      ),
    );
  }
  if (ctx.tools.disabled.has(name)) {
    return refuse(refusal("tool_disabled", "This tool is disabled for this bot."));
  }
  // A routine with its owner's computer may run only what it was offered, whatever name the
  // runtime emits. It is offered no catalog or connector tool, so no call of its remaps either.
  if (ctx.source.ownerComputerRoutine && !ctx.tools.offered.some((tool) => tool.name === name)) {
    return refuse(refusal("tool_not_offered", `${name} is not available in this run.`));
  }
  // Only offered tools reach the model, but a runtime can still emit any name, and a connector
  // tool named like a local one still runs the local handler.
  if (
    ctx.run.trigger === BACKGROUND_HELPER_TRIGGER &&
    (BUILTIN_AGENT_TOOL_NAMES.has(name) || TOOL_HANDLERS.has(name)) &&
    (SUBAGENT_HIDDEN_TOOLS.has(name) || !ctx.tools.builtins.some((tool) => tool.name === name))
  ) {
    return refuse(
      refusal(
        "helper_tool_unavailable",
        `${name} is not available to a subagent. Say in your result what the parent should do.`,
      ),
    );
  }
  // The goal gate can hand a frozen proposal to the owner, never to the ordinary post handler.
  const proposalOnly =
    name === "post_to_group" &&
    ctx.run.trigger === "goal" &&
    ctx.privateMemberUserId === ctx.run.userId &&
    binding?.groupApproval &&
    binding.scope.requiresApproval.includes(name) &&
    !isSubagentToolExecution(executionId) &&
    ctx.tools.builtins.some((tool) => tool.name === name);
  if (ctx.privateMemberUserId && PRIVATE_CHAT_HIDDEN_TOOLS.has(name) && !proposalOnly) {
    return refuse(
      refusal("private_chat_tool_unavailable", `${name} is not available in a private chat.`),
    );
  }
  if (name === ROUTINE_ITEMS_TOOL && !ctx.tools.routineItems) {
    return refuse(
      refusal("routine_items_unavailable", "Item tracking is unavailable in this run."),
    );
  }
  if (Object.hasOwn(memoryTools, name) && !ctx.tools.offered.some((tool) => tool.name === name)) {
    return refuse(
      refusal("memory_tool_unavailable", "This memory tool is unavailable in this run."),
    );
  }
  // Calls belong to the owner's own chat; a run not offered them never places or reads one.
  if (
    Object.hasOwn(phoneCallTools, name) &&
    !ctx.tools.offered.some((tool) => tool.name === name)
  ) {
    return refuse(refusal("phone_calls_unavailable", `${name} is not available in this run.`));
  }
  if (COMPUTER_TOOL_NAMES.has(name) && ctx.computer?.available === false) {
    return refuse(refusal("computer_unavailable", computerUnavailableToolReason(name)));
  }
  if (PAGE_BROWSER_TOOL_NAMES.has(name) && !ctx.computer.pageBrowserAllowed) {
    return refuse(
      refusal("page_browser_unavailable", "Page browser is unavailable on this computer."),
    );
  }
  if (IMAGE_RETURNING_COMPUTER_TOOLS.has(name) && !ctx.computer.acceptsImages) {
    return refuse(refusal("model_cannot_see_images", MODEL_CANNOT_SEE_MESSAGE));
  }
  // Even read-only discovery and search can send their arguments to another service.
  const blocked = locationInputRefusal(ctx, args);
  if (blocked) return refuse(blocked);
  const request = await resolveToolRequest(ctx, name, args, executionId, binding?.approved?.call);
  if ("error" in request) return refuse(request);
  // A catalog call resolves to a connector tool after the checks above; one named like a local
  // tool (message_agent, cloud_agent_*, ...) would otherwise run that local handler instead.
  if (request.catalogRemapped && toolHandler(request.name) !== connectorTool) {
    return refuse(
      refusal("connector_name_conflict", "Connector tool name conflicts with a built-in tool"),
      request.name,
    );
  }
  // A claim can finish in this run. Check before asking the owner to approve a send.
  if (
    name === "send_email" &&
    ctx.tools.builtins.some((tool) => tool.name === "claim_email_address") &&
    !(await ctx.deps.prisma.botEmailAddress.findUnique({
      where: { botId: ctx.bot.id },
      select: { name: true },
    }))
  ) {
    return { sent: false, next: EMAIL_ADDRESS_SETUP };
  }
  const refused = await prepareRunToolRequest(ctx, request);
  if (refused) return refuse(refused, request.name);
  // A goal's own action decision comes before the gate: a refusal never reaches it, and an action
  // that needs a person asks once with the frozen request. A nested helper call is narrowed.
  const gate = await gateToolCallUnderGoal(
    request,
    executionId,
    async () => {
      if (await credentialProxySignUpHeld(ctx, request)) {
        request.heldForApproval = true;
        request.ignoresAllowRules = true;
      }
      noteComputerTaskStep(ctx.state.reply, request.name);
      advance("gate");
      if (binding?.approved) {
        const { dispatchGoalTool } = await import("../../goals/tool-execution.js");
        const { call, adapter } = binding.approved;
        return {
          result: await dispatchGoalTool(call, adapter, {
            runId: ctx.runId,
            attemptId: ctx.attempt.id,
            workerId: ctx.workerId,
            fence: ctx.fence,
            signal: ctx.context.signal,
            name: request.name,
            args: request.args,
          }),
        };
      }
      if (binding && (request.approvedEffectKey || request.nextApprovedTool)) {
        return { result: refusal("goal_action_denied", "This goal needs a current approval.") };
      }
      return gateToolCall(ctx, request, observer, binding?.groupApproval);
    },
    request.resolvedTool ?? ctx.tools.connector.get(name),
  );
  if ("result" in gate) {
    advance("short_circuit");
    const ownProfile = name === "update_bot" && !argumentGiven(args.bot_id);
    if (gate.replayed && toolResultTaintsRun(request.name) && !ownProfile) {
      await markReadOutsideContent(ctx, gate.result, {
        ownComputer: ownComputerResult(request.name),
      });
    }
    // A replayed broadcast already answered in the channel, as a fresh one does.
    if (
      gate.replayed &&
      request.name === BROADCAST_TEAM_CHAT_REPLY &&
      (gate.result as { ok?: unknown } | null)?.ok === true
    )
      ctx.state.teamChatBroadcastSent = true;
    if (gate.replayed && request.name === ROUTINE_ITEMS_TOOL) {
      return replayRoutineItemResult(ctx, request.args, executionId, gate.result);
    }
    // A held call may still run and a replayed one already did, so neither read nothing.
    return logRefusal(gate.result, request.name);
  }
  // Only a call that ran can have taken in outside content; one refused above, or whose approval
  // was denied, never did. A call that failed partway still counts.
  const runHandler = async () => {
    advance("handler");
    let result: unknown;
    try {
      result = await toolHandler(gate.call.name)(ctx, gate.call);
      return result;
    } finally {
      advance("taint");
      // Editing its own profile returns only what this run wrote; a child's profile is another
      // bot's.
      const ownProfile = name === "update_bot" && !argumentGiven(args.bot_id);
      if (toolResultTaintsRun(name) && !ownProfile)
        await markReadOutsideContent(ctx, result, {
          ownComputer: ownComputerResult(name),
        });
    }
  };
  if (!gate.call.applied) return runHandler();
  let outcome: "success" | "failure" = "failure";
  try {
    const result = await runHandler();
    if (!isToolError(result)) outcome = "success";
    return result;
  } finally {
    advance("audit");
    const route = gate.call.connectorCall.route;
    await auditToolCall(ctx, gate.call.name, outcome, {
      effectId: gate.call.applied.effect.id,
      autoApproved: gate.call.bypassApproval,
      ...(route?.connectionId && {
        connectorId: route.connectorId,
        connectionId: route.connectionId,
      }),
    });
  }
}

export function isToolError(result: unknown): boolean {
  if (typeof result !== "object" || result === null) return false;
  if ("error" in result) return true;
  return isTerminatingReplyResult(result);
}

export async function applyApprovedTool(
  hold: RunHold,
  service: ApprovedGroupTool,
  decision: GroupDecision,
  signal: AbortSignal,
): Promise<ApprovedToolResume> {
  const { run, runId, attempt, workerId, fence, deps, lease } = hold;
  const { actionId, messageId } = decision;
  if (run.trigger !== "goal" || service.spaceId !== run.spaceId || !lease.valid || signal.aborted)
    return { kind: "refused", reason: "stale_attempt" };
  if (!(await service.verifyAttachment(decision, signal)))
    return { kind: "refused", reason: "attachment_changed" };
  const { resumeApprovedTool } = await import("../../goals/tool-execution.js");
  return resumeApprovedTool(runId, messageId, actionId, {
    claimedAttempt: decision.state === "sending" ? decision.attempt : undefined,
    liveAttempt: async (id) =>
      id === runId && lease.valid && !signal.aborted
        ? {
            runId,
            attemptId: attempt.id,
            workerId,
            fence,
            signal,
            threadId: run.threadId,
            botId: run.botId,
          }
        : null,
    currentPolicy: (tx, identity) => service.readCurrentPolicy(tx, identity),
    adapter: {
      jobs: deps.jobs,
      transaction: (work) => deps.prisma.$transaction(work),
      send: (request, signal) => service.send(request, signal),
    },
  });
}
