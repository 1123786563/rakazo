export type EventFingerprint = {
  key: string;
  payloadHash: string;
};

/**
 * Stable key for one source event of a goal. Each field is stored with its length, so a `:` or
 * any other character inside a field cannot move a boundary to another tuple.
 */
export function eventIdentity(
  goalId: string,
  sourceId: string,
  epoch: string | number,
  eventKey: string,
): string {
  const parts = [goalId, sourceId, String(epoch), eventKey];
  return `ek1:${parts.map((part) => `${part.length}:${part}`).join("")}`;
}

/** `replay` when the stored event has the same key and digest, `conflict` when the digest differs. */
export function classifyEventDelivery(
  incoming: EventFingerprint,
  stored: EventFingerprint | null | undefined,
): "new" | "replay" | "conflict" {
  if (!stored || stored.key !== incoming.key) return "new";
  return stored.payloadHash === incoming.payloadHash ? "replay" : "conflict";
}
