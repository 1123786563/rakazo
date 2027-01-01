import { describe, expect, it } from "vitest";
import { selectIntegrationSuites } from "./integration-suites.js";

const server = "packages/testkit/src/super-agent/pilot/server.postgres.test.ts";
const recovery = "packages/testkit/src/super-agent/pilot/recovery.postgres.test.ts";
const suites = [
  "apps/api/src/messaging/delivery.postgres.test.ts",
  "packages/db/src/goals/mixed-version.postgres.test.ts",
  recovery,
  "packages/testkit/src/super-agent/pilot/other.postgres.test.ts",
  server,
  "packages/testkit/src/product/journeys.test.ts",
];
const ordinary = [suites[0]!, suites[1]!, suites[3]!, suites[5]!];

describe("selectIntegrationSuites", () => {
  it("leaves only the wrapper-only suites out of the ordinary run and keeps every other suite", () => {
    expect(selectIntegrationSuites(suites, [])).toEqual(ordinary);
  });

  it.each([server, recovery])("runs %s when a filter names it", (wrapperOnly) => {
    expect(selectIntegrationSuites(suites, [wrapperOnly])).toEqual([wrapperOnly]);
  });

  it("runs the recovery suite alone when a filter tells it from the server suite", () => {
    expect(selectIntegrationSuites(suites, ["/pilot/recovery"])).toEqual([recovery]);
    expect(selectIntegrationSuites(suites, ["super-agent/pilot"])).toEqual([
      recovery,
      suites[3],
      server,
    ]);
  });

  it("keeps ordinary filters additive and free of the wrapper-only suites", () => {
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
