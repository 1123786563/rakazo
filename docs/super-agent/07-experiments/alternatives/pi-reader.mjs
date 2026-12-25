import assert from "node:assert/strict";
import { resolve } from "node:path";
import { z } from "zod";
import { assignment, extraction, fact, readArgs, readCall } from "./task.mjs";
import { description, toolName } from "./task.prompt.ts";

const { PiAgentRuntime } = await import(resolve("packages/adapters/src/runtime/pi/pi-runtime.ts"));

export async function piRead(key, query, read, signal) {
  const task = assignment(key);
  const id = `call-${key}`;
  const runtime = new PiAgentRuntime({
    modelFetch: async (_url, init) => {
      const { messages, tools } = JSON.parse(String(init.body));
      assert.equal(tools[0].function.name, toolName);
      const last = messages.at(-1);
      const done = last.role === "tool";
      if (done) assert.equal(last.tool_call_id, id);
      else assert.equal(last.content, task.prompt);
      const answer = await query(done ? extraction(key, JSON.parse(last.content)) : task);
      const delta = done
        ? { role: "assistant", content: answer.text }
        : {
            role: "assistant",
            tool_calls: [
              {
                index: 0,
                id,
                type: "function",
                function: { name: toolName, arguments: JSON.stringify(readCall(answer.text, key)) },
              },
            ],
          };
      const chunk = {
        id: "local",
        choices: [{ index: 0, delta, finish_reason: done ? "stop" : "tool_calls" }],
        usage: {
          prompt_tokens: answer.input,
          completion_tokens: answer.output,
          total_tokens: answer.input + answer.output,
        },
      };
      return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, {
        headers: { "content-type": "text/event-stream" },
      });
    },
  });
  const request = {
    botId: "helper",
    threadId: "thread",
    runId: `branch-${key}`,
    history: [],
    instructions: task.system,
    prompt: task.prompt,
    tools: [{ name: toolName, description, inputSchema: z.toJSONSchema(readArgs) }],
    model: {
      provider: "openai-compatible",
      id: "Qwen3-4B-Instruct-2507-4bit",
      baseUrl: "http://127.0.0.1:9/v1",
      allowPrivateEndpoint: true,
      contextWindow: 8192,
      maxTokens: 140,
    },
    async executeTool(name, args, executionId) {
      assert.equal(name, toolName);
      assert.equal(executionId, JSON.stringify(["pi-tool", "main", id]));
      return read(args, signal);
    },
  };
  const events = [];
  let text = "";
  for await (const event of runtime.run(request, {
    operationId: "read",
    traceId: "trace",
    spaceId: "space",
    userId: "actor",
    signal,
  })) {
    events.push(event.type);
    if (event.type === "text") text += event.text;
  }
  assert.equal(events.filter((e) => e === "tool").length, 1);
  assert.equal(events.at(-1), "done");
  return { fact: fact.parse(JSON.parse(text)), sdk: "Pi", id };
}
