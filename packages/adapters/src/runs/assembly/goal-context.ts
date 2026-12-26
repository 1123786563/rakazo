/** One step of a goal batch, in the order the batch lists it. */
export type GoalStep = string | number;

/** A refetchable in-batch input: its body can be read again through `ref`. */
export interface GoalContextInput {
  readonly ref: string;
  readonly body: string;
}

export interface GoalContextBatch {
  readonly steps: readonly GoalStep[];
  readonly inputs?: readonly GoalContextInput[];
  readonly dependencies?: ReadonlyMap<GoalStep, readonly GoalStep[]>;
  readonly unresolvedAction?: string;
  /** Compressed chat text. It is never assembled and never decides a step. */
  readonly summary?: string | null;
}

/** One persisted checkpoint credential, as a checkpoint stores it. */
export interface GoalCheckpointReceipt {
  readonly step: GoalStep;
  /** Where the step's long result is stored. */
  readonly artifactRef: string;
  readonly digest: string;
  /** False once that result expired, was revoked or was deleted. Absent means valid. */
  readonly valid?: boolean;
}

/** A verified checkpoint: the step and the reference its result can be checked by. */
export interface GoalContextCheckpoint {
  readonly step: GoalStep;
  readonly ref: string;
  readonly digest: string;
}

export type GoalContext =
  | {
      /** The first listed step without a verified checkpoint; null when every step is verified. */
      readonly next: GoalStep | null;
      /** The listed steps without a verified checkpoint, in order. */
      readonly pending: readonly GoalStep[];
      /** Verified checkpoints in step order. A long result is carried only as this reference. */
      readonly checkpoints: readonly GoalContextCheckpoint[];
      /** The authorized instructions, verbatim. */
      readonly instructions: string;
      /** In-batch inputs whose whole body fits the byte budget, in input order. */
      readonly inputs: readonly GoalContextInput[];
      /** Refs of inputs whose body was left out and that no checkpoint carries. */
      readonly omitted: readonly string[];
      /** UTF-8 bytes of the instructions plus every inlined body. */
      readonly bytes: number;
    }
  | { readonly wait: { readonly actionId: string } }
  | { readonly wait: { readonly step: GoalStep; readonly dependency: GoalStep } }
  | {
      /** A checkpoint's reference is no longer valid: re-read or pause; nothing is rescheduled or invented. */
      readonly wait: { readonly step: GoalStep; readonly ref: string };
    };

export function assembleGoalContext(
  instructions: string,
  batch: GoalContextBatch,
  receipts: readonly GoalCheckpointReceipt[],
  byteLimit: number,
): GoalContext {
  if (batch.unresolvedAction !== undefined) return { wait: { actionId: batch.unresolvedAction } };
  const listed = new Set<GoalStep>();
  const steps: GoalStep[] = [];
  for (const step of batch.steps) {
    if (listed.has(step)) continue;
    listed.add(step);
    steps.push(step);
  }

  // Only receipts of a listed step count: one cannot restore a step the batch no longer has.
  const receiptsOf = new Map<GoalStep, GoalCheckpointReceipt[]>();
  for (const receipt of receipts) {
    if (!listed.has(receipt.step)) continue;
    const own = receiptsOf.get(receipt.step);
    if (own) own.push(receipt);
    else receiptsOf.set(receipt.step, [receipt]);
  }

  for (const step of steps) {
    // A revoked or expired result is neither trusted nor redone here: the caller re-reads or pauses.
    const invalid = receiptsOf.get(step)?.find((receipt) => receipt.valid === false);
    if (invalid) return { wait: { step, ref: invalid.artifactRef } };
  }

  const pending: GoalStep[] = [];
  const checkpoints: GoalContextCheckpoint[] = [];
  const checkpointRefs = new Set<string>();
  for (const step of steps) {
    const first = receiptsOf.get(step)?.[0];
    if (!first) {
      pending.push(step);
      continue;
    }
    checkpoints.push({ step, ref: first.artifactRef, digest: first.digest });
    checkpointRefs.add(first.artifactRef);
  }

  const missing = (step: GoalStep) =>
    batch.dependencies?.get(step)?.find((dependency) => !receiptsOf.has(dependency));
  const next = pending.find((step) => missing(step) === undefined);
  if (next === undefined && pending.length) {
    const step = pending[0]!;
    return { wait: { step, dependency: missing(step)! } };
  }

  // The instructions are always carried whole; only refetchable bodies compete for what is left.
  const instructionsBytes = Buffer.byteLength(instructions, "utf8");
  let room = byteLimit - instructionsBytes;
  let bytes = instructionsBytes;
  const listedInputs = batch.inputs ?? [];
  const considered = new Set<string>();
  const inlined = new Set<string>();
  const omitted: string[] = [];
  // A body no checkpoint carries can be read only here, so it takes the room before what a
  // verified checkpoint already carries by reference.
  for (const carried of [false, true]) {
    for (const input of listedInputs) {
      if (considered.has(input.ref) || checkpointRefs.has(input.ref) !== carried) continue;
      considered.add(input.ref);
      // A body is never cut: one that does not fit whole stays out, so no multi-byte text is
      // broken.
      const bodyBytes = Buffer.byteLength(input.body, "utf8");
      if (bodyBytes <= room) {
        inlined.add(input.ref);
        room -= bodyBytes;
        bytes += bodyBytes;
      } else if (!carried) omitted.push(input.ref);
    }
  }
  const inputs: GoalContextInput[] = [];
  const emitted = new Set<string>();
  for (const input of listedInputs) {
    if (!inlined.has(input.ref) || emitted.has(input.ref)) continue;
    emitted.add(input.ref);
    inputs.push(input);
  }

  return {
    next: next ?? null,
    pending,
    checkpoints,
    instructions,
    inputs,
    omitted,
    bytes,
  };
}
