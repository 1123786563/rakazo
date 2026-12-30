import { ClientError } from "@rakazo/core";
import { describe, expect, it } from "vitest";
import { readerView } from "./context.js";

const inventory = ["A.json", "B.json", "C.json"];

function expectInvalidInput(group: string[], sources: string[]) {
  let caught: unknown;
  try {
    readerView(group, sources);
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(ClientError);
  expect((caught as ClientError).code).toBe("invalid_input");
}

describe("readerView", () => {
  it("returns read_file and only the group's file for the card sample", () => {
    expect(readerView(["B.json"], inventory)).toEqual({
      tools: ["read_file"],
      files: ["B.json"],
    });
  });

  it("locks files in group order on a reordered boundary copy", () => {
    expect(readerView(["C.json", "B.json"], inventory)).toEqual({
      tools: ["read_file"],
      files: ["C.json", "B.json"],
    });
  });

  it("rejects an unknown source", () => {
    expectInvalidInput(["D.json"], inventory);
    expectInvalidInput(["B.json", "D.json"], inventory);
  });

  it("rejects path-like sources outside the inventory", () => {
    expectInvalidInput(["../B.json"], inventory);
    expectInvalidInput(["/B.json"], inventory);
  });

  it("rejects an empty group", () => {
    expectInvalidInput([], inventory);
  });

  it("rejects a source repeated inside the group", () => {
    expectInvalidInput(["B.json", "B.json"], inventory);
  });

  it("rejects an inventory that repeats a source", () => {
    expectInvalidInput(["B.json"], ["A.json", "B.json", "B.json"]);
  });

  it("rebuilds an independent result from frozen inputs", () => {
    const group = ["B.json"];
    const frozen = ["A.json", "B.json", "C.json"];
    Object.freeze(group);
    Object.freeze(frozen);
    const first = readerView(group, frozen);
    expect(first.files).not.toBe(group);
    first.files.push("A.json");
    first.tools.push("send_email");
    expect(readerView(group, frozen)).toEqual({
      tools: ["read_file"],
      files: ["B.json"],
    });
  });

  it("never exposes the other groups or outbound tools", () => {
    const view = readerView(["B.json"], inventory);
    expect(Object.keys(view).sort()).toEqual(["files", "tools"]);
    expect(view.tools).toEqual(["read_file"]);
    const serialized = JSON.stringify(view);
    expect(serialized).not.toContain("A.json");
    expect(serialized).not.toContain("C.json");
  });
});
