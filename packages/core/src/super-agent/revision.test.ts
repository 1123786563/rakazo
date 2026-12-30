import { describe, expect, it } from "vitest";
import { ClientError } from "../primitives/client-error.js";
import { compareRevision } from "./revision.js";

describe("compareRevision", () => {
  it("keeps adjacent decimals above 2^53 in their exact order", () => {
    expect(compareRevision("9007199254740993", "9007199254740992")).toBe(1);
    expect(compareRevision("9007199254740992", "9007199254740993")).toBe(-1);
    expect(compareRevision("9007199254740992", "9007199254740992")).toBe(0);
  });

  it("orders revisions by value rather than by their string text", () => {
    expect(compareRevision("10", "9")).toBe(1);
    expect(compareRevision("9", "10")).toBe(-1);
    expect(compareRevision("2", "100")).toBe(-1);
    expect(compareRevision("9223372036854775807", "9223372036854775806")).toBe(1);
    expect(compareRevision("9223372036854775807", "9223372036854775807")).toBe(0);
  });

  it("accepts the smallest and largest positive revisions within int64", () => {
    expect(compareRevision("1", "1")).toBe(0);
    expect(compareRevision("1", "9223372036854775807")).toBe(-1);
  });

  it("rejects leading zeros, negatives and revisions beyond int64", () => {
    const invalid = [
      "",
      "0",
      "00",
      "09",
      "-1",
      "-9223372036854775807",
      "+1",
      " 9",
      "9 ",
      "9.0",
      "1e2",
      "0x9",
      "9223372036854775808",
      "99999999999999999999999999",
    ];
    for (const value of invalid) {
      expect(() => compareRevision(value, "1"), `a=${value}`).toThrow(ClientError);
      expect(() => compareRevision("1", value), `b=${value}`).toThrow(ClientError);
    }
  });
});
