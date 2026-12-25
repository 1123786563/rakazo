import { createHash } from "node:crypto";

export const hash = (row) => createHash("sha256").update(JSON.stringify(row)).digest("hex");
export function fixture(binding, instanceRef = "instance-1") {
  const target = {
    protocol: 1,
    definitionRef: "research",
    definitionVersion: "v1",
    instanceRef,
    commandRef: "cmd-1",
    deadline: new Date(Date.now() + 60000).toISOString(),
  };
  const assignment = {
    ...target,
    objectiveRef: "brief",
    inputRefs: ["a", "b"],
    outputSlot: "slot-1",
    budgetMicros: "80",
  };
  const pin = {
    organizationId: "org-1",
    spaceId: "space-1",
    actorRef: "owner",
    goalId: "g1",
    taskId: "t1",
    stepKey: "read",
    runId: "parent",
    attemptNo: 1,
    generation: "3",
    grantEpoch: "2",
    planRevision: 1,
    fence: "7",
    actionId: "action-1",
    bindingRef: "enterprise-1",
    bindingRevision: "1",
    definitionRef: target.definitionRef,
    definitionVersion: target.definitionVersion,
    instanceRef,
    inputDigest: hash(assignment.inputRefs),
  };
  const checkpoint = {
    stepRef: "manager",
    checkpointRef: "pause-" + instanceRef,
    previewDigest: hash("review"),
    approvalVersion: "2",
  };
  const resume = { checkpoint, decision: "approve", decisionReceipt: "recorded-answer" };
  const permit = {
    current: structuredClone(pin),
    binding,
    assignment,
    op: "propose",
    commandRef: target.commandRef,
    resume,
  };
  const output = {
    kind: "candidate",
    instanceRef,
    sourceRefs: ["a", "b"],
    outputSlot: assignment.outputSlot,
    digest: hash("report"),
  };
  function command(op) {
    permit.op = op;
    permit.commandRef = "command-" + op;
    const request = {
      ...(op === "resume"
        ? { ...target, ...resume }
        : op === "start" || op === "propose"
          ? assignment
          : target),
      commandRef: permit.commandRef,
    };
    return structuredClone({ op, request });
  }
  return { pin, permit, command, output, checkpoint };
}
