import { createHash } from "node:crypto";

/**
 * Compares bytes downloaded on another device with the server's SHA-256 receipt.
 * An empty response never matches, including when the receipt is the digest of empty bytes.
 */
export function verifyBytes(data: Uint8Array, digest: string): boolean {
  if (!(data instanceof Uint8Array) || data.length === 0) return false;
  return createHash("sha256").update(data).digest("hex") === digest.toLowerCase();
}
