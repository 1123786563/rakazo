import { ClientError } from "@rakazo/core";

function refuse(message: string): never {
  throw new ClientError("BAD_REQUEST", message);
}

/** Stable evidence key for a delegated sub-run result: the exact JSON tuple of its three parts. */
export function resultKey(p: { task: string; revision: number; step: string }): string {
  if (p === null || typeof p !== "object") refuse("result key parts are required");
  if (typeof p.task !== "string" || p.task.length === 0)
    refuse("result key task must be a non-empty string");
  if (!Number.isSafeInteger(p.revision) || p.revision <= 0)
    refuse("result key revision must be a positive integer");
  if (typeof p.step !== "string" || p.step.length === 0)
    refuse("result key step must be a non-empty string");
  return JSON.stringify([p.task, p.revision, p.step]);
}
