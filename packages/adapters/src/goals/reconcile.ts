export type DeliveryIdentity = {
  readonly key: string;
  readonly recipientKey: string;
  readonly generation: string;
  readonly attempt: string;
};

export type VerifiedDeliveryReceipt = DeliveryIdentity & {
  readonly ref: string;
  readonly status: "accepted" | "confirmed";
};

export type FrozenDeliveryCapabilities = Omit<DeliveryIdentity, "key"> & {
  readonly lookup: boolean;
  readonly dedupUntil: number | null;
  readonly reviewOwner: string;
};

export type DeliveryRecovery = {
  // Recheck permission and whether the frozen delivery generation and attempt still match.
  authorized(identity: DeliveryIdentity): Promise<boolean>;
  lookup(identity: DeliveryIdentity): Promise<VerifiedDeliveryReceipt | null>;
  // The provider adapter must respect the same absolute deadline when it dispatches.
  replay(identity: DeliveryIdentity, dedupUntil: number): Promise<VerifiedDeliveryReceipt | null>;
};

type DeliveryResolution =
  | { readonly kind: "receipt"; readonly receipt: VerifiedDeliveryReceipt }
  | { readonly kind: "uncertain"; readonly key: string; readonly reviewOwner: string };

function matches(identity: DeliveryIdentity, receipt: VerifiedDeliveryReceipt): boolean {
  return (
    receipt.key === identity.key &&
    receipt.recipientKey === identity.recipientKey &&
    receipt.generation === identity.generation &&
    receipt.attempt === identity.attempt &&
    receipt.ref.length > 0 &&
    (receipt.status === "accepted" || receipt.status === "confirmed")
  );
}

export async function reconcileDelivery(
  frozen: FrozenDeliveryCapabilities,
  key: string,
  now: () => number,
  recovery: DeliveryRecovery,
): Promise<DeliveryResolution> {
  const { recipientKey, generation, attempt, lookup, dedupUntil, reviewOwner } = frozen;
  const identity = { key, recipientKey, generation, attempt };
  const uncertain = { kind: "uncertain", key, reviewOwner } as const;
  const verified = (receipt: VerifiedDeliveryReceipt) =>
    matches(identity, receipt) && recovery.authorized(identity);
  try {
    if (lookup) {
      if (!(await recovery.authorized(identity))) return uncertain;
      const receipt = await recovery.lookup(identity);
      if (receipt) {
        return (await verified(receipt)) ? { kind: "receipt", receipt } : uncertain;
      }
    }
    if (
      dedupUntil === null ||
      !Number.isFinite(dedupUntil) ||
      !(await recovery.authorized(identity)) ||
      !(now() < dedupUntil)
    ) {
      return uncertain;
    }
    const receipt = await recovery.replay(identity, dedupUntil);
    return receipt && (await verified(receipt)) ? { kind: "receipt", receipt } : uncertain;
  } catch {
    // A disconnected channel can have accepted either request, so preserve the review assignment.
    return uncertain;
  }
}
