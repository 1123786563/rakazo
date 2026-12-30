import { describe, expect, it } from "vitest";
import { inventory } from "./inventory.js";
import { writeRequest } from "./write.js";

// The card's given input: a round that won the claim and its report.
const sample = { report: "fixture", claimed: true };

// Boundary copies of the sample: each changes only the field its refusal names.
const refusals: [string, { report: string; claimed: boolean }][] = [
  ["the round lost the claim", { ...sample, claimed: false }],
  ["the report is empty", { ...sample, report: "" }],
  ["the report holds only whitespace", { ...sample, report: " \t\n" }],
  ["the report states a day that does not exist", { ...sample, report: "| 2026-02-30 | A.json |" }],
  ["the report states an impossible month", { ...sample, report: "| 2026-13-01 | A.json |" }],
  [
    "the report states a day past the month's end",
    { ...sample, report: "| 2026-12-32 | A.json |" },
  ],
];

// A compose output X0248 validated: three rows whose days are real, taken from the inventory.
const sources = inventory([
  { name: "A.json", bytes: 80 },
  { name: "B.json", bytes: 80 },
  { name: "C.json", bytes: 80 },
]);
const days = ["2026-12-01", "2026-12-08", "2026-12-16"];
const composed = [
  "| Day | Source |",
  "| --- | --- |",
  ...days.map((day, index) => `| ${day} | ${sources[index]} |`),
  "",
].join("\n");

describe("writeRequest", () => {
  it("turns the claimed sample into the one request for comparison.md", () => {
    expect(writeRequest(sample.report, sample.claimed)).toEqual({
      path: "comparison.md",
      content: "fixture",
    });
  });

  it("writes a validated compose output verbatim to the fixed destination", () => {
    expect(writeRequest(composed, true)).toEqual({ path: "comparison.md", content: composed });
    const namesAnotherFile = "notes kept in report.md are still written to comparison.md";
    expect(writeRequest(namesAnotherFile, true)).toEqual({
      path: "comparison.md",
      content: namesAnotherFile,
    });
  });

  it("does not read a day out of a longer number", () => {
    const codes = "codes 8000-12-345 and 12026-02-30 are not days";
    expect(writeRequest(codes, true)).toEqual({ path: "comparison.md", content: codes });
  });

  it.each(refusals)("generates no request when %s", (_reason, input) => {
    expect(writeRequest(input.report, input.claimed)).toBeNull();
  });

  it("generates one request across the two reader rounds when only the winner claimed", () => {
    expect([writeRequest(composed, true), writeRequest(composed, false)]).toEqual([
      { path: "comparison.md", content: composed },
      null,
    ]);
  });
});
