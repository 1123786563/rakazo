import assert from "node:assert/strict";
import { Agent } from "@mastra/core/agent";
import { createMockModel } from "@mastra/core/test-utils/llm-mock";
import { createStep, createWorkflow } from "@mastra/core/workflows";
import { z } from "zod";

const { Agent: Pi } = await import(
  "../../../packages/adapters/node_modules/@earendil-works/pi-agent-core/dist/index.js"
);
const { createAssistantMessageEventStream } = await import(
  "../../../packages/adapters/node_modules/@earendil-works/pi-ai/dist/index.js"
);
async function pi(n) {
  const model = { provider: "fixture", api: "fixture", id: "fixture" };
  const agent = new Pi({
    initialState: { model },
    streamFn: () => {
      const s = createAssistantMessageEventStream();
      const message = {
        role: "assistant",
        content: [{ type: "text", text: String(n) }],
        api: model.api,
        provider: model.provider,
        model: model.id,
        stopReason: "stop",
        timestamp: 0,
        usage: { input: 0, output: 0, totalTokens: 0 },
      };
      s.push({ type: "start", partial: message });
      s.push({ type: "done", reason: "stop", message });
      s.end();
      return s;
    },
  });
  await agent.prompt("fixture");
  return Number(agent.state.messages.at(-1).content[0].text);
}
async function mastra(n) {
  const agent = new Agent({
    id: "fixture",
    name: "Fixture",
    instructions: "Return the fixture.",
    model: createMockModel({ version: "v2", mockText: String(n) }),
  });
  return Number((await agent.generate("fixture")).text);
}
const data = [2, 3, 4];
for (const [key, worker] of [
  ["A", mastra],
  ["B", pi],
  ["C", pi],
]) {
  const times = [];
  for (let i = 0; i < 6; i++) {
    const start = performance.now();
    let values;
    if (key === "C") {
      const plan = JSON.parse(
        (
          await new Agent({
            id: "p",
            name: "p",
            instructions: "Plan.",
            model: createMockModel({ version: "v2", mockText: "[0,1,2]" }),
          }).generate("fixture")
        ).text,
      );
      values = await Promise.all(plan.map((k) => worker(data[k])));
    } else {
      const wf = createWorkflow({
        id: key,
        inputSchema: z.array(z.number()),
        outputSchema: z.record(z.string(), z.number()),
      })
        .parallel(
          data.map((_, k) =>
            createStep({
              id: "item" + k,
              inputSchema: z.array(z.number()),
              outputSchema: z.number(),
              execute: ({ inputData }) => worker(inputData[k]),
            }),
          ),
        )
        .commit();
      const run = await wf.createRun();
      const result = await run.start({ inputData: data });
      values = Object.values(result.result);
    }
    assert.equal(
      values.reduce((a, b) => a + b, 0),
      9,
    );
    if (i) times.push(performance.now() - start);
  }
  console.log(key, "warm median ms", times.sort((a, b) => a - b)[2].toFixed(2));
}
