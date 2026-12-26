import type { Logger } from "@rakazo/logging";
import {
  createConsoleSink,
  createLogger,
  createTestSink,
  getLogContext,
  getLogger,
  installLogger,
} from "@rakazo/logging";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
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
let initial: GoalRuntimeCounters;

beforeAll(() => {
  // Runs before the first reset, so it reads what the module counts from the moment it is imported.
  initial = observeGoalRuntime("claim", 1, "granted");
});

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

afterAll(() => {
  resetGoalRuntimeCounters();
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
  it("starts every counted fact at zero and forgets them on reset", () => {
    expect(initial).toEqual({
      "claim.granted": 1,
      "claim.lost": 0,
      "takeover.granted": 0,
      "takeover.lost": 0,
      "write.applied": 0,
      "write.stale": 0,
      "cover.covered": 0,
      "cover.missing": 0,
    });
    expect(observeGoalRuntime("claim", 1, "granted")["claim.granted"]).toBe(1);
  });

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

  it("leaves the caller's log context intact for later lines", async () => {
    await getLogger().withContext({ "run.id": "run-1", "goal.title": MARKER }, async () => {
      observeGoalRuntime("claim", 1, "granted");
      getLogger().info("caller line after observing");
      expect(getLogContext()).toEqual({ "run.id": "run-1", "goal.title": MARKER });
    });

    const after = sink.events.filter((event) => event.message === "caller line after observing");
    expect(after).toHaveLength(1);
    expect(after[0]?.["run.id"]).toBe("run-1");
    expect(after[0]?.["goal.title"]).toBe(MARKER);
  });

  it("blanks even own prototype and symbol keys of the caller's context", async () => {
    const context = JSON.parse(`{"__proto__":"${MARKER}","goal.title":"${MARKER}"}`) as Record<
      PropertyKey,
      unknown
    >;
    context[Symbol("token")] = MARKER;
    const sinkView: string[] = [];
    installLogger(
      createLogger({
        service: "test",
        sinks: [
          {
            write(event) {
              const live = getLogContext();
              sinkView.push(
                ...Object.entries(live).map(([key, value]) => `${key}=${String(value)}`),
                ...Object.getOwnPropertySymbols(live).map(
                  (key) => `${String(key)}=${String(Reflect.get(live, key))}`,
                ),
              );
              sink.write(event);
            },
          },
        ],
      }),
    );

    await getLogger().withContext(context as never, async () => {
      observeGoalRuntime("claim", 1, "granted");
    });

    expect(sinkView.join("\n")).not.toContain(MARKER);
    expect(JSON.stringify(sink.events)).not.toContain(MARKER);
    expect(loggedEvent()).toMatchObject({ stage: "claim", version: 1, outcome: "granted" });
  });

  it("keeps a private title, address, token and error body out of the serialized log and metric names", async () => {
    const title = `Renew the ${MARKER} contract`;
    const address = `https://${MARKER}.example.test/inbox`;
    const token = `Bearer ${MARKER}`;
    const error = new Error(`stale write refused for ${MARKER}`);
    let counters: GoalRuntimeCounters | undefined;

    // The environment binds the private fields as log context, and the same values are pushed
    // into every declared input where they do not belong, plus one undeclared fourth argument.
    await getLogger().withContext(
      { "goal.title": title, destination: address, token, error },
      async () => {
        counters = observeGoalRuntime("claim", 1, "granted");
        observeGoalRuntime(title as GoalRuntimeStage, 1, "granted");
        observeGoalRuntime("claim", token as unknown as number, "granted");
        observeGoalRuntime("write", 1, address as never);
        observeGoalRuntime("write", 1, error as never);
        observeGoalRuntime("cover", 1, `missing ${MARKER}` as never);
        counters = (observeGoalRuntime as (...args: unknown[]) => GoalRuntimeCounters)(
          "claim",
          1,
          "granted",
          { note: MARKER },
        );
      },
    );

    const serialized = logged.join("\n");
    expect(serialized).toContain("goal.runtime");
    expect(serialized).not.toContain(MARKER);
    expect(serialized).not.toContain("Bearer");
    expect(JSON.stringify(sink.events)).not.toContain(MARKER);
    expect(Object.keys(counters ?? {}).join(" ")).not.toContain(MARKER);
    expect(Object.values(counters ?? {}).every((count) => typeof count === "number")).toBe(true);
    expect(counters?.["claim.granted"]).toBe(2);
    expect(counters?.["write.stale"]).toBe(0);
    expect(counters?.["cover.missing"]).toBe(0);
  });

  it("refuses labels outside the table without counting or echoing them", () => {
    const refused: Array<[unknown, unknown, unknown, "stage" | "version" | "outcome"]> = [
      ["claim ", 1, "granted", "stage"],
      ["CLAIM", 1, "granted", "stage"],
      ["Claim", 1, "granted", "stage"],
      ["stale_write", 1, "granted", "stage"],
      ["__proto__", 1, "granted", "stage"],
      ["toString", 1, "granted", "stage"],
      [42, 1, "granted", "stage"],
      [null, 1, "granted", "stage"],
      ["bogus", -1, "bogus", "stage"],
      ["claim", -1, "granted", "version"],
      ["claim", 1.5, "granted", "version"],
      ["claim", Number.NaN, "granted", "version"],
      ["claim", Number.POSITIVE_INFINITY, "granted", "version"],
      ["claim", Number.MAX_SAFE_INTEGER + 1, "granted", "version"],
      ["claim", "1", "granted", "version"],
      ["claim", undefined, "granted", "version"],
      ["claim", 1n, "granted", "version"],
      ["claim", -1, "bogus", "version"],
      ["claim", 1, "stale", "outcome"],
      ["claim", 1, "unknown", "outcome"],
      ["claim", 1, "granted ", "outcome"],
      ["claim", 1, new Error("boom"), "outcome"],
      ["write", 1, "STALE", "outcome"],
      ["write", 1, "stale ", "outcome"],
      ["write", 1, " stale", "outcome"],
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

    // A refusal reports the counters as they stand, never a cleared snapshot.
    const counted = observeGoalRuntime("claim", 1, "granted");
    const refusedLater = observeGoalRuntime("claim", 1, "stale" as never);
    expect(refusedLater).toEqual(counted);
    expect(refusedLater["claim.granted"]).toBe(1);
  });

  it("returns a snapshot a caller cannot corrupt", () => {
    const first = observeGoalRuntime("claim", 1, "granted");
    (first as Record<string, number>)["claim.granted"] = 99;

    const second = observeGoalRuntime("takeover", 1, "granted");
    expect(second["claim.granted"]).toBe(1);
    expect(second["takeover.granted"]).toBe(1);

    const refused = observeGoalRuntime("takeover", 1, "stale" as never);
    (refused as Record<string, number>)["takeover.granted"] = 99;
    expect(observeGoalRuntime("cover", 1, "covered")["takeover.granted"]).toBe(1);
  });

  it("keeps a context key that is named with private data off its lines", async () => {
    // The logger's redaction keeps a key whose name is built like a secret as "[Redacted]", name
    // and all, so a value blanked to undefined would not keep the marker off the line.
    await getLogger().withContext(
      { [`token.${MARKER}`]: "x", [`authorization.${MARKER}`]: "y", email: MARKER },
      async () => {
        observeGoalRuntime("claim", 1, "granted");
        observeGoalRuntime("claim", -1, "granted");
      },
    );

    expect(Object.keys(loggedEvent(0)).sort()).toEqual([
      "level",
      "message",
      "outcome",
      "service.name",
      "stage",
      "timestamp",
      "version",
    ]);
    expect(loggedEvent(0)).toMatchObject({ stage: "claim", version: 1, outcome: "granted" });
    expect(Object.keys(loggedEvent(1)).sort()).toEqual([
      "field",
      "level",
      "message",
      "service.name",
      "timestamp",
    ]);
    expect(loggedEvent(1)).toMatchObject({ message: "goal.runtime_refused", field: "version" });
    expect(logged.join("\n")).not.toContain(MARKER);
    expect(JSON.stringify(sink.events)).not.toContain(MARKER);
  });

  it("does not let a failing logger block the work", () => {
    const broken: Logger = {
      level: "info",
      debug() {},
      info() {
        throw new Error("logger down");
      },
      warn() {
        throw new Error("logger down");
      },
      error() {},
      child() {
        return broken;
      },
      withContext(_bindings, run) {
        return run();
      },
      enrich() {},
      flush: async () => {},
    };
    installLogger(broken);

    expect(() => observeGoalRuntime("claim", 1, "granted")).not.toThrow();
    expect(observeGoalRuntime("claim", 1, "lost")["claim.lost"]).toBe(1);
  });

  // The two cases below load the module again, so they run after every case that uses the first
  // instance: a reset module graph brings its own logger and counters, so they install their own.
  it("takes no scope from a request context it is loaded in, and writes again once outside one", async () => {
    vi.resetModules();
    const fresh = await import("@rakazo/logging");
    const events = fresh.createTestSink();
    fresh.installLogger(
      fresh.createLogger({ service: "test", sinks: [events, fresh.createConsoleSink()] }),
    );
    let loaded: typeof import("./metrics.js") | undefined;
    await fresh.getLogger().withContext({ "run.id": "run-1", "goal.title": MARKER }, async () => {
      loaded = await import("./metrics.js");
      // No line here: the only scope at hand is this request's. The count is kept.
      expect(loaded.observeGoalRuntime("claim", 1, "granted")["claim.granted"]).toBe(1);
    });
    expect(events.events).toHaveLength(0);

    // The first call outside any context takes a clean scope, and the line carries labels only.
    expect(loaded?.observeGoalRuntime("takeover", 1, "granted")).toEqual({
      "claim.granted": 1,
      "claim.lost": 0,
      "takeover.granted": 1,
      "takeover.lost": 0,
      "write.applied": 0,
      "write.stale": 0,
      "cover.covered": 0,
      "cover.missing": 0,
    });
    expect(events.events).toHaveLength(1);
    expect(Object.keys(events.events[0] ?? {}).sort()).toEqual([
      "level",
      "message",
      "outcome",
      "service.name",
      "stage",
      "timestamp",
      "version",
    ]);
    expect(events.events[0]).toMatchObject({ stage: "takeover", version: 1, outcome: "granted" });
    expect(JSON.stringify(events.events)).not.toContain(MARKER);
  });

  it("keeps a context enriched after the module loaded off its lines", async () => {
    vi.resetModules();
    const fresh = await import("@rakazo/logging");
    const events = fresh.createTestSink();
    fresh.installLogger(fresh.createLogger({ service: "test", sinks: [events] }));
    let loaded: typeof import("./metrics.js") | undefined;
    await fresh.getLogger().withContext({}, async () => {
      loaded = await import("./metrics.js");
      // The context the module saw at load is still the caller's to enrich afterwards.
      fresh.enrichLogContext({ "goal.title": MARKER, [`token.${MARKER}`]: "x" });
    });

    loaded?.observeGoalRuntime("claim", 1, "granted");
    loaded?.observeGoalRuntime("claim", -1, "granted");
    expect(events.events).toHaveLength(2);
    expect(Object.keys(events.events[0] ?? {}).sort()).toEqual([
      "level",
      "message",
      "outcome",
      "service.name",
      "stage",
      "timestamp",
      "version",
    ]);
    expect(Object.keys(events.events[1] ?? {}).sort()).toEqual([
      "field",
      "level",
      "message",
      "service.name",
      "timestamp",
    ]);
    expect(JSON.stringify(events.events)).not.toContain(MARKER);
  });

  it("takes no scope from a context that holds only a symbol key", async () => {
    vi.resetModules();
    const fresh = await import("@rakazo/logging");
    const events = fresh.createTestSink();
    const seenByTheSink: unknown[] = [];
    fresh.installLogger(
      fresh.createLogger({
        service: "test",
        sinks: [
          {
            write(event) {
              const live = fresh.getLogContext();
              seenByTheSink.push(
                ...Object.getOwnPropertySymbols(live).map((key) => Reflect.get(live, key)),
              );
              events.write(event);
            },
          },
        ],
      }),
    );
    let loaded: typeof import("./metrics.js") | undefined;
    await fresh.getLogger().withContext({ [Symbol("token")]: MARKER } as never, async () => {
      loaded = await import("./metrics.js");
      loaded.observeGoalRuntime("claim", 1, "granted");
    });
    expect(events.events).toHaveLength(0);

    expect(loaded?.observeGoalRuntime("cover", 1, "missing")["cover.missing"]).toBe(1);
    expect(events.events).toHaveLength(1);
    expect(seenByTheSink.join(" ")).not.toContain(MARKER);
    expect(JSON.stringify(events.events)).not.toContain(MARKER);
  });
});
