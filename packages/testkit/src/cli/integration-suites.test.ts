import { describe, expect, it } from "vitest";
import { selectIntegrationSuites } from "./integration-suites.js";

const wrapperOnly = "packages/testkit/src/super-agent/pilot/server.postgres.test.ts";
const suites = [
  "apps/api/src/messaging/delivery.postgres.test.ts",
  "packages/db/src/goals/mixed-version.postgres.test.ts",
  wrapperOnly,
  "packages/testkit/src/product/journeys.test.ts",
];
const ordinary = [suites[0]!, suites[1]!, suites[3]!];

describe("selectIntegrationSuites", () => {
  it("leaves the wrapper-only suite out of the ordinary run and keeps every other suite", () => {
    expect(selectIntegrationSuites(suites, [])).toEqual(ordinary);
  });

  it("runs a wrapper-only suite when a filter names it", () => {
    expect(selectIntegrationSuites(suites, [wrapperOnly])).toEqual([wrapperOnly]);
    expect(selectIntegrationSuites(suites, ["/super-agent/pilot/server"])).toEqual([wrapperOnly]);
  });

  it("keeps ordinary filters additive and free of the wrapper-only suite", () => {
    expect(selectIntegrationSuites(suites, ["/messaging/delivery", "mixed-version"])).toEqual([
      suites[0],
      suites[1],
    ]);
  });

  it("refuses a filter that names no suite", () => {
    expect(() => selectIntegrationSuites(suites, ["/nope/"])).toThrow(
      "No integration suite matches /nope/",
    );
  });
});
