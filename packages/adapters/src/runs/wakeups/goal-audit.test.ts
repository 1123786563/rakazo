import type { LogEvent } from "@rakazo/logging";
import { createLogger, getLogger, installLogger, runWithLogContext } from "@rakazo/logging";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { reportGoalHealth } from "./job-reconciler.js";

const noObservations = { missing: 0, unknown: 0, healthy: 0, waitingInput: 0 };
const observations = { ...noObservations, missing: 1, unknown: 1, healthy: 8 };
const events: LogEvent[] = [];
let originalLogger: ReturnType<typeof getLogger>;

beforeEach(() => {
  originalLogger = getLogger();
  events.length = 0;
  installLogger(
    createLogger({
      service: "goal-health-test",
      sinks: [
        {
          write: (event) => {
            events.push(event);
          },
        },
      ],
    }),
  );
});

afterEach(() => installLogger(originalLogger));

describe("reportGoalHealth", () => {
  it("reports the window, the denominator and only aggregate observations", () => {
    const report = reportGoalHealth(300, { ...observations, rejected: 2 });
    expect(report).toEqual({
      windowSeconds: 300,
      total: 12,
      status: "sampled",
      ...observations,
      rejected: 2,
    });
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ message: "goal.health", ...report });
  });

  it("marks an empty window as unobserved and omits defect counts", () => {
    const report = reportGoalHealth(300, noObservations);
    expect(report).toEqual({ windowSeconds: 300, total: 0, status: "no-samples" });
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ message: "goal.health", ...report });
    expect(events[0]).not.toHaveProperty("missing");
  });

  it("keeps an approval protected by its deadline out of the missing count", () => {
    const baseline = reportGoalHealth(300, observations);
    expect(baseline).toMatchObject({ total: 10, missing: 1, unknown: 1 });
    expect(reportGoalHealth(300, { ...observations, waitingInput: 1 })).toMatchObject({
      total: 11,
      missing: 1,
      unknown: 1,
      healthy: 8,
      waitingInput: 1,
    });
  });

  it("excludes business identifiers from source observations and inherited log context", () => {
    const input = { ...observations, goalId: "fixture-goal-id", evidenceRef: "fixture-evidence" };
    const report = runWithLogContext(
      {
        "account.id": "fixture-account-id",
        "token.fixture-key": "synthetic",
        error: new Error("fixture-private-error"),
      },
      () => reportGoalHealth(300, input),
    );
    expect(report).not.toHaveProperty("goalId");
    expect(events).toHaveLength(1);
    expect(events[0]).not.toHaveProperty("account.id");
    expect(events[0]).not.toHaveProperty("error");
    expect(JSON.stringify(events[0])).not.toContain("token.fixture-key");
    expect(JSON.stringify(events[0])).not.toMatch(
      /fixture-(goal-id|evidence|account-id|private-error)/,
    );
  });

  it("keeps a sink's enriched log context out of the next report", () => {
    installLogger(
      createLogger({
        service: "goal-health-test",
        sinks: [
          {
            write(event) {
              events.push(event);
              getLogger().enrich({ "account.id": "fixture-sink-account" });
            },
          },
        ],
      }),
    );
    reportGoalHealth(300, observations);
    reportGoalHealth(300, observations);

    expect(events).toHaveLength(2);
    expect(events[1]).not.toHaveProperty("account.id");
  });

  it("does not emit an invalid window, negative count or unsafe denominator", () => {
    expect(reportGoalHealth(0, observations)).toBeUndefined();
    expect(reportGoalHealth(300, { ...observations, missing: -1 })).toBeUndefined();
    expect(
      reportGoalHealth(300, { ...observations, healthy: Number.MAX_SAFE_INTEGER }),
    ).toBeUndefined();
    expect(events).toHaveLength(0);
  });
});
