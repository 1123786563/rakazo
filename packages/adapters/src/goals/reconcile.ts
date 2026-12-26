export type DeliveryIdentity = {
  readonly key: string;
  readonly recipient: string;
  readonly attempt: string;
};

export type VerifiedDeliveryReceipt = DeliveryIdentity & {
  readonly ref: string;
  readonly status: "accepted" | "confirmed";
};

export type FrozenDeliveryCapabilities = {
  readonly recipient: string;
  readonly attempt: string;
  readonly lookup: boolean;
  readonly dedupUntil: number | null;
  readonly reviewOwner: string;
};

export type DeliveryRecovery = {
  authorized(identity: DeliveryIdentity): Promise<boolean>;
  lookup(identity: DeliveryIdentity): Promise<VerifiedDeliveryReceipt | null>;
  // The provider adapter must respect the same absolute deadline when it dispatches.
  replay(identity: DeliveryIdentity, dedupUntil: number): Promise<VerifiedDeliveryReceipt | null>;
};

export type DeliveryResolution =
  | { readonly kind: "receipt"; readonly receipt: VerifiedDeliveryReceipt }
  | { readonly kind: "uncertain"; readonly key: string; readonly reviewOwner: string };

function matches(identity: DeliveryIdentity, receipt: VerifiedDeliveryReceipt): boolean {
  return (
    receipt.key === identity.key &&
    receipt.recipient === identity.recipient &&
    receipt.attempt === identity.attempt &&
    receipt.ref.length > 0
  );
}

export async function reconcileDelivery(
  frozen: FrozenDeliveryCapabilities,
  key: string,
  now: () => number,
  recovery: DeliveryRecovery,
): Promise<DeliveryResolution> {
  const { recipient, attempt, lookup, dedupUntil, reviewOwner } = frozen;
  const identity = { key, recipient, attempt };
  const uncertain = { kind: "uncertain", key, reviewOwner } as const;
  try {
    if (lookup) {
      if (!(await recovery.authorized(identity))) return uncertain;
      const receipt = await recovery.lookup(identity);
      if (receipt) {
        return matches(identity, receipt) ? { kind: "receipt", receipt } : uncertain;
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
    return receipt && matches(identity, receipt) ? { kind: "receipt", receipt } : uncertain;
  } catch {
    // A disconnected channel can have accepted either request, so preserve the review assignment.
    return uncertain;
  }
}
