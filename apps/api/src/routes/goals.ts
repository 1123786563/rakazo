import type { GoalView } from "@rakazo/contracts";
import { ClientError } from "@rakazo/core";
import type { GoalSession } from "@rakazo/db";
import {
  createGoalDb,
  IsolationError,
  publishGoalChangeIn,
  runAsSystem,
  runAsTenant,
  THREAD_LOCK_TRANSACTION_OPTIONS,
} from "@rakazo/db";
import { prepareDeliveryDestinationKeys } from "@rakazo/db/goal-delivery-attempt-binding";
import { checkGoalDeliveryIn } from "@rakazo/db/goal-delivery-check";
import { reviewDeliveryIn } from "@rakazo/db/goal-delivery-review";
import { markResultReadIn } from "@rakazo/db/goal-read-position";
import * as z from "zod";
import { answerGoal } from "../goals/answer.js";
import { createScheduledGoalControls } from "../goals/control.js";
import { createGoalHandler, trialCreatePort } from "../goals/create.js";
import { previewGoalResult } from "../goals/preview.js";
import { createGoalReads, goalReadPorts } from "../goals/read.js";
import { goalTrialAllowsSpace } from "../goals/trial-access.js";
import type { RouterContext } from "./context.js";

function phaseOf(phase: string): GoalView["phase"] {
  switch (phase) {
    case "idle":
    case "ready":
    case "running":
    case "waiting_input":
    case "waiting_resource":
    case "paused":
    case "budget":
    case "review":
    case "stopped":
      return phase;
    default:
      throw new Error("Unknown goal phase");
  }
}

function goalView(
  row: { id: string; revision: bigint; phase: string; displayTitle?: string | null } & Partial<
    Pick<GoalView, "waiting" | "delivery" | "upcoming" | "budget" | "latestResult">
  >,
  writable: boolean,
  approval?: Extract<GoalView["waiting"][number], { kind: "approval" }>,
): GoalView {
  const phase = phaseOf(row.phase);
  const allowedCommands: GoalView["allowedCommands"] = [];
  if (phase !== "stopped") {
    if (writable) allowedCommands.push(phase === "paused" ? "resume" : "pause", "revise");
    if (approval) allowedCommands.push("answer");
    allowedCommands.push("stop");
  }
  if (row.delivery === "uncertain" && row.waiting?.some((w) => w.kind === "uncertain"))
    allowedCommands.push("review");
  return {
    id: row.id,
    revision: String(row.revision),
    phase,
    title: row.displayTitle ?? "Read-only goal",
    lastProgress: null,
    upcoming: row.upcoming ?? null,
    waiting: approval
      ? [approval, ...(row.waiting ?? []).filter((w) => w.kind !== "approval")]
      : (row.waiting ?? []),
    latestResult: row.latestResult ?? null,
    delivery: row.delivery ?? null,
    budget: row.budget ?? { unit: "micros", cap: "0", held: "0", spent: "0", unknownCalls: 0 },
    allowedCommands,
  };
}

const cursorSchema = z.tuple([z.uuid(), z.string().regex(/^[1-9][0-9]{0,18}$/), z.string().min(1)]);
function historyCursor(goalId: string, token: string | undefined) {
  if (token === undefined) return null;
  const bytes = Buffer.from(token, "base64url");
  let data: unknown;
  try {
    data = JSON.parse(bytes.toString("utf8"));
  } catch {
    throw new ClientError("BAD_REQUEST", "Invalid history cursor", "invalid_cursor");
  }
  const parsed = cursorSchema.safeParse(data);
  if (!parsed.success || bytes.toString("base64url") !== token || parsed.data[0] !== goalId) {
    throw new ClientError("BAD_REQUEST", "Invalid history cursor", "invalid_cursor");
  }
  return { revision: BigInt(parsed.data[1]), commandKey: parsed.data[2] };
}

