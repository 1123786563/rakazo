import type {
  EffectCapabilities,
  EffectEvidence,
  EffectLookupResult,
  EffectRecovery,
} from "@rakazo/core";
import { chooseEffectRecovery } from "@rakazo/core";
import { describe, expect, it } from "vitest";
import { chooseEffectRecovery as implementation } from "./retry-effect.js";

// The sample window: an uncertain send whose destination deduplicates the key until dedupUntil.
const dedupUntil = "2026-01-15T09:00:00Z";
const insideWindow = "2026-01-15T08:59:59Z";
const afterWindow = "2026-01-15T10:00:00Z";

const uncertain: EffectEvidence = { state: "uncertain" };
const mayRetry: EffectCapabilities = {
  lookup: false,
  readPermitted: true,
  writePermitted: true,
  dedupUntil,
};

describe("shared goal effect recovery policy behind @rakazo/core", () => {
  it("is the D21 recovery choice itself, not a copy", () => {
    expect(chooseEffectRecovery).toBe(implementation);
  });

  it("hands back the recovery the policy chooses, from the root entry and the module alike", () => {
    const inside: EffectRecovery = "retrySameKey";
    expect(chooseEffectRecovery(uncertain, mayRetry, insideWindow)).toBe(inside);
    expect(implementation(uncertain, mayRetry, insideWindow)).toBe(inside);
    // Past the window with no lookup, the same key is not sent again: a person decides.
    expect(chooseEffectRecovery(uncertain, mayRetry, afterWindow)).toBe("review");
    // A query the destination can and may answer comes before any resend.
    expect(chooseEffectRecovery(uncertain, { ...mayRetry, lookup: true }, afterWindow)).toBe(
      "lookup",
    );
  });

  it("ends a proven effect and sends a conflicting key to a person", () => {
    const applied: EffectLookupResult = "applied";
    expect(
      chooseEffectRecovery({ state: "uncertain", lookupResult: applied }, mayRetry, afterWindow),
    ).toBe("done");
    expect(chooseEffectRecovery({ ...uncertain, conflict: true }, mayRetry, insideWindow)).toBe(
      "review",
    );
    // A resend needs current write permission; read-only permission leaves it to a person.
    const absent: EffectEvidence = { state: "uncertain", lookupResult: "definitelyAbsent" };
    expect(chooseEffectRecovery(absent, { ...mayRetry, writePermitted: false }, afterWindow)).toBe(
      "review",
    );
  });

  it("fails closed on an unreadable clock", () => {
    expect(chooseEffectRecovery(uncertain, mayRetry, "not a time")).toBe("review");
  });
});
