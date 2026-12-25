import assert from "node:assert/strict";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

// 原型复制到隔离目录后仍从仓库根运行。
const source = (file) => import(pathToFileURL(resolve("packages", file)).href);
const { PiAgentRuntime } = await source("adapters/src/runtime/pi/pi-runtime.ts");
const {
  claimApprovedEffect,
  completeExternalEffect,
  resolveDuplicateEffectGate,
  settleUncertainEffect,
} = await source("adapters/src/approvals/approval-effect.ts");
const { toolEffectIdempotencyKey } = await source("core/src/node/approval-effect-key.ts");

export const input = { actionId: "action-1", title: "周报" };
export const tool = "record_effect";
export const runId = "run-1";

// 只替代持久层。状态选择、领取、完成和未知结果处理都调用仓库源码。
export function approvedEffect() {
  const row = { id: "fixture", status: "approved" };
  const key = toolEffectIdempotencyKey(runId, tool, input);
  const store = {
    externalEffect: {
      async updateMany({ where, data }) {
        if (where.id !== row.id || where.status !== row.status) return { count: 0 };
        Object.assign(row, data);
        return { count: 1 };
      },
      async findUnique({ where }) {
        return where.id === row.id ? { ...row } : null;
      },
    },
  };
  return {
    row,
    key,
    async dispatch(args, send, loseReceipt = false) {
      assert.equal(toolEffectIdempotencyKey(runId, tool, args), key);
      const gate = resolveDuplicateEffectGate(row, tool);
      if (gate.action === "return") return gate.result;
      if (gate.action === "uncertain") return settleUncertainEffect(store, row.id, tool, args);
      assert.equal(gate.action, "execute");
      assert.equal(await claimApprovedEffect(store, row.id), true);
      const result = send(args);
      if (loseReceipt) return;
      assert.equal(await completeExternalEffect(store, row.id, "executing", result), true);
      return result;
    },
  };
}

export async function piTurn(args, toolCallId, execute) {
  const wire = [];
  const runtime = new PiAgentRuntime({
    modelFetch: async (_url, init) => {
      const { messages, tools } = JSON.parse(String(init.body));
      wire.push(messages.map(({ role }) => role));
      assert.ok(wire.length <= 2);
      assert.equal(tools[0].function.name, tool);
      const last = messages.at(-1);
      const final = last.role === "tool";
      const delta = final
        ? { role: "assistant", content: JSON.parse(last.content).summary }
        : {
            role: "assistant",
            tool_calls: [
              {
                index: 0,
                id: toolCallId,
                type: "function",
                function: { name: tool, arguments: last.content },
              },
            ],
          };
      const part = {
        id: "reply",
        choices: [{ index: 0, delta, finish_reason: final ? "stop" : "tool_calls" }],
      };
      return new Response(`data: ${JSON.stringify(part)}\n\ndata: [DONE]\n\n`, {
        headers: { "content-type": "text/event-stream" },
      });
    },
  });
  let call;
  let result;
  let text = "";
  const events = [];
  const request = {
    botId: "bot",
    threadId: "thread",
    runId,
    history: [],
    instructions: "",
    prompt: JSON.stringify(args),
    tools: [
      {
        name: tool,
        description: "",
        inputSchema: {
          type: "object",
          properties: { actionId: { type: "string" }, title: { type: "string" } },
          required: ["actionId", "title"],
        },
      },
    ],
    model: {
      provider: "openai-compatible",
      id: "fixture",
      baseUrl: "http://127.0.0.1:9/v1",
      allowPrivateEndpoint: true,
      contextWindow: 128000,
      maxTokens: 1024,
    },
    async executeTool(name, received, executionId) {
      assert.equal(name, tool);
      assert.deepEqual(received, args);
      assert.equal(executionId, JSON.stringify(["pi-tool", "main", toolCallId]));
      result = await execute(received);
      return result;
    },
  };
  for await (const e of runtime.run(request, {
    operationId: "fixture",
    traceId: "fixture",
    spaceId: "space",
    userId: "actor",
    signal: AbortSignal.timeout(30000),
  })) {
    events.push(e.type);
    if (e.type === "tool") call = { id: e.executionId, name: e.name, args: e.args };
    if (e.type === "text") text += e.text;
  }
  assert.deepEqual(call.args, args);
  assert.equal(events.at(-1), "done");
  assert.equal(text, result.summary);
  return { call, result, text, wire, events };
}
