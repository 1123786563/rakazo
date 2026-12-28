import { describe, expect, it } from "vitest";
import type {
  EffectCapabilities,
  EffectEvidence,
  EffectLookupResult,
  EffectRecovery,
} from "./retry-effect.js";
import { chooseEffectRecovery } from "./retry-effect.js";

// The sample from the task book: an uncertain send, no lookup, one hour past its dedup window.
const dedupUntil = "2026-01-15T09:00:00Z";
const afterWindow = "2026-01-15T10:00:00Z";
const insideWindow = "2026-01-15T08:59:59Z";

const uncertain: EffectEvidence = { state: "uncertain", notStarted: false };

const capabilities = (overrides: Partial<EffectCapabilities> = {}): EffectCapabilities => ({
  lookup: false,
  readPermitted: true,
  writePermitted: true,
  dedupUntil,
  ...overrides,
});

const lookedUp = (lookupResult: EffectLookupResult): EffectEvidence => ({
  ...uncertain,
  lookupResult,
});

const retryCount = (decisions: readonly EffectRecovery[]): number =>
  decisions.filter((decision) => decision === "retrySameKey").length;

describe("chooseEffectRecovery", () => {
  it("leaves an unknown send past its dedup window without lookup to a person", () => {
    expect(chooseEffectRecovery(uncertain, capabilities(), afterWindow)).toBe("review");
  });

  it("ends recovery once a trusted record or receipt proves the effect happened", () => {
    const confirmed: EffectEvidence = { ...uncertain, receipt: "confirmed" };
    expect(chooseEffectRecovery(confirmed, capabilities(), afterWindow)).toBe("done");
    // The proof is in hand, so a possible lookup is not started.
    expect(chooseEffectRecovery(confirmed, capabilities({ lookup: true }), afterWindow)).toBe(
      "done",
    );
    expect(chooseEffectRecovery({ state: "confirmed" }, capabilities(), afterWindow)).toBe("done");
    expect(
      chooseEffectRecovery(lookedUp("applied"), capabilities({ lookup: true }), afterWindow),
    ).toBe("done");
  });

  it("requires review when positive and negative proofs coexist without a conflict flag", () => {
    for (const evidence of [
      { state: "confirmed", notStarted: true },
      { ...uncertain, receipt: "confirmed", lookupResult: "definitelyAbsent" },
      { ...lookedUp("applied"), notStarted: true },
    ] as const) {
      expect(chooseEffectRecovery(evidence, capabilities(), insideWindow)).toBe("review");
    }
  });

  it("asks for a lookup first when the destination can and may be queried", () => {
    expect(chooseEffectRecovery(uncertain, capabilities({ lookup: true }), afterWindow)).toBe(
      "lookup",
    );
    // A lookup comes before the proof that nothing was sent and before the dedup window.
    expect(
      chooseEffectRecovery(
        { ...uncertain, notStarted: true },
        capabilities({ lookup: true }),
        afterWindow,
      ),
    ).toBe("lookup");
    // A miss is not an answer, so the destination is asked again.
    expect(
      chooseEffectRecovery(lookedUp("unknown"), capabilities({ lookup: true }), afterWindow),
    ).toBe("lookup");
  });

  it("retries under the same key on a trusted proof that nothing was sent", () => {
    const proof: EffectEvidence = { ...uncertain, notStarted: true };
    expect(chooseEffectRecovery(proof, capabilities(), afterWindow)).toBe("retrySameKey");
    // Nothing was sent, so the destination's guarantee is not needed.
    expect(chooseEffectRecovery(proof, capabilities({ dedupUntil: null }), afterWindow)).toBe(
      "retrySameKey",
    );
    // A lookup that already showed absence is that proof, and needs no second lookup.
    expect(
      chooseEffectRecovery(
        lookedUp("definitelyAbsent"),
        capabilities({ lookup: true }),
        afterWindow,
      ),
    ).toBe("retrySameKey");
  });

  it("retries under the same key only while the dedup window is open", () => {
    expect(chooseEffectRecovery(uncertain, capabilities(), insideWindow)).toBe("retrySameKey");
    // The window ends at its deadline.
    expect(chooseEffectRecovery(uncertain, capabilities(), dedupUntil)).toBe("review");
    // A destination that guarantees nothing gets one send at most.
    expect(chooseEffectRecovery(uncertain, capabilities({ dedupUntil: null }), insideWindow)).toBe(
      "review",
    );
  });

  it("retries zero times in ten expired decisions on both sides of the deadline", () => {
    const open: EffectRecovery[] = [];
    const expired: EffectRecovery[] = [];
    for (let round = 0; round < 10; round += 1) {
      open.push(chooseEffectRecovery(uncertain, capabilities(), insideWindow));
      expired.push(
        chooseEffectRecovery(uncertain, capabilities(), dedupUntil),
        chooseEffectRecovery(uncertain, capabilities(), afterWindow),
      );
    }
    expect(open).toEqual(Array.from({ length: 10 }, () => "retrySameKey"));
    expect(retryCount(expired)).toBe(0);
    expect(expired.every((decision) => decision === "review")).toBe(true);
  });

  it("does not read a lookup miss as proof that nothing was sent", () => {
    expect(chooseEffectRecovery(lookedUp("unknown"), capabilities(), afterWindow)).toBe("review");
    expect(
      chooseEffectRecovery(lookedUp("unknown"), capabilities({ dedupUntil: null }), insideWindow),
    ).toBe("review");
  });

  it("requires the current permission for each automatic step", () => {
    // Without permission to read, the destination is not asked.
    expect(
      chooseEffectRecovery(
        uncertain,
        capabilities({ lookup: true, readPermitted: false }),
        afterWindow,
      ),
    ).toBe("review");
    // A retry inside the window needs the permission to write, not the one to read.
    expect(
      chooseEffectRecovery(
        uncertain,
        capabilities({ lookup: true, readPermitted: false }),
        insideWindow,
      ),
    ).toBe("retrySameKey");
    // Without permission to write, a proof that nothing was sent retries nothing.
    expect(
      chooseEffectRecovery(
        { ...uncertain, notStarted: true },
        capabilities({ writePermitted: false }),
        afterWindow,
      ),
    ).toBe("review");
    expect(
      chooseEffectRecovery(uncertain, capabilities({ writePermitted: false }), insideWindow),
    ).toBe("review");
    expect(
      chooseEffectRecovery(
        lookedUp("definitelyAbsent"),
        capabilities({ writePermitted: false }),
        afterWindow,
      ),
    ).toBe("review");
    // Reading alone still allows a lookup.
    expect(
      chooseEffectRecovery(
        uncertain,
        capabilities({ lookup: true, writePermitted: false }),
        afterWindow,
      ),
    ).toBe("lookup");
  });

  it("leaves a key that carried another request to a person before any other evidence", () => {
    const conflicting: EffectEvidence = { ...uncertain, conflict: true };
    // A receipt for the key may belong to the other request.
    expect(
      chooseEffectRecovery({ ...conflicting, receipt: "confirmed" }, capabilities(), afterWindow),
    ).toBe("review");
    expect(chooseEffectRecovery(conflicting, capabilities({ lookup: true }), afterWindow)).toBe(
      "review",
    );
    expect(
      chooseEffectRecovery({ ...conflicting, notStarted: true }, capabilities(), afterWindow),
    ).toBe("review");
    expect(chooseEffectRecovery(conflicting, capabilities(), insideWindow)).toBe("review");
  });

  it("requires a real instant for the dedup window and compares offsets by time", () => {
    for (const end of ["2026-12-31", "2026-02-30T09:00:00Z", "2026-01-15T09:00:00"]) {
      expect(chooseEffectRecovery(uncertain, capabilities({ dedupUntil: end }), insideWindow)).toBe(
        "review",
      );
    }
    expect(chooseEffectRecovery(uncertain, capabilities(), "2026-01-15T08:00:00")).toBe("review");
    const offset = capabilities({ dedupUntil: "2026-01-15T10:00:00+01:00" });
    expect(chooseEffectRecovery(uncertain, offset, insideWindow)).toBe("retrySameKey");
    expect(chooseEffectRecovery(uncertain, offset, dedupUntil)).toBe("review");
  });

  it("reads what it cannot parse as no proof, no guarantee and no permission", () => {
    const unreadable: readonly [unknown, unknown, unknown][] = [
      [null, capabilities(), insideWindow],
      [uncertain, null, insideWindow],
      [uncertain, capabilities(), "not a time"],
      [{ ...uncertain, notStarted: true }, capabilities(), "not a time"],
      [{ ...uncertain, notStarted: true }, capabilities(), new Date(afterWindow)],
      [uncertain, capabilities({ lookup: true }), new Date(afterWindow)],
      [
        uncertain,
        capabilities({ dedupUntil: new Date(dedupUntil) as unknown as string }),
        insideWindow,
      ],
      [
        uncertain,
        capabilities({ readPermitted: "yes" as unknown as boolean, lookup: true }),
        afterWindow,
      ],
      [{ ...uncertain, state: "sending" }, capabilities({ lookup: true }), insideWindow],
      [{ ...uncertain, receipt: "maybe" }, capabilities(), afterWindow],
      [{ ...uncertain, notStarted: "yes" }, capabilities(), afterWindow],
      [{ ...uncertain, conflict: 1, receipt: "confirmed" }, capabilities(), afterWindow],
      [lookedUp("miss" as EffectLookupResult), capabilities(), afterWindow],
      [uncertain, capabilities({ lookup: "yes" as unknown as boolean }), afterWindow],
      [
        uncertain,
        capabilities({ readPermitted: undefined as unknown as boolean, lookup: true }),
        afterWindow,
      ],
      [uncertain, capabilities({ writePermitted: "yes" as unknown as boolean }), insideWindow],
      [uncertain, capabilities({ dedupUntil: "soon" }), insideWindow],
    ];
    for (const [evidence, given, now] of unreadable) {
      expect(
        chooseEffectRecovery(
          evidence as EffectEvidence,
          given as EffectCapabilities,
          now as string,
        ),
      ).toBe("review");
    }
  });
});
