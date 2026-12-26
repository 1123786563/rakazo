import { goalActionRequestDigest } from "@rakazo/core/node/goal-action-key";
import { describe, expect, it } from "vitest";
import type { ApprovalPreview, FrozenApprovalRequest } from "./goal-preview.js";
import { buildApprovalPreview } from "./goal-preview.js";

// TASK-0058 §6: one quote version, one group, one price and one deadline.
const frozen = (changes: Record<string, unknown> = {}) =>
  ({
    destination: { id: "group1", label: "甲组" },
    artifact: "报价@1",
    amountMicros: "10",
    currency: "USD",
    expiresAt: "2026-01-15T12:00:00Z",
    reversible: false,
    ...changes,
  }) as FrozenApprovalRequest;

const shown: ApprovalPreview = {
  destination: { id: "group1", label: "甲组" },
  artifact: { name: "报价", version: 1 },
  amount: { micros: "10", currency: "USD" },
  expiresAt: "2026-01-15T12:00:00Z",
  reversible: false,
};

const digestOf = (changes: Record<string, unknown> = {}) =>
  buildApprovalPreview(frozen(changes)).previewDigest;

describe("buildApprovalPreview", () => {
  it("shows the group, the artifact revision, the price with its unit, the deadline and whether it can be undone", () => {
    const { preview } = buildApprovalPreview(frozen());

    expect(preview).toEqual(shown);
  });

  it("shows an action that can be undone as reversible", () => {
    const { preview } = buildApprovalPreview(frozen({ reversible: true }));

    expect(preview).toEqual({ ...shown, reversible: true });
  });

  it("gives the same digest each time the same frozen request is read", () => {
    const first = buildApprovalPreview(frozen()).previewDigest;
    const reordered: FrozenApprovalRequest = {
      reversible: false,
      expiresAt: "2026-01-15T12:00:00Z",
      currency: "USD",
      amountMicros: "10",
      artifact: "报价@1",
      destination: { label: "甲组", id: "group1" },
    };

    expect(first).toMatch(/^ap1:[a-f0-9]{64}$/);
    expect(buildApprovalPreview(frozen()).previewDigest).toBe(first);
    expect(buildApprovalPreview(reordered).previewDigest).toBe(first);
  });

  it("digests the frozen request with the digest D14 records for it", () => {
    const { previewDigest } = buildApprovalPreview(frozen());

    expect(previewDigest).toBe(`ap1:${goalActionRequestDigest(frozen())}`);
  });

  it("keeps the group id and the shown words out of the digest in clear", () => {
    const { previewDigest } = buildApprovalPreview(frozen());

    expect(previewDigest).not.toContain("group1");
    expect(previewDigest).not.toContain("甲组");
    expect(previewDigest).not.toContain("报价");
  });

  it("moves to another digest for another group, even one shown under the same name", () => {
    const base = digestOf();

    expect(digestOf({ destination: { id: "group2", label: "甲组" } })).not.toBe(base);
    expect(digestOf({ destination: { id: "group1", label: "乙组" } })).not.toBe(base);
  });

  it("moves to another digest when the artifact revision, the price, the currency or the deadline changes", () => {
    const base = digestOf();
    const changes = [
      { artifact: "报价@2" },
      { artifact: "报价单@1" },
      { amountMicros: "11" },
      { currency: "EUR" },
      { expiresAt: "2026-01-15T12:00:01Z" },
      { expiresAt: "2026-01-16T12:00:00Z" },
      { reversible: true },
    ];

    const digests = changes.map((change) => digestOf(change));

    expect(digests).not.toContain(base);
    expect(new Set(digests).size).toBe(changes.length);
  });

  it("changes both the request and preview digests when a checkable field changes", () => {
    const base = frozen();
    const requestDigest = goalActionRequestDigest(base);
    const { previewDigest } = buildApprovalPreview(base);
    const changes = [
      { destination: { id: "group2", label: "甲组" } },
      { destination: { id: "group1", label: "乙组" } },
      { artifact: "报价@2" },
      { artifact: "报价单@1" },
      { amountMicros: "11" },
      { currency: "EUR" },
      { expiresAt: "2026-01-15T12:00:01Z" },
      { reversible: true },
    ];

    for (const change of changes) {
      const request = frozen(change);
      expect(goalActionRequestDigest(request)).not.toBe(requestDigest);
      expect(buildApprovalPreview(request).previewDigest).not.toBe(previewDigest);
    }
  });

  it("moves the digest for a request that differs only where the person cannot look, as D14 does", () => {
    const clean = frozen();
    const withCredentials = frozen({
      credential: "test-only-credential",
      connection: { id: "conn1", address: "https://hooks.example.test/send" },
    });

    expect(goalActionRequestDigest(withCredentials)).not.toBe(goalActionRequestDigest(clean));
    const { previewDigest } = buildApprovalPreview(withCredentials);
    expect(previewDigest).not.toBe(buildApprovalPreview(clean).previewDigest);
    expect(previewDigest).toBe(`ap1:${goalActionRequestDigest(withCredentials)}`);
  });

  it("keeps plaintext credentials and connection details out of the preview and its digest", () => {
    const marker = "test-only-credential-3f9c2a";
    const clean = buildApprovalPreview(frozen());
    const withCredentials = {
      ...frozen(),
      credential: marker,
      connection: { id: "conn1", token: marker, address: `https://hooks.example.test/${marker}` },
      args: { apiKey: marker, body: "Report ready" },
      destination: {
        id: "group1",
        label: "甲组",
        address: `https://chat.example.test/hook/${marker}`,
      },
    };

    const { preview, previewDigest } = buildApprovalPreview(withCredentials);

    expect(JSON.stringify(preview)).not.toContain(marker);
    expect(preview).toEqual(shown);
    expect(previewDigest).toMatch(/^ap1:[a-f0-9]{64}$/);
    expect(previewDigest).not.toContain(marker);
    expect(previewDigest).not.toBe(clean.previewDigest);
  });

  it("covers only the frozen request it was built from", () => {
    const approval = buildApprovalPreview(frozen()).previewDigest;
    const approvalHash = approval.slice("ap1:".length);
    const alternatives = [
      frozen({ destination: { id: "group2", label: "甲组" } }),
      frozen({ artifact: "报价@2" }),
      frozen({ amountMicros: "11" }),
      frozen({ credential: "test-only-credential" }),
    ];

    for (const other of alternatives) {
      expect(goalActionRequestDigest(other)).not.toBe(approvalHash);
      expect(buildApprovalPreview(other).previewDigest).not.toBe(approval);
    }
  });

  it("reads a request back as D14 stored it", () => {
    const request = frozen();
    const restored = JSON.parse(JSON.stringify(request)) as FrozenApprovalRequest;

    expect(goalActionRequestDigest(restored)).toBe(goalActionRequestDigest(request));
    expect(buildApprovalPreview(restored).previewDigest).toBe(
      buildApprovalPreview(request).previewDigest,
    );
  });

  it("refuses a frozen request whose checkable fields are missing or unclear", () => {
    const invalid: Array<[string, unknown]> = [
      ["no destination", frozen({ destination: undefined })],
      ["no destination id", frozen({ destination: { label: "甲组" } })],
      ["empty destination id", frozen({ destination: { id: "", label: "甲组" } })],
      ["empty group name", frozen({ destination: { id: "group1", label: "" } })],
      ["artifact without a version", frozen({ artifact: "报价" })],
      ["artifact at version zero", frozen({ artifact: "报价@0" })],
      ["artifact with a padded version", frozen({ artifact: "报价@01" })],
      ["artifact with an empty name", frozen({ artifact: "@1" })],
      ["cost as a number", frozen({ amountMicros: 10 })],
      ["negative cost", frozen({ amountMicros: "-10" })],
      ["cost with a fraction", frozen({ amountMicros: "1.5" })],
      ["lowercase currency", frozen({ currency: "usd" })],
      ["deadline without a zone", frozen({ expiresAt: "2026-01-15T12:00:00" })],
      ["deadline on a day that does not exist", frozen({ expiresAt: "2026-02-30T12:00:00Z" })],
      ["deadline not an instant", frozen({ expiresAt: "next week" })],
      ["missing reversibility", frozen({ reversible: undefined })],
      ["reversibility as text", frozen({ reversible: "no" })],
    ];

    for (const [name, request] of invalid) {
      expect(() => buildApprovalPreview(request as FrozenApprovalRequest), name).toThrow(TypeError);
    }
  });

  it("accepts the largest safe artifact version and refuses the next one", () => {
    const { preview } = buildApprovalPreview(frozen({ artifact: "报价@9007199254740991" }));

    expect(preview.artifact.version).toBe(9007199254740991);
    expect(() => buildApprovalPreview(frozen({ artifact: "报价@9007199254740992" }))).toThrow(
      TypeError,
    );
  });

  it("refuses a deadline with a date or time component out of range", () => {
    const deadlines = [
      "2026-13-01T12:00:00Z",
      "2026-01-00T12:00:00Z",
      "2026-01-32T12:00:00Z",
      "2026-01-15T25:00:00Z",
      "2026-01-15T12:60:00Z",
      "2026-01-15T12:00:60Z",
      "2026-00-10T12:00:00Z",
    ];

    for (const expiresAt of deadlines) {
      expect.soft(() => buildApprovalPreview(frozen({ expiresAt })), expiresAt).toThrow(TypeError);
    }
  });

  it("returns a frozen result whose digest cannot be replaced", () => {
    const result = buildApprovalPreview(frozen());

    expect(() => {
      result.previewDigest = "changed";
    }).toThrow(TypeError);
    expect(Object.isFrozen(result)).toBe(true);
  });

  it("returns a preview that cannot change after its digest is taken", () => {
    const { preview, previewDigest } = buildApprovalPreview(frozen());

    expect(() => {
      preview.destination.label = "乙组";
    }).toThrow(TypeError);
    expect(() => {
      preview.amount.micros = "0";
    }).toThrow(TypeError);
    expect(() => {
      preview.artifact.version = 2;
    }).toThrow(TypeError);
    expect(() => {
      preview.artifact.name = "报价单";
    }).toThrow(TypeError);
    expect(() => {
      preview.destination.id = "group2";
    }).toThrow(TypeError);
    expect(() => {
      preview.amount.currency = "EUR";
    }).toThrow(TypeError);
    expect(() => {
      preview.reversible = true;
    }).toThrow(TypeError);
    expect(buildApprovalPreview(frozen()).previewDigest).toBe(previewDigest);
  });
});
