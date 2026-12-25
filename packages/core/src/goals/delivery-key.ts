const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;
/** A part is stored and compared as a key, so each is bounded. */
const MAX_PART_CHARS = 192;
const VERSION = /^[1-9][0-9]{0,18}$/;
const MAX_VERSION = 9223372036854775807n;

function identifier(value: string, name: string): string {
  if (typeof value === "string" && value.length <= MAX_PART_CHARS && IDENTIFIER.test(value)) {
    return value;
  }
  throw new TypeError(`A delivery ${name} is an identifier, never an address or text`);
}

function versionOf(value: string): string {
  if (typeof value === "string" && VERSION.test(value) && BigInt(value) <= MAX_VERSION) {
    return value;
  }
  throw new TypeError(
    "A result version is a non-zero decimal string within a signed 64-bit integer",
  );
}

/**
 * The business key of one delivery: goal, result version, recipient key and channel, in that
 * order, each stored with its length so no part's text can move a boundary. A redelivery on
 * another attempt keeps the key, so a changed digest under it is a content conflict; a new
 * version, recipient or channel gets its own key and leaves older evidence alone.
 */
export function deliveryKey(
  goalId: string,
  resultVersion: string,
  recipientKey: string,
  channel: string,
): string {
  const parts = [
    identifier(goalId, "goal id"),
    versionOf(resultVersion),
    identifier(recipientKey, "recipient key"),
    identifier(channel, "channel"),
  ];
  return `dk1:${parts.map((part) => `${part.length}:${part}`).join("")}`;
}
