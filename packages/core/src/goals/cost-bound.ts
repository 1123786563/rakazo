/** Price of one metered component: `micros` for every `perUnits` of it. */
export type UnitPrice = {
  readonly micros: bigint;
  readonly perUnits: bigint;
};

/** A published price list in one currency. A component it does not list has an unknown price. */
export type PriceVersion = {
  readonly id: string;
  readonly currency: string;
  readonly prices: Readonly<Record<string, UnitPrice>>;
};

/** The most of each component one call can consume. `null` when the caller set no limit. */
export type CallLimits = Readonly<Record<string, bigint | null>>;

export type Payer = {
  readonly id: string;
  readonly currency: string;
  /** What is still free to reserve in the payer's current budget window. `null` when that is not known. */
  readonly remainingMicros: bigint | null;
};

type CostBlocker =
  | { readonly component: string; readonly reason: "unpriced" }
  | { readonly component: string; readonly reason: "unbounded" }
  | { readonly reason: "currency_mismatch" };

/**
 * `bounded` carries a cost no call within the limits can exceed. `fits` says one reservation of it
 * fits what the payer has left.
 */
export type CallCostBound =
  | { readonly decision: "bounded"; readonly upperMicros: bigint; readonly fits: boolean }
  | { readonly decision: "blocked"; readonly reasons: readonly CostBlocker[] };

function whole(value: unknown, field: string, least: bigint): bigint {
  if (typeof value !== "bigint" || value < least)
    throw new TypeError(`${field} must be a whole number of at least ${least}`);
  return value;
}

function requireName(value: unknown, field: string): string {
  if (typeof value !== "string" || value.length === 0)
    throw new TypeError(`A cost bound needs a ${field}`);
  return value;
}

/**
 * The most one call can cost, in whole micro-units of the payer's currency. Each component is
 * rounded up on its own, so the bound covers what is billed. The loop walks every priced
 * component as well as every measured one: a priced component the limits leave out, or leave
 * null, has no limit and blocks the call. A missing price or a price list in another currency
 * blocks it too, and is listed as it is: an unknown amount is never read as zero. Only a
 * declared zero price or a limit of zero proves that a component costs nothing.
 */
export function maxCallCost(
  priceVersion: PriceVersion,
  limits: CallLimits,
  payer: Payer,
): CallCostBound {
  requireName(priceVersion.id, "price version");
  requireName(payer.id, "payer");
  const currency = requireName(priceVersion.currency, "currency");
  requireName(payer.currency, "currency");
  const remaining =
    payer.remainingMicros === null ? null : whole(payer.remainingMicros, "remaining micros", 0n);
  if (payer.currency !== currency)
    return { decision: "blocked", reasons: [{ reason: "currency_mismatch" }] };

  const reasons: CostBlocker[] = [];
  let upperMicros = 0n;
  const components = new Set([...Object.keys(priceVersion.prices), ...Object.keys(limits)]);
  for (const component of [...components].sort()) {
    const measured = Object.hasOwn(limits, component);
    const limit = measured ? limits[component] : null;
    const units = limit === null ? null : whole(limit, "limit", 0n);
    const price = Object.hasOwn(priceVersion.prices, component)
      ? priceVersion.prices[component]
      : undefined;
    if (price === undefined) {
      if (!measured || units === 0n) continue;
      reasons.push({ component, reason: "unpriced" });
      continue;
    }
    const micros = whole(price.micros, "price micros", 0n);
    const perUnits = whole(price.perUnits, "priced units", 1n);
    if (units === null) {
      if (micros > 0n) reasons.push({ component, reason: "unbounded" });
      continue;
    }
    upperMicros += (units * micros + perUnits - 1n) / perUnits;
  }
  if (reasons.length > 0) return { decision: "blocked", reasons };
  return {
    decision: "bounded",
    upperMicros,
    fits: upperMicros === 0n || (remaining !== null && upperMicros <= remaining),
  };
}
