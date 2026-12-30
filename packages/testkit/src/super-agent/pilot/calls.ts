import { ClientError } from "@rakazo/core";

const helperNames = ["Alpha", "Beta"] as const;

type HelperCall = { name: string; args: { task: string; name: string } };

function invalidInput(message: string): ClientError {
  return new ClientError("BAD_REQUEST", `invalid_input: ${message}`, "invalid_input");
}

function assignment(files: string[]): string {
  return "核对以下工作区文件的日期和产品变化。只读本组资料。\n" + JSON.stringify(files);
}

/**
 * Turns the two authorized reader groups into one tool turn of read-only Pi helper calls.
 * A third helper, nested groups and repeated sources are refused.
 */
export function helperCalls(groups: [string[], string[]]): HelperCall[] {
  if (!Array.isArray(groups)) throw invalidInput("groups must be an array");
  if (groups.length !== helperNames.length) {
    throw invalidInput(
      groups.length > helperNames.length
        ? "helper calls must not contain a third helper"
        : "groups must contain exactly two helper groups",
    );
  }
  const seen = new Set<string>();
  const calls: HelperCall[] = [];
  groups.forEach((group, index) => {
    if (!Array.isArray(group) || group.length === 0) {
      throw invalidInput("each helper group must be a non-empty array");
    }
    for (const file of group) {
      if (typeof file !== "string") {
        throw invalidInput("helper groups must list source names only");
      }
      if (seen.has(file)) throw invalidInput(`source "${file}" is assigned more than once`);
      seen.add(file);
    }
    calls.push({
      name: "run_subagent",
      args: { name: helperNames[index]!, task: assignment(group) },
    });
  });
  return calls;
}
