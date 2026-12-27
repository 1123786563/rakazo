import type { Prisma, PrismaClient } from "@rakazo/db";
import { IsolationError } from "@rakazo/db";

export function routineWatchClaimWhere(
  routine: { id: string; userId: string; quoteTrialOnly?: boolean },
  scheduledAt: Date,
): Prisma.RoutineWhereInput {
  return {
    id: routine.id,
    userId: routine.userId,
    active: true,
    nextRunAt: scheduledAt,
    quoteTrialOnly: routine.quoteTrialOnly,
  };
}

export async function claimQuietWatch(
  prisma: PrismaClient,
  args: Prisma.RoutineUpdateManyArgs,
  verifyQuoteTrial: ((tx: Prisma.TransactionClient) => Promise<void>) | undefined,
  checkQuoteGrant: () => void,
): Promise<{ count: number }> {
  if (!verifyQuoteTrial) {
    if (args.where?.quoteTrialOnly === true) throw new IsolationError();
    return prisma.routine.updateMany(args);
  }
  return prisma.$transaction(async (tx) => {
    const result = await tx.routine.updateMany(args);
    if (result.count === 1) {
      await verifyQuoteTrial(tx);
      checkQuoteGrant();
    }
    return result;
  });
}
