import { ClientError } from "@rakazo/core";
import { describe, expect, it } from "vitest";
import { canJoin } from "./join.js";
import { resultKey } from "./result-key.js";

const sample = { expected: ["a", "b"], arrived: ["a", "a"] };

// Boundary copy: only the second arrival changes, from a replayed a to b.
const boundary = { expected: ["a", "b"], arrived: ["a", "b"] };

const task = "t1";
const revision = 2;
const key = (step: string, at = revision) => resultKey({ task, revision: at, step });
const saved = (step: string, digest: string, at = revision) =>
  JSON.stringify({ key: key(step, at), digest });

function conflictOf(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    return error;
  }
  return undefined;
}

describe("canJoin", () => {
  it("refuses the sample because a replayed a does not fill b's gap", () => {
    expect(canJoin(sample.expected, sample.arrived)).toBe(false);
  });

  it("allows the join only once the last gap is filled", () => {
    expect(canJoin(boundary.expected, [])).toBe(false);
    expect(canJoin(boundary.expected, ["a"])).toBe(false);
    expect(canJoin(boundary.expected, ["b"])).toBe(false);
    expect(canJoin(boundary.expected, boundary.arrived)).toBe(true);
    expect(canJoin(boundary.expected, ["b", "a"])).toBe(true);
    expect(canJoin(boundary.expected, ["a", "a", "b"])).toBe(true);
  });

  it("counts a saved row repeated with the same digest as one result", () => {
    const replayed = [saved("a", "a2"), saved("a", "a2")];
    expect(canJoin([key("a"), key("b")], replayed)).toBe(false);
    expect(canJoin([key("a"), key("b")], [...replayed, saved("b", "b2")])).toBe(true);
  });

  it("keeps unknown keys out of the report", () => {
    expect(canJoin(["a", "b"], ["z", "a"])).toBe(false);
    expect(canJoin([key("a"), key("b")], [saved("z", "z2"), saved("b", "b2")])).toBe(false);
    expect(canJoin(["a", "b"], ["a", "b", "z"])).toBe(true);
  });

  it("keeps an earlier revision out of the report", () => {
    expect(canJoin([key("a"), key("b")], [saved("a", "a2"), saved("b", "b2")])).toBe(true);
    // Only the revision field of a's saved row moves back one version.
    const stale = [saved("a", "a2", revision - 1), saved("b", "b2")];
    expect(canJoin([key("a"), key("b")], stale)).toBe(false);
  });

  it("refuses a key whose saved digests disagree", () => {
    const rows = [saved("a", "a2"), saved("a", "other"), saved("b", "b2")];
    const error = conflictOf(() => canJoin([key("a"), key("b")], rows));
    expect(error).toBeInstanceOf(ClientError);
    expect(error).toMatchObject({ kind: "CONFLICT", code: "CONFLICT" });
  });

  it("refuses two identical expected results or an empty expected list", () => {
    expect(() => canJoin(["a", "a"], ["a"])).toThrow(ClientError);
    expect(() => canJoin([], [])).toThrow(ClientError);
  });

  it("refuses an arrival that is not a saved row", () => {
    expect(() => canJoin(["a", "b"], ['{"key":"a"}', "b"])).toThrow(ClientError);
  });
});
