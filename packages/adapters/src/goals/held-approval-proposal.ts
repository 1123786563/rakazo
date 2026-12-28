import type { AgentRunModel } from "@rakazo/adapter-kit";
import { createGoalBudgetService } from "@rakazo/db";
import type { RunHold } from "../runs/lifecycle/run-attempt.js";
import { pauseGoalForDecision } from "../runs/turn/run-turn-pause.js";
import type { GoalModelCallBudget, RecordedModelCall } from "./model-budget.js";
import { budgetedCallObserver, reservationBindingOf } from "./model-budget.js";
import type { GoalGroupApproval } from "./tool-proposal.js";

type HeldQuote = NonNullable<Parameters<ReturnType<typeof createGoalBudgetService>["consume"]>[1]>;

type ConfiguredProposal = Readonly<
  Omit<GoalGroupApproval, "producerCallId" | "runId" | "attemptId" | "fence" | "wait">
>;

declare module "../runs/executor/executor-deps.js" {
  interface ExecutorDeps {
    readonly heldApprovalProposal?: ConfiguredProposal;
  }
}

export function bindHeldApprovalBudget(
  hold: RunHold,
  quote: Omit<HeldQuote, "runId" | "attemptId" | "workerId" | "fence" | "spaceId" | "userId">,
  budget: GoalModelCallBudget,
  assertDispatch?: () => void,
) {
  const configured = hold.deps.heldApprovalProposal;
  if (
    !configured ||
    configured.goalId !== quote.goalId ||
    configured.grantEpoch !== quote.grantEpoch
  )
    return;
  const proposal = structuredClone(configured);
  const identity = {
    runId: hold.runId,
    attemptId: hold.attempt.id,
    workerId: hold.workerId,
    fence: hold.fence,
    spaceId: hold.run.spaceId,
    userId: hold.run.userId,
  };
  const heldQuote = { ...quote, ...identity };
  const service = createGoalBudgetService(hold.deps.prisma);
  const calls = new Map<
    string,
    { permit: RecordedModelCall; state: "consumed" | "recording" | "recorded" }
  >();
  const localBudget: GoalModelCallBudget = {
    payers: budget.payers,
    gate: (call) => budget.gate(call),
    async consume(permit) {
      if (!hold.lease.valid || permit.goalId !== proposal.goalId) return false;
      const snapshot = { ...permit };
      if (!(await service.consume(reservationBindingOf(snapshot), heldQuote, assertDispatch)))
        return false;
      calls.set(snapshot.callId, { permit: snapshot, state: "consumed" });
      return true;
    },
    async record(entry) {
      // A record started before consumption cannot claim a permit issued while it waits.
      const call = calls.get(entry.callId);
      if (!call) return budget.record(entry);
      const { permit } = call;
      if (
        call.state !== "consumed" ||
        permit.goalId !== entry.goalId ||
        permit.priceVersion !== entry.priceVersion ||
        permit.modelRef !== entry.modelRef ||
        permit.payer !== entry.payer ||
        permit.payerRef !== entry.payerRef ||
        permit.upperMicros !== entry.upperMicros
      )
        return;
      call.state = "recording";
      try {
        await budget.record({ ...entry });
        call.state = "recorded";
      } catch (error) {
        call.state = "consumed";
        throw error;
      }
    },
  };
  return {
    budget: localBudget,
    proposalFor(producerCallId: string) {
      if (!hold.lease.valid || calls.get(producerCallId)?.state !== "recorded") return;
      calls.delete(producerCallId);
      return { ...proposal, ...identity, producerCallId };
    },
  };
}

export function heldApprovalTurn(
  hold: RunHold,
  budget: GoalModelCallBudget,
  assertDispatch?: () => void,
) {
  const { goalModelTrial: trial, resolveGoalTool } = hold.deps;
  if (hold.run.trigger !== "goal" || !trial || !resolveGoalTool || !hold.lease.valid) return;
  const { scope } = trial;
  if (
    scope.runId !== hold.runId ||
    scope.workerId !== hold.workerId ||
    scope.attemptId !== hold.attempt.id ||
    scope.fence !== hold.fence ||
    scope.spaceId !== hold.run.spaceId ||
    scope.userId !== hold.run.userId
  )
    return;
  const binding = bindHeldApprovalBudget(
    hold,
    {
      goalId: scope.goalId,
      memberId: scope.memberId,
      batchId: scope.batchId,
      generation: scope.generation,
      grantEpoch: scope.grantEpoch,
      ...scope.source,
    },
    budget,
    assertDispatch,
  );
  if (!binding) return;
  // A tool dispatch has no model-call identifier. Never guess between multiple calls.
  let calls = 0;
  let completed: string | undefined;
  const wrap = (model: AgentRunModel): AgentRunModel => {
    const observer = budgetedCallObserver(model.callObserver, binding.budget);
    let pending: { reservation: string; callId: string } | undefined;
    return {
      ...model,
      callObserver: {
        ...observer,
        async beforeCall(call) {
          calls++;
          const reservation = await observer.beforeCall(call);
          if (calls === 1 && call.callId && call.runId === hold.runId)
            pending = { reservation, callId: call.callId };
          return reservation;
        },
        async afterCall(reservation, usage) {
          const current = pending;
          pending = undefined;
          const result = await observer.afterCall(reservation, usage);
          if (usage && current?.reservation === reservation) completed = current.callId;
          return result ?? undefined;
        },
      },
    };
  };
  const resolve: typeof resolveGoalTool = async (request) => {
    const grant = await resolveGoalTool(request);
    if (request.name !== "post_to_group" || !grant || grant.approved) return grant;
    if (
      !grant.scope.requiresApproval.includes(request.name) ||
      request.runId !== hold.runId ||
      request.attemptId !== hold.attempt.id ||
      request.fence !== hold.fence ||
      request.workerId !== hold.workerId ||
      calls !== 1 ||
      !completed
    )
      return null;
    const proposal = binding.proposalFor(completed);
    if (!proposal) return null;
    return {
      scope: grant.scope,
      groupApproval: {
        ...proposal,
        async wait(decision) {
          await pauseGoalForDecision(
            hold.deps,
            {
              goalId: scope.goalId,
              batchId: scope.batchId,
              runId: hold.runId,
              attemptId: hold.attempt.id,
              holder: hold.workerId,
              leaseFence: hold.fence,
            },
            decision,
          );
        },
      },
    };
  };
  return { wrap, resolve };
}
