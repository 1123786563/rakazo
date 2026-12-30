import { ClientError } from "@rakazo/core";
import { describe, expect, it } from "vitest";
import { readers } from "./readers.js";

const allowed = ["A.json", "B.json", "C.json"];

function expectInvalidInput(proposal: string[][], names: string[]) {
  let caught: unknown;
  try {
    readers(proposal, names);
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(ClientError);
  expect((caught as ClientError).code).toBe("invalid_input");
}

describe("readers", () => {
  it("splits the single-group sample into A, C and B in stable order", () => {
    expect(readers([["A.json", "B.json", "C.json"]], allowed)).toEqual([
      ["A.json", "C.json"],
      ["B.json"],
    ]);
  });

  it("keeps stable order for a reordered single-group boundary copy", () => {
    expect(readers([["C.json", "A.json", "B.json"]], allowed)).toEqual([
      ["C.json", "B.json"],
      ["A.json"],
    ]);
  });

  it("accepts an already balanced two-group proposal as proposed", () => {
    expect(readers([["A.json", "C.json"], ["B.json"]], allowed)).toEqual([
      ["A.json", "C.json"],
      ["B.json"],
    ]);
  });

  it("keeps a single authorized source in one reader group", () => {
    expect(readers([["A.json"]], ["A.json"])).toEqual([["A.json"]]);
  });

  it("refuses a proposal that misses an authorized source", () => {
    expectInvalidInput([["A.json", "B.json"]], allowed);
  });

  it("refuses a proposal that repeats a source inside one group", () => {
    expectInvalidInput([["A.json", "B.json", "C.json", "A.json"]], allowed);
  });

  it("refuses overlapping two-group proposals", () => {
    expectInvalidInput(
      [
        ["A.json", "B.json"],
        ["B.json", "C.json"],
      ],
      allowed,
    );
  });

  it("refuses a third group", () => {
    expectInvalidInput([["A.json"], ["B.json"], ["C.json"]], allowed);
  });

  it("refuses a source outside the authorized list", () => {
    expectInvalidInput([["A.json", "B.json", "D.json"]], allowed);
    expectInvalidInput([["A.json", "B.json", "C.json", "D.json"]], allowed);
  });
});
