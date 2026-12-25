import assert from "node:assert/strict";
import { resolve } from "node:path";
import { Agent } from "@mastra/core/agent";
import { Mastra } from "@mastra/core/mastra";
import { RequestContext } from "@mastra/core/request-context";
import { InMemoryStore } from "@mastra/core/storage";
import { createTool } from "@mastra/core/tools";
import { createStep, createWorkflow } from "@mastra/core/workflows";
import { z } from "zod";
import { compareChain } from "./approval-chain.mjs";
import { provider } from "./proposal.mjs";

const { PiAgentRuntime } = await import(resolve("packages/adapters/src/runtime/pi/pi-runtime.ts"));
const schema = z.strictObject({ record: z.string() });
const name = "read_record";
const call = "same-call";
const actors = [
  ["u1", "home", "p1", "mine"],
  ["u1", "north", "sales", "team"],
  ["u1", "south", "sales", "other"],
  ["u2", "north", "sales", "peer"],
  ["u1", "north", "ops", "ops"],
  ["u3", "north", "sales", "ex-member"],
  ["u4", "north", "sales", "no-tool"],
  ["u5", "north", "sales", "stale"],
].map(([user, org, space, marker], i) => ({ user, org, space, marker, run: `run-${i}`, epoch: 1 }));
function key({ org, space, user }) {
  return JSON.stringify([org, space, user]);
}
const values = new Map(actors.map((a) => [key(a), a.marker]));
function ctx(actor) {
  const c = new RequestContext();
  c.set("principal", actor);
  return c;
}
async function isolate(runtime) {
  const events = [];
  const rights = new Map(
    actors.map((a) => [key(a), { member: true, tool: a.user !== "u4", epoch: a.epoch }]),
  );
  const wait = Promise.withResolvers();
  let reached = 0;
  async function read(actor, params) {
    assert.deepEqual(params, { record: "same-record" });
    const scope = key(actor);
    assert(values.has(scope));
    if (++reached === actors.length) {
      rights.get(key(actors[5])).member = false;
      rights.get(key(actors[7])).epoch++;
      wait.resolve();
    }
    await wait.promise;
    const live = rights.get(scope);
    const result = !live.member
      ? "removed"
      : !live.tool
        ? "disabled"
        : live.epoch !== actor.epoch
          ? "expired"
          : values.get(scope);
    events.push({ run: actor.run, result });
    return { result };
  }
  const nativeTool = createTool({
    id: name,
    description: "",
    inputSchema: schema,
    outputSchema: z.object({ result: z.string() }),
    execute: (args, context) => read(context.requestContext.get("principal"), args),
  });
  const model = provider(async (last) => ({
    usage: { input: 1, output: 1 },
    part:
      last.role === "tool"
        ? { type: "text", text: last.content[0].output.value.result }
        : { type: "tool-call", toolCallId: call, toolName: name, input: last.content[0].text },
  }));
  const mastra = new Agent({
    id: "employee",
    name: "Employee",
    instructions: "",
    tools: { [name]: nativeTool },
    model,
  });
  const pi = new PiAgentRuntime({
    async modelFetch(_url, init) {
      const { messages } = JSON.parse(String(init.body));
      const last = messages.at(-1);
      const done = last.role === "tool";
      const delta = done
        ? { role: "assistant", content: JSON.parse(last.content).result }
        : {
            role: "assistant",
            tool_calls: [
              { index: 0, id: call, type: "function", function: { name, arguments: last.content } },
            ],
          };
      const event = {
        id: "server",
        choices: [{ index: 0, delta, finish_reason: done ? "stop" : "tool_calls" }],
      };
      return new Response(`data: ${JSON.stringify(event)}\n\ndata: [DONE]\n\n`, {
        headers: { "content-type": "text/event-stream" },
      });
    },
  });
  async function invoke(actor) {
    const prompt = JSON.stringify({ record: "same-record" });
    if (runtime === "Mastra") {
      const out = await mastra.generate(prompt, { maxSteps: 2, requestContext: ctx(actor) });
      assert.equal(out.toolResults.length, 1);
      return out.text;
    }
    const req = {
      botId: "employee",
      threadId: `thread-${actor.run}`,
      runId: actor.run,
      history: [],
      instructions: "",
      prompt,
      tools: [{ name, description: "", inputSchema: z.toJSONSchema(schema) }],
      model: {
        provider: "openai-compatible",
        id: "fixture",
        baseUrl: "http://127.0.0.1:9/v1",
        allowPrivateEndpoint: true,
        contextWindow: 8192,
        maxTokens: 140,
      },
      executeTool: (tool, args) => {
        assert.equal(tool, name);
        return read(actor, args);
      },
    };
    let text = "",
      last;
    for await (const e of pi.run(req, {
      operationId: actor.run,
      traceId: actor.run,
      spaceId: actor.space,
      userId: actor.user,
    })) {
      if (e.type === "text") text += e.text;
      last = e.type;
    }
    assert.equal(last, "done");
    return text;
  }
  const timeout = setTimeout(() => wait.reject(new Error("concurrency barrier")), 30000);
  try {
    const replies = await Promise.all(actors.map(invoke));
    assert.deepEqual(replies, [
      "mine",
      "team",
      "other",
      "peer",
      "ops",
      "removed",
      "disabled",
      "expired",
    ]);
    assert.equal(events.length, actors.length);
    assert.equal(new Set(events.map((e) => e.run)).size, actors.length);
    return { runtime, concurrent: reached, replies };
  } finally {
    clearTimeout(timeout);
  }
}

