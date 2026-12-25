import {
  createConsoleSink,
  createLogger,
  createTestSink,
  getLogger,
  installLogger,
} from "@rakazo/logging";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GoalRuntimeCounters, GoalRuntimeOutcome, GoalRuntimeStage } from "./metrics.js";
import { observeGoalRuntime, resetGoalRuntimeCounters } from "./metrics.js";

const MARKER = "fixture-private-409";

const FACTS = [
  "claim.granted",
  "claim.lost",
  "takeover.granted",
  "takeover.lost",
  "write.applied",
  "write.stale",
  "cover.covered",
  "cover.missing",
];

let sink: ReturnType<typeof createTestSink>;
let logged: string[];

beforeEach(() => {
  resetGoalRuntimeCounters();
  sink = createTestSink();
  logged = [];
  installLogger(createLogger({ service: "test", sinks: [sink, createConsoleSink()] }));
  for (const method of ["info", "warn", "error"] as const) {
    vi.spyOn(console, method).mockImplementation((line: unknown) => {
      logged.push(String(line));
    });
  }
});

afterEach(() => {
  vi.restoreAllMocks();
  installLogger(createLogger({ service: "test", level: "off", sinks: [] }));
});

function loggedEvent(index = 0) {
  const event = sink.events[index];
  if (!event) throw new Error(`no log event at ${index}`);
  return event;
}

function lines() {
  return logged.map((line) => JSON.parse(line) as Record<string, unknown>);
}

