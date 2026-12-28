import { GROUP_MEMBER_MIN } from "@rakazo/contracts";
import { ACTIVE_RUN_STATUSES } from "@rakazo/core";
import type { Prisma, PrismaClient } from "@rakazo/db";
import {
  cancelRunsInTransaction,
  deletePageShareSecrets,
  expireComputerExecutionLeases,
  pageImageStorageKeys,
} from "@rakazo/db";

type DissolvableGroup = {
  members: ReadonlyArray<{ botId: string; bot: { archivedAt: Date | null } }>;
};

/**
 * Groups left with fewer than two active bots once `botId` is gone.
 * Removal and its preview both decide here, so the warning names what the delete removes.
 */
function groupsDissolvedByRemovingBot<T extends DissolvableGroup>(
  groups: readonly T[],
  botId: string,
): T[] {
  return groups.filter((group) => {
    const activeMembersAfterDeletion = group.members.filter(
      (member) => member.botId !== botId && member.bot.archivedAt === null,
    ).length;
    return activeMembersAfterDeletion < GROUP_MEMBER_MIN;
  });
}

/** The groups `destroyBot` dissolves for this bot, as `{ id, name }`. Read-only. */
export async function groupsRemovedByDeletingBot(prisma: PrismaClient, botId: string) {
  const groups = await prisma.chatGroup.findMany({
    where: { members: { some: { botId } } },
    orderBy: [{ name: "asc" }, { id: "asc" }],
    select: {
      id: true,
      name: true,
      members: { select: { botId: true, bot: { select: { archivedAt: true } } } },
    },
  });
  return groupsDissolvedByRemovingBot(groups, botId).map((group) => ({
    id: group.id,
    name: group.name,
  }));
}

export async function detachBotFromGroups(tx: Prisma.TransactionClient, botId: string) {
  await tx.$queryRaw<Array<{ id: string }>>`
    SELECT groups.id
    FROM chat_groups AS groups
    INNER JOIN chat_group_members AS members ON members."groupId" = groups.id
    WHERE members."botId" = ${botId}
    ORDER BY groups.id
    FOR UPDATE OF groups
  `;
  const affectedGroups = await tx.chatGroup.findMany({
    where: { members: { some: { botId } } },
    include: {
      members: {
        select: { botId: true, bot: { select: { archivedAt: true } } },
      },
      thread: { select: { id: true, historyCompactionGeneration: true } },
    },
  });
  const dissolvedGroupIds = groupsDissolvedByRemovingBot(affectedGroups, botId).map(
    (group) => group.id,
  );
  const dissolvedGroupIdSet = new Set(dissolvedGroupIds);
  const dissolvedThreadIds = affectedGroups
    .filter((group) => dissolvedGroupIdSet.has(group.id))
    .flatMap((group) => (group.thread ? [group.thread.id] : []));
  // Capture all learners before the group cascades away, including bots no longer in it.
  const learners = dissolvedThreadIds.length
    ? await tx.run.findMany({
        where: { threadId: { in: dissolvedThreadIds } },
        distinct: ["threadId", "botId"],
        select: { threadId: true, botId: true },
      })
    : [];
  const memory = affectedGroups
    .filter((group) => dissolvedGroupIdSet.has(group.id))
    .flatMap((group) =>
      group.thread
        ? [
            {
              threadId: group.thread.id,
              generation: group.thread.historyCompactionGeneration,
              botIds: [
                ...new Set([
                  ...group.members.map((member) => member.botId),
                  ...learners
                    .filter((run) => run.threadId === group.thread!.id)
                    .map((run) => run.botId),
                ]),
              ],
            },
          ]
        : [],
    );
  const activeRuns = dissolvedThreadIds.length
    ? await tx.run.findMany({
        where: {
          threadId: { in: dissolvedThreadIds },
          status: { in: [...ACTIVE_RUN_STATUSES] },
        },
        select: {
          id: true,
          taskId: true,
          trigger: true,
          userId: true,
          spaceId: true,
          botId: true,
          bot: {
            select: {
              computer: { select: { homeKey: true, kind: true, providerRef: true, state: true } },
            },
          },
        },
      })
    : [];
  const cancelledRuns = await cancelRunsInTransaction(tx, activeRuns, new Date());
  if (cancelledRuns.length) {
    const runIds = cancelledRuns.map((run) => run.id);
    await expireComputerExecutionLeases(tx, { runId: { in: runIds } });
  }
  if (affectedGroups.length) {
    await tx.chatGroupMember.deleteMany({ where: { botId } });
  }
  const groupArtifacts = dissolvedGroupIds.length
    ? await tx.artifact.findMany({
        where: { groupId: { in: dissolvedGroupIds } },
        select: { storageKey: true },
      })
    : [];
  const pageShareSecrets = dissolvedGroupIds.length
    ? await deletePageShareSecrets(tx, { groupId: { in: dissolvedGroupIds } })
    : [];
  const pageImageKeys = dissolvedGroupIds.length
    ? await pageImageStorageKeys(tx, { groupId: { in: dissolvedGroupIds } })
    : [];
  if (dissolvedGroupIds.length) {
    await tx.chatGroup.deleteMany({ where: { id: { in: dissolvedGroupIds } } });
  }
  return {
    removedGroupIds: dissolvedGroupIds,
    memory,
    artifactKeys: [...groupArtifacts.map((artifact) => artifact.storageKey), ...pageImageKeys],
    pageShareSecrets,
    cancelledRuns: cancelledRuns.map((run) => ({
      id: run.id,
      botId: run.botId,
      computer: run.bot.computer,
    })),
  };
}
