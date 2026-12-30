import { ClientError } from "@rakazo/core";

function invalidInput(message: string): ClientError {
  return new ClientError("BAD_REQUEST", `invalid_input: ${message}`, "invalid_input");
}

/**
 * Builds the reader view for one frozen group: only read_file and the group's file allowlist.
 */
export function readerView(
  group: string[],
  inventory: string[],
): { tools: string[]; files: string[] } {
  if (!Array.isArray(inventory) || inventory.length === 0) {
    throw invalidInput("inventory must be a non-empty array");
  }
  if (!inventory.every((name) => typeof name === "string")) {
    throw invalidInput("inventory entries must be strings");
  }
  if (new Set(inventory).size !== inventory.length) {
    throw invalidInput("inventory lists a source more than once");
  }
  if (!Array.isArray(group) || group.length === 0) {
    throw invalidInput("group must be a non-empty array");
  }
  if (!group.every((name) => typeof name === "string")) {
    throw invalidInput("group entries must be strings");
  }
  if (new Set(group).size !== group.length) {
    throw invalidInput("group lists a source more than once");
  }
  const allowed = new Set(inventory);
  for (const name of group) {
    if (!allowed.has(name)) throw invalidInput(`"${name}" is not an authorized source`);
  }
  return { tools: ["read_file"], files: [...group] };
}
