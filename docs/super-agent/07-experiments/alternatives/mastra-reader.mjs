import assert from "node:assert/strict";
import { Agent } from "@mastra/core/agent";
import { createTool } from "@mastra/core/tools";
import { provider } from "./proposal.mjs";
import { assignment, extraction, fact, readArgs, readCall } from "./task.mjs";
import { description, toolName } from "./task.prompt.ts";

export async function mastraRead(key, query, read, signal) {
  const task = assignment(key);
  const id = `call-${key}`;
  const tool = createTool({
    id: toolName,
    description,
    inputSchema: readArgs,
    outputSchema: fact,
    execute: (args, context) => read(args, context.abortSignal),
  });
  const model = provider(async (last) => {
    if (last.role === "tool") {
      const answer = last.content[0];
      assert.equal(answer.toolCallId, id);
      const usage = await query(extraction(key, answer.output.value));
      return { usage, part: { type: "text", text: usage.text } };
    }
    assert.equal(last.content[0].text, task.prompt);
    const usage = await query(task);
    const input = JSON.stringify(readCall(usage.text, key));
    return { usage, part: { type: "tool-call", toolCallId: id, toolName, input } };
  });
  const agent = new Agent({
    id: `reader-${key}`,
    name: "Reader",
    instructions: task.system,
    tools: { [toolName]: tool },
    model,
  });
  const out = await agent.generate(task.prompt, { maxSteps: 2, abortSignal: signal });
  assert.equal(out.toolCalls.length, 1);
  assert.equal(out.toolResults.length, 1);
  assert.equal(out.toolResults[0].payload.toolCallId, id);
  return { fact: fact.parse(JSON.parse(out.text)), sdk: "Mastra", id };
}
