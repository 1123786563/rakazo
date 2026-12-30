import { describe, expect, it } from "vitest";
import { canJoin } from "./join.js";
import { recoverRow } from "./readback.js";
import { resultKey } from "./result-key.js";

type Event = { role: string; step: string };
type SavedRow = { key: string; digest: string };

type Turn = {
  expected: string[];
  log: SavedRow[];
  files: string[];
  attachments: number;
};

type Snapshot = { event: Event; files: string[]; attachments: number };

const task = "t1";
const revision = 1;
const readers = ["a", "b"];

const sample: Event[] = [
  { role: "helper", step: "a" },
  { role: "restart", step: "a" },
  { role: "helper", step: "b" },
];

// Boundary copy: only the last event moves, so b never arrives and the turn cannot complete.
const boundary: Event[] = sample.slice(0, 2);

const keyOf = (step: string) => resultKey({ task, revision, step });
const digestOf = (step: string) => `${step}${revision}`;
const expected = readers.map(keyOf);
const arrived = (turn: Turn) => turn.log.map((row) => JSON.stringify(row));

/** One aggregator instance. A rebuilt instance starts from the persisted turn alone. */
function openAggregator(turn: Turn) {
  return {
    receive(step: string, digest: string): void {
      const key = keyOf(step);
      // A reader whose result is already saved is not read again, so a replay writes no new file.
      if (recoverRow(turn.log, key) === null) turn.files.push(step);
      turn.log.push({ key, digest });
      if (canJoin(turn.expected, arrived(turn))) turn.attachments += 1;
    },
  };
}

/** Replays one turn's events. `restart` replaces the aggregator and replays its step on the same log. */
function replay(events: Event[]): { turn: Turn; snapshots: Snapshot[] } {
  const turn: Turn = { expected, log: [], files: [], attachments: 0 };
  let aggregator = openAggregator(turn);
  const snapshots: Snapshot[] = [];
  for (const event of events) {
    if (event.role === "restart") {
      aggregator = openAggregator(turn);
      const digest = recoverRow(turn.log, keyOf(event.step));
      if (digest !== null) aggregator.receive(event.step, digest);
    } else if (event.role === "helper") {
      aggregator.receive(event.step, digestOf(event.step));
    } else {
      throw new Error(`unknown event role: ${event.role}`);
    }
    snapshots.push({ event, files: [...turn.files], attachments: turn.attachments });
  }
  return { turn, snapshots };
}

/**
 * Replays a restart script through the aggregator and asserts its outcome: a replayed
 * reader reuses its saved result without a new file, the turn waits for every reader,
 * a complete turn has exactly one attachment receipt, and a missing reader throws.
 */
function assertRestart(events: Event[]): void {
  if (!Array.isArray(events)) throw new Error("restart needs an event list");
  const { snapshots } = replay(events);
  const delivered = new Set<string>();
  for (const { event, files, attachments } of snapshots) {
    if (event.role === "helper") delivered.add(event.step);
    for (const step of delivered) {
      const written = files.filter((file) => file === step).length;
      if (written > 1) throw new Error(`a replayed ${step} triggered a new file`);
      if (written === 0) throw new Error(`reader ${step} has no result file`);
    }
    const missing = readers.filter((step) => !delivered.has(step));
    if (attachments !== (missing.length === 0 ? 1 : 0)) {
      throw new Error(
        missing.length > 0
          ? `an attachment was emitted while ${missing.join(", ")} is missing`
          : "a complete turn must emit exactly one attachment",
      );
    }
  }
  const missing = readers.filter((step) => !delivered.has(step));
  if (missing.length > 0) {
    throw new Error(`the turn cannot complete while ${missing.join(", ")} is missing`);
  }
}

describe("assertRestart", () => {
  it("returns void for the card sample", () => {
    expect(assertRestart(sample)).toBeUndefined();
  });

  it("reads a back after the rebuild and reuses its saved result on replay", () => {
    const { turn } = replay(boundary);
    expect(recoverRow(turn.log, keyOf("a"))).toBe(digestOf("a"));
    expect(turn.files).toEqual(["a"]);
    expect(turn.log).toEqual([
      { key: keyOf("a"), digest: digestOf("a") },
      { key: keyOf("a"), digest: digestOf("a") },
    ]);
  });

  it("waits for b instead of joining on the replayed a", () => {
    const { turn, snapshots } = replay(boundary);
    expect(canJoin(expected, arrived(turn))).toBe(false);
    expect(turn.attachments).toBe(0);
    expect(snapshots.map((snapshot) => snapshot.attachments)).toEqual([0, 0]);
  });

  it("emits exactly one attachment once b completes the turn", () => {
    const { turn, snapshots } = replay(sample);
    expect(turn.files).toEqual(["a", "b"]);
    expect(turn.attachments).toBe(1);
    expect(snapshots.map((snapshot) => snapshot.attachments)).toEqual([0, 0, 1]);
  });

  it("refuses the boundary copy that drops b", () => {
    expect(() => assertRestart(boundary)).toThrow("b is missing");
  });
});
