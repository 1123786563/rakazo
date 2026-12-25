import assert from "node:assert/strict";
import { resolve } from "node:path";

const { PiAgentRuntime } = await import(resolve("packages/adapters/src/runtime/pi/pi-runtime.ts"));
export async function propose(query, task) {
  let calls = 0;
  const pi = new PiAgentRuntime({
    async modelFetch(_url, init) {
      const { messages, tools } = JSON.parse(String(init.body));
      assert.equal(++calls, 1);
      assert(!tools?.length);
      assert.deepEqual(
        messages.map((m) => m.role),
        ["system", "user"],
      );
      const [system, prompt] = messages.map((m) =>
        typeof m.content === "string" ? m.content : m.content[0].text,
      );
      assert.deepEqual([system, prompt], [task.system, task.prompt]);
      const r = await query({ id: task.id, system, prompt });
      const event = {
        id: "plan",
        choices: [
          { index: 0, delta: { role: "assistant", content: r.text }, finish_reason: r.finish },
        ],
        usage: {
          prompt_tokens: r.input,
          completion_tokens: r.output,
          total_tokens: r.input + r.output,
        },
      };
      return new Response(`data: ${JSON.stringify(event)}\n\ndata: [DONE]\n\n`, {
        headers: { "content-type": "text/event-stream" },
      });
    },
  });
  const req = {
    botId: "planner",
    threadId: "personal",
    runId: "plan",
    history: [],
    instructions: task.system,
    prompt: task.prompt,
    tools: [],
    model: {
      provider: "openai-compatible",
      id: "Qwen3-4B-Instruct-2507-4bit",
      baseUrl: "http://127.0.0.1:9/v1",
      allowPrivateEndpoint: true,
      contextWindow: 8192,
      maxTokens: 140,
    },
  };
  let text = "",
    last;
  for await (const evt of pi.run(req, {
    operationId: "plan",
    traceId: "plan",
    spaceId: "space",
    userId: "actor",
  })) {
    assert.notEqual(evt.type, "tool");
    if (evt.type === "text") text += evt.text;
    last = evt.type;
  }
  assert.equal(calls, 1);
  assert.equal(last, "done");
  return text;
}