export function goalsRoutes({ authed, deps }: RouterContext) {
  const create = trialCreatePort(deps.prisma, deps.jobs, deps.goalTrial?.activation);
  const drafts = createGoalDb(deps.prisma, undefined, "draft-permit").goals;
  const reads = createGoalReads(goalReadPorts(deps.prisma, deps.goalAttempts?.approvalScope));
  const controls = createScheduledGoalControls(
    deps.prisma,
    deps.jobs,
    deps.refreshGoalWake,
    deps.goalTrial,
  );
  const allowed = (spaceId: string) => goalTrialAllowsSpace(deps.goalTrial, spaceId);
  const mayAnswer = (spaceId: string, goalId: string, ownerId: string) => {
    const scope = deps.goalAttempts?.approvalScope;
    if (!scope) return allowed(spaceId);
    return scope.spaceId === spaceId && scope.goalId === goalId && scope.ownerId === ownerId;
  };
  const canDraft = (spaceId: string) => allowed(spaceId) && !deps.goalTrial?.activation;
  function detail(
    row: Extract<Awaited<ReturnType<typeof reads.get>>, { unchanged: false }>["snapshot"],
    spaceId: string,
    userId: string,
  ) {
    const approval =
      deps.goalAttempts && mayAnswer(spaceId, row.id, userId) ? row.pendingApproval : undefined;
    return goalView(row, allowed(spaceId), approval);
  }
  async function currentView(session: GoalSession, goalId: string) {
    const result = await reads.get(session, { goalId });
    if (result.unchanged) throw new Error("Expected a goal snapshot");
    return detail(result.snapshot, session.spaceId, session.userId);
  }
  function requireTrial(spaceId: string) {
    if (!allowed(spaceId))
      throw new ClientError("FORBIDDEN", "Goal changes are disabled for this Space.");
  }
  return {
    goals: {
      draftPermit: authed.goals.draftPermit.handler(async ({ context: { actor }, input }) => {
        if (!canDraft(actor.spaceId)) return null;
        try {
          const permit = await drafts.readDraftPermit(
            { userId: actor.userId, spaceId: actor.spaceId },
            input,
          );
          return permit && { ...permit, sources: [...permit.sources] };
        } catch (error) {
          if (error instanceof ClientError && error.kind === "NOT_FOUND") return null;
          throw error;
        }
      }),
      createPermittedDraft: authed.goals.createPermittedDraft.handler(
        async ({ context: { actor }, input }) => {
          if (!canDraft(actor.spaceId)) throw new ClientError("FORBIDDEN", "Drafts are disabled.");
          const goal = await createGoalHandler(
            { userId: actor.userId, spaceId: actor.spaceId },
            input.draft,
            (scope, intent) => drafts.createPermittedDraft(scope, intent, input.draftPermitVersion),
          );
          return currentView(actor, goal.id);
        },
      ),
      create: authed.goals.create.handler(async ({ context: { actor }, input }) => {
        requireTrial(actor.spaceId);
        if (!deps.goalTrial?.activation) {
          throw new ClientError("FORBIDDEN", "Use a draft permit to create a goal.");
        }
        const goal = await createGoalHandler(
          { userId: actor.userId, spaceId: actor.spaceId },
          input,
          create,
        );
        return currentView(actor, goal.id);
      }),
      get: authed.goals.get.handler(async ({ context: { actor }, input }) => {
        const result = await reads.get(actor, {
          goalId: input.goalId,
          knownRevision: input.revision,
        });
        return result.unchanged
          ? { unchanged: true as const }
          : detail(result.snapshot, actor.spaceId, actor.userId);
      }),
      list: authed.goals.list.handler(async ({ context: { actor }, input }) => {
        if (input.filter !== undefined)
          throw new ClientError(
            "BAD_REQUEST",
            "Trial goals only support the full list.",
            "invalid_filter",
          );
        const page = await reads.list(actor, { after: input.after, limit: input.limit });
        const writable = allowed(actor.spaceId);
        return {
          canCreateDraft: canDraft(actor.spaceId),
          items: page.items.map((row) => goalView(row, writable)),
          nextCursor: page.nextCursor,
        };
      }),
      history: authed.goals.history.handler(async ({ context: { actor }, input }) => {
        const { goalId, limit } = input;
        const { rows, nextCursor } = await reads.history(actor, {
          goalId,
          limit,
          after: historyCursor(goalId, input.after),
        });
        return {
          items: rows.map((row) => ({
            at: row.at.toISOString(),
            step: row.op,
            reason: row.reason ?? row.actor,
            evidenceRef: null,
          })),
          nextCursor:
            nextCursor &&
            Buffer.from(
              JSON.stringify([goalId, String(nextCursor.revision), nextCursor.commandKey]),
            ).toString("base64url"),
        };
      }),
      answer: authed.goals.answer.handler(async ({ context: { actor }, input }) => {
        const attempts = deps.goalAttempts;
        if (!attempts) throw new ClientError("NOT_FOUND", "Goal answers are not available.");
        if (!mayAnswer(actor.spaceId, input.goalId, actor.userId))
          throw new ClientError("FORBIDDEN", "Goal changes are disabled for this Space.");
        return answerGoal(
          deps.prisma,
          deps.jobs,
          attempts,
          {
            spaceId: actor.spaceId,
            userId: actor.userId,
          },
          input,
        );
      }),
      command: authed.goals.command.handler(async ({ context: { actor }, input }) => {
        if (input.op !== "stop") requireTrial(actor.spaceId);
        const receipt = await controls.command(actor, input);
        return { ...receipt, phase: phaseOf(receipt.phase) };
      }),
      preview: authed.goals.preview.handler(({ context: { actor }, input }) =>
        previewGoalResult(deps, { spaceId: actor.spaceId, userId: actor.userId }, input),
      ),
      review: authed.goals.review.handler(async ({ context: { actor }, input }) => {
        const session = { spaceId: actor.spaceId, userId: actor.userId };
        if (input.resolution === "verify") {
          requireTrial(actor.spaceId);
          const { goalId, actionId, commandId, expectedRevision, evidenceRef } = input;
          if (!evidenceRef) throw new ClientError("BAD_REQUEST", "Missing receipt.");
          try {
            const result = await runAsTenant(session, () =>
              deps.prisma.$transaction(
                (tx) =>
                  reviewDeliveryIn(tx, session, {
                    goalId,
                    actionId,
                    commandId,
                    expectedRevision: BigInt(expectedRevision),
                    resolution: "verify",
                    evidenceRef,
                  }),
                THREAD_LOCK_TRANSACTION_OPTIONS,
              ),
            );
            return {
              actionId,
              resolution: input.resolution,
              revision: result.revision.toString(),
              delivery: "confirmed" as const,
            };
          } catch (error) {
            if (error instanceof IsolationError)
              throw new ClientError("NOT_FOUND", "Goal not found.");
            throw error;
          }
        }
        if (input.evidenceRef !== undefined)
          throw new ClientError("BAD_REQUEST", "Unexpected evidence for a status query.");
        const keys = await runAsSystem("prepare receipt destination verification", () =>
          prepareDeliveryDestinationKeys(deps.prisma, session.spaceId),
        );
        try {
          const lookup =
            deps.goalTrial?.spaceId === actor.spaceId ? deps.goalTrial.checkReceipt : undefined;
          const readReceipt = () =>
            runAsTenant(session, () =>
              deps.prisma.$transaction(
                (tx) => checkGoalDeliveryIn(tx, session, input, keys),
                THREAD_LOCK_TRANSACTION_OPTIONS,
              ),
            );
          const delivery = (await lookup?.(session, input, keys)) ?? (await readReceipt());
          return {
            actionId: input.actionId,
            resolution: input.resolution,
            revision: input.expectedRevision,
            delivery,
          };
        } catch (error) {
          if (error instanceof IsolationError)
            throw new ClientError("NOT_FOUND", "Goal not found.");
          throw error;
        }
      }),
      markRead: authed.goals.markRead.handler(async ({ context: { actor }, input }) => {
        const { userId, spaceId } = actor;
        const { goalId, commandId, resultVersion } = input;
        const session = { userId, spaceId };
        return runAsTenant(session, () =>
          deps.prisma.$transaction(async (tx) => {
            const receipt = await markResultReadIn(
              tx,
              { ...session, goalId },
              resultVersion,
              commandId,
            );
            if (receipt.advanced && !receipt.replayed) {
              await publishGoalChangeIn(tx, { spaceId, memberId: receipt.memberId });
            }
            return { resultVersion: receipt.resultVersion.toString() };
          }, THREAD_LOCK_TRANSACTION_OPTIONS),
        );
      }),
      revise: authed.goals.revise.handler(async ({ context: { actor }, input }) => {
        requireTrial(actor.spaceId);
        await controls.revise(actor, input);
        return currentView(actor, input.goalId);
      }),
    },
  };
}
