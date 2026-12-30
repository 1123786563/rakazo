import { describe, expect, it } from "vitest";
import { retryRead } from "./retry.js";

const sample = {
  name: "C.json",
  error: "TEMPORARY_READ_UNAVAILABLE",
  retries: 0,
};

describe("retryRead", () => {
  it("allows one read-only retry for the card sample", () => {
    expect(retryRead(sample.name, sample.error, sample.retries)).toBe(true);
  });

  it("stops when only the retry count changes on the boundary copy", () => {
    const boundary = { ...sample, retries: 1 };
    expect(retryRead(boundary.name, boundary.error, boundary.retries)).toBe(false);
  });

  it("keeps A and B at one read while compensating C once", () => {
    const reads = { a: 1, b: 1, c: 1 };
    if (retryRead("C.json", sample.error, 0)) reads.c += 1;
    expect(retryRead("A.json", sample.error, 0)).toBe(false);
    expect(retryRead("B.json", sample.error, 0)).toBe(false);
    expect(reads).toEqual({ a: 1, b: 1, c: 2 });
  });

  it("stops on permission invalidation", () => {
    expect(retryRead(sample.name, "PERMISSION_DENIED", 0)).toBe(false);
    expect(retryRead(sample.name, "AUTHORIZATION_REVOKED", 0)).toBe(false);
  });

  it("stops on unknown write results", () => {
    expect(retryRead(sample.name, "UNKNOWN_WRITE", 0)).toBe(false);
    expect(retryRead(sample.name, "WRITE_OUTCOME_UNKNOWN", 0)).toBe(false);
  });

  it("stops on the second temporary read failure and later counts", () => {
    expect(retryRead(sample.name, sample.error, 1)).toBe(false);
    expect(retryRead(sample.name, sample.error, 2)).toBe(false);
  });

  it("rejects other source names and malformed boundaries", () => {
    expect(retryRead("D.json", sample.error, 0)).toBe(false);
    expect(retryRead("c.json", sample.error, 0)).toBe(false);
    expect(retryRead(sample.name, "temporary_read_unavailable", 0)).toBe(false);
    expect(retryRead(sample.name, sample.error, -1)).toBe(false);
    expect(retryRead(sample.name, sample.error, 0.5)).toBe(false);
    expect(retryRead(sample.name, sample.error, Number.NaN)).toBe(false);
  });
});
