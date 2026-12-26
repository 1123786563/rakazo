const WORK_ID = /^[A-Za-z0-9][A-Za-z0-9_-]*(?:\/[A-Za-z0-9][A-Za-z0-9_-]*)?$/;
/** Work ids travel inside job keys, so they are bounded. */
const MAX_WORK_ID_CHARS = 192;
const GENERATION = /^[1-9][0-9]{0,18}$/;
const MAX_GENERATION = 9223372036854775807n;

/** A staged delivery has one attempt timeout and a margin before recovery. */
export const GOAL_DELIVERY_PROTECTION = { timeoutSeconds: 300, marginSeconds: 30 } as const;

export type GoalJobStage = "timer" | "attempt" | "delivery";

/** What a scheduled goal job may carry: identifiers and versions, never content, routes or queues. */
export type GoalJobPayload = {
  version: 1;
  stage: GoalJobStage;
  workId: string;
  generation: string;
};

export type GoalJob = {
  key: string;
  payload: GoalJobPayload;
};

function stageOf(value: unknown): GoalJobStage {
  if (value === "timer" || value === "attempt" || value === "delivery") return value;
  throw new TypeError("A goal job stage is timer, attempt or delivery");
}

function workIdOf(value: unknown): string {
  if (typeof value === "string" && value.length <= MAX_WORK_ID_CHARS && WORK_ID.test(value)) {
    return value;
  }
  throw new TypeError("A goal job work id is an identifier such as g1/t1, r1 or d1");
}

function generationOf(value: unknown): string {
  if (typeof value === "string" && GENERATION.test(value) && BigInt(value) <= MAX_GENERATION) {
    return value;
  }
  throw new TypeError(
    "A goal job generation is a non-zero decimal string within a signed 64-bit integer",
  );
}

/**
 * The key and payload of a goal job. The key names the stage, the work id and the attempt
 * generation as one tuple, so rebuilding the same due item gives the same key while a new
 * generation or stage gives another. The input carries exactly those three fields.
 */
export function goalJobKey(input: unknown): GoalJob {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    throw new TypeError("A goal job input is an object with stage, workId and generation");
  }
  if (
    Object.keys(input).some((key) => key !== "stage" && key !== "workId" && key !== "generation")
  ) {
    throw new TypeError("A goal job input carries only stage, workId and generation");
  }
  const { stage, workId, generation } = input as Record<string, unknown>;
  const payload: GoalJobPayload = {
    version: 1,
    stage: stageOf(stage),
    workId: workIdOf(workId),
    generation: generationOf(generation),
  };
  return {
    key: `goal.job:${JSON.stringify([payload.stage, payload.workId, payload.generation])}`,
    payload,
  };
}
