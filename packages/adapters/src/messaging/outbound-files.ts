import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { AdapterContext, ArtifactStore } from "@rakazo/adapter-kit";
import type { PrismaClient } from "@rakazo/db";
import type { readDeliveryAttemptBindingIn } from "@rakazo/db/goal-delivery-attempt-binding";
import { prepareDeliveryDestinationKeys } from "@rakazo/db/goal-delivery-attempt-binding";
import { readBoundDeliveryFileIn } from "../goals/send-claim.js";

export function attachmentLoader(
  deps: { prisma: PrismaClient; artifacts: Pick<ArtifactStore, "get"> },
  context: AdapterContext,
  key: string,
  onName: (name: string) => void,
) {
  // The row's file, read from the Space it must belong to: undefined for a text row, null when
  // the file is gone or not in that Space.
  return async (spaceId: string, markdown: boolean | undefined) => {
    const artifactId = fileArtifactId(key);
    if (!artifactId) return undefined;
    const artifact = await deps.prisma.artifact.findFirst({
      where: { id: artifactId, spaceId },
      select: { name: true, mimeType: true, storageKey: true, userId: true },
    });
    if (!artifact) return null;
    onName(markdown ? escapeAttachmentName(artifact.name) : artifact.name);
    const data = await deps.artifacts.get(artifact.storageKey, {
      ...context,
      spaceId,
      userId: artifact.userId,
    });
    return { name: artifact.name, mimeType: artifact.mimeType, data };
  };
}

function escapeAttachmentName(name: string): string {
  // Slack rewrites bare @mentions before rendering Markdown.
  return name
    .replace(/[\r\n]+/g, " ")
    .replace(/[\\`*_~[\]()|:!<>&]/g, "\\$&")
    .replace(/@/g, "&#64;");
}

/**
 * The artifact a reply's file row sends, from the end of its key: `msg:<message>:file:<artifact>`
 * in a 1:1 chat, `<reply key>:file:<artifact>` in a team-chat thread.
 */
export function fileArtifactId(idempotencyKey: string): string | null {
  return (
    /^(?:msg|external-message|team-chat-run):[^:]+:file:([^:]+)$/.exec(idempotencyKey)?.[1] ?? null
  );
}

/** Goal attachments travel only through their signed channel binding. Storage is outside the
 * transaction, so neither bytes nor a stale grant alone can authorize the provider call. */
export async function goalAttachment(
  deps: { prisma: PrismaClient; artifacts: Pick<ArtifactStore, "get" | "getBounded"> },
  context: AdapterContext,
  identity: {
    id: string;
    spaceId: string;
    provider: string;
    address: string;
    installationId: string | null;
  },
  binding: NonNullable<Awaited<ReturnType<typeof readDeliveryAttemptBindingIn>>>,
  claimedAt: Date,
  maxBytes: number | undefined,
) {
  const keys = await prepareDeliveryDestinationKeys(deps.prisma, identity.spaceId);
  const check = (threadId?: string) =>
    deps.prisma.$transaction((tx) =>
      readBoundDeliveryFileIn(tx, keys, binding, claimedAt, identity, threadId),
    );
  const file = await check();
  if (!file || file.size < 1 || (maxBytes !== undefined && file.size > maxBytes)) return;
  const scope = { ...context, spaceId: identity.spaceId, userId: file.userId, botId: file.botId };
  const data = deps.artifacts.getBounded
    ? await deps.artifacts.getBounded(file.storageKey, scope, file.size)
    : await deps.artifacts.get(file.storageKey, scope);
  if (
    data.byteLength !== file.size ||
    createHash("sha256").update(data).digest("hex") !== file.hash
  )
    return;
  return {
    attachment: { name: file.name, mimeType: file.mimeType, data },
    authorized: async (threadId: string) => isDeepStrictEqual(await check(threadId), file),
  };
}
