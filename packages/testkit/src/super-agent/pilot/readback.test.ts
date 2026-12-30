import { ClientError } from "@rakazo/core";
import { describe, expect, it } from "vitest";
import { recoverRow } from "./readback.js";

const fixture = {
  saved: [{ key: "A", digest: "abc" }],
  key: "A",
};

function rebuild(saved: { key: string; digest: string }[]) {
  return JSON.parse(JSON.stringify(saved)) as { key: string; digest: string }[];
}

function conflictOf(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    return error;
  }
  return undefined;
}

describe("recoverRow", () => {
  it("recovers the digest by key after the first records are discarded and rebuilt", () => {
    const first = { saved: fixture.saved, key: fixture.key };
    const rebuilt = rebuild(first.saved);
    first.saved = [];
    expect(recoverRow(rebuilt, first.key)).toBe("abc");
  });

  it("extracts only the requested key from records that also hold other keys", () => {
    const saved = rebuild([
      { key: "B", digest: "other" },
      { key: "A", digest: "abc" },
      { key: "C", digest: "third" },
    ]);
    expect(recoverRow(saved, "A")).toBe("abc");
  });

  it("accepts the same digest repeated for one key", () => {
    const saved = rebuild([
      { key: "A", digest: "abc" },
      { key: "A", digest: "abc" },
    ]);
    expect(recoverRow(saved, "A")).toBe("abc");
  });

  it("returns null when the key is missing instead of inventing a result", () => {
    expect(recoverRow(rebuild([]), "A")).toBeNull();
    expect(recoverRow(rebuild(fixture.saved), "B")).toBeNull();
  });

  it("refuses the same key when saved records disagree on the digest", () => {
    const saved = rebuild([
      { key: "A", digest: "abc" },
      { key: "A", digest: "def" },
    ]);
    const error = conflictOf(() => recoverRow(saved, "A"));
    expect(error).toBeInstanceOf(ClientError);
    expect(error).toMatchObject({ kind: "CONFLICT", code: "CONFLICT" });
  });
});
