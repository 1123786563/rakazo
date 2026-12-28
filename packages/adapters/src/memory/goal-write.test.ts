import { describe, expect, it } from "vitest";
import type {
  MemoryWriteConsent,
  MemoryWriteDecision,
  MemoryWriteOrigin,
  MemoryWriteReviewReason,
  MemoryWriteRevision,
  MemoryWriteScope,
} from "./goal-write.js";
import { classifyMemoryWrite } from "./goal-write.js";

/** Calls the classifier with whatever an untyped caller could pass. */
const classify = (origin: unknown, who: unknown, revision: unknown) =>
  classifyMemoryWrite(
    origin as MemoryWriteOrigin,
    who as MemoryWriteConsent,
    revision as MemoryWriteRevision,
  );

function consent(overrides: Partial<MemoryWriteConsent> = {}): MemoryWriteConsent {
  return { member: "m1", document: "prefs", confirmed: true, scope: "member", ...overrides };
}

const at = (expected: string, live: string | null): MemoryWriteRevision => ({ expected, live });
const review = (reason: MemoryWriteReviewReason) => ({ kind: "review", reason });
const note = (revision: string, who: Partial<MemoryWriteConsent> = {}) => ({
  kind: "memberNote",
  member: who.member ?? "m1",
  document: who.document ?? "prefs",
  revision,
});

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object") {
    for (const key of Reflect.ownKeys(value)) {
      deepFreeze((value as Record<PropertyKey, unknown>)[key]);
    }
    Object.freeze(value);
  }
  return value;
}

