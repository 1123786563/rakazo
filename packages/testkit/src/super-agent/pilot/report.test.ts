import { expect, it } from "vitest";
import { inventory } from "./inventory.js";

const DAY_MS = 86_400_000;

const authorizedSources = inventory([
  { name: "A.json", bytes: 80 },
  { name: "B.json", bytes: 80 },
  { name: "C.json", bytes: 80 },
]);

type ReportInput = { days: string[]; gaps: number[]; sources: string[] };
type ReportRow = { day: string; source: string };
type ReportSink = { rows: ReportRow[]; gaps: number[] };

const sample: ReportInput = {
  days: ["2026-12-01", "2026-12-08", "2026-12-16"],
  gaps: [7, 8],
  sources: ["A.json", "B.json", "C.json"],
};

const boundary: ReportInput = {
  days: ["2026-12-25", "2027-01-01", "2027-01-09"],
  gaps: [7, 8],
  sources: ["A.json", "B.json", "C.json"],
};

function utcMidnight(day: string): number {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!match) throw new Error(`invalid day: ${day}`);
  const year = Number(match[1]);
  const month = Number(match[2]);
  const date = Number(match[3]);
  const time = Date.UTC(year, month - 1, date);
  const parsed = new Date(time);
  if (
    parsed.getUTCFullYear() !== year ||
    parsed.getUTCMonth() !== month - 1 ||
    parsed.getUTCDate() !== date
  ) {
    throw new Error(`invalid day: ${day}`);
  }
  return time;
}

/** Three report rows must match the three authorized sources, and both gaps must be UTC calendar days. */
function assertReport(days: string[], gaps: number[], sources: string[]): void {
  if (days.length !== 3 || gaps.length !== 2 || sources.length !== 3) {
    throw new Error("report must have three rows and two gaps");
  }
  for (let index = 0; index < 3; index += 1) {
    if (sources[index] !== authorizedSources[index]) {
      throw new Error(
        `row ${index + 1} source ${sources[index] ?? "missing"} does not match ${authorizedSources[index]}`,
      );
    }
  }
  for (let index = 0; index < gaps.length; index += 1) {
    const actual = (utcMidnight(days[index + 1]!) - utcMidnight(days[index]!)) / DAY_MS;
    if (actual !== gaps[index]) {
      throw new Error(`gap ${index + 1} is ${actual} days, not ${gaps[index]}`);
    }
  }
}

function writeReport(input: ReportInput, sink: ReportSink): void {
  assertReport(input.days, input.gaps, input.sources);
  input.days.forEach((day, index) => {
    sink.rows.push({ day, source: input.sources[index]! });
  });
  sink.gaps.push(...input.gaps);
}

it("matches three rows to sources and finds 7 and 8 UTC calendar-day gaps", () => {
  expect(assertReport(sample.days, sample.gaps, sample.sources)).toBeUndefined();
  const sink: ReportSink = { rows: [], gaps: [] };
  writeReport(sample, sink);
  expect(sink.rows).toEqual([
    { day: "2026-12-01", source: "A.json" },
    { day: "2026-12-08", source: "B.json" },
    { day: "2026-12-16", source: "C.json" },
  ]);
  expect(sink.gaps).toEqual([7, 8]);
});

it("keeps 7 and 8 UTC calendar-day gaps across a month and year boundary", () => {
  expect(assertReport(boundary.days, boundary.gaps, boundary.sources)).toBeUndefined();
  const sink: ReportSink = { rows: [], gaps: [] };
  writeReport(boundary, sink);
  expect(sink.rows).toEqual([
    { day: "2026-12-25", source: "A.json" },
    { day: "2027-01-01", source: "B.json" },
    { day: "2027-01-09", source: "C.json" },
  ]);
  expect(sink.gaps).toEqual([7, 8]);
});

const rejections: [string, ReportInput, string][] = [
  ["changes 8 to 7", { ...sample, gaps: [7, 7] }, "gap 2 is 8 days, not 7"],
  [
    "deletes the last row",
    { days: sample.days.slice(0, 2), gaps: [7], sources: sample.sources.slice(0, 2) },
    "report must have three rows and two gaps",
  ],
  [
    "omits a source",
    { ...sample, sources: ["A.json", "B.json"] },
    "report must have three rows and two gaps",
  ],
  [
    "repeats a source instead of matching the third",
    { ...sample, sources: ["A.json", "B.json", "B.json"] },
    "row 3 source B.json does not match C.json",
  ],
  [
    "reports a wrong date gap",
    { ...sample, days: ["2026-12-01", "2026-12-08", "2026-12-15"] },
    "gap 2 is 7 days, not 8",
  ],
];

it.each(rejections)("fails before writing when the report %s", (_change, input, message) => {
  const sink: ReportSink = { rows: [], gaps: [] };
  expect(() => writeReport(input, sink)).toThrow(message);
  expect(sink.rows).toEqual([]);
  expect(sink.gaps).toEqual([]);
});
