import { ClientError } from "@rakazo/core";
import { describe, expect, it } from "vitest";
import type { ContextPart, ContextSpec } from "./context.js";
import { stepContext } from "./context.js";

describe("stepContext", () => {
  it("keeps only authorized material A from a parent thread containing A and B", () => {
    const request: ContextSpec = { allowed: ["A"], visible: ["A", "B"] };
    const parts: ContextPart[] = stepContext(request);
    expect(parts.map((part) => part.ref)).toEqual(["A"]);
    const serialized = JSON.stringify(parts);
    expect(serialized).not.toContain("B");
  });

  it("follows the authorized reference whitelist rather than a fixed material", () => {
    expect(stepContext({ allowed: ["B"], visible: ["A", "B"] }).map((part) => part.ref)).toEqual([
      "B",
    ]);
    expect(stepContext({ allowed: [], visible: ["A", "B"] })).toEqual([]);
  });

  it("leaves parent tool history, credentials and the parent approval token behind", () => {
    const visible = [
      {
        ref: "A",
        content: "public material A",
        approvalToken: "nested-approval-token",
      },
      { ref: "B", content: "private material B" },
    ];
    const parts = stepContext({
      allowed: ["A"],
      visible,
      toolHistory: [{ ref: "A", content: "tool-history-secret-789" }],
      credentials: [{ ref: "A", content: "credential-secret-456" }],
      parentApprovalToken: "approval-token-parent-123",
    });
    expect(parts).toEqual([{ ref: "A", content: "public material A" }]);
    const serialized = JSON.stringify(parts);
    for (const forbidden of [
      "B",
      "private material B",
      "tool-history-secret-789",
      "credential-secret-456",
      "approval-token-parent-123",
      "nested-approval-token",
    ]) {
      expect(serialized).not.toContain(forbidden);
    }
  });

  it("redacts a parent approval token embedded in an authorized material", () => {
    const token = "approval-token-parent-123";
    const parts = stepContext({
      allowed: ["A"],
      visible: [{ ref: "A", content: `before ${token} after` }],
      parentApprovalToken: token,
    });
    expect(parts).toEqual([{ ref: "A", content: "before [redacted] after" }]);
    expect(JSON.stringify(parts)).not.toContain(token);
  });

  it("refuses malformed references without echoing parent values", () => {
    const secret = "approval-token-parent-123";
    let error: unknown;
    try {
      stepContext({ allowed: [1], visible: ["A"] } as unknown as ContextSpec);
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(ClientError);
    expect(String(error)).not.toContain(secret);
  });
});
