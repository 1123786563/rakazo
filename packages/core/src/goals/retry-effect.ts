// Recovery choice for a goal action whose earlier send may or may not have reached its
// destination. The caller performs the chosen step; nothing here sends, queries or waits.

/** What the caller does next. No option mints a new key: a past-window effect goes to a person. */
export type EffectRecovery = "lookup" | "retrySameKey" | "done" | "review";

/** What a trusted lookup of the key answered. */
export type EffectLookupResult = "applied" | "definitelyAbsent" | "unknown";

/** What is known about the earlier attempt, from records and trusted receipts. */
export type EffectEvidence = {
  /** Recorded effect state: "uncertain" needs a choice; "confirmed" proves the effect happened. */
  readonly state: string;
  /** A trusted receipt from the destination proves this effect took place. */
  readonly receipt?: "confirmed";
  /** The destination saw this key with another request, or trusted sources disagree. */
  readonly conflict?: boolean;
  /** The answer of a trusted lookup already made for the key. */
  readonly lookupResult?: EffectLookupResult;
  /** A trusted proof that no request was sent. */
  readonly notStarted?: boolean;
};

/** What the destination and the current permission allow right now. */
export type EffectCapabilities = {
  /** The destination can look this key up with answers that belong to the key. */
  readonly lookup: boolean;
  /** Current permission allows reading the destination's outcome. */
  readonly readPermitted: boolean;
  /** Current permission allows performing the action, including a same-key resend. */
  readonly writePermitted: boolean;
  /** Until this instant the destination deduplicates the key; null gives no guarantee. */
  readonly dedupUntil: string | null;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

const INSTANT =
  /^(\d{4})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/i;

/** The instant an offset-qualified timestamp names, or null when it cannot be read. */
function instant(value: unknown): number | null {
  if (typeof value !== "string") return null;
  const parts = INSTANT.exec(value);
  if (!parts) return null;
  const [, year, month, day] = parts;
  const monthEnd = new Date(`${year}-${month}-01T00:00:00Z`);
  monthEnd.setUTCMonth(monthEnd.getUTCMonth() + 1, 0);
  if (Number(day) > monthEnd.getUTCDate()) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

/**
 * Choose the next recovery step for an effect whose earlier send was interrupted:
 *
 * 1. A conflicting key goes to a person first: a receipt for the key may belong to the other
 *    request.
 * 2. A trusted receipt, a confirmed record or a lookup that shows the effect applied ends it.
 * 3. Only an uncertain effect has a recovery path.
 * 4. A lookup that already showed absence proves nothing was sent, so the same key may be
 *    applied again under current write permission.
 * 5. A destination that can and may be queried is asked first.
 * 6. A trusted proof that nothing was sent also allows a same-key retry.
 * 7. While the dedup window is open, the same key is still safe to send again.
 * 8. Anything unknown, or past the window without a lookup, goes to a person. A new key is
 *    never chosen, because it would bypass the destination's deduplication.
 */
export function chooseEffectRecovery(
  evidence: EffectEvidence,
  capabilities: EffectCapabilities,
  now: string,
): EffectRecovery {
  if (!isRecord(evidence) || !isRecord(capabilities)) return "review";
  const nowMs = instant(now);
  if (nowMs === null) return "review";

  const { state, receipt, conflict, lookupResult, notStarted } = evidence;
  const { lookup, readPermitted, writePermitted, dedupUntil } = capabilities;

  if (conflict) return "review";
  if (receipt === "confirmed" || state === "confirmed" || lookupResult === "applied") {
    return notStarted === true || lookupResult === "definitelyAbsent" ? "review" : "done";
  }
  if (state !== "uncertain") return "review";

  if (lookupResult === "definitelyAbsent") {
    return writePermitted === true ? "retrySameKey" : "review";
  }
  if (lookup === true && readPermitted === true) return "lookup";
  if (notStarted === true) return writePermitted === true ? "retrySameKey" : "review";

  const dedupMs = instant(dedupUntil);
  if (writePermitted === true && dedupMs !== null && nowMs < dedupMs) return "retrySameKey";
  return "review";
}
