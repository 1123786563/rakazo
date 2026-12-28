import { describe, expect, it } from "vitest";
import type {
  GoalCapabilities,
  GoalCapability,
  GoalCapabilityKind,
  GoalCapabilityPolicies,
  GoalCapabilityReason,
  GoalCapabilityServer,
  GoalStartDecision,
  GoalStartRefusal,
  GoalTrialScope,
} from "./capabilities.js";
import { canStartGoal, resolveGoalCapabilities } from "./capabilities.js";
import type { GoalActionScope } from "./permission.js";
import { decideGoalActions } from "./permission.js";

const trial = { trial: true, required: 1 };
const speaks = (...supported: number[]): GoalCapability => ({ supported });
const sides = (...groups: number[][]) => groups.map((supported) => speaks(...supported));
const closed = (reason: GoalStartRefusal): GoalStartDecision => ({ allowed: false, reason });

describe("goal start capability", () => {
  it("requires both processors even when the only reporter is current", () => {
    expect(canStartGoal(trial, sides([1]), sides([1]))).toEqual(closed("unconfigured"));
  });

  it("starts in a trial Space once the producer and both processors speak its version", () => {
    expect(canStartGoal(trial, sides([1]), sides([1], [1]))).toEqual({ allowed: true });
    // A side may speak other versions beside the required one.
    expect(canStartGoal(trial, sides([1, 2]), sides([0, 1], [2, 1]))).toEqual({ allowed: true });
    // A trial may open for a later version once every side speaks that one.
    expect(canStartGoal({ trial: true, required: 2 }, sides([1, 2]), sides([2], [2]))).toEqual({
      allowed: true,
    });
  });

  it.each<[string, number[], number[], number[]]>([
    ["the producer", [], [1], [1]],
    ["the API", [1], [], [1]],
    ["the Worker", [1], [1], []],
    // The single consumer lowered to the version before the contract.
    ["the Worker on the old version", [1], [1], [0]],
  ])("stays closed when %s no longer speaks the version", (_, producer, api, worker) => {
    expect(canStartGoal(trial, sides(producer), sides(api, worker))).toEqual(
      closed("version_mismatch"),
    );
  });

  it.each<[string, number[], number[], number[]]>([
    // The producer is ahead of both processors.
    ["a newer producer", [2], [1], [1]],
    // Each processor speaks a different neighbour, so no version is common to all.
    ["no common version", [1, 2], [1], [2]],
  ])("stays closed across mixed versions: %s", (_, producer, api, worker) => {
    expect(canStartGoal(trial, sides(producer), sides(api, worker))).toEqual(
      closed("version_mismatch"),
    );
  });

  it("stays closed when the trial asks for a version a processor lacks", () => {
    expect(canStartGoal({ trial: true, required: 2 }, sides([1, 2]), sides([2], [1]))).toEqual(
      closed("version_mismatch"),
    );
  });

  it.each<[string, GoalTrialScope]>([
    ["production", { trial: false, required: 1 }],
    ["a Space nobody opened for a trial", {}],
    ["a missing scope", undefined],
    ["a null scope", null],
    ["a trial flag that is null", { trial: null, required: 1 }],
  ])("stays closed by default in %s, whatever every side speaks", (_, scope) => {
    expect(canStartGoal(scope, sides([1]), sides([1], [1]))).toEqual(closed("not_trial"));
  });

  it.each<
    [
      string,
      GoalTrialScope,
      readonly GoalCapability[] | null | undefined,
      readonly GoalCapability[] | null | undefined,
    ]
  >([
    ["a trial that names no version", { trial: true }, sides([1]), sides([1], [1])],
    ["no producer", trial, [], sides([1], [1])],
    ["no processor", trial, sides([1]), []],
    ["no producer reported", trial, undefined, sides([1], [1])],
    ["no processor reported", trial, sides([1]), null],
    ["a producer nobody asked about", trial, [undefined], sides([1], [1])],
    ["a processor nobody asked about", trial, sides([1]), [speaks(1), {}]],
    [
      "a trial whose required version is null",
      { trial: true, required: null },
      sides([1]),
      sides([1], [1]),
    ],
    ["a processor with no version list", trial, sides([1]), [speaks(1), { supported: null }]],
  ])("stays closed as unconfigured when %s", (_, scope, producers, consumers) => {
    expect(canStartGoal(scope, producers, consumers)).toEqual(closed("unconfigured"));
  });

  it("stays closed when one of several producers or processors is behind", () => {
    // Two writers, one speaks the version.
    expect(canStartGoal(trial, sides([1], [0]), sides([1], [1]))).toEqual(
      closed("version_mismatch"),
    );
    // Two processors, the middle one is the old build.
    expect(canStartGoal(trial, sides([1]), sides([1], [0], [1]))).toEqual(
      closed("version_mismatch"),
    );
    // Every slot up to date opens it.
    expect(canStartGoal(trial, sides([1], [1]), sides([1], [1], [1]))).toEqual({ allowed: true });
  });

  it("opens only when the last processor has upgraded, and never throws on missing reports", () => {
    // One end upgraded: the goal must not start.
    expect(canStartGoal(trial, sides([1]), sides([1], []))).toEqual(closed("version_mismatch"));
    // Reading and stopping need no capability, so a missing report answers instead of throwing.
    for (const decision of [
      canStartGoal(trial, undefined, undefined),
      canStartGoal(trial, [null], [undefined]),
      canStartGoal(trial, [{}], sides([1])),
    ])
      expect(decision).toEqual(closed("unconfigured"));
    // Every end upgraded: the same Space opens.
    expect(canStartGoal(trial, sides([1]), sides([1], [1]))).toEqual({ allowed: true });
  });
});

