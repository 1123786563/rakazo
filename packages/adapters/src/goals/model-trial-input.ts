import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { createModels, fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai";
import type { GoalBudgetRequest, PrismaClient } from "@rakazo/db";
import { runAsSystemInTransaction, runAsTenant } from "@rakazo/db";
import { prepareQuoteSnapshotKeys, readQuoteSnapshotIn } from "@rakazo/db/goal-quote-snapshot";
import type { ExecutorDeps } from "../runs/executor/executor-deps.js";

type TrialScope = {
  spaceId: string;
  userId: string;
  memberId: string;
  goalId: string;
  batchId: string;
  generation: bigint;
  grantEpoch: bigint;
  runId: string;
  attemptId: string;
  workerId: string;
  fence: number;
  source: { seq: bigint; stepKey: string; payloadHash: string };
};

type Metering = Pick<
  GoalBudgetRequest,
  "payerRef" | "fundingSource" | "priceVersion" | "upperMicros" | "window"
>;

export type GoalModelTrial = {
  readonly kind: "offline";
  readonly scope: TrialScope;
  readonly metering: Metering;
  readonly fixtureResponse: string;
};

export type HeldGoalInterpretation = {
  scope: TrialScope;
  metering: Metering;
  leaseExpiresAt: Date;
  decision: { kind: "unchanged" | "complete" } | { kind: "interpret"; input: string };
};

/** The held facts must come from the locked source, lease and payer read in the executor. */
export async function prepareGoalModelTrialInput(
  { prisma, goalModelTrial: trial }: Pick<ExecutorDeps, "prisma" | "goalModelTrial">,
  held: HeldGoalInterpretation,
  signal: AbortSignal,
) {
  if (
    trial?.kind !== "offline" ||
    held.decision.kind !== "interpret" ||
    signal.aborted ||
    !(held.leaseExpiresAt.getTime() > Date.now()) ||
    !isDeepStrictEqual(trial.scope, held.scope) ||
    !isDeepStrictEqual(trial.metering, held.metering) ||
    !held.scope.source.payloadHash ||
    !held.metering.payerRef ||
    !held.metering.priceVersion ||
    !["operator", "customer"].includes(held.metering.fundingSource) ||
    held.metering.upperMicros <= 0n ||
    held.metering.window.capMicros < held.metering.upperMicros ||
    !held.decision.input ||
    Buffer.byteLength(held.decision.input, "utf8") > 4096 ||
    !trial.fixtureResponse ||
    Buffer.byteLength(trial.fixtureResponse, "utf8") > 4096
  )
    return;

  const scope = structuredClone(held.scope);
  const metering = structuredClone(held.metering);
  const leaseEndsAt = held.leaseExpiresAt.getTime();
  const { input } = held.decision;
  const { fixtureResponse } = trial;
  if (
    !(await verifyGoalModelTrialScope(prisma, scope)) ||
    signal.aborted ||
    leaseEndsAt <= Date.now()
  )
    return;

  const { goalId, runId, spaceId, userId, attemptId, source } = scope;
  const callId = `goal-offline:${createHash("sha256")
    .update(JSON.stringify([runId, attemptId, source.stepKey]))
    .digest("hex")}`;
  const fixture = fauxProvider({ models: [{ id: "offline-fixture" }] });
  fixture.setResponses([fauxAssistantMessage(fixtureResponse)]);
  const models = createModels();
  models.setProvider(fixture.provider);
  const model = fixture.getModel();
  const budget: GoalBudgetRequest = {
    ...metering,
    goalId,
    runId,
    spaceId,
    userId,
    callId,
    provider: model.provider,
    model: model.id,
  };
  return {
    source: source.payloadHash,
    stepKey: source.stepKey,
    input,
    model,
    models,
    budget,
  };
}

/** Reuse the claim-bound snapshot read to recheck live authority and the frozen input. */
async function verifyGoalModelTrialScope(prisma: PrismaClient, scope: TrialScope) {
  const { spaceId, userId, memberId, source, ...claim } = scope;
  return runAsTenant({ spaceId, userId }, async () => {
    const keys = await prepareQuoteSnapshotKeys(prisma, spaceId, "read");
    return prisma.$transaction(async (tx) => {
      const quote = await readQuoteSnapshotIn(keys, tx, {
        ...claim,
        spaceId,
        userId,
        seq: source.seq,
      });
      if (
        quote.kind !== "quote" ||
        quote.payloadHash !== source.payloadHash ||
        quote.stepKey !== source.stepKey
      ) {
        return false;
      }
      return runAsSystemInTransaction(tx, "check the held offline model member", async () => {
        const goal = await tx.goal.findUnique({
          where: { id: claim.goalId },
          select: { membershipId: true },
        });
        return goal?.membershipId === memberId;
      });
    });
  });
}
