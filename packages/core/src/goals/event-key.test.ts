import { describe, expect, it } from "vitest";
import type { EventFingerprint } from "./event-key.js";
import { classifyEventDelivery, eventIdentity } from "./event-key.js";

const base = { goalId: "g1", sourceId: "src:1", epoch: "2", eventKey: "k7", payloadHash: "h1" };

function keyOf(overrides: Partial<typeof base> = {}): string {
  const { goalId, sourceId, epoch, eventKey } = { ...base, ...overrides };
  return eventIdentity(goalId, sourceId, epoch, eventKey);
}

/** Calls eventIdentity with inputs its declared types refuse, as an untyped internal caller could. */
const raw = eventIdentity as unknown as (
  goalId: unknown,
  sourceId: unknown,
  epoch: unknown,
  eventKey: unknown,
) => string;

describe("eventIdentity", () => {
  it("returns the same key when the same k7 is delivered again", () => {
    expect(keyOf()).toBe(keyOf());
    expect(keyOf()).toBeTypeOf("string");
  });

  it("changes the key when goal, source, epoch or event key changes", () => {
    const keys = [
      keyOf(),
      keyOf({ goalId: "g2" }),
      keyOf({ sourceId: "src:2" }),
      keyOf({ epoch: "3" }),
      keyOf({ eventKey: "k8" }),
    ];
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("keeps apart tuples that a colon join would merge", () => {
    const tuples: Array<[string, string, string, string]> = [
      ["g:1", "s", "2", "k7"],
      ["g", "1:s", "2", "k7"],
      ["g", "1", "s:2", "k7"],
      ["g", "1", "s", "2:k7"],
    ];
    const keys = tuples.map(([goalId, sourceId, epoch, eventKey]) => {
      expect(`${goalId}:${sourceId}:${epoch}:${eventKey}`).toBe("g:1:s:2:k7");
      return eventIdentity(goalId, sourceId, epoch, eventKey);
    });
    expect(new Set(keys).size).toBe(tuples.length);
  });

  it("assigns a different key to every distinct tuple over separators and blanks", () => {
    const alphabet = ["", "1", ":", "a:b", "\u0000", "\n", " k", "😀"];
    const keys: string[] = [];
    for (const goalId of alphabet) {
      for (const sourceId of alphabet) {
        for (const epoch of alphabet) {
          for (const eventKey of alphabet) {
            keys.push(eventIdentity(goalId, sourceId, epoch, eventKey));
          }
        }
      }
    }
    expect(keys).toHaveLength(4096);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("keeps every original character, with no trimming, case folding or normalization", () => {
    const nearPairs: Array<[string, string]> = [
      ["k7", "k7 "],
      ["k7", "K7"],
      ["src:1", "src:1\n"],
      ["g1", "g1\u0000"],
      ["é", "e\u0301"],
    ];
    for (const [left, right] of nearPairs) {
      expect(keyOf({ eventKey: left })).not.toBe(keyOf({ eventKey: right }));
      expect(keyOf({ sourceId: left })).not.toBe(keyOf({ sourceId: right }));
    }
  });

  it("reads a numeric epoch and its string form as one generation", () => {
    expect(eventIdentity("g1", "src:1", 2, "k7")).toBe(keyOf());
    expect(keyOf({ epoch: "02" })).not.toBe(keyOf());
  });

  it("keeps the original encoding for a positive safe integer epoch", () => {
    expect(keyOf()).toBe("ek1:2:g15:src:11:22:k7");
    expect(eventIdentity("g", "s", 2, "k")).toBe(eventIdentity("g", "s", "2", "k"));
    expect(eventIdentity("g", "s", 1, "k")).toBe(eventIdentity("g", "s", "1", "k"));
    expect(eventIdentity("g", "s", Number.MAX_SAFE_INTEGER, "k")).toBe(
      eventIdentity("g", "s", "9007199254740991", "k"),
    );
  });

  it("keeps adjacent large decimal epochs apart as strings and refuses them as numbers", () => {
    const low = "9007199254740992";
    const high = "9007199254740993";
    const named = (epoch: string) => eventIdentity("g", "s", epoch, "k");
    expect(named(low)).not.toBe(named(high));
    expect(Number(low)).toBe(Number(high));
    for (const text of [low, high]) {
      expect(() => eventIdentity("g", "s", Number(text), "k")).toThrow(TypeError);
    }
  });

  it("refuses every epoch number that is not a positive safe integer", () => {
    const refused: unknown[] = [
      0,
      -0,
      -1,
      -2,
      2.5,
      0.5,
      Number.EPSILON,
      Number.MAX_SAFE_INTEGER + 1,
      Number.MAX_SAFE_INTEGER + 2,
      2 ** 53,
      2 ** 53 + 1,
      Number("9007199254740993"),
      -9007199254740992,
      1e21,
      Number.MAX_VALUE,
      Number.MIN_VALUE,
      NaN,
      Infinity,
      -Infinity,
    ];
    for (const epoch of refused) {
      expect(() => raw("g", "s", epoch, "k")).toThrow(TypeError);
    }
  });

  it("refuses array and object epochs instead of joining them into the key of their digits", () => {
    expect(String([2])).toBe("2");
    const refused: unknown[] = [
      [2],
      ["2"],
      [[]],
      [[2, 3]],
      [],
      new String("2"),
      { toString: () => "2" },
      { valueOf: () => 2 },
      true,
      null,
      undefined,
      2n,
    ];
    for (const epoch of refused) {
      expect(() => raw("g", "s", epoch, "k")).toThrow(TypeError);
    }
  });

  it("refuses non-string goal, source and event key fields instead of stringifying them", () => {
    const refused: unknown[] = [
      1,
      null,
      undefined,
      true,
      ["g"],
      { toString: () => "g" },
      new String("g"),
      2n,
    ];
    for (const value of refused) {
      expect(() => raw(value, "s", 2, "k")).toThrow(TypeError);
      expect(() => raw("g", value, 2, "k")).toThrow(TypeError);
      expect(() => raw("g", "s", 2, value)).toThrow(TypeError);
    }
  });
});

describe("classifyEventDelivery", () => {
  it("returns replay for a repeated digest and conflict for a changed digest on one key", () => {
    const stored: EventFingerprint = { key: keyOf(), payloadHash: "h1" };
    expect(classifyEventDelivery({ key: keyOf(), payloadHash: "h1" }, stored)).toBe("replay");
    expect(classifyEventDelivery({ key: keyOf(), payloadHash: "h2" }, stored)).toBe("conflict");
    expect(classifyEventDelivery(stored, { key: keyOf(), payloadHash: "h2" })).toBe("conflict");
  });

  it("treats the same external key under another goal, source or epoch as a new event", () => {
    const stored: EventFingerprint = { key: keyOf(), payloadHash: "h1" };
    const others = [keyOf({ goalId: "g2" }), keyOf({ sourceId: "src:2" }), keyOf({ epoch: "3" })];
    for (const key of others) {
      expect(key).not.toBe(stored.key);
      expect(classifyEventDelivery({ key, payloadHash: "h1" }, stored)).toBe("new");
      expect(classifyEventDelivery({ key, payloadHash: "h2" }, stored)).toBe("new");
    }
    expect(classifyEventDelivery({ key: keyOf(), payloadHash: "h1" }, undefined)).toBe("new");
    expect(classifyEventDelivery({ key: keyOf(), payloadHash: "h1" }, null)).toBe("new");
  });

  it("replays a safe-integer generation as its decimal string", () => {
    const stored: EventFingerprint = { key: eventIdentity("g", "s", 2, "k"), payloadHash: "h1" };
    expect(
      classifyEventDelivery({ key: eventIdentity("g", "s", "2", "k"), payloadHash: "h1" }, stored),
    ).toBe("replay");
    expect(
      classifyEventDelivery({ key: eventIdentity("g", "s", "2", "k"), payloadHash: "h2" }, stored),
    ).toBe("conflict");
  });
});
