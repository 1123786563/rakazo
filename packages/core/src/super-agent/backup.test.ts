import { describe, expect, it } from "vitest";
import { protectUntil } from "./backup.js";

describe("protectUntil", () => {
  it("adds the attempt timeout and margin to the start instant", () => {
    const start = new Date("2026-12-16T10:00:00Z");

    expect(protectUntil(start, 120_000, 30_000).toISOString()).toBe("2026-12-16T10:02:30.000Z");
    expect(start.toISOString()).toBe("2026-12-16T10:00:00.000Z");
  });

  it("rejects a negative margin", () => {
    const start = new Date("2026-12-16T10:00:00Z");

    expect(() => protectUntil(start, 120_000, -1)).toThrow(RangeError);
  });

  it("rejects a deadline outside the Date range", () => {
    const start = new Date("2026-12-16T10:00:00Z");

    expect(() => protectUntil(start, 8_640_000_000_000_000, 30_000)).toThrow(RangeError);
    expect(() => protectUntil(new Date(8_640_000_000_000_000), 1, 0)).toThrow(RangeError);
    expect(() => protectUntil(start, Number.POSITIVE_INFINITY, 0)).toThrow(RangeError);
  });
});