describe("classifying a pending memory write", () => {
  it("writes a confirmed personal preference to the member's own document, one revision up", () => {
    expect(classifyMemoryWrite("user", consent(), at("3", "3"))).toStrictEqual(note("4"));
    expect(classifyMemoryWrite("user", consent({ member: "m2" }), at("3", "3"))).toStrictEqual(
      note("4", { member: "m2" }),
    );
    expect(
      classifyMemoryWrite("user", consent({ document: "notes/budget" }), at("7", "7")),
    ).toStrictEqual(note("8", { document: "notes/budget" }));
    // A document that does not exist yet is revision 0.
    expect(classifyMemoryWrite("user", consent(), at("0", null))).toStrictEqual(note("1"));
    expect(
      classifyMemoryWrite("user", consent(), at("999999999999998", "999999999999998")),
    ).toStrictEqual(note("999999999999999"));
  });

  it("updates a preference once: the same write replayed after the update goes to review", () => {
    expect(classifyMemoryWrite("user", consent(), at("3", "3"))).toStrictEqual(note("4"));
    // The document now holds revision 4. Replaying the write based on revision 3 changes nothing.
    expect(classifyMemoryWrite("user", consent(), at("3", "4"))).toStrictEqual(review("stale"));
    // A fresh confirmation that read revision 4 moves the document on once more.
    expect(classifyMemoryWrite("user", consent(), at("4", "4"))).toStrictEqual(note("5"));
  });

  it("keeps a step's progress and credentials in the checkpoint, whatever else is true", () => {
    const cases: Array<[MemoryWriteConsent | null, MemoryWriteRevision | null]> = [
      [consent(), at("3", "3")],
      [consent({ scope: "shared" }), at("3", "3")],
      [consent({ confirmed: false }), at("3", "3")],
      [consent(), at("3", "4")],
      [consent(), at("0", null)],
      [null, null],
    ];
    for (const [who, revision] of cases) {
      const decision = classify("step", who, revision);
      expect(decision).toStrictEqual({ kind: "checkpoint" });
      expect(Object.keys(decision)).toEqual(["kind"]);
    }
  });

  it("sends a page's instruction to review instead of any note", () => {
    const cases: Array<[MemoryWriteConsent | null, MemoryWriteRevision | null]> = [
      [consent({ scope: "shared" }), at("3", "3")],
      [consent(), at("3", "3")],
      [consent({ confirmed: false }), at("3", "3")],
      [consent(), at("3", "4")],
      [consent(), at("0", null)],
      [null, null],
    ];
    for (const [who, revision] of cases) {
      expect(classify("page", who, revision), JSON.stringify(who)).toStrictEqual(
        review("external"),
      );
    }
  });

  it("keeps a personal preference out of shared notes until a person approves the suggestion", () => {
    const shared: MemoryWriteScope = "shared";
    const askingForShared: Array<[MemoryWriteConsent, MemoryWriteRevision]> = [
      [consent({ scope: shared }), at("3", "3")],
      [consent({ scope: shared, confirmed: false }), at("3", "3")],
      [consent({ scope: shared }), at("3", "4")],
      [consent({ scope: shared }), at("0", null)],
    ];
    for (const [who, revision] of askingForShared) {
      expect(classifyMemoryWrite("user", who, revision)).toStrictEqual(review("shared"));
    }
  });

  it("asks the member to confirm a preference they have not confirmed", () => {
    expect(classifyMemoryWrite("user", consent({ confirmed: false }), at("3", "3"))).toStrictEqual(
      review("unconfirmed"),
    );
    // Consent is judged before the revision: an unconfirmed write needs consent, not a re-read.
    expect(classifyMemoryWrite("user", consent({ confirmed: false }), at("3", "4"))).toStrictEqual(
      review("unconfirmed"),
    );
  });

  it("never lets a write based on an old revision overwrite a newer preference", () => {
    for (const revision of [at("3", "4"), at("2", "4"), at("0", "7")]) {
      expect(
        classifyMemoryWrite("user", consent(), revision),
        JSON.stringify(revision),
      ).toStrictEqual(review("stale"));
    }
    // A revision the document never reached cannot be the base of a write either.
    expect(classifyMemoryWrite("user", consent(), at("5", "4"))).toStrictEqual(review("stale"));
    expect(classifyMemoryWrite("user", consent(), at("1", null))).toStrictEqual(review("stale"));
  });

  it("refuses a revision it cannot read as a whole number", () => {
    const unreadable: Array<[unknown, unknown]> = [
      ["03", "3"],
      ["3.0", "3"],
      ["3", "03"],
      ["-1", "-1"],
      ["", ""],
      [" 3", "3"],
      ["3 ", "3"],
      ["0x3", "3"],
      ["1e3", "1000"],
      ["1000000000000000", "1000000000000000"],
      [3, 3],
      ["3", 3],
      [null, null],
      [undefined, undefined],
      ["3", undefined],
      [true, true],
    ];
    for (const [expected, live] of unreadable) {
      const revision = { expected, live } as unknown as MemoryWriteRevision;
      expect(classify("user", consent(), revision), String(expected)).toStrictEqual(
        review("stale"),
      );
    }
  });

  it("fails closed on malformed input instead of guessing", () => {
    const origins: unknown[] = [null, undefined, "", "member", "User", "PAGE", 0, {}];
    for (const origin of origins) {
      expect(classify(origin, consent(), at("3", "3")), String(origin)).toStrictEqual(
        review("invalid"),
      );
    }
    const consents: unknown[] = [
      null,
      undefined,
      "m1",
      {},
      { member: "m1" },
      { ...consent(), member: "" },
      { ...consent(), member: 1 },
      { ...consent(), document: "" },
      { ...consent(), document: null },
      { ...consent(), confirmed: "true" },
      { ...consent(), confirmed: 1 },
      { ...consent(), scope: "team" },
      { ...consent(), scope: "Member" },
    ];
    for (const who of consents) {
      expect(classify("user", who, at("3", "3")), JSON.stringify(who)).toStrictEqual(
        review("invalid"),
      );
    }
    const revisions: unknown[] = [
      null,
      undefined,
      "3",
      3,
      {},
      [],
      { expected: "3" },
      { live: "3" },
    ];
    for (const revision of revisions) {
      expect(classify("user", consent(), revision), JSON.stringify(revision)).toStrictEqual(
        review("invalid"),
      );
    }
  });

  it("leaves what it was given unchanged and answers the same for the same facts", () => {
    const who = deepFreeze(consent());
    const revision = deepFreeze(at("3", "3"));
    const first: MemoryWriteDecision = classifyMemoryWrite("user", who, revision);
    const again: MemoryWriteDecision = classifyMemoryWrite("user", who, revision);
    expect(first).toStrictEqual(note("4"));
    expect(first).toEqual(again);
    expect(who).toStrictEqual(consent());
    expect(revision).toStrictEqual({ expected: "3", live: "3" });
    expect(Object.isFrozen(first)).toBe(true);
  });
});
