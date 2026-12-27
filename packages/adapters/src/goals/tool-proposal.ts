import { createHash } from "node:crypto";
import { BOT_MESSAGE_MAX_LENGTH, redactSecrets, repeatsDeniedAction } from "@rakazo/core";
import { artifactVisibilityFilters } from "@rakazo/db";
import type { FrozenApprovalRequest } from "../approvals/goal-preview.js";
import { buildApprovalPreview } from "../approvals/goal-preview.js";
import { findPostableGroup } from "../bots/group-post.js";
import type { RunContext } from "../runs/assembly/run-context.js";
import type { ToolRequest } from "../runs/tools/run-tool-request.js";

type ConnectionBinding = Readonly<{ sourceId: string; bindingRef: string }>;
type GoalGroupDecision = {
  attachmentEvidence?: { inputRef: string; runId: string; attemptId: string; fence: number };
  actionId: string;
  producerCallId: string;
  kind: "post_to_group";
  grantEpoch: bigint;
  connectionVersion: bigint;
  request: FrozenApprovalRequest & {
    artifactId: string;
    artifactFamilyId: string;
    artifactVersion: number;
    contentDigest: string;
    recipient: string;
    attachment: string;
    devices: string[];
    quoteMicros: number;
    message: string;
    inputs: string[];
    connectionBindings: ConnectionBinding[];
  };
};

/** Supplied by the restricted server caller for one proposal, outside tool arguments. */
export interface GoalGroupApproval {
  readonly goalId: string;
  readonly actionId: string;
  readonly producerCallId: string;
  readonly grantEpoch: bigint;
  readonly connectionVersion: bigint;
  readonly inputs: readonly string[];
  readonly connectionBindings: readonly ConnectionBinding[];
  readonly runId: string;
  readonly attemptId: string;
  readonly fence: number;
  readonly groupId: string;
  readonly message: string;
  readonly attachmentInputRef?: string;
  readonly artifactId: string;
  readonly artifactVersion: number;
  readonly contentDigest: string;
  readonly expiresAt: string;
  readonly currency: string;
  readonly wait: (decision: GoalGroupDecision) => Promise<void>;
}

export async function handOffGoalGroupApproval(
  ctx: Pick<RunContext, "run" | "deps" | "context" | "attempt" | "fence" | "secrets">,
  request: Pick<
    ToolRequest,
    "name" | "args" | "goalApproval" | "approvedEffectKey" | "nextApprovedTool"
  >,
  plan: string,
  binding?: GoalGroupApproval,
): Promise<boolean> {
  const { run, deps } = ctx;
  const { args } = request;
  if (
    !binding ||
    !request.goalApproval ||
    request.name !== "post_to_group" ||
    plan !== "ask" ||
    request.approvedEffectKey ||
    request.nextApprovedTool ||
    ctx.context.signal.aborted ||
    run.trigger !== "goal" ||
    !run.userId ||
    binding.runId !== run.id ||
    binding.attemptId !== ctx.attempt.id ||
    binding.fence !== ctx.fence ||
    args.group_id !== binding.groupId ||
    Object.keys(args).some((key) => key !== "group_id" && key !== "message") ||
    args.message !== binding.message
  )
    return false;

  const message = binding.message.trim();
  if (
    !message ||
    message.length > BOT_MESSAGE_MAX_LENGTH ||
    redactSecrets(message, ctx.secrets) !== message
  )
    return false;

  const group = await findPostableGroup(deps.prisma, run, { groupId: binding.groupId });
  if ("error" in group || !deps.artifacts) return false;
  if (
    await deps.prisma.goalAction.findFirst({
      where: { goalId: binding.goalId, actionId: binding.actionId, state: "denied" },
      select: { actionId: true },
    })
  )
    return false;

  const row = await deps.prisma.artifact.findFirst({
    where: {
      id: binding.artifactId,
      spaceId: run.spaceId,
      memberUserId: null,
      OR: [{ groupId: group.id }, { groupId: null, userId: run.userId }],
      AND: await artifactVisibilityFilters(deps.prisma, {
        spaceId: run.spaceId,
        userId: run.userId,
      }),
    },
    select: {
      id: true,
      rootArtifactId: true,
      version: true,
      hash: true,
      storageKey: true,
      name: true,
      size: true,
    },
  });
  if (!row || row.version !== binding.artifactVersion || row.hash !== binding.contentDigest)
    return false;

  const store = deps.artifacts;
  if (!store.getBounded) return false;
  const bytes = await store.getBounded(row.storageKey, ctx.context, row.size);
  if (bytes.length !== row.size || createHash("sha256").update(bytes).digest("hex") !== row.hash)
    return false;

  const attachmentEvidence =
    binding.attachmentInputRef === undefined
      ? undefined
      : {
          inputRef: binding.attachmentInputRef,
          runId: run.id,
          attemptId: ctx.attempt.id,
          fence: ctx.fence,
        };
  if (
    attachmentEvidence &&
    (attachmentEvidence.inputRef !== `sha256:${row.hash}` ||
      !binding.inputs.includes(attachmentEvidence.inputRef))
  )
    return false;
  const family = row.rootArtifactId ?? row.id;
  const attachment = `${row.name}@${row.version}`;
  const frozen: GoalGroupDecision["request"] & { tool: string; args: typeof args } = {
    tool: "post_to_group",
    args: { group_id: group.id, message },
    destination: { id: group.id, label: group.name },
    recipient: group.id,
    attachment,
    artifact: attachment,
    artifactId: row.id,
    artifactFamilyId: family,
    artifactVersion: row.version,
    contentDigest: row.hash,
    devices: [],
    message,
    inputs: [...binding.inputs],
    connectionBindings: binding.connectionBindings.map(({ sourceId, bindingRef }) => ({
      sourceId,
      bindingRef,
    })),
    amountMicros: "0",
    quoteMicros: 0,
    currency: binding.currency,
    expiresAt: binding.expiresAt,
    reversible: false,
  };
  const denied = await deps.prisma.externalEffect.findMany({
    where: { runId: run.id, status: "denied", kind: "post_to_group" },
    select: { request: true, result: true },
  });
  if (
    denied.some(({ request: previous }) => {
      if (!previous || typeof previous !== "object" || Array.isArray(previous)) return false;
      return (
        previous.tool === frozen.tool &&
        previous.recipient === group.id &&
        (previous.artifactId === row.id || previous.attachment === `${family}@${row.version}`) &&
        previous.args !== null &&
        typeof previous.args === "object" &&
        !Array.isArray(previous.args) &&
        previous.args.group_id === group.id &&
        previous.args.message === message
      );
    }) ||
    repeatsDeniedAction({
      toolName: "post_to_group",
      args,
      denied: denied.filter(({ result }) => result == null).map(({ request }) => request),
    }) ||
    ctx.context.signal.aborted
  )
    return false;

  buildApprovalPreview(frozen);
  await binding.wait({
    ...(attachmentEvidence && { attachmentEvidence }),
    actionId: binding.actionId,
    producerCallId: binding.producerCallId,
    kind: "post_to_group",
    grantEpoch: binding.grantEpoch,
    connectionVersion: binding.connectionVersion,
    request: frozen,
  });
  return true;
}
