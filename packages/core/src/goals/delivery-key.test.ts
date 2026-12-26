import { describe, expect, it } from "vitest";
import { deliveryKey } from "./delivery-key.js";
import { classifyEventDelivery } from "./event-key.js";

type Parts = [goalId: string, resultVersion: string, recipientKey: string, channel: string];

const scene: Parts = ["g1", "2", "u1", "inbox"];

/** Builds a key that must be refused, and returns the refusal. */
function refusal(build: () => unknown): TypeError {
  try {
    build();
  } catch (error) {
    if (error instanceof TypeError) return error;
    throw error;
  }
  throw new Error("The key was built");
}

describe("deliveryKey", () => {
  it("keys one delivery by goal, result version, recipient and channel, in that order", () => {
    expect(deliveryKey(...scene)).toBe("dk1:2:g11:22:u15:inbox");
  });

  it("keeps the key when the same result is sent again on another attempt", () => {
    expect(deliveryKey("g1", "2", "u1", "inbox")).toBe(deliveryKey(...scene));
  });

  it("gives another recipient, result version, channel or goal its own key", () => {
    const base = deliveryKey(...scene);
    const others = [
      deliveryKey("g1", "2", "u2", "inbox"),
      deliveryKey("g1", "3", "u1", "inbox"),
      deliveryKey("g1", "2", "u1", "push"),
      deliveryKey("g2", "2", "u1", "inbox"),
    ];

    expect(others.map((other) => other !== base)).toStrictEqual([true, true, true, true]);
    expect(new Set(others).size).toBe(others.length);
  });

  it("keeps the four parts apart when their characters run together", () => {
    const keys = [
      deliveryKey("g1", "2", "u1", "inbox"),
      deliveryKey("g1", "2", "u1i", "nbox"),
      deliveryKey("g1", "2", "u1inbo", "x"),
      deliveryKey("g1", "23", "u1", "inbox"),
      deliveryKey("g12", "3", "u1", "inbox"),
    ];

    expect(new Set(keys).size).toBe(keys.length);
  });

  it("lets a changed digest under one key hit a content conflict, not a retry or a new delivery", () => {
    const stored = { key: deliveryKey(...scene), payloadHash: "h1" };
    const underSameKey = (payloadHash: string) => ({ key: deliveryKey(...scene), payloadHash });

    expect(classifyEventDelivery(underSameKey("h1"), stored)).toBe("replay");
    expect(classifyEventDelivery(underSameKey("h2"), stored)).toBe("conflict");
    expect(
      classifyEventDelivery(
        { key: deliveryKey("g1", "2", "u2", "inbox"), payloadHash: "h2" },
        stored,
      ),
    ).toBe("new");
  });

  it("refuses a raw address or body text where a key or a version belongs", () => {
    const misplaced: Parts[] = [
      ["g1", "2", "alice@example.test", "inbox"],
      ["g1", "2", "u1", "https://hooks.example.test/x"],
      ["g1", "2", "+1555010000", "inbox"],
      ["Here is the report body", "2", "u1", "inbox"],
      ["g1", "2", "u1", "inbox,alice@example.test"],
      ["g1", "v2", "u1", "inbox"],
    ];

    for (const parts of misplaced) {
      expect(
        refusal(() => deliveryKey(...parts)),
        parts.join("/"),
      ).toBeInstanceOf(TypeError);
    }
    expect(deliveryKey(...scene)).not.toMatch(/@|\s/);
  });

  it("accepts only a non-zero decimal result version within a signed 64-bit integer", () => {
    expect(deliveryKey("g1", "9223372036854775807", "u1", "inbox")).toBe(
      "dk1:2:g119:92233720368547758072:u15:inbox",
    );

    for (const version of ["0", "02", "9223372036854775808", "-1", "2.0", "2 ", "1e3", "two", ""]) {
      expect(
        refusal(() => deliveryKey("g1", version, "u1", "inbox")),
        version,
      ).toBeInstanceOf(TypeError);
    }
  });

  it("keeps each keyed part within 192 characters", () => {
    const longest = "a".repeat(192);
    const tooLong = "a".repeat(193);

    expect(deliveryKey(longest, "2", longest, longest)).toBe(
      `dk1:192:${longest}1:2192:${longest}192:${longest}`,
    );
    const oversized: Parts[] = [
      [tooLong, "2", "u1", "inbox"],
      ["g1", "2", tooLong, "inbox"],
      ["g1", "2", "u1", tooLong],
    ];
    for (const parts of oversized) {
      expect(refusal(() => deliveryKey(...parts))).toBeInstanceOf(TypeError);
    }
  });

  it("refuses a missing or non-text part", () => {
    for (const bad of [undefined, null, 7]) {
      const b = bad as unknown as string;
      const variants: Parts[] = [
        [b, "2", "u1", "inbox"],
        ["g1", b, "u1", "inbox"],
        ["g1", "2", b, "inbox"],
        ["g1", "2", "u1", b],
      ];
      for (const parts of variants) {
        expect(refusal(() => deliveryKey(...parts))).toBeInstanceOf(TypeError);
      }
    }
  });
});
