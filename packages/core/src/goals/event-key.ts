export type EventFingerprint = {
  key: string;
  payloadHash: string;
};

/** An identity field is kept as given; refusing non-strings stops implicit `String(...)` coercion. */
function identityText(name: string, value: unknown): string {
  if (typeof value !== "string") throw new TypeError(`An event identity ${name} is a string`);
  return value;
}

/**
 * The binding epoch as text. A string is the source's own decimal generation and is kept verbatim,
 * so `"02"` and `"2"` stay apart and a large decimal string is never re-read as a number. A number
 * is accepted only when it is a positive safe integer, where its value and its digits agree; any
 * other number or object would lose precision or coerce (an array `[2]` would join as `"2"`).
 */
function epochText(epoch: unknown): string {
  if (typeof epoch === "string") return epoch;
  if (typeof epoch === "number") {
    if (!Number.isSafeInteger(epoch) || epoch < 1) {
      throw new TypeError("An event binding epoch number is a positive safe integer");
    }
    return String(epoch);
  }
  throw new TypeError("An event binding epoch is a decimal string or a positive safe integer");
}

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
  const parts = [
    identityText("goalId", goalId),
    identityText("sourceId", sourceId),
    epochText(epoch),
    identityText("eventKey", eventKey),
  ];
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
