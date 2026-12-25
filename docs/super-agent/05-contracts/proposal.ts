import { epochs, id, z } from "./schemas.ts";

// TASK-1223 至 TASK-1226。服务端生成，当前事务内仍须另验成员、资源与实际租约。
const scope = z.strictObject({ taskId: id, ...epochs });
type Scope = z.output<typeof scope>;
export function pinProposal(active: Scope) {
  return Object.freeze(scope.parse(active));
}
export function canAcceptProposal(pinned: Scope, current: Scope, aborted: boolean) {
  return (
    !aborted &&
    pinned.taskId === current.taskId &&
    pinned.generation === current.generation &&
    pinned.grantEpoch === current.grantEpoch &&
    pinned.planRevision === current.planRevision &&
    pinned.fence === current.fence
  );
}
const descriptor = z.strictObject({ capability: id, mode: z.literal("read"), payloadRef: id });
export function candidateTool(input: unknown) {
  const { capability, payloadRef } = descriptor.parse(input);
  return { kind: "candidate" as const, capability, payloadRef };
}
export function chooseProposal(input: {
  aborted: boolean;
  effect: "none" | "unknown" | "done";
  remaining: number;
}) {
  if (input.effect === "unknown") return "reconcile";
  if (input.effect === "none" && !input.aborted && input.remaining === 1) return "retry";
  return "stop";
}

// TASK-1235 的对照条件和 TASK-1715 的业务参数。候选没有执行方法。
type Sample = { dataset: string; model: string; temperature: number; samples: number };
export function pairEvals(input: { baseline: Sample; candidate: Sample }) {
  const { baseline: a, candidate: b } = input;
  return {
    comparable:
      a.dataset === b.dataset &&
      a.model === b.model &&
      a.temperature === b.temperature &&
      a.samples === b.samples &&
      Number.isSafeInteger(a.samples) &&
      a.samples > 0,
    denominators: [a.samples, b.samples],
  };
}
const read = z.strictObject({
  capability: z.literal("calendar.event.read"),
  args: z.strictObject({ calendarId: id, eventId: id }),
});
export function toReadProposal(input: unknown) {
  return read.parse(input);
}
