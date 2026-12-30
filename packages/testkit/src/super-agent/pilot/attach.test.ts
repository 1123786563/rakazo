import { beforeEach, describe, expect, it, vi } from "vitest";

type Receipt = { id: string; ok: boolean };
type Attachment = { name: string; path: string };

// The card's given input: a save tool receipt that reports the write succeeded.
const sample: Receipt = { id: "save", ok: true };

// Boundary copies of the sample: each changes only the field its refusal names.
const refusals: [string, Receipt][] = [
  ["the write failed", { ...sample, ok: false }],
  ["the receipt is from the share tool", { ...sample, id: "share" }],
  ["the receipt is from another tool", { ...sample, id: "report" }],
  ["the tool id is empty", { ...sample, id: "" }],
  ["the tool id differs only by case", { ...sample, id: "SAVE" }],
  ["the tool id carries a trailing space", { ...sample, id: "save " }],
];

const expected: Attachment = { name: "comparison.md", path: "comparison.md" };

async function attach(): Promise<(id: string, ok: boolean) => Attachment | null> {
  return (await import("./attach.js")).attachAfterSave;
}

beforeEach(() => {
  vi.resetModules();
});

describe("attachAfterSave", () => {
  it("turns the first save success into the attach_file arguments for comparison.md", async () => {
    const attachAfterSave = await attach();
    expect(attachAfterSave(sample.id, sample.ok)).toEqual(expected);
  });

  it("generates no attachment when the save success was already handled", async () => {
    const attachAfterSave = await attach();
    expect(attachAfterSave(sample.id, sample.ok)).toEqual(expected);
    expect(attachAfterSave(sample.id, sample.ok)).toBeNull();
  });

  it("still attaches once when a failed save precedes the first save success", async () => {
    const attachAfterSave = await attach();
    expect(attachAfterSave(sample.id, false)).toBeNull();
    expect(attachAfterSave(sample.id, sample.ok)).toEqual(expected);
    expect(attachAfterSave(sample.id, sample.ok)).toBeNull();
  });

  it("ignores the share receipt and attaches on the first save success", async () => {
    const attachAfterSave = await attach();
    expect(attachAfterSave("share", true)).toBeNull();
    expect(attachAfterSave(sample.id, sample.ok)).toEqual(expected);
    expect(attachAfterSave("share", true)).toBeNull();
  });

  it("attaches only once across the save and share tool receipts", async () => {
    const attachAfterSave = await attach();
    const receipts: Receipt[] = [
      { id: "share", ok: true },
      { id: "save", ok: false },
      { id: "save", ok: true },
      { id: "save", ok: true },
      { id: "share", ok: true },
      { id: "save", ok: false },
    ];
    expect(receipts.map((receipt) => attachAfterSave(receipt.id, receipt.ok))).toEqual([
      null,
      null,
      expected,
      null,
      null,
      null,
    ]);
  });

  it.each(refusals)("generates no attachment when %s", async (_reason, input) => {
    const attachAfterSave = await attach();
    expect(attachAfterSave(input.id, input.ok)).toBeNull();
  });
});
