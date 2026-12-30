import { ClientError } from "../primitives/client-error.js";

const REVISION = /^[1-9][0-9]{0,18}$/;
const MAX_REVISION = 9223372036854775807n;

function parseRevision(value: string): bigint {
  if (typeof value !== "string" || !REVISION.test(value)) {
    throw new ClientError(
      "BAD_REQUEST",
      "A revision must be a positive decimal integer without leading zeros",
    );
  }
  const revision = BigInt(value);
  if (revision > MAX_REVISION) {
    throw new ClientError("BAD_REQUEST", "A revision must fit a signed 64-bit integer");
  }
  return revision;
}

/**
 * Orders two decimal revisions by value, not by their text or a rounded number.
 * Leading zeros, signs and values outside the signed 64-bit range are rejected.
 */
export function compareRevision(a: string, b: string): -1 | 0 | 1 {
  const left = parseRevision(a);
  const right = parseRevision(b);
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}
