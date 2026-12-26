/** One event waiting in a goal's inbox. */
interface BatchCandidate {
  /** Arrival order in the goal; the selector orders by its integer value. */
  seq: string;
  /** The incremental stream the event arrived on. */
  source: string;
  /** The delegation generation the event was received under. */
  generation: string;
  /** Only `ready` events are selectable, and a `gap` stops its source from that point on. */
  state: string;
  /** Whether the owner still authorizes this event's source and action. */
  authorized: boolean;
}

/**
 * Pick a bounded batch for the current generation: ready, authorized events in sequence order,
 * stopping each source at its first gap while other sources keep filling the limit.
 * The selector writes nothing; `remaining` returns every event that was not selected.
 */
export function selectBatch<T extends BatchCandidate>(
  ready: readonly T[],
  currentGeneration: string,
  limit: number,
): { selected: T[]; remaining: T[] } {
  const ordered = [...ready].sort(
    (a, b) =>
      Number(BigInt(a.seq) - BigInt(b.seq)) ||
      (a.source < b.source ? -1 : a.source > b.source ? 1 : 0),
  );
  // A gap is a missing increment this generation is still waiting for: nothing later from the
  // same stream may pass it. An older generation's gap says nothing about the current stream.
  const gapAt = new Map<string, bigint>();
  for (const entry of ordered) {
    if (entry.state !== "gap" || entry.generation !== currentGeneration) continue;
    if (!gapAt.has(entry.source)) gapAt.set(entry.source, BigInt(entry.seq));
  }
  const candidates = ordered.filter((entry) => {
    if (entry.generation !== currentGeneration || entry.state !== "ready") return false;
    if (!entry.authorized) return false;
    const gap = gapAt.get(entry.source);
    return gap === undefined || BigInt(entry.seq) < gap;
  });
  const selected = candidates.slice(0, Math.max(0, limit));
  const picked = new Set(selected);
  return { selected, remaining: ordered.filter((entry) => !picked.has(entry)) };
}
