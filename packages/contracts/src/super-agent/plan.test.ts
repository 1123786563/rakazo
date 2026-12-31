import { describe, expect, it } from "vitest";
import { stepKey } from "./plan.js";

describe("stepKey", () => {
  it("keeps a valid step key unchanged", () => {
    expect(stepKey("read-a")).toBe("read-a");
    expect(stepKey("Read_A.1:b-c")).toBe("Read_A.1:b-c");
  });

  it("accepts a key at the 96-character limit", () => {
    const key = "a".repeat(96);
    expect(stepKey(key)).toBe(key);
  });

  it("rejects an empty key", () => {
    expect(() => stepKey("")).toThrow("invalid_step");
  });

  it("rejects control characters including a newline", () => {
    for (const key of [
      "read\na",
      "read\ra",
      "read\ta",
      "read\u0000a",
      "read\u0007a",
      "read\u007fa",
    ]) {
      expect(() => stepKey(key)).toThrow("invalid_step");
    }
  });

  it("rejects a key longer than 96 characters", () => {
    expect(() => stepKey("a".repeat(97))).toThrow("invalid_step");
  });

  it("rejects values that are not strings", () => {
    for (const value of [undefined, null, 1, true, {}, ["read-a"]]) {
      expect(() => stepKey(value)).toThrow("invalid_step");
    }
  });
});
