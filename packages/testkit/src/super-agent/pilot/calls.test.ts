import { ClientError } from "@rakazo/core";
import { describe, expect, it } from "vitest";
import { helperCalls } from "./calls.js";

const assignmentPrefix = "核对以下工作区文件的日期和产品变化。只读本组资料。\n";

function expectInvalidInput(groups: unknown) {
  let caught: unknown;
  try {
    helperCalls(groups as [string[], string[]]);
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(ClientError);
  expect((caught as ClientError).code).toBe("invalid_input");
}

describe("helperCalls", () => {
  it("produces two Alpha and Beta run_subagent calls in one tool turn for the card sample", () => {
    expect(helperCalls([["A.json", "C.json"], ["B.json"]])).toEqual([
      {
        name: "run_subagent",
        args: {
          name: "Alpha",
          task: '核对以下工作区文件的日期和产品变化。只读本组资料。\n["A.json","C.json"]',
        },
      },
      {
        name: "run_subagent",
        args: {
          name: "Beta",
          task: '核对以下工作区文件的日期和产品变化。只读本组资料。\n["B.json"]',
        },
      },
    ]);
  });

  it("keeps group order and assignment wording on a swapped boundary copy", () => {
    expect(helperCalls([["B.json"], ["C.json", "A.json"]])).toEqual([
      {
        name: "run_subagent",
        args: { name: "Alpha", task: assignmentPrefix + '["B.json"]' },
      },
      {
        name: "run_subagent",
        args: { name: "Beta", task: assignmentPrefix + '["C.json","A.json"]' },
      },
    ]);
  });

  it("refuses a third helper", () => {
    expectInvalidInput([["A.json"], ["B.json"], ["C.json"]]);
  });

  it("refuses child recursion through nested groups or inline task calls", () => {
    expectInvalidInput([["A.json"], ["B.json", ["C.json"]]]);
    expectInvalidInput([[["A.json"]], ["B.json"]]);
    expectInvalidInput([
      ["A.json"],
      [{ name: "run_subagent", args: { name: "Gamma", task: "nested" } }],
    ]);
  });

  it("refuses a single group, empty groups and non-string entries", () => {
    expectInvalidInput([["A.json", "B.json", "C.json"]]);
    expectInvalidInput([[], ["B.json"]]);
    expectInvalidInput([["A.json"], ["B.json", 3]]);
    expectInvalidInput(null);
  });

  it("refuses a source repeated inside or across the two restricted groups", () => {
    expectInvalidInput([["A.json", "A.json"], ["B.json"]]);
    expectInvalidInput([
      ["A.json", "B.json"],
      ["B.json", "C.json"],
    ]);
  });

  it("rebuilds independent calls from frozen groups", () => {
    const first = ["A.json", "C.json"];
    const second = ["B.json"];
    const groups: [string[], string[]] = [first, second];
    Object.freeze(first);
    Object.freeze(second);
    Object.freeze(groups);
    const calls = helperCalls(groups);
    calls[0]!.args.task = "changed";
    calls[1]!.args.name = "Gamma";
    expect(helperCalls(groups)).toEqual([
      {
        name: "run_subagent",
        args: { name: "Alpha", task: assignmentPrefix + '["A.json","C.json"]' },
      },
      {
        name: "run_subagent",
        args: { name: "Beta", task: assignmentPrefix + '["B.json"]' },
      },
    ]);
  });
});
