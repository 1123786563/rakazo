export interface Epochs {
  generation: string;
  grantEpoch: string;
  planRevision: number;
  fence: string;
}

const AUTHORITY_FIELDS = ["generation", "grantEpoch", "planRevision", "fence"] as const;

export function sameAuthority(saved: Epochs, live: Epochs): boolean {
  return AUTHORITY_FIELDS.every((field) => {
    const value = saved?.[field];
    return value != null && value === live?.[field];
  });
}
