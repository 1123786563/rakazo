import { digest, epochs, id, review, version, z } from "./schemas.ts";

// 仅保留在后端的受信任绑定。每次派发、恢复和回传均重新核对。
export const authority = z.strictObject({
  organizationId: id,
  spaceId: id,
  actorRef: id,
  goalId: id,
  taskId: id,
  stepKey: id,
  runId: id,
  attemptNo: z.int32().positive(),
  ...epochs,
  actionId: id,
  bindingRef: id,
  bindingRevision: version,
  definitionRef: id,
  definitionVersion: id,
  instanceRef: id,
  inputDigest: digest,
});
export type Authority = z.output<typeof authority>;

const refs = z
  .array(id)
  .min(1)
  .max(32)
  .refine((x) => new Set(x).size === x.length);
const target = z.strictObject({
  protocol: z.literal(1),
  definitionRef: id,
  definitionVersion: id,
  instanceRef: id,
  commandRef: id,
  deadline: z.iso.datetime({ offset: true }),
});
export const assignment = target.extend({
  objectiveRef: id,
  inputRefs: refs,
  outputSlot: id,
  budgetMicros: version,
});
export const checkpoint = z.strictObject({
  stepRef: id,
  checkpointRef: id,
  previewDigest: digest,
  approvalVersion: version,
});
export const continuation = target.extend({
  checkpoint,
  decision: review.shape.decision,
  decisionReceipt: id,
});
export const candidate = z.strictObject({
  kind: z.literal("candidate"),
  instanceRef: id,
  sourceRefs: refs,
  outputSlot: id,
  digest,
});
export const observation = z.discriminatedUnion("kind", [
  candidate,
  z.strictObject({ kind: z.literal("waiting"), instanceRef: id, checkpoint }),
  z.strictObject({ kind: z.enum(["running", "cancelled", "uncertain"]), instanceRef: id }),
  z.strictObject({
    kind: z.literal("failed"),
    instanceRef: id,
    code: z.enum(["DENIED", "EXPIRED", "REJECTED", "UNAVAILABLE"]),
  }),
]);
export type Assignment = z.output<typeof assignment>;
export type Continuation = z.output<typeof continuation>;
export type Observation = z.output<typeof observation>;
export type Target = z.output<typeof target>;
export type Candidate = z.output<typeof candidate>;

export interface EnterpriseAgentProvider {
  propose(request: Assignment, signal: AbortSignal): Promise<Candidate>;
}
export interface EnterpriseWorkflowProvider {
  start(request: Assignment, signal: AbortSignal): Promise<Observation>;
  inspect(request: Target, signal: AbortSignal): Promise<Observation>;
  resume(request: Continuation, signal: AbortSignal): Promise<Observation>;
  cancel(request: Target, signal: AbortSignal): Promise<Observation>;
}

// 只有策略层选中某条已授权的绑定才解析对应端口。普通助手没有这里的任何依赖。
export interface EnterpriseBinding {
  agent?: () => Promise<EnterpriseAgentProvider>;
  workflow?: () => Promise<EnterpriseWorkflowProvider>;
}

export const commands = z.discriminatedUnion("op", [
  z.strictObject({ op: z.literal("propose"), request: assignment }),
  z.strictObject({ op: z.literal("start"), request: assignment }),
  z.strictObject({ op: z.literal("resume"), request: continuation }),
  z.strictObject({ op: z.literal("inspect"), request: target }),
  z.strictObject({ op: z.literal("cancel"), request: target }),
]);
export type Command = z.output<typeof commands>;

export type PortResult =
  | { ok: true; value: Observation }
  | {
      ok: false;
      code:
        | "DISABLED"
        | "NOT_VISIBLE"
        | "STALE_REVISION"
        | "INVALID_INPUT"
        | "EVIDENCE_INVALID"
        | "CANCELLED"
        | "TIMEOUT"
        | "UNAVAILABLE"
        | "UNCERTAIN";
    };

