import { createResumeReplay } from "@rakazo/adapters/goal-replay";
import type { GoalView } from "@rakazo/contracts";
import { ClientError } from "@rakazo/core";
import type { GoalSession } from "@rakazo/db";
import {
  createGoalDb,
  IsolationError,
  publishGoalChangeIn,
  runAsTenant,
  THREAD_LOCK_TRANSACTION_OPTIONS,
} from "@rakazo/db";
import { markResultReadIn } from "@rakazo/db/goal-read-position";
import * as z from "zod";
import { createGoalAnswer } from "../goals/answer.js";
import { createGoalControls } from "../goals/control.js";
import { createGoalHandler, trialControlPort } from "../goals/create.js";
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
): GoalView {
  const phase = phaseOf(row.phase);
  const allowedCommands: GoalView["allowedCommands"] = [];
  if (phase !== "stopped") {
    if (writable) allowedCommands.push(phase === "paused" ? "resume" : "pause", "revise");
    allowedCommands.push("stop");
  }
  return {
    id: row.id,
    revision: String(row.revision),
    phase,
    title: row.displayTitle ?? "Read-only goal",
    lastProgress: null,
    upcoming: row.upcoming ?? null,
    waiting: row.waiting ?? [],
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
  const goals = trialControlPort(deps.prisma, deps.jobs, deps.goalTrial?.activation);
  const draftPermits = createGoalDb(deps.prisma, undefined, "draft-permit").goals;
  const reads = createGoalReads(goalReadPorts(deps.prisma));
  const controls = createGoalControls(
    goals,
    deps.goalTrial?.replay
      ? createResumeReplay(deps.prisma, deps.jobs, deps.goalTrial.replay)
      : undefined,
  );
  const allowed = (spaceId: string) => goalTrialAllowsSpace(deps.goalTrial, spaceId);
  async function currentView(session: GoalSession, goalId: string) {
    const result = await reads.get(session, { goalId });
    if (result.unchanged) throw new Error("Expected a goal snapshot");
    return goalView(result.snapshot, true);
  }
  function requireTrial(spaceId: string) {
    if (!allowed(spaceId))
      throw new ClientError("FORBIDDEN", "Goal changes are disabled for this Space.");
  }
  const submitAnswer = deps.goalTrial?.answer;
  const answer = submitAnswer && createGoalAnswer({ submit: submitAnswer });
  return {
    goals: {
      answer: authed.goals.answer.handler(({ context: { actor }, input }) => {
        if (!answer) throw new ClientError("NOT_FOUND", "Goal answers are not available.");
        if (deps.goalTrial?.spaceId !== actor.spaceId) {
          throw new ClientError("FORBIDDEN", "Goal changes are disabled for this Space.");
        }
        return answer(actor, input);
      }),
      draftPermit: authed.goals.draftPermit.handler(async ({ context: { actor }, input }) => {
        if (!allowed(actor.spaceId)) return { permit: null };
        try {
          const permit = await draftPermits.readDraftPermit(
            { userId: actor.userId, spaceId: actor.spaceId },
            input,
          );
          return permit
            ? {
                permit: {
                  version: permit.version,
                  sourceRefs: [...permit.sources],
                  capMicros: permit.capMicros,
                  currency: permit.currency,
                  expiresAt: permit.endsAt,
                },
              }
            : { permit: null };
        } catch (error) {
          if (error instanceof IsolationError) return { permit: null };
          throw error;
        }
      }),
      create: authed.goals.create.handler(async ({ context: { actor }, input }) => {
        requireTrial(actor.spaceId);
        if (deps.goalTrial?.activation) {
          throw new ClientError("FORBIDDEN", "Permitted draft activation is unavailable.");
        }
        const { draftPermitVersion, ...draft } = input;
        if (draftPermitVersion === undefined) {
          throw new ClientError("BAD_REQUEST", "Confirm the current draft permit before creating.");
        }
        const goal = await createGoalHandler(
          { userId: actor.userId, spaceId: actor.spaceId },
          draft,
          (scope, intent) => draftPermits.createPermittedDraft(scope, intent, draftPermitVersion),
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
          : goalView(result.snapshot, allowed(actor.spaceId));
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
      command: authed.goals.command.handler(async ({ context: { actor }, input }) => {
        if (input.op !== "stop") requireTrial(actor.spaceId);
        const receipt = await controls.command(actor, input);
        return { ...receipt, phase: phaseOf(receipt.phase) };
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
