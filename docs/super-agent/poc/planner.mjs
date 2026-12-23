import assert from "node:assert/strict";
import { Agent } from "@mastra/core/agent";
import { createMockModel } from "@mastra/core/test-utils/llm-mock";
import { z } from "zod";

const agent = new Agent({
  id: "plan",
  name: "Plan",
  instructions: "Return the test plan.",
  model: createMockModel({ version: "v2", mockText: '["a","b","c"]' }),
});
const s = await agent.stream("fixture");
let text = "";
for await (const delta of s.textStream) text += delta;
export const plan = z
  .array(z.enum(["a", "b", "c"]))
  .length(3)
  .parse(JSON.parse(text));
assert.equal(new Set(plan).size, 3);
console.log("mock agent", plan);
