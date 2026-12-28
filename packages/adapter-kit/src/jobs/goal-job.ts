import { z } from "zod";
import type { BackgroundJob } from "../background-jobs.js";
import type { GoalJobPayload, GoalJobStage } from "./goal-job-key.js";
import { goalJobKey } from "./goal-job-key.js";

function namesWorkGoalJobKeyAccepts(job: GoalJobPayload): boolean {
  try {
    goalJobKey({ stage: job.stage, workId: job.workId, generation: job.generation });
    return true;
  } catch {
    return false;
  }
}

/**
 * The payload a queued goal recovery job must keep: the version this release reads, and exactly
 * the work that `goalJobKey` names. Anything else is refused before a reader sees it.
 */
export const goalJobPayload = z
  .object({
    version: z.literal(1),
    stage: z.enum(["timer", "attempt", "delivery"]),
    workId: z.string(),
    generation: z.string(),
  })
  .strict()
  .refine(namesWorkGoalJobKeyAccepts, "A goal job names work that goalJobKey accepts");

export function hasNewerGoalVersion(payload: unknown): boolean {
  return (
    typeof payload === "object" &&
    payload !== null &&
    !Array.isArray(payload) &&
    "version" in payload &&
    typeof payload.version === "number" &&
    Number.isSafeInteger(payload.version) &&
    payload.version > goalJobPayload.shape.version.value
  );
}

/** The re-read that one goal stage runs when its recovery job is handled. */
export type GoalJobHandlers = Partial<Record<GoalJobStage, (job: GoalJobPayload) => Promise<void>>>;

/**
 * Runs the re-read a recovery job names, once, with the job's identifiers and nothing interpreted
 * from them. A job of another kind, of a version or stage this release does not read, or of a
 * stage with no re-read wired here runs nothing and returns "retry": the caller then keeps the
 * job for a later try instead of acknowledging it.
 */
export async function dispatchGoalJob(
  job: BackgroundJob,
  handlers: GoalJobHandlers,
): Promise<"handled" | "retry"> {
  if (job.name !== "goal.recover") return "retry";
  const payload = goalJobPayload.safeParse(job.payload);
  if (!payload.success) return "retry";
  const read = handlers[payload.data.stage];
  if (!read) return "retry";
  await read(payload.data);
  return "handled";
}
