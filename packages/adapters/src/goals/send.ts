import type { GoalJobPayload, JobPublisher } from "@rakazo/adapter-kit";
import { goalJobKey, RetryJobLaterError } from "@rakazo/adapter-kit";
import type { Prisma, PrismaClient } from "@rakazo/db";
import { createGoalBackups } from "./backup.js";
import type { FrozenDeliveryCapabilities, VerifiedDeliveryReceipt } from "./reconcile.js";
import { reconcileDelivery } from "./reconcile.js";

type DeliveryClaim = {
  kind: "owned";
  deliveryKey: string;
  frozen: FrozenDeliveryCapabilities;
} & ({ route: "first" } | { route: "lookup"; channelRecordId: string | null });

type DeliveryOutcome =
  | { kind: "receipt"; receipt: VerifiedDeliveryReceipt }
  | { kind: "not-sent" }
  | { kind: "uncertain" };

type DeliveryStartResult = "sent" | "retry" | "reconcile";

type DeliveryDeps = {
  prisma: Pick<PrismaClient, "$transaction">;
  jobs: Pick<JobPublisher, "enqueueIn" | "cancelIn">;
  // B22 resolves the work id and locks target, action, and outbox in that order.
  claimIn(
    tx: Prisma.TransactionClient,
    job: GoalJobPayload,
  ): Promise<DeliveryClaim | { kind: "stale" } | { kind: "held" }>;
  // Reacquire the locks and verify ownership, authorization, and the frozen destination.
  ownsIn(tx: Prisma.TransactionClient, job: GoalJobPayload, claim: DeliveryClaim): Promise<boolean>;
  // Only the configured channel executor may handle a first send.
  sendFirst(claim: DeliveryClaim & { route: "first" }): Promise<DeliveryOutcome>;
  lookup(claim: DeliveryClaim & { route: "lookup" }): Promise<VerifiedDeliveryReceipt | null>;
  // Update only the current claim, using the same locks as the ownership check.
  finishIn(
    tx: Prisma.TransactionClient,
    job: GoalJobPayload,
    claim: DeliveryClaim,
    outcome: DeliveryOutcome,
  ): Promise<boolean>;
};

/** Both the transaction's commit callback and the backup handler call this starter. */
export function createStartDelivery(deps: DeliveryDeps) {
  const backups = createGoalBackups(deps.jobs);
  return async (workId: string, generation: string): Promise<DeliveryStartResult> => {
    const { payload } = goalJobKey({ stage: "delivery", workId, generation });
    const claim = await deps.prisma.$transaction((tx) => deps.claimIn(tx, payload));
    if (claim.kind === "stale") return "reconcile";
    if (claim.kind === "held") throw new RetryJobLaterError(60_000, { held: true });

    const owns = () => deps.prisma.$transaction((tx) => deps.ownsIn(tx, payload, claim));
    let outcome: DeliveryOutcome;
    if (claim.route === "lookup") {
      // The channel owns any mapped record. Goal recovery may only read its evidence.
      const found = await reconcileDelivery(
        { ...claim.frozen, dedupUntil: null },
        claim.deliveryKey,
        Date.now,
        {
          authorized: owns,
          lookup: () => deps.lookup(claim),
          replay: async () => {
            throw new Error("Goal recovery may only look up delivery evidence");
          },
        },
      );
      outcome = found.kind === "receipt" ? found : { kind: "uncertain" };
    } else {
      if (!(await owns())) return "reconcile";
      try {
        outcome = await deps.sendFirst(claim);
      } catch {
        outcome = { kind: "uncertain" };
      }
    }
    if (
      outcome.kind === "receipt" &&
      (outcome.receipt.key !== claim.deliveryKey ||
        outcome.receipt.recipient !== claim.frozen.recipient ||
        outcome.receipt.attempt !== claim.frozen.attempt ||
        !outcome.receipt.ref)
    ) {
      outcome = { kind: "uncertain" };
    }

    return deps.prisma.$transaction(async (tx) => {
      if (!(await deps.finishIn(tx, payload, claim, outcome))) return "reconcile";
      if (outcome.kind === "receipt") {
        await backups.releaseIn(tx, "delivery", workId, generation);
        return "sent";
      }
      if (outcome.kind === "not-sent") {
        await backups.dueNowIn(tx, "delivery", workId, generation);
        return "retry";
      }
      return "reconcile";
    });
  };
}
