import { expect, it } from "vitest";

type RunRecord = { id: string; start: number; end: number; reads: number };

/**
 * Two distinct sub-runs must each record at least one successful tool read and
 * their time intervals must overlap by more than zero units.
 */
function assertOverlap(runs: readonly RunRecord[]): void {
  if (!Array.isArray(runs) || runs.length !== 2) {
    throw new Error("overlap requires exactly two runs");
  }
  const first = runs[0];
  const second = runs[1];
  if (!first || !second) throw new Error("overlap requires exactly two runs");
  for (const run of [first, second]) {
    if (typeof run.id !== "string" || run.id.length === 0) {
      throw new Error("each run needs a non-empty id");
    }
    if (!Number.isFinite(run.start) || !Number.isFinite(run.end) || run.end < run.start) {
      throw new Error(`run ${run.id} has invalid time bounds`);
    }
    if (!Number.isSafeInteger(run.reads) || run.reads <= 0) {
      throw new Error(`run ${run.id} has no successful read`);
    }
  }
  if (first.id === second.id) {
    throw new Error("two runs repeat the same run id");
  }
  const overlap = Math.min(first.end, second.end) - Math.max(first.start, second.start);
  if (overlap <= 0) {
    throw new Error(`runs do not overlap: ${overlap}`);
  }
}

const sample: RunRecord[] = [
  { id: "1", start: 9, end: 21, reads: 2 },
  { id: "2", start: 10, end: 25, reads: 1 },
];

// Boundary copy: only the time bounds move; the 11-unit overlap and both reads stay.
const boundary: RunRecord[] = [
  { id: "1", start: 0, end: 12, reads: 2 },
  { id: "2", start: 1, end: 16, reads: 1 },
];

it("accepts the sample and recomputes an 11-unit overlap from both runs", () => {
  const overlap =
    Math.min(...sample.map((run) => run.end)) - Math.max(...sample.map((run) => run.start));
  expect(overlap).toBe(11);
  expect(sample.every((run) => run.reads > 0)).toBe(true);
  expect(assertOverlap(sample)).toBeUndefined();
});

it("accepts a boundary copy that only moves the time bounds", () => {
  expect(assertOverlap(boundary)).toBeUndefined();
});

it("rejects adjacent runs whose intervals only touch at the boundary", () => {
  const adjacent: RunRecord[] = [
    { id: "1", start: 9, end: 21, reads: 2 },
    { id: "2", start: 21, end: 25, reads: 1 },
  ];
  expect(
    Math.min(...adjacent.map((run) => run.end)) - Math.max(...adjacent.map((run) => run.start)),
  ).toBe(0);
  expect(() => assertOverlap(adjacent)).toThrow("runs do not overlap: 0");
});

it("rejects duplicate events that repeat the same run id", () => {
  const repeated: RunRecord[] = [sample[0]!, { ...sample[1]!, id: "1" }];
  expect(() => assertOverlap(repeated)).toThrow("two runs repeat the same run id");
});

it("rejects a run with no successful tool read on either side", () => {
  const firstMissing: RunRecord[] = [{ ...sample[0]!, reads: 0 }, sample[1]!];
  expect(() => assertOverlap(firstMissing)).toThrow("run 1 has no successful read");

  const secondMissing: RunRecord[] = [sample[0]!, { ...sample[1]!, reads: 0 }];
  expect(() => assertOverlap(secondMissing)).toThrow("run 2 has no successful read");
});
