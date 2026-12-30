import { ClientError } from "@rakazo/core";
import { afterEach, describe, expect, it } from "vitest";
import { startModelEmulator } from "../../model-emulator.js";
import { helperCalls } from "./calls.js";
import { fixtureTurn, registerFixtureTurn } from "./model.js";

const servers: Array<Awaited<ReturnType<typeof startModelEmulator>>> = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.close()));
});

const runSubagentTool = {
  type: "function",
  function: { name: "run_subagent", parameters: { type: "object" } },
};
const readFileTool = {
  type: "function",
  function: { name: "read_file", parameters: { type: "object" } },
};

type RecordedCall = { id: string; name: string; arguments: unknown };

function parseTurn(body: string) {
  const calls: RecordedCall[] = [];
  for (const line of body.split("\n")) {
    if (!line.startsWith("data: ") || line === "data: [DONE]") continue;
    const chunk = JSON.parse(line.slice(6)) as {
      choices: Array<{
        delta: {
          tool_calls?: Array<{
            index: number;
            id?: string;
            function: { name?: string; arguments?: string };
          }>;
        };
      }>;
    };
    for (const call of chunk.choices[0]?.delta.tool_calls ?? []) {
      calls[call.index] = {
        id: call.id ?? "",
        name: call.function.name ?? "",
        arguments: JSON.parse(call.function.arguments ?? "{}"),
      };
    }
  }
  return {
    type: calls.length > 0 ? "tools" : "text",
    names: calls.map((call) => call.name),
    calls,
  };
}

function post(server: (typeof servers)[number], overrides: Record<string, unknown> = {}) {
  return fetch(`${server.baseUrl}/chat/completions`, {
    method: "POST",
    headers: { authorization: "Bearer local", "content-type": "application/json" },
    body: JSON.stringify({
      model: server.model.id,
      stream: true,
      messages: [{ role: "user", content: "核对两组资料的日期和产品变化" }],
      tools: [runSubagentTool, readFileTool],
      ...overrides,
    }),
  });
}

function refusal(role: string, steps: unknown): ClientError {
  let caught: unknown;
  try {
    fixtureTurn(role, steps as string[]);
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(ClientError);
  return caught as ClientError;
}

describe("fixtureTurn", () => {
  const sample = { role: "parent", steps: ["A", "B"] };

  it("returns the card sample through the model emulator as two helper actions in one turn", async () => {
    expect(fixtureTurn(sample.role, sample.steps)).toEqual({
      type: "tools",
      names: ["run_subagent", "run_subagent"],
    });

    const emulator = await startModelEmulator({
      steps: [registerFixtureTurn(sample.role, sample.steps)],
    });
    servers.push(emulator);
    const response = await post(emulator);
    expect(response.status).toBe(200);
    const turn = parseTurn(await response.text());
    expect({ type: turn.type, names: turn.names }).toEqual(fixtureTurn(sample.role, sample.steps));
    expect({
      type: turn.type,
      names: turn.names,
    }).toEqual({ type: "tools", names: ["run_subagent", "run_subagent"] });
    expect(turn.calls.map(({ name, arguments: args }) => ({ name, args }))).toEqual(
      helperCalls([["A.json", "C.json"], ["B.json"]]),
    );
    expect(turn.calls.map((call) => call.id)).toEqual(["run_subagent-Alpha", "run_subagent-Beta"]);
    emulator.assertComplete();
    expect(emulator.requests).toHaveLength(1);
  });

  it("keeps the swapped boundary copy in step order", async () => {
    const boundary = { role: "parent", steps: ["B", "A"] };
    expect(fixtureTurn(boundary.role, boundary.steps)).toEqual({
      type: "tools",
      names: ["run_subagent", "run_subagent"],
    });

    const emulator = await startModelEmulator({
      steps: [registerFixtureTurn(boundary.role, boundary.steps)],
    });
    servers.push(emulator);
    const response = await post(emulator);
    expect(response.status).toBe(200);
    const turn = parseTurn(await response.text());
    expect(turn.calls.map(({ name, arguments: args }) => ({ name, args }))).toEqual(
      helperCalls([["B.json"], ["A.json", "C.json"]]),
    );
    emulator.assertComplete();
  });

  it("refuses an unknown identity before any turn can be registered", () => {
    for (const role of ["helper-Alpha", "plan", "Parent", "parent ", ""]) {
      const caught = refusal(role, ["A", "B"]);
      expect(caught.kind).toBe("UNAUTHORIZED");
      expect(caught.code).toBe("unknown_identity");
      expect(() => registerFixtureTurn(role, ["A", "B"])).toThrow(/unknown_identity/);
    }
  });

  it("refuses steps that do not carry the whole approved rehearsal scope", () => {
    for (const steps of [
      [],
      ["A"],
      ["B"],
      ["A", "A"],
      ["A", "C"],
      ["A", "B", "C"],
      ["A.json", "B.json"],
      [["A"], "B"],
      ["A", "B "],
      ["A", "toString"],
      ["__proto__", "B"],
    ]) {
      const caught = refusal("parent", steps);
      expect(caught.kind).toBe("FORBIDDEN");
      expect(caught.code).toBe("missing_approval_scope");
      expect(() => registerFixtureTurn("parent", steps as string[])).toThrow(
        /missing_approval_scope/,
      );
    }
    expect(refusal("parent", null).code).toBe("missing_approval_scope");
  });

  it("refuses a request whose Pi connection does not authorize run_subagent", async () => {
    for (const overrides of [{ tools: [readFileTool] }, { tools: [] }, { tools: undefined }]) {
      const emulator = await startModelEmulator({
        steps: [registerFixtureTurn("parent", ["A", "B"])],
      });
      servers.push(emulator);
      const response = await post(emulator, overrides);
      expect(response.status).toBe(400);
      const body = await response.text();
      expect(body).not.toContain("run_subagent");
      expect(body).not.toContain("tool_calls");
      expect(emulator.requests).toHaveLength(1);
      expect(() => emulator.assertComplete()).toThrow(/missing_approval_scope/);
    }
  });

  it("makes no request when registering and exactly one loopback request per turn", async () => {
    const emulator = await startModelEmulator({
      steps: [registerFixtureTurn("parent", ["A", "B"])],
    });
    servers.push(emulator);
    expect(emulator.requests).toHaveLength(0);

    const response = await post(emulator);
    expect(response.status).toBe(200);
    await response.text();
    expect(new URL(emulator.baseUrl).hostname).toBe("127.0.0.1");
    expect(emulator.requests).toHaveLength(1);
    expect(emulator.requests[0]?.tools?.map((tool) => tool.function.name)).toEqual([
      "run_subagent",
      "read_file",
    ]);
    emulator.assertComplete();
  });
});
