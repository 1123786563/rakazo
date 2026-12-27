import { isDeepStrictEqual } from "node:util";
import { ATTACHMENT_MAX_BYTES } from "@rakazo/contracts";
import { HIDDEN_ARTIFACT_MIME_TYPES } from "../../artifacts/artifact-versions.js";
import { Prisma } from "../../database/client.js";
import type { GoalScope, GoalSession } from "../scope.js";
import type { GroupApprovalScope } from "./group-card.js";
import { isObject } from "./group-card.js";

export type OwnerDeliveryApprovalScope = Readonly<{
  kind: "owner-delivery";
  spaceId: string;
  goalId: string;
  ownerId: string;
  membershipId: string;
  botId: string;
  runId: string;
  grantEpoch: string;
  recipientKey: string;
  artifactId: string;
  contentDigest: string;
  expiresAt: string;
}>;

export type GoalApprovalScope = GroupApprovalScope | OwnerDeliveryApprovalScope;

export function isOwnerDeliveryScope(
  grant: GoalApprovalScope | undefined,
): grant is OwnerDeliveryApprovalScope {
  return !!grant && "kind" in grant && grant.kind === "owner-delivery";
}

export function isOwnerDeliveryRequest(
  request: unknown,
): request is Record<string, unknown> & { approvalKind: unknown } {
  return isObject(request) && "approvalKind" in request;
}

/** Exactly the host grant issued for this owner, Run and frozen request. */
export function matchesOwnerDeliveryGrant(
  grant: OwnerDeliveryApprovalScope,
  session: GoalSession,
  scope: GoalScope,
  wait: { grantEpoch: bigint; runId: string; expiresAt: Date },
  request: Record<string, unknown>,
) {
  const { artifactId, recipientKey, contentDigest } = grant;
  const marked = "approvalKind" in request;
  if (
    request.audience !== "owner" ||
    grant.spaceId !== session.spaceId ||
    grant.ownerId !== session.userId ||
    grant.goalId !== scope.goalId ||
    grant.membershipId !== scope.memberId ||
    grant.botId !== scope.botId ||
    grant.runId !== wait.runId ||
    grant.grantEpoch !== String(wait.grantEpoch) ||
    request.recipientKey !== recipientKey ||
    !/^[0-9a-f]{64}$/.test(contentDigest)
  )
    return false;

  if (
    marked &&
    (request.approvalKind !== "owner-delivery" ||
      request.expiresAt !== grant.expiresAt ||
      Date.parse(grant.expiresAt) !== wait.expiresAt.getTime() ||
      request.artifactId !== artifactId ||
      request.contentDigest !== contentDigest)
  )
    return false;

  return true;
}

export async function ownerDeliveryHoldsIn(
  tx: Prisma.TransactionClient,
  grant: OwnerDeliveryApprovalScope,
  session: GoalSession,
  scope: GoalScope,
  wait: { grantEpoch: bigint; runId: string; expiresAt: Date; resultVersion: bigint },
  request: Record<string, unknown>,
  stage: "read" | "answer" | "finalize",
): Promise<boolean> {
  if (!matchesOwnerDeliveryGrant(grant, session, scope, wait, request)) return false;
  const { artifactId, recipientKey, contentDigest } = grant;
  const marked = "approvalKind" in request;
  if (marked && wait.resultVersion !== (stage === "finalize" ? 1n : 0n)) return false;
  const { connectionBindings } = request;
  if (marked && !validOwnerDeliveryBinding(connectionBindings)) return false;

  const lock = stage === "read" ? Prisma.empty : Prisma.sql`FOR SHARE`;
  const [identity] = await tx.$queryRaw<
    Array<{ id: string; address: string; provider: string; installationId: string | null }>
  >`
    SELECT id, address, provider, "installationId" FROM messaging_identities
    WHERE id = ${recipientKey} AND "spaceId" = ${session.spaceId}
      AND "userId" = ${session.userId} AND "botId" = ${scope.botId}
    ${lock}
  `;
  if (!identity?.address.trim() || !identity.provider.trim()) return false;

  if (identity.installationId !== null) {
    const [installation] = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM messaging_installations
      WHERE id = ${identity.installationId} AND "spaceId" = ${session.spaceId}
        AND "userId" = ${session.userId} AND "botId" = ${scope.botId}
        AND provider = ${identity.provider}
      ${lock}
    `;
    if (!installation) return false;
  }

  // Lock the root first so a concurrent version insert cannot race the fresh latest-version check.
  const [file] = await tx.$queryRaw<Array<{ name: string; version: number }>>`
    SELECT name, version FROM artifacts
    WHERE id = ${artifactId} AND "spaceId" = ${session.spaceId} AND "botId" = ${scope.botId}
      AND "userId" = ${session.userId} AND "memberUserId" = ${session.userId}
      AND "runId" = ${wait.runId} AND "groupId" IS NULL
      AND hash = ${contentDigest} AND size BETWEEN 0 AND ${ATTACHMENT_MAX_BYTES}
      AND "mimeType" NOT IN (${Prisma.join(HIDDEN_ARTIFACT_MIME_TYPES)})
    ${marked ? Prisma.sql`AND "rootArtifactId" IS NULL AND version = 1` : Prisma.empty}
    ${marked && stage !== "read" ? Prisma.sql`FOR UPDATE` : lock}
  `;
  if (!file?.name.trim()) return false;

  const revision = `${artifactId}@${file.version}`;
  if (!marked) {
    const { destination } = request;
    return (
      (request.tool === undefined || request.tool === "send") &&
      (request.artifactId === undefined || request.artifactId === artifactId) &&
      (request.contentDigest === undefined || request.contentDigest === contentDigest) &&
      (request.recipient === undefined || request.recipient === recipientKey) &&
      request.attachment === revision &&
      isObject(destination) &&
      destination.id === identity.id &&
      destination.address === identity.address &&
      destination.provider === identity.provider &&
      destination.installationId === identity.installationId
    );
  }

  const newer = await tx.artifact.findFirst({
    where: { rootArtifactId: artifactId },
    select: { id: true },
  });
  if (newer) return false;

  const [instant, milliseconds] = wait.expiresAt.toISOString().split(".");
  if (milliseconds !== "000Z") return false;
  return isDeepStrictEqual(request, {
    tool: "send",
    audience: "owner",
    approvalKind: "owner-delivery",
    recipientKey,
    destination: { ...identity, label: identity.address },
    recipient: recipientKey,
    attachment: revision,
    artifact: revision,
    artifactId,
    artifactFamilyId: artifactId,
    artifactVersion: 1,
    artifactName: file.name,
    contentDigest,
    inputs: [revision],
    connectionBindings,
    devices: [],
    quoteMicros: 0,
    amountMicros: "0",
    currency: "USD",
    expiresAt: `${instant}Z`,
    reversible: false,
    message: file.name,
  });
}

function validOwnerDeliveryBinding(connectionBindings: unknown): boolean {
  if (!Array.isArray(connectionBindings) || connectionBindings.length !== 1) return false;
  const [binding] = connectionBindings;
  if (
    !isObject(binding) ||
    Object.keys(binding).length !== 2 ||
    typeof binding.sourceId !== "string" ||
    !binding.sourceId.trim() ||
    typeof binding.bindingRef !== "string" ||
    !binding.bindingRef.trim()
  )
    return false;

  return true;
}
