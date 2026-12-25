import { z } from "../05-contracts/zod.mjs";

const metric = z.strictObject({
  scenario: z.string().regex(/^E(?:0[1-9]|1[0-6])$/),
  seq: z.int().min(1).max(1000),
  step: z.enum([
    "start",
    "observed",
    "replies",
    "toolCalls",
    "goals",
    "sources",
    "gap1",
    "gap2",
    "branches",
    "overlap",
    "joins",
    "viewerBlocked",
    "newFile",
    "staleInput",
    "otherAccount",
    "refresh",
    "reconnect",
    "winners",
    "preEffects",
    "doubleWrites",
    "retries",
    "extraReads",
    "recovered",
    "effects",
    "idleInference",
    "stopped",
    "lateClaims",
    "sameRun",
    "mixedThreads",
    "realDevice",
    "mobileRead",
    "answered",
    "bytesEqual",
    "otherCache",
    "offline",
    "resumed",
    "changedBody",
    "otherRows",
    "independent",
    "activeCards",
    "answerWrites",
    "nativeTree",
    "boundToOwner",
    "revokedCleared",
  ]),
  value: z.union([z.boolean(), z.int().min(0).max(1_000_000)]),
});
export type TrialObservation = z.infer<typeof metric>;
export const parseObservation = (value: unknown): TrialObservation => metric.parse(value);
export function readMeasurements(input: unknown[], id: string): Record<string, number | boolean> {
  if (input.length < 2 || input.length > 1000) throw Error("incomplete");
  const output: Record<string, number | boolean> = {};
  let i = 0;
  for (const row of input) {
    const o = parseObservation(row);
    if (o.scenario !== id || o.seq !== ++i || Object.hasOwn(output, o.step))
      throw Error("sequence_or_scope");
    if (i === 1 && (o.step !== "start" || o.value !== true)) throw Error("start");
    output[o.step] = o.value;
  }
  return output;
}
