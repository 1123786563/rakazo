import { describe, expect, it } from "vitest";
import type { Epochs } from "./fences.js";
import { sameAuthority } from "./fences.js";

const saved: Epochs = {
  generation: "2",
  grantEpoch: "3",
  planRevision: 4,
  fence: "8",
};

function without(field: keyof Epochs): Epochs {
  const copy: Partial<Epochs> = { ...saved };
  delete copy[field];
  return copy as Epochs;
}

describe("sameAuthority", () => {
  it("returns true when all four authority versions match", () => {
    expect(sameAuthority(saved, { ...saved })).toBe(true);
  });

  it("returns false when any single field differs", () => {
    expect(sameAuthority(saved, { ...saved, generation: "9" })).toBe(false);
    expect(sameAuthority(saved, { ...saved, grantEpoch: "9" })).toBe(false);
    expect(sameAuthority(saved, { ...saved, planRevision: 5 })).toBe(false);
    expect(sameAuthority(saved, { ...saved, fence: "9" })).toBe(false);
  });

  it("returns false when any field is missing from either side", () => {
    for (const field of ["generation", "grantEpoch", "planRevision", "fence"] as const) {
      const missing = without(field);
      expect(sameAuthority(missing, saved)).toBe(false);
      expect(sameAuthority(saved, missing)).toBe(false);
      expect(sameAuthority(missing, without(field))).toBe(false);
    }
  });

  it("compares string versions by their full value", () => {
    expect(sameAuthority(saved, { ...saved, generation: "02" })).toBe(false);
    expect(sameAuthority(saved, { ...saved, grantEpoch: "3 " })).toBe(false);
    expect(sameAuthority(saved, { ...saved, fence: "8x" })).toBe(false);
    expect(sameAuthority(saved, { ...saved, planRevision: "4" as unknown as number })).toBe(false);
  });

  it("rejects null version values", () => {
    expect(sameAuthority(saved, { ...saved, fence: null as unknown as string })).toBe(false);
  });
});
