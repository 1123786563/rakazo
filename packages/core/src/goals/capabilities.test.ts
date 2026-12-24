import { describe, expect, it } from "vitest";
import type { GoalCapability, GoalTrialScope } from "./capabilities.js";
import { canStartGoal } from "./capabilities.js";

const trial = { trial: true, required: 1 };
const speaks = (...supported: number[]): GoalCapability => ({ supported });
const sides = (...groups: number[][]) => groups.map((supported) => speaks(...supported));
const closed = (reason: string) => ({ allowed: false, reason });

describe("goal start capability", () => {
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
  ])("stays closed as unconfigured when %s", (_, scope, producers, consumers) => {
    expect(canStartGoal(scope, producers, consumers)).toEqual(closed("unconfigured"));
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
