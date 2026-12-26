import { describe, expect, it } from "vitest";
import { classifyEvent } from "./stream-order.js";

describe("classifyEvent", () => {
  it("keeps snapshot 9 and treats the later snapshot 8 as obsolete", () => {
    expect(classifyEvent("snapshot", "7", "9")).toBe("ready");
    expect(classifyEvent("snapshot", "9", "8")).toBe("obsolete");
    expect(classifyEvent("snapshot", "9", "9")).toBe("obsolete");
    expect(classifyEvent("snapshot", "0", "1")).toBe("ready");
  });

  it("lets delta 9 wait for 8 and makes both ready once 8 has been applied", () => {
    expect(classifyEvent("delta", "7", "9")).toBe("gap");
    expect(classifyEvent("delta", "7", "8")).toBe("ready");
    expect(classifyEvent("delta", "8", "9")).toBe("ready");
    expect(classifyEvent("delta", "7", "7")).toBe("obsolete");
    expect(classifyEvent("delta", "7", "6")).toBe("obsolete");
  });

  it("applies deltas 3, 1, 4, 1, 2 in the order 1 to 4", () => {
    let contiguous = "0";
    const applied: string[] = [];
    const waiting: string[] = [];
    const release = () => {
      for (const version of [...waiting]) {
        if (classifyEvent("delta", contiguous, version) !== "ready") continue;
        waiting.splice(waiting.indexOf(version), 1);
        applied.push(version);
        contiguous = version;
      }
    };
    for (const version of ["3", "1", "4", "1", "2", "3", "4"]) {
      const decision = classifyEvent("delta", contiguous, version);
      if (decision === "gap") waiting.push(version);
      else if (decision === "ready") {
        applied.push(version);
        contiguous = version;
      }
      release();
    }
    expect(applied).toEqual(["1", "2", "3", "4"]);
    expect(waiting).toEqual([]);
  });

  it("keeps every append event whatever its key or order", () => {
    expect(classifyEvent("append", "", "9")).toBe("ready");
    expect(classifyEvent("append", "", "8")).toBe("ready");
    expect(classifyEvent("append", "", "delivery:opaque-token")).toBe("ready");
    expect(classifyEvent("append", "", "")).toBe("ready");
  });

  it("orders versions beyond the safe integer range by value", () => {
    const lower = "9007199254740992";
    const next = "9007199254740993";
    expect(classifyEvent("delta", lower, next)).toBe("ready");
    expect(classifyEvent("delta", next, lower)).toBe("obsolete");
    expect(classifyEvent("delta", lower, "9007199254740994")).toBe("gap");
    expect(classifyEvent("snapshot", lower, next)).toBe("ready");
    expect(classifyEvent("snapshot", next, lower)).toBe("obsolete");
  });

  it("refuses versions it cannot order instead of guessing", () => {
    const unordered = [
      "v8",
      "08",
      "-1",
      " 8",
      "8 ",
      "",
      "8.0",
      "1e2",
      "0x8",
      "9223372036854775808",
    ];
    for (const version of unordered) {
      expect(() => classifyEvent("delta", "7", version), version).toThrow(TypeError);
      expect(() => classifyEvent("snapshot", "7", version), version).toThrow(TypeError);
      expect(() => classifyEvent("delta", version, "8"), version).toThrow(TypeError);
    }
    expect(classifyEvent("delta", "7", "9223372036854775807")).toBe("gap");
    expect(() => classifyEvent("delta", "7", "0"), "incoming 0").toThrow(TypeError);
    expect(() => classifyEvent("snapshot", "0", "0"), "snapshot 0").toThrow(TypeError);
    expect(classifyEvent("delta", "0", "1"), "boundary 0").toBe("ready");
  });

  it("refuses a stream mode it does not know", () => {
    expect(() => classifyEvent("polling" as never, "7", "8")).toThrow(TypeError);
  });
});
