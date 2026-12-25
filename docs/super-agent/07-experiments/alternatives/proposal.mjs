import assert from "node:assert/strict";
import { Agent } from "@mastra/core/agent";

export function provider(generate) {
  return {
    specificationVersion: "v3",
    provider: "local-mlx",
    modelId: "Qwen3-4B-Instruct-2507-4bit",
    supportedUrls: {},
    async doGenerate({ prompt }) {
      const { usage, part } = await generate(prompt.at(-1));
      const tool = part.type === "tool-call";
      return {
        content: [part],
        finishReason: { unified: tool ? "tool-calls" : "stop", raw: tool ? "tool_calls" : "stop" },
        usage: {
          inputTokens: { total: usage.input, noCache: usage.input },
          outputTokens: { total: usage.output, text: usage.output },
        },
        warnings: [],
      };
    },
    async doStream() {
      throw Error("generate only");
    },
  };
}

// This adapter has no tools, storage, scheduler or execution callbacks.
export async function propose(query, task) {
  const model = provider(async (last) => {
    assert.equal(last.role, "user");
    assert.equal(last.content[0].text, task.prompt);
    const usage = await query({ ...task, prompt: last.content[0].text });
    return { usage, part: { type: "text", text: usage.text } };
  });
  const planner = new Agent({ id: "planner", name: "Planner", instructions: task.system, model });
  const result = await planner.generate(task.prompt, { maxSteps: 1 });
  assert.equal(result.toolCalls.length, 0);
  return result.text;
}
