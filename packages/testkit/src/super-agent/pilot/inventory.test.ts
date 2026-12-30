import { ClientError } from "@rakazo/core";
import { describe, expect, it } from "vitest";
import { inventory } from "./inventory.js";

const a = { name: "A.json", bytes: 80 };
const b = { name: "B.json", bytes: 80 };
const c = { name: "C.json", bytes: 80 };
const sample = [a, b, c];

function expectInvalidInput(files: { name: string; bytes: number }[]) {
  let caught: unknown;
  try {
    inventory(files);
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(ClientError);
  expect((caught as ClientError).code).toBe("invalid_input");
}

describe("inventory", () => {
  it("lists the three authorized sources sorted by name", () => {
    expect(inventory(sample)).toEqual(["A.json", "B.json", "C.json"]);
  });

  it("sorts a reordered boundary copy of the sample", () => {
    expect(inventory([c, a, b])).toEqual(["A.json", "B.json", "C.json"]);
  });

  it("accepts the smallest non-empty source size", () => {
    expect(inventory([{ name: "A.json", bytes: 1 }, b, c])).toEqual(["A.json", "B.json", "C.json"]);
  });

  it("refuses a duplicate authorized source", () => {
    expectInvalidInput([a, b, { name: "A.json", bytes: 80 }]);
  });

  it("refuses an absolute path", () => {
    expectInvalidInput([{ name: "/A.json", bytes: 80 }, b, c]);
  });

  it("refuses a zero-byte source", () => {
    expectInvalidInput([{ name: "A.json", bytes: 0 }, b, c]);
  });

  it("refuses a source name containing a null byte", () => {
    expectInvalidInput([{ name: "A\u0000.json", bytes: 80 }, b, c]);
  });

  it("refuses a source outside the authorized whitelist", () => {
    expectInvalidInput([a, b, { name: "D.json", bytes: 80 }]);
  });
});
