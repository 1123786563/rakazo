const CONTROL_CHARACTER = /\p{Cc}/u;

/** Stable plan step identifier; a valid value is kept verbatim, anything else is invalid_step. */
export function stepKey(value: unknown): string {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.length > 96 ||
    CONTROL_CHARACTER.test(value)
  ) {
    throw new Error("invalid_step");
  }
  return value;
}