// A workflow resume is a control transfer. A new signed-in approver must be checked separately.
async function manager(change) {
  const seen = [];
  let effects = 0;
  const current = { org: "north", approver: "new", revision: 2, member: true };
  const input = z.object({ org: z.string(), revision: z.number() });
  const step = createStep({
    id: "review",
    inputSchema: input,
    outputSchema: z.string(),
    suspendSchema: input,
    resumeSchema: z.object({ approve: z.boolean() }),
    async execute({ inputData, resumeData, requestContext, suspend }) {
      const actor = requestContext?.get("principal");
      seen.push(actor?.user ?? null);
      if (!resumeData) return suspend(inputData);
      if (!resumeData.approve) return "declined";
      if (
        !actor ||
        actor.org !== inputData.org ||
        actor.org !== current.org ||
        actor.user !== current.approver ||
        inputData.revision !== current.revision ||
        !current.member
      )
        return "blocked";
      ++effects;
      return "approved";
    },
  });
  const workflow = createWorkflow({
    id: `policy-${change}`,
    inputSchema: input,
    outputSchema: z.string(),
  })
    .then(step)
    .commit();
  const engine = new Mastra({
    logger: false,
    storage: new InMemoryStore({ id: `s-${change}` }),
    workflows: { workflow },
  }).getWorkflow("workflow");
  const runId = `review-${change}`;
  const start = await (await engine.createRun({ runId })).start({
    inputData: { org: "north", revision: 2 },
    requestContext: ctx({ org: "north", user: "old" }),
  });
  assert.equal(start.status, "suspended");
  assert.equal((await engine.getWorkflowRunById(runId)).status, "suspended");
  if (change === "revision") current.revision++;
  if (change === "removed") current.member = false;
  const actor = {
    org: change === "otherOrg" ? "south" : "north",
    user: change === "former" ? "old" : "new",
  };
  const resumed = await (await engine.createRun({ runId })).resume({
    step,
    resumeData: { approve: change !== "deny" },
    ...(change === "omitted" ? {} : { requestContext: ctx(actor) }),
  });
  assert.equal(resumed.status, "success");
  assert.equal(
    resumed.result,
    change === "replacement" ? "approved" : change === "deny" ? "declined" : "blocked",
  );
  assert.equal(effects, Number(change === "replacement"));
  return { change, seen, workflow: resumed.status, business: resumed.result, effects };
}
const concurrency = [await isolate("Pi"), await isolate("Mastra")];
const approval = [];
for (const change of [
  "omitted",
  "former",
  "replacement",
  "otherOrg",
  "revision",
  "removed",
  "deny",
])
  approval.push(await manager(change));
const chain = await compareChain();
console.log(JSON.stringify({ concurrency, approval, chain }, null, 2));