describe("observeGoalRuntime", () => {
  it("counts one claim, one takeover and two stale writes as 1, 1 and 2", () => {
    const events: ReadonlyArray<readonly [GoalRuntimeStage, GoalRuntimeOutcome]> = [
      ["claim", "granted"],
      ["takeover", "granted"],
      ["write", "stale"],
      ["write", "stale"],
    ];
    let counters: GoalRuntimeCounters | undefined;
    for (const [stage, outcome] of events) counters = observeGoalRuntime(stage, 1, outcome);

    expect(counters?.["claim.granted"]).toBe(1);
    expect(counters?.["takeover.granted"]).toBe(1);
    expect(counters?.["write.stale"]).toBe(2);
    expect(counters?.["claim.lost"]).toBe(0);
    expect(counters?.["takeover.lost"]).toBe(0);
    expect(counters?.["write.applied"]).toBe(0);
    expect(counters?.["cover.covered"]).toBe(0);
    expect(counters?.["cover.missing"]).toBe(0);
    expect(Object.keys(counters ?? {}).sort()).toEqual([...FACTS].sort());

    expect(lines()).toHaveLength(4);
    expect(
      lines().map(({ message, level, stage, version, outcome }) => ({
        message,
        level,
        stage,
        version,
        outcome,
      })),
    ).toEqual([
      { message: "goal.runtime", level: "info", stage: "claim", version: 1, outcome: "granted" },
      { message: "goal.runtime", level: "info", stage: "takeover", version: 1, outcome: "granted" },
      { message: "goal.runtime", level: "info", stage: "write", version: 1, outcome: "stale" },
      { message: "goal.runtime", level: "info", stage: "write", version: 1, outcome: "stale" },
    ]);
  });

  it("keeps every outcome and stage apart, including missing cover responsibility", () => {
    observeGoalRuntime("claim", 2, "lost");
    observeGoalRuntime("takeover", 2, "lost");
    observeGoalRuntime("write", 2, "applied");
    observeGoalRuntime("cover", 2, "covered");
    const counters = observeGoalRuntime("cover", 2, "missing");

    expect(counters["claim.lost"]).toBe(1);
    expect(counters["takeover.lost"]).toBe(1);
    expect(counters["write.applied"]).toBe(1);
    expect(counters["cover.covered"]).toBe(1);
    expect(counters["cover.missing"]).toBe(1);
    expect(counters["claim.granted"]).toBe(0);
    expect(counters["takeover.granted"]).toBe(0);
    expect(counters["write.stale"]).toBe(0);
    expect(sink.events.map((event) => event.version)).toEqual([2, 2, 2, 2, 2]);
  });

  it("accepts the first and the largest writable version", () => {
    observeGoalRuntime("claim", 0, "lost");
    const counters = observeGoalRuntime("claim", Number.MAX_SAFE_INTEGER, "lost");

    expect(counters["claim.lost"]).toBe(2);
    expect(sink.events.map((event) => event.version)).toEqual([0, Number.MAX_SAFE_INTEGER]);
  });

  it("carries only the bounded labels on its line", () => {
    observeGoalRuntime("write", 7, "applied");

    const event = loggedEvent();
    expect(Object.keys(event).sort()).toEqual([
      "level",
      "message",
      "outcome",
      "service.name",
      "stage",
      "timestamp",
      "version",
    ]);
    expect(event).toMatchObject({
      level: "info",
      message: "goal.runtime",
      "service.name": "test",
      stage: "write",
      version: 7,
      outcome: "applied",
    });
  });

  it("leaves the caller's log context off the metric line", async () => {
    await getLogger().withContext(
      {
        "run.id": "run-1",
        "space.id": "space-1",
        "goal.title": MARKER,
        destination: MARKER,
      },
      async () => {
        observeGoalRuntime("claim", 1, "granted");
      },
    );

    const event = loggedEvent();
    expect(event["run.id"]).toBeUndefined();
    expect(event["space.id"]).toBeUndefined();
    expect(event["goal.title"]).toBeUndefined();
    expect(event.destination).toBeUndefined();
  });

  it("keeps a private title, address, token and error body out of the serialized log and metric names", async () => {
    const title = `Renew the ${MARKER} contract`;
    const address = `https://${MARKER}.example.test/inbox`;
    const token = `Bearer ${MARKER}`;
    const error = new Error(`stale write refused for ${MARKER}`);
    let counters: GoalRuntimeCounters | undefined;

    // The environment binds the private fields as log context, and the same values are pushed
    // into every declared input where they do not belong.
    await getLogger().withContext(
      { "goal.title": title, destination: address, token, error },
      async () => {
        counters = observeGoalRuntime("claim", 1, "granted");
        observeGoalRuntime(title as GoalRuntimeStage, 1, "granted");
        observeGoalRuntime("claim", token as unknown as number, "granted");
        observeGoalRuntime("write", 1, address as GoalRuntimeOutcome);
        observeGoalRuntime("write", 1, error as unknown as GoalRuntimeOutcome);
        observeGoalRuntime("cover", 1, `missing ${MARKER}` as GoalRuntimeOutcome);
      },
    );

    const serialized = logged.join("\n");
    expect(serialized).toContain("goal.runtime");
    expect(serialized).not.toContain(MARKER);
    expect(JSON.stringify(sink.events)).not.toContain(MARKER);
    expect(Object.keys(counters ?? {}).join(" ")).not.toContain(MARKER);
    expect(Object.values(counters ?? {}).every((count) => typeof count === "number")).toBe(true);
    expect(counters?.["claim.granted"]).toBe(1);
    expect(counters?.["write.stale"]).toBe(0);
    expect(counters?.["cover.missing"]).toBe(0);
  });

  it("refuses labels outside the table without counting or echoing them", () => {
    const refused: Array<[unknown, unknown, unknown, "stage" | "version" | "outcome"]> = [
      ["claim ", 1, "granted", "stage"],
      ["stale_write", 1, "granted", "stage"],
      ["__proto__", 1, "granted", "stage"],
      ["toString", 1, "granted", "stage"],
      [42, 1, "granted", "stage"],
      [null, 1, "granted", "stage"],
      ["claim", -1, "granted", "version"],
      ["claim", 1.5, "granted", "version"],
      ["claim", Number.NaN, "granted", "version"],
      ["claim", Number.POSITIVE_INFINITY, "granted", "version"],
      ["claim", Number.MAX_SAFE_INTEGER + 1, "granted", "version"],
      ["claim", "1", "granted", "version"],
      ["claim", undefined, "granted", "version"],
      ["claim", 1n, "granted", "version"],
      ["claim", 1, "stale", "outcome"],
      ["claim", 1, "unknown", "outcome"],
      ["claim", 1, new Error("boom"), "outcome"],
      ["write", 1, undefined, "outcome"],
    ];
    let counters: GoalRuntimeCounters | undefined;
    for (const [stage, version, outcome] of refused) {
      expect(() => {
        counters = observeGoalRuntime(stage as never, version as never, outcome as never);
      }).not.toThrow();
    }

    expect(counters).toBeDefined();
    expect(Object.keys(counters ?? {}).sort()).toEqual([...FACTS].sort());
    expect(Object.values(counters ?? {}).every((count) => count === 0)).toBe(true);

    const loggedRefusals = lines();
    expect(loggedRefusals).toHaveLength(refused.length);
    loggedRefusals.forEach((line, index) => {
      expect(Object.keys(line).sort()).toEqual([
        "field",
        "level",
        "message",
        "service.name",
        "timestamp",
      ]);
      expect(line.message).toBe("goal.runtime_refused");
      expect(line.level).toBe("warn");
      expect(line.field).toBe(refused[index]?.[3]);
    });
  });

  it("returns a snapshot a caller cannot corrupt", () => {
    const first = observeGoalRuntime("claim", 1, "granted");
    (first as Record<string, number>)["claim.granted"] = 99;

    const second = observeGoalRuntime("takeover", 1, "granted");
    expect(second["claim.granted"]).toBe(1);
    expect(second["takeover.granted"]).toBe(1);
  });
});
