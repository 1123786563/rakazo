import type { GoalView } from "@rakazo/contracts";
import type { GoalCapability } from "@rakazo/core";
import { ClientError, canStartGoal } from "@rakazo/core";
import {
  createGoalDb,
  requireGoalScope,
  runAsTenant,
  THREAD_LOCK_TRANSACTION_OPTIONS,
} from "@rakazo/db";
import { markResultReadIn, publishGoalChangeIn } from "@rakazo/db/goal-read-position";
import * as z from "zod";
import type { GoalAnswerSubmit } from "../goals/answer.js";
import { createGoalAnswer } from "../goals/answer.js";
import { createGoalControls } from "../goals/control.js";
import { createGoalHandler } from "../goals/create.js";
import { createGoalReads, goalReadPorts } from "../goals/read.js";
import type { RouterContext } from "./context.js";

export interface GoalTrial {
  readonly spaceId: string;
  readonly required: number;
  readonly producers: readonly GoalCapability[];
  readonly consumers: readonly GoalCapability[];
}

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

// Trial drafts have no activated schedule, spend authority or published results.
// A source reference or the private instruction must never double as the display title.
function draftView(
  row: { id: string; revision: bigint; phase: string },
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
    title: "Read-only goal",
    lastProgress: null,
    upcoming: null,
    waiting: [],
    latestResult: null,
    delivery: null,
    budget: { unit: "micros", cap: "0", held: "0", spent: "0", unknownCalls: 0 },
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
  const goals = createGoalDb(deps.prisma).goals;
  const reads = createGoalReads(goalReadPorts(deps.prisma));
  const controls = createGoalControls(goals);
  // oRPC advertises every contract procedure, so an absent handler would answer with a server
  // error. Until the composition root binds C28, the procedure refuses with NOT_FOUND.
  const goalAnswer = (deps as RouterContext["deps"] & { goalAnswer?: GoalAnswerSubmit }).goalAnswer;
  const answer = goalAnswer && createGoalAnswer({ submit: goalAnswer });
  function allowed(spaceId: string) {
    const trial = deps.goalTrial;
    return (
      !!trial &&
      canStartGoal(
        { trial: trial.spaceId === spaceId, required: trial.required },
        trial.producers,
        trial.consumers,
      ).allowed
    );
  }
  function requireTrial(spaceId: string) {
    if (!allowed(spaceId))
      throw new ClientError("FORBIDDEN", "Goal changes are disabled for this Space.");
  }
  // Closing new producers (E35) must not close answers to cards people already authorized.
  function requireAnswerSpace(spaceId: string) {
    if (deps.goalTrial?.spaceId !== spaceId)
      throw new ClientError("FORBIDDEN", "Goal changes are disabled for this Space.");
  }
  return {
    goals: {
      answer: authed.goals.answer.handler(({ context: { actor }, input }) => {
        if (!answer) throw new ClientError("NOT_FOUND", "Goal answers are not available.");
        requireAnswerSpace(actor.spaceId);
        return answer(actor, input);
      }),
      create: authed.goals.create.handler(async ({ context: { actor }, input }) => {
        requireTrial(actor.spaceId);
        const goal = await createGoalHandler(
          { userId: actor.userId, spaceId: actor.spaceId },
          input,
          goals.create,
        );
        return draftView(goal, true);
      }),
      get: authed.goals.get.handler(async ({ context: { actor }, input }) => {
        const result = await reads.get(actor, {
          goalId: input.goalId,
          knownRevision: input.revision,
        });
        return result.unchanged
          ? { unchanged: true as const }
          : draftView(result.snapshot, allowed(actor.spaceId));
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
          items: page.items.map((row) => draftView(row, writable)),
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
        const { goalId, resultVersion } = input;
        const session = { userId, spaceId };
        return runAsTenant(session, () =>
          deps.prisma.$transaction(async (tx) => {
            const { memberId } = await requireGoalScope(tx, session, goalId);
            const goal = await tx.goal.findFirst({
              where: { id: goalId, spaceId, ownerId: userId, membershipId: memberId },
              select: { readVersion: true },
            });
            const after = await markResultReadIn(tx, { ...session, goalId }, resultVersion);
            if (after > (goal?.readVersion ?? 0n)) {
              await publishGoalChangeIn(tx, { spaceId, memberId });
            }
            return { resultVersion: after.toString() };
          }, THREAD_LOCK_TRANSACTION_OPTIONS),
        );
      }),
      revise: authed.goals.revise.handler(async ({ context: { actor }, input }) => {
        requireTrial(actor.spaceId);
        await controls.revise(actor, input);
        const result = await reads.get(actor, { goalId: input.goalId });
        if (result.unchanged) throw new Error("Expected a goal snapshot");
        return draftView(result.snapshot, true);
      }),
    },
  };
}
