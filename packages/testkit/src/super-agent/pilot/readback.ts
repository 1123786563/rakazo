import { ClientError } from "@rakazo/core";

/** Recover the digest saved for a key from persisted records; conflicting digests refuse. */
export function recoverRow(saved: { key: string; digest: string }[], key: string): string | null {
  let digest: string | null = null;
  for (const row of saved) {
    if (row.key !== key) continue;
    if (digest !== null && digest !== row.digest) {
      throw new ClientError("CONFLICT", "Saved records for this key disagree.");
    }
    digest = row.digest;
  }
  return digest;
}
