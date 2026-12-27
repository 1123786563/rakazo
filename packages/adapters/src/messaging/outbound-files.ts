import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type {
  AdapterContext,
  ArtifactStore,
  MessagingPlatformDescriptor,
} from "@rakazo/adapter-kit";
import type { Prisma, PrismaClient } from "@rakazo/db";
import { accountDeactivated } from "@rakazo/db";
import type { OwnerDeliveryApprovalScope } from "@rakazo/db/approved-goal-binding";
import {
  prepareDeliveryDestinationKeys,
  readDeliveryAttemptBindingIn,
} from "@rakazo/db/goal-delivery-attempt-binding";
import { readBoundDeliveryFileIn } from "../goals/send-claim.js";
import type { LaneRow } from "./messaging-outbound-records.js";
import { GOAL_DELIVERY_KEY_PREFIX } from "./messaging-outbound-records.js";

export interface OutboundFileDeps {
  prisma: PrismaClient;
  artifacts: Pick<ArtifactStore, "get" | "getBounded">;
  ownerDelivery?: OwnerDeliveryApprovalScope;
}

type GoalAttachmentBinding = NonNullable<Awaited<ReturnType<typeof readDeliveryAttemptBindingIn>>>;

// With delivery disabled here, only a marked owner approval can yield to later chat.
// The binding links the immutable action to this exact send, without reading the file.
export async function heldGoalAttachment(prisma: PrismaClient, binding: GoalAttachmentBinding) {
  const { channel, effectId, goalId, actionId } = binding;
  const marked =
    channel === "external" &&
    effectId &&
    actionId &&
    (await prisma.externalEffect.findFirst({
      where: {
        id: effectId,
        kind: "send",
        goalActions: { some: { goalId, actionId } },
        request: { path: ["approvalKind"], equals: "owner-delivery" },
      },
      select: { id: true },
    }));
  return { kind: marked ? "owner-permission-held" : "held" } as const;
}

export async function goalAttachmentBinding(
  { prisma, goalDeliverySpaceId }: { prisma: PrismaClient; goalDeliverySpaceId?: string },
  row: LaneRow,
) {
  if (!row.idempotencyKey.startsWith(GOAL_DELIVERY_KEY_PREFIX)) return undefined;
  const binding = await prisma.$transaction((tx) => readDeliveryAttemptBindingIn(tx, row.id));
  if (binding) {
    if (!goalDeliverySpaceId) return binding;
    return row.kind === "dm" && row.body === "" && row.sourceMessageId === null ? binding : null;
  }

  // Standalone text handoffs cannot stand in for a staged result without its binding.
  const deliveryKey = row.idempotencyKey.slice(GOAL_DELIVERY_KEY_PREFIX.length);
  if (
    !row.body ||
    (await prisma.goalOutbox.findFirst({ where: { deliveryKey }, select: { goalId: true } }))
  )
    return null;
  return undefined;
}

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
function fileArtifactId(idempotencyKey: string): string | null {
  return (
    /^(?:msg|external-message|team-chat-run):[^:]+:file:([^:]+)$/.exec(idempotencyKey)?.[1] ?? null
  );
}

export async function threadAttachment(
  prisma: PrismaClient,
  row: LaneRow,
  attach: ReturnType<typeof attachmentLoader>,
  markdown: () => Promise<boolean | undefined>,
) {
  const file = fileArtifactId(row.idempotencyKey) !== null;
  const group = row.kind === "group" || row.kind === "intro";
  const source =
    row.sourceMessageId && (group || file)
      ? await prisma.message.findUnique({
          where: { id: row.sourceMessageId },
          select: { thread: { select: { userId: true, spaceId: true } } },
        })
      : null;
  // A reply a deactivated person's bot queued for a group is not posted after all.
  if (group && source && (await accountDeactivated(prisma, source.thread.userId))) return null;
  if (!file) return undefined;
  const format = await markdown();
  return source && (await attach(source.thread.spaceId, format));
}

/** Goal attachments travel only through their signed channel binding. Storage is outside the
 * transaction, so neither bytes nor a stale grant alone can authorize the provider call. */
export async function goalAttachment(
  deps: OutboundFileDeps,
  context: AdapterContext,
  identity: {
    id: string;
    spaceId: string;
    provider: string;
    address: string;
    installationId: string | null;
  },
  binding: GoalAttachmentBinding,
  claimedAt: Date,
  platform: MessagingPlatformDescriptor | undefined,
) {
  if (!platform?.capabilities.direct || !platform.capabilities.files) return;
  const maxBytes = platform.outbound?.attachmentLimitBytes;
  const keys = await prepareDeliveryDestinationKeys(deps.prisma, identity.spaceId);
  const check = (threadId?: string) =>
    deps.prisma.$transaction((tx) =>
      readBoundDeliveryFileIn(tx, keys, binding, claimedAt, identity, deps.ownerDelivery, threadId),
    );
  const file = await check();
  if (file === "held") return file;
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
    authorized: async (threadId: string): Promise<boolean | "held"> => {
      const current = await check(threadId);
      return current === "held" ? current : isDeepStrictEqual(current, file);
    },
  };
}

export async function recordAttachmentFailureIn(
  tx: Prisma.TransactionClient,
  row: LaneRow,
  attachmentName: string | null,
) {
  if (!attachmentName && !(row.kind === "team" && fileArtifactId(row.idempotencyKey))) return [];
  // The reply's text went out on its own rows; say the file did not follow instead of
  // dropping it silently. Keyed so it is recorded once, and given the file's place so the
  // rows queued behind the file still wait for it.
  return tx.messagingOutbound.createManyAndReturn({
    data: [
      {
        idempotencyKey: `${row.idempotencyKey}:notice`,
        kind: row.kind,
        identityId: row.identityId,
        threadId: row.threadId,
        body: attachmentName ? `Could not send "${attachmentName}".` : "Could not send a file.",
        sourceMessageId: row.sourceMessageId,
        createdAt: row.createdAt,
      },
    ],
    skipDuplicates: true,
    select: { id: true },
  });
}