describe("goal capability opening order", () => {
  const open = { allowed: true } as const;
  const fullServer = {
    read: true,
    externalAllowed: true,
    clientFlag: true,
  } satisfies GoalCapabilityServer;
  const allPolicies = { budget: true, approvalRecovery: true } satisfies GoalCapabilityPolicies;
  const expected = (
    enabled: readonly GoalCapabilityKind[],
    reasons: Partial<Record<GoalCapabilityKind, GoalCapabilityReason>> = {},
  ): GoalCapabilities => ({ enabled, reasons });

  it("opens only the free read-only draft in the card's sample, even with the client switch on", () => {
    expect(
      resolveGoalCapabilities(
        { read: true, externalAllowed: true, clientFlag: true },
        { allowed: true },
        { budget: false, approvalRecovery: false },
      ),
    ).toEqual(
      expected(["read"], {
        paid: "budget_undecided",
        wait: "approval_recovery_missing",
        outbound: "approval_recovery_missing",
      }),
    );
  });

  it("opens paid work with a budget, and outbound with approval recovery plus the server's allow", () => {
    expect(resolveGoalCapabilities(fullServer, open, allPolicies)).toEqual(
      expected(["read", "paid", "wait", "outbound"]),
    );
    // Paid work needs only a budget on top of reading; human waiting and outbound need more.
    expect(
      resolveGoalCapabilities(fullServer, open, { budget: true, approvalRecovery: false }),
    ).toEqual(
      expected(["read", "paid"], {
        wait: "approval_recovery_missing",
        outbound: "approval_recovery_missing",
      }),
    );
  });

  it.each<
    [string, GoalCapabilityServer, GoalStartDecision, GoalCapabilityPolicies, GoalCapabilities]
  >([
    [
      "the deployment's compatibility",
      fullServer,
      { allowed: false, reason: "unconfigured" },
      allPolicies,
      expected([], {
        read: "deployment_closed",
        paid: "deployment_closed",
        wait: "deployment_closed",
        outbound: "deployment_closed",
      }),
    ],
    [
      "read access",
      { ...fullServer, read: false },
      open,
      allPolicies,
      expected(["wait", "outbound"], {
        read: "read_not_authorized",
        paid: "read_not_authorized",
      }),
    ],
    [
      "the budget",
      fullServer,
      open,
      { ...allPolicies, budget: false },
      expected(["read", "wait", "outbound"], { paid: "budget_undecided" }),
    ],
    [
      "approval recovery",
      fullServer,
      open,
      { ...allPolicies, approvalRecovery: false },
      expected(["read", "paid"], {
        wait: "approval_recovery_missing",
        outbound: "approval_recovery_missing",
      }),
    ],
    [
      "the server's allow for outside work",
      { ...fullServer, externalAllowed: false },
      open,
      allPolicies,
      expected(["read", "paid", "wait"], { outbound: "external_not_allowed" }),
    ],
  ])(
    "blocks %s while the client switch stays on, keeping old state readable where allowed",
    (_, server, deployment, policies, want) => {
      const got = resolveGoalCapabilities(server, deployment, policies);

      expect(got).toEqual(want);
      if (deployment.allowed && server.read) expect(got.enabled).toContain("read");
    },
  );

  it("lets neither a client switch nor an allow marker in the request stand in for the server's", () => {
    // Only the client switch is on and the request carries an allow marker: nothing decided here.
    expect(resolveGoalCapabilities({ clientFlag: true, externalAllowed: true }, open, {})).toEqual(
      expected([], {
        read: "read_not_authorized",
        paid: "read_not_authorized",
        wait: "approval_recovery_missing",
        outbound: "approval_recovery_missing",
      }),
    );
    // The request asks for outside work and the client is on, but no approval takeover can recover.
    expect(
      resolveGoalCapabilities({ read: true, externalAllowed: true, clientFlag: true }, open, {
        budget: true,
        approvalRecovery: false,
      }),
    ).toEqual(
      expected(["read", "paid"], {
        wait: "approval_recovery_missing",
        outbound: "approval_recovery_missing",
      }),
    );
  });

  it("closes as unverified when the server or the policies are not reported", () => {
    expect(resolveGoalCapabilities(undefined, open, undefined)).toEqual(
      expected([], {
        read: "read_not_authorized",
        paid: "read_not_authorized",
        wait: "approval_recovery_missing",
        outbound: "approval_recovery_missing",
      }),
    );
    for (const deployment of [undefined, null])
      expect(resolveGoalCapabilities(fullServer, deployment, allPolicies)).toEqual(
        expected([], {
          read: "deployment_closed",
          paid: "deployment_closed",
          wait: "deployment_closed",
          outbound: "deployment_closed",
        }),
      );
  });

  it("takes its deployment answer from canStartGoal", () => {
    expect(
      resolveGoalCapabilities(
        fullServer,
        canStartGoal(trial, sides([1]), sides([1], [1])),
        allPolicies,
      ).enabled,
    ).toEqual(["read", "paid", "wait", "outbound"]);
    expect(
      resolveGoalCapabilities(
        fullServer,
        canStartGoal(trial, sides([1]), sides([1], [])),
        allPolicies,
      ).enabled,
    ).toEqual([]);
  });

  it("takes its action capabilities from the action intersection", () => {
    // A member whose connection was revoked fails the intersection on the server side.
    const scope = (connection: string[]): GoalActionScope => ({
      goal: ["source.read", "mail.send"],
      member: ["source.read", "mail.send"],
      connection,
      tool: ["source.read", "mail.send"],
    });
    const grants = (actions: readonly string[], sets: GoalActionScope) =>
      decideGoalActions(sets, actions, {}).decision === "allow";

    expect(
      resolveGoalCapabilities(
        { read: grants(["source.read"], scope(["source.read"])), clientFlag: true },
        open,
        {},
      ).enabled,
    ).toEqual(["read"]);
    expect(
      resolveGoalCapabilities(
        { read: grants(["source.read"], scope([])), externalAllowed: true, clientFlag: true },
        open,
        {},
      ),
    ).toEqual(
      expected([], {
        read: "read_not_authorized",
        paid: "read_not_authorized",
        wait: "approval_recovery_missing",
        outbound: "approval_recovery_missing",
      }),
    );
  });
});
