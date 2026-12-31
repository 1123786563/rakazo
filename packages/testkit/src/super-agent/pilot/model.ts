import { ClientError } from "@rakazo/core";
import type { ModelEmulatorStep } from "../../model-emulator.js";
import { helperCalls } from "./calls.js";

/** The one identity the fixture knows: the parent run dispatches helpers, nothing else does. */
const parentRole = "parent";

/** Verified rehearsal groups and the sources each reads, split as helperCalls' card sample. */
const rehearsals: Readonly<Record<string, readonly string[]>> = {
  A: ["A.json", "C.json"],
  B: ["B.json"],
};

const approvedRehearsals = Object.keys(rehearsals);
const dispatchTool = "run_subagent";

type FixtureTurn = { type: "tools"; names: string[] };

function refusal(kind: "UNAUTHORIZED" | "FORBIDDEN", code: string, message: string): ClientError {
  return new ClientError(kind, `${code}: ${message}`, code);
}

/** Resolves the approved rehearsal steps into the two helper calls of one parent turn. */
function turnCalls(role: string, steps: string[]): ReturnType<typeof helperCalls> {
  if (role !== parentRole) {
    throw refusal("UNAUTHORIZED", "unknown_identity", `"${role}" is not a pilot identity`);
  }
  if (
    !Array.isArray(steps) ||
    steps.length !== approvedRehearsals.length ||
    new Set(steps).size !== steps.length ||
    steps.some((step) => typeof step !== "string" || !Object.hasOwn(rehearsals, step))
  ) {
    throw refusal(
      "FORBIDDEN",
      "missing_approval_scope",
      `steps must name the approved rehearsals ${approvedRehearsals.join(" and ")} once each`,
    );
  }
  const [first, second] = steps as [string, string];
  return helperCalls([[...rehearsals[first]!], [...rehearsals[second]!]]);
}

/**
 * The parent turn's answer for the verified rehearsal steps: both helper actions come back in
 * one turn, named here while helperCalls generates their arguments.
 */
export function fixtureTurn(role: string, steps: string[]): FixtureTurn {
  return { type: "tools", names: turnCalls(role, steps).map((call) => call.name) };
}

/**
 * Registers that turn as a model-emulator step for the existing Pi test connection. The runtime's
 * authorization list reaches the fixture only through the request: when it does not authorize
 * run_subagent the fixture refuses, and the emulator answers locally without falling back to a
 * real external request. No planning provider is consulted; the verified steps are given.
 */
export function registerFixtureTurn(role: string, steps: string[]): ModelEmulatorStep {
  const calls = turnCalls(role, steps);
  return {
    expect(request) {
      const authorized = (request.tools ?? []).map((tool) => tool.function.name);
      if (!authorized.includes(dispatchTool)) {
        throw refusal(
          "FORBIDDEN",
          "missing_approval_scope",
          `${dispatchTool} is not authorized on this connection`,
        );
      }
    },
    response: {
      type: "tools",
      calls: calls.map((call) => ({
        id: `${call.name}-${call.args.name}`,
        name: call.name,
        arguments: call.args,
      })),
    },
  };
}