// harness 通过受信任事务快照模拟准备和接收。正式调用方需在接收事务内再次核对并提交。
export type Permit = {
  current: Authority;
  binding: EnterpriseBinding;
  assignment: Assignment;
  op: Command["op"];
  commandRef: string;
  resume?: Pick<Continuation, "checkpoint" | "decision" | "decisionReceipt">;
};
function bounded<T>(pending: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const stop = () => reject(signal.reason);
    signal.addEventListener("abort", stop, { once: true });
    if (signal.aborted) stop();
    pending.then(resolve, reject).finally(() => signal.removeEventListener("abort", stop));
  });
}
export async function invoke(
  pinned: Authority,
  command: Command,
  authorize: () => Permit | null,
  signal: AbortSignal,
): Promise<PortResult> {
  const parsed = commands.safeParse(command);
  if (!parsed.success || !authority.safeParse(pinned).success)
    return { ok: false, code: "INVALID_INPUT" };
  const cmd = parsed.data;
  const r = cmd.request;
  const expected = authority.parse(pinned);
  const deadline = Date.parse(r.deadline);
  const current = () => {
    let permit: Permit | null;
    try {
      permit = authorize();
    } catch {
      return "UNAVAILABLE" as const;
    }
    if (!permit) return "NOT_VISIBLE" as const;
    const scope = permit.current;
    if (
      Object.keys(expected).some(
        (k) => expected[k as keyof Authority] !== scope[k as keyof Authority],
      )
    )
      return "STALE_REVISION" as const;
    const a = permit.assignment;
    if (
      a.instanceRef !== scope.instanceRef ||
      a.definitionRef !== scope.definitionRef ||
      a.definitionVersion !== scope.definitionVersion ||
      !assignment.safeParse(a).success
    )
      return "STALE_REVISION" as const;
    if (
      cmd.op !== permit.op ||
      r.commandRef !== permit.commandRef ||
      r.instanceRef !== scope.instanceRef ||
      r.definitionRef !== scope.definitionRef ||
      r.definitionVersion !== scope.definitionVersion ||
      deadline > Date.parse(a.deadline)
    )
      return "STALE_REVISION" as const;
    if (cmd.op === "start" || cmd.op === "propose") {
      const q = cmd.request;
      if (
        q.objectiveRef !== a.objectiveRef ||
        q.outputSlot !== a.outputSlot ||
        q.budgetMicros !== a.budgetMicros ||
        JSON.stringify(q.inputRefs) !== JSON.stringify(a.inputRefs)
      )
        return "NOT_VISIBLE" as const;
    }
    if (cmd.op === "resume") {
      const q = cmd.request,
        signed = permit.resume;
      if (
        !signed ||
        signed.decision !== q.decision ||
        signed.decisionReceipt !== q.decisionReceipt ||
        !Object.entries(q.checkpoint).every(
          ([k, v]) => signed.checkpoint[k as keyof Continuation["checkpoint"]] === v,
        )
      )
        return "STALE_REVISION" as const;
    }
    if (signal.aborted) return "CANCELLED" as const;
    if (Date.now() >= deadline) return "TIMEOUT" as const;
    if (cmd.op === "propose" ? !permit.binding.agent : !permit.binding.workflow)
      return "DISABLED" as const;
    return permit;
  };
  const before = current();
  if (typeof before === "string") return { ok: false, code: before };
  const timeout = AbortSignal.timeout(Math.max(0, Math.min(2147483647, deadline - Date.now())));
  const abort = AbortSignal.any([signal, timeout]);
  const mutates = cmd.op !== "inspect" && cmd.op !== "propose";
  let sent = false;
  try {
    const load = cmd.op === "propose" ? before.binding.agent : before.binding.workflow;
    if (!load) return { ok: false, code: "DISABLED" };
    const provider = await bounded<EnterpriseAgentProvider | EnterpriseWorkflowProvider>(
      load(),
      abort,
    );
    if (!provider) return { ok: false, code: "DISABLED" };
    const again = current();
    if (typeof again === "string") return { ok: false, code: again };
    abort.throwIfAborted();
    let result: unknown;
    if (cmd.op === "propose") {
      if (!("propose" in provider)) return { ok: false, code: "DISABLED" };
      result = await bounded(provider.propose(structuredClone(cmd.request), abort), abort);
    } else {
      if (!("start" in provider)) return { ok: false, code: "DISABLED" };
      sent = true;
      switch (cmd.op) {
        case "start":
          result = await bounded(provider.start(structuredClone(cmd.request), abort), abort);
          break;
        case "resume":
          result = await bounded(provider.resume(structuredClone(cmd.request), abort), abort);
          break;
        case "inspect":
          result = await bounded(provider.inspect(structuredClone(cmd.request), abort), abort);
          break;
        case "cancel":
          result = await bounded(provider.cancel(structuredClone(cmd.request), abort), abort);
          break;
      }
    }
    const after = current();
    if (typeof after === "string")
      return { ok: false, code: sent && mutates ? "UNCERTAIN" : after };
    const data = (cmd.op === "propose" ? candidate : observation).safeParse(result);
    if (!data.success || data.data.instanceRef !== expected.instanceRef)
      return { ok: false, code: sent && mutates ? "UNCERTAIN" : "EVIDENCE_INVALID" };
    const v = data.data;
    if (
      v.kind === "candidate" &&
      (v.outputSlot !== after.assignment.outputSlot ||
        !v.sourceRefs.every((key) => after.assignment.inputRefs.includes(key)))
    )
      return { ok: false, code: sent && mutates ? "UNCERTAIN" : "EVIDENCE_INVALID" };
    return { ok: true, value: v };
  } catch {
    return {
      ok: false,
      code:
        sent && mutates
          ? "UNCERTAIN"
          : signal.aborted
            ? "CANCELLED"
            : timeout.aborted
              ? "TIMEOUT"
              : "UNAVAILABLE",
    };
  }
}
