import { ClientError } from "@rakazo/core";

const readerWidth = 2;

function invalidInput(message: string): ClientError {
  return new ClientError("BAD_REQUEST", `invalid_input: ${message}`, "invalid_input");
}

function splitAcrossReaders(files: string[], slots: number): string[][] {
  return Array.from({ length: slots }, (_, slot) =>
    files.filter((_, index) => index % slots === slot),
  );
}

/**
 * Checks that Pi proposed exactly the authorized read-only scope, then splits a single-group
 * proposal across at most two readers in stable order.
 */
export function readers(proposal: string[][], allowed: string[]): [string[], string[]] {
  if (!Array.isArray(allowed) || allowed.length === 0) {
    throw invalidInput("allowed must be a non-empty array");
  }
  if (!allowed.every((name) => typeof name === "string")) {
    throw invalidInput("allowed entries must be strings");
  }
  if (new Set(allowed).size !== allowed.length) {
    throw invalidInput("allowed lists a source more than once");
  }
  if (!Array.isArray(proposal) || proposal.length === 0) {
    throw invalidInput("proposal must be a non-empty array of groups");
  }
  if (proposal.length > readerWidth) {
    throw invalidInput("proposal must not contain a third group");
  }
  const groups: string[][] = [];
  for (const group of proposal) {
    if (!Array.isArray(group) || group.length === 0) {
      throw invalidInput("each proposal group must be a non-empty array");
    }
    for (const name of group) {
      if (typeof name !== "string") throw invalidInput("proposal entries must be strings");
      if (!allowed.includes(name)) throw invalidInput(`"${name}" is not an authorized source`);
    }
    groups.push([...group]);
  }
  const flat = groups.flat();
  if (new Set(flat).size !== flat.length) {
    throw invalidInput("proposal lists a source more than once");
  }
  const missing = allowed.find((name) => !flat.includes(name));
  if (missing !== undefined) {
    throw invalidInput(`proposal is missing "${missing}"`);
  }
  const slots = Math.min(readerWidth, flat.length);
  if (
    groups.length === slots &&
    groups.every((group) => group.length <= Math.ceil(flat.length / slots))
  ) {
    return groups as [string[], string[]];
  }
  return splitAcrossReaders(flat, slots) as [string[], string[]];
}
