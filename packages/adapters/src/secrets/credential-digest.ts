import { hash } from "node:crypto";

/**
 * Stable lookup key for high-entropy provider credentials and device tokens.
 * Stored rows and advisory locks must agree across processes and releases.
 */
export function credentialDigest(value: string): string {
  return hash("sha256", value, "hex");
}
