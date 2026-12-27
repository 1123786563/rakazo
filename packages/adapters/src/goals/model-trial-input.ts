import { isDeepStrictEqual } from "node:util";
import { createModels, fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai";
import type { GoalBudgetRequest, PrismaClient } from "@rakazo/db";
import {
  createGoalBudgetService,
  IsolationError,
  runAsSystemInTransaction,
  runAsTenant,
} from "@rakazo/db";
import type { OwnerDeliveryApprovalScope } from "@rakazo/db/approved-goal-binding";
import { readPrivateGoalDraft } from "@rakazo/db/goal-private-draft";
import {
  prepareQuoteSnapshotKeys,
  provePreviousQuoteIn,
  readQuoteSnapshotIn,
} from "@rakazo/db/goal-quote-snapshot";
import { readOnlyPreviousFromDraft } from "../runs/assembly/goal-read.js";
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
  readonly quoteDraftKeys?: Parameters<typeof readPrivateGoalDraft>[1];
  readonly fixtureResponse: string;
};

type GoalOfflineMetering = ReadonlyMap<string, Metering>;

export type GoalOfflineHost = {
  /** A single server-selected private result. This can ask, never approve. */
  readonly ownerDelivery?: OwnerDeliveryApprovalScope;
  /** The server may authorize a single fence before startAttempt assigns its database id. */
  readonly nextClaim?: Omit<GoalModelTrial, "scope"> & {
    scope: Omit<TrialScope, "attemptId">;
    /** Frozen at host creation. Abort one authorization to withdraw it, including in flight. */
    readonly comparisons?: readonly {
      readonly callId: string;
      readonly signal: AbortSignal;
      readonly respond: (request: {
        callId: string;
        input: string;
        model: string;
        provider: string;
        signal: AbortSignal;
        maxOutputTokens: number;
      }) => Promise<string>;
    }[];
  };
  /** Explicit server authorization for the original receipt of a held attempt. */
  readonly authorizeHeldTrial?: (
    input: Readonly<{ scope: TrialScope; metering: Metering }>,
  ) => Pick<GoalModelTrial, "metering" | "fixtureResponse" | "quoteDraftKeys"> | undefined;
  /** Trial permission to request a decision only. Ordinary tool execution remains disabled. */
  readonly resolveApproval?: ExecutorDeps["resolveGoalTool"];
  readonly currentOfflineMetering: GoalOfflineMetering;
  readonly limits: { readonly maxOutputTokens: number; readonly timeoutMs: number };
};

export function offlineMeteringKey(spaceId: string, goalId: string) {
  return JSON.stringify([spaceId, goalId, "offline-fixture"]);
}

export type HeldGoalInterpretation = {
  scope: TrialScope;
  metering: Metering;
  leaseExpiresAt: Date;
  decision: { kind: "unchanged" | "complete" } | { kind: "interpret"; input: string };
};

/** The held facts must come from the locked source, lease and payer read in the executor. */
export async function prepareGoalModelTrialInput(
  {
    prisma,
    goalModelTrial: trial,
    goalOfflineHost: host,
  }: Pick<ExecutorDeps, "prisma" | "goalModelTrial" | "goalOfflineHost">,
  held: HeldGoalInterpretation,
  signal: AbortSignal,
) {
  if (
    !host ||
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
  const { fixtureResponse, quoteDraftKeys } = trial;
  const revalidate = () => verifyGoalModelTrialScope(prisma, scope, input, quoteDraftKeys);
  if (!(await revalidate()) || signal.aborted || leaseEndsAt <= Date.now()) return;

  const { goalId, runId, spaceId, userId, attemptId, source } = scope;
  if (
    !isDeepStrictEqual(
      host.currentOfflineMetering.get(offlineMeteringKey(spaceId, goalId)),
      metering,
    )
  )
    return;
  const { maxOutputTokens, timeoutMs } = host.limits;
  if (
    !Number.isSafeInteger(maxOutputTokens) ||
    maxOutputTokens < 1 ||
    !Number.isSafeInteger(timeoutMs) ||
    timeoutMs < 1 ||
    timeoutMs > 2_147_483_647
  )
    return;
  const callId = createGoalBudgetService(prisma).offlineCallId(runId, attemptId, source.stepKey);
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
    revalidate,
    source: source.payloadHash,
    stepKey: source.stepKey,
    input,
    model,
    models,
    budget,
    payers: [metering.fundingSource] as const,
    limits: { maxOutputTokens, timeoutMs },
  };
}

/** Reuse the claim-bound snapshot read to recheck live authority and the frozen input. */
async function verifyGoalModelTrialScope(
  prisma: PrismaClient,
  scope: TrialScope,
  input: string,
  draftKeys: GoalModelTrial["quoteDraftKeys"],
) {
  const { spaceId, userId, memberId, source, ...claim } = scope;
  const owner = { spaceId, userId };
  const quoteClaim = { ...claim, ...owner, seq: source.seq };
  return runAsTenant(owner, async () => {
    const keys = await prepareQuoteSnapshotKeys(prisma, spaceId, "read");
    const read = () =>
      prisma.$transaction(async (tx) => {
        const quote = await readQuoteSnapshotIn(keys, tx, quoteClaim);
        if (
          quote.kind !== "quote" ||
          quote.payloadHash !== source.payloadHash ||
          quote.quoteMicros !== input ||
          quote.stepKey !== source.stepKey
        )
          return;
        const memberMatches = await runAsSystemInTransaction(
          tx,
          "check the held offline model member",
          async () => {
            const goal = await tx.goal.findUnique({
              where: { id: claim.goalId },
              select: { membershipId: true },
            });
            return goal?.membershipId === memberId;
          },
        );
        if (!memberMatches) return;
        const proof = await provePreviousQuoteIn(keys, tx, quoteClaim);
        if (proof.kind !== "wait") return { quote, proof };
      });
    const current = await read();
    if (!current) return false;
    if (current.proof.kind === "first") return true;
    if (!draftKeys) return false;

    const { anchor } = current.proof;
    let content: string;
    try {
      content = await readPrivateGoalDraft(prisma, draftKeys, owner, {
        goalId: claim.goalId,
        ref: anchor.artifactRef,
      });
    } catch (error) {
      if (error instanceof IsolationError) return false;
      throw error;
    }
    const previous = readOnlyPreviousFromDraft(claim.goalId, anchor, content);
    return (
      previous !== undefined &&
      previous.quoteMicros !== current.quote.quoteMicros &&
      isDeepStrictEqual(current, await read())
    );
  });
}
