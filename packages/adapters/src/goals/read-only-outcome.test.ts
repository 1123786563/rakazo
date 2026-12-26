import { ClientError } from "@rakazo/core";
import { describe, expect, it } from "vitest";
import { validateReadOnlyOutcome } from "./read-only-outcome.js";

const claim = {
  goalId: "goal-1",
  batchId: "batch-1",
  runId: "run-1",
  generation: "3",
  memberId: "member-1",
  attemptId: "attempt-1",
  holder: "worker-1",
  fence: 4,
};
const receipt = { stepKey: "quote@2", artifactRef: "draft-1", digest: "sha-1" };
const current = { claim, verifiedStep: receipt };

describe("validateReadOnlyOutcome", () => {
  it("keeps unchanged free of draft or persistence evidence", () => {
    const result = validateReadOnlyOutcome(current, { claim, kind: "unchanged" });
    expect(result).toEqual({ claim, kind: "unchanged" });
  });

  it("hands off the exact verified step receipt with a draft", () => {
    const result = validateReadOnlyOutcome(current, { claim, kind: "draft", receipt });
    expect(result).toEqual({ claim, kind: "draft", receipt });
    expect(result).not.toBe(current);
  });

  it("hands a wait back with only its verified claim and reason", () => {
    const result = validateReadOnlyOutcome(current, {
      claim,
      kind: "wait",
      reason: "source_unavailable",
    });
    expect(result).toEqual({ claim, kind: "wait", reason: "source_unavailable" });
  });

  it.each([
    { goalId: "goal-2" },
    { batchId: "batch-2" },
    { runId: "run-2" },
    { generation: "2" },
    { memberId: "member-2" },
    { attemptId: "attempt-2" },
    { holder: "worker-2" },
    { fence: 3 },
  ])("refuses a changed claim dimension %o", (change) => {
    expect(() =>
      validateReadOnlyOutcome(current, { kind: "unchanged", claim: { ...claim, ...change } }),
    ).toThrow(ClientError);
  });

  it.each([
    { stepKey: "another-step" },
    { artifactRef: "another-draft" },
    { digest: "another-digest" },
  ])("refuses a draft with a changed receipt dimension %o", (change) => {
    expect(() =>
      validateReadOnlyOutcome(current, {
        claim,
        kind: "draft",
        receipt: { ...receipt, ...change },
      }),
    ).toThrow(ClientError);
  });

  it("refuses a valid-looking draft receipt when the caller has no verified step", () => {
    expect(() => validateReadOnlyOutcome({ claim }, { claim, kind: "draft", receipt })).toThrow(
      ClientError,
    );
  });

  it.each([
    { kind: "draft" },
    { kind: "draft", receipt: { ...receipt, persisted: true } },
    { kind: "unchanged", receipt },
    { kind: "unchanged", persisted: true },
    { kind: "wait", reason: "source_unavailable", completed: true },
    { kind: "wait", reason: "source_unavailable", receipt },
    { kind: "wait", reason: " " },
    { kind: "completed" },
  ])("refuses malformed or persistence-claiming outcomes %o", (outcome) => {
    expect(() => validateReadOnlyOutcome(current, { claim, ...outcome })).toThrow(ClientError);
  });
});
