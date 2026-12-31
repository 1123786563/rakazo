import { ClientError } from "@rakazo/core";
import { describe, expect, it } from "vitest";
import { resultKey } from "./result-key.js";

const sample = { task: "t1", revision: 1, step: "A" };

describe("resultKey", () => {
  it("returns the same JSON tuple key for the same revision and step", () => {
    expect(resultKey(sample)).toBe('["t1",1,"A"]');
    expect(resultKey({ ...sample })).toBe(resultKey(sample));
  });

  it("changes the key when the revision changes", () => {
    expect(resultKey({ ...sample, revision: 2 })).toBe('["t1",2,"A"]');
    expect(resultKey({ ...sample, revision: 2 })).not.toBe(resultKey(sample));
  });

  it("keeps component strings raw so separators cannot make two keys collide", () => {
    expect(resultKey({ task: "a:b", revision: 1, step: "c" })).not.toBe(
      resultKey({ task: "a", revision: 1, step: "b:c" }),
    );
    expect(resultKey({ ...sample, step: "A,B" })).toBe('["t1",1,"A,B"]');
  });

  it("rejects a missing or empty step", () => {
    expect(() => resultKey({ ...sample, step: "" })).toThrow(ClientError);
    expect(() => resultKey({ task: "t1", revision: 1 } as typeof sample)).toThrow(ClientError);
  });

  it("rejects a non-positive or non-integer revision", () => {
    for (const revision of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => resultKey({ ...sample, revision })).toThrow(ClientError);
    }
    expect(() => resultKey({ ...sample, revision: "1" as unknown as number })).toThrow(ClientError);
    expect(() => resultKey({ task: "t1", step: "A" } as typeof sample)).toThrow(ClientError);
  });

  it("rejects a missing or empty task", () => {
    expect(() => resultKey({ ...sample, task: "" })).toThrow(ClientError);
    expect(() => resultKey({ revision: 1, step: "A" } as typeof sample)).toThrow(ClientError);
  });
});
