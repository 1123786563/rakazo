import { isDeepStrictEqual } from "node:util";
import { createModels, fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai";
import type { ModelCallObserver } from "@rakazo/adapter-kit";
import { ClientError } from "@rakazo/core";
import type { GoalBudgetRequest, PrismaClient } from "@rakazo/db";
import { createGoalBudgetService, currentDbContext, runAsTenant } from "@rakazo/db";
import type { RunHold } from "../runs/lifecycle/run-attempt.js";
import { runGoalModelTurn } from "../runs/turn/run-model-turn.js";
import { heldApprovalTurn } from "./held-approval-proposal.js";
import type { GoalModelCallBudget } from "./model-budget.js";
import {
  budgetedCallObserver,
  ModelBudgetWaitError,
  reservationBindingOf,
} from "./model-budget.js";
import type { GoalOfflineHost, prepareGoalModelTrialInput } from "./model-trial-input.js";

type Quote = NonNullable<Parameters<ReturnType<typeof createGoalBudgetService>["reserve"]>[1]>;

interface Grant {
  readonly budget: GoalBudgetRequest;
  readonly held: Quote;
  readonly payers: GoalModelCallBudget["payers"];
}

interface Dispatch {
  callId: string;
  signal: AbortSignal;
  /** The host owns the original call, active step and amount. Revocation removes the grant. */
  authorized: (callId: string) => Grant | undefined;
  inputTokensEstimate: number;
  maxOutputTokens: number;
  approvalHold?: RunHold;
}

/** Dispatch one server-authorized call on the existing claim. */
export async function dispatchGoalModelCall<
  T extends { usage: Parameters<ModelCallObserver["afterCall"]>[1] },
>(prisma: PrismaClient, options: Dispatch, send: (callId: string) => Promise<T | undefined>) {
  const { inputTokensEstimate, maxOutputTokens, callId, signal, authorized, approvalHold } =
    options;
  const wait = { kind: "wait" } as const;
  if (!callId || !signal || signal.aborted || typeof authorized !== "function") return wait;
  const grant = structuredClone(authorized(callId));
  if (!grant?.held || grant.budget.callId !== callId) return wait;
  const { budget, held, payers } = grant;
  const { runId, provider, model, window } = budget;
  const service = createGoalBudgetService(prisma);
  if (
    !payers.includes(budget.fundingSource) ||
    (approvalHold &&
      (approvalHold.runId !== runId ||
        approvalHold.attempt.id !== held.attemptId ||
        approvalHold.workerId !== held.workerId ||
        approvalHold.fence !== held.fence)) ||
    ((approvalHold || callId.startsWith("goal-offline:")) &&
      callId !== service.offlineCallId(runId, held.attemptId, held.stepKey))
  )
    return wait;
  const current = () => !signal.aborted && isDeepStrictEqual(authorized(callId), grant);
  if (!current()) return wait;
  const assertDispatch = () => {
    if (!current()) throw new ModelBudgetWaitError("reservation_mismatch");
  };
  const reservation = await service.reserve(budget, held);
  if (reservation.code === "budget_wait")
    return {
      kind: "budget_wait",
      attemptKey: reservation.attemptKey,
      reason: reservation.reason,
    } as const;
  if (reservation.code === "blocked" || reservation.replayed) return wait;

  let producerCallId: string | undefined;
  const gate: GoalModelCallBudget = {
    payers,
    async gate(call) {
      if (
        !current() ||
        call.runId !== runId ||
        call.callId !== callId ||
        call.provider !== provider ||
        call.modelId !== model
      )
        throw new ModelBudgetWaitError("reservation_mismatch");
      return {
        request: {
          callId,
          modelRef: model,
          limitMicros: window.capMicros,
          heldMicros: reservation.heldMicros,
          changedEvents: 1,
          idleHours: 0,
        },
        committedReservation: reservation.committedReservation,
      };
    },
    consume: (permit) => service.consume(reservationBindingOf(permit), held, assertDispatch),
    record(entry) {
      // D25 has already persisted the usage attribution in its reservation transaction.
      producerCallId = entry.callId;
    },
  };
  const approval = approvalHold && heldApprovalTurn(approvalHold, gate, assertDispatch);
  const observer = approval
    ? approval.wrap({ provider, id: model }).callObserver!
    : budgetedCallObserver(undefined, gate);
  let reservationId: string;
  try {
    if ((approvalHold && !approval) || !current()) return wait;
    reservationId = await observer.beforeCall({
      callId,
      runId,
      provider,
      modelId: model,
      inputTokensEstimate,
      maxOutputTokens,
    });
  } catch (error) {
    if (error instanceof ModelBudgetWaitError) return wait;
    throw error;
  } finally {
    if (!producerCallId) await reservation.releaseUnconsumed?.();
  }
  if (!current() || !producerCallId || producerCallId !== callId) return wait;
  const result = await send(producerCallId);
  if (!result || !current()) return wait;
  await observer.afterCall(reservationId, result.usage);

  return { kind: "sent", result, producerCallId, approval } as const;
}

interface ActiveStep {
  held: Quote;
  prepared: NonNullable<Awaited<ReturnType<typeof prepareGoalModelTrialInput>>>;
  signal: AbortSignal;
  current: () => boolean;
}
declare module "../runs/executor/executor-deps.js" {
  interface ExecutorDeps {
    bindGoalComparisons?: (step: ActiveStep) => (() => void) | undefined;
  }
}

/** Only server-listed alternatives can read the same input. Their replies cannot propose actions. */
export function createGoalComparisons(prisma: PrismaClient, host: GoalOfflineHost | undefined) {
  const claim = host?.nextClaim;
  if (!claim?.comparisons?.length || !host) return;
  const handlers = new Map(
    claim.comparisons.map(({ callId, respond, signal }) => [callId, { respond, signal }]),
  );
  if (handlers.size !== claim.comparisons.length) return;
  const { source, ...identity } = structuredClone(claim.scope);
  const limits = structuredClone(host.limits);
  const meter = structuredClone(claim.metering);
  let active: (ActiveStep & { stop: AbortController }) | undefined;
  return {
    bind(step: ActiveStep) {
      if (
        active ||
        !isDeepStrictEqual(step.held, { ...identity, ...source, attemptId: step.held.attemptId }) ||
        !isDeepStrictEqual(step.prepared.limits, limits) ||
        !isDeepStrictEqual(claim.metering, meter)
      )
        return;
      const stop = new AbortController();
      active = { ...step, stop };
      return () => {
        active = undefined;
        stop.abort();
      };
    },
    async compare(callId: string) {
      const step = active;
      const entry = handlers.get(callId);
      const wait = { kind: "wait" } as const;
      if (
        !step ||
        !entry?.signal ||
        entry.signal.aborted ||
        !callId ||
        callId.startsWith("goal-offline:")
      )
        return wait;
      const { prepared, held } = step;
      const caller = currentDbContext();
      if (
        caller?.kind === "tenant" &&
        (caller.spaceId !== held.spaceId || caller.userId !== held.userId)
      )
        return wait;
      const signal = AbortSignal.any([step.signal, step.stop.signal, entry.signal]);
      const budget = { ...prepared.budget, callId };
      const { model, provider } = budget;
      const current = () =>
        active === step &&
        step.current() &&
        host.nextClaim === claim &&
        !signal.aborted &&
        isDeepStrictEqual(host.limits, limits) &&
        isDeepStrictEqual(claim.metering, meter) &&
        isDeepStrictEqual(claim.scope, { ...identity, source });
      const fixture = fauxProvider({ models: [{ id: model }] });
      fixture.setResponses([
        async (_context, opts, _state, actual) => {
          if (
            !current() ||
            !opts?.signal ||
            opts.signal.aborted ||
            actual.provider !== provider ||
            actual.id !== model ||
            opts.maxTokens !== limits.maxOutputTokens
          )
            throw new Error("Goal comparison changed");
          return fauxAssistantMessage(
            await entry.respond({
              input: prepared.input,
              callId,
              model,
              provider,
              signal: opts.signal,
              maxOutputTokens: opts.maxTokens,
            }),
          );
        },
      ]);
      const models = createModels();
      models.setProvider(fixture.provider);
      const turn = { models, model: fixture.getModel(), input: prepared.input, limits };
      if (turn.model.provider !== provider || turn.model.id !== model) return wait;
      try {
        const outcome = await runAsTenant(held, () =>
          dispatchGoalModelCall(
            prisma,
            {
              signal,
              callId,
              authorized: (id) =>
                id === callId && current() ? { budget, payers: prepared.payers, held } : undefined,
              inputTokensEstimate: prepared.input.length,
              maxOutputTokens: limits.maxOutputTokens,
            },
            () => runGoalModelTurn(turn, signal),
          ),
        );
        if (outcome.kind === "wait" || !current()) return wait;
        if (!(await prepared.revalidate()) || !current()) return wait;
        if (outcome.kind === "budget_wait") return outcome;
        return {
          kind: "sent",
          producerCallId: outcome.producerCallId,
          summary: outcome.result.summary,
        } as const;
      } catch (error) {
        if (error instanceof ClientError && error.code === "stale") return wait;
        throw error;
      }
    },
  };
}
