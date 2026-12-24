import assert from "node:assert/strict";
import { Agent } from "@mastra/core/agent";
import { Mastra } from "@mastra/core/mastra";
import { InMemoryStore } from "@mastra/core/storage";
import { createTool } from "@mastra/core/tools";
import { createStep, createWorkflow } from "@mastra/core/workflows";
import { z } from "zod";
import { approvedEffect, input, piTurn, runId, tool } from "./rakazo.mjs";

const intent = z.strictObject({ actionId: z.string(), title: z.string() });
const receipt = z.strictObject({ receipt: z.string(), summary: z.string() });

// 固定脚本只做两件事。第一轮转发输入，第二轮取真实工具回写的摘要。
function model(toolCallId, name) {
  return {
    specificationVersion: "v3",
    provider: "fixture",
    modelId: "offline",
    supportedUrls: {},
    async doGenerate({ prompt }) {
      const last = prompt.at(-1);
      const final = last.role === "tool";
      const content = final
        ? { type: "text", text: last.content[0].output.value.summary }
        : { type: "tool-call", toolCallId, toolName: name, input: last.content[0].text };
      return {
        content: [content],
        finishReason: {
          unified: final ? "stop" : "tool-calls",
          raw: final ? "stop" : "tool_calls",
        },
        usage: { inputTokens: { total: 1, noCache: 1 }, outputTokens: { total: 1, text: 1 } },
        warnings: [],
      };
    },
    async doStream() {
      throw new Error("Only generate is used");
    },
  };
}

async function mastraTurn(args, id, execute, abortSignal, name = tool) {
  const candidate = createTool({
    id: name,
    description: "",
    inputSchema: intent,
    outputSchema: receipt,
    execute: (received, ctx) => execute(received, ctx.abortSignal),
  });
  const agent = new Agent({
    id: "fixture",
    name: "Fixture",
    instructions: "",
    model: model(id, name),
    tools: { [name]: candidate },
  });
  const output = await agent.generate(JSON.stringify(args), { maxSteps: 2, abortSignal });
  abortSignal?.throwIfAborted();
  assert.equal(output.toolCalls.length, 1);
  assert.equal(output.toolResults.length, 1);
  const call = output.toolCalls[0].payload;
  const answer = output.toolResults[0].payload;
  assert.equal(call.toolCallId, id);
  assert.equal(call.toolName, name);
  assert.deepEqual(call.args, args);
  assert.equal(answer.toolCallId, id);
  assert.equal(output.text, answer.result.summary);
  return {
    call: { id: call.toolCallId, name: call.toolName, args: call.args },
    result: answer.result,
    text: output.text,
  };
}

// Workflow.then 用来连接步骤。async 返回它会让 Promise 将它当作 thenable。
function registered(workflow) {
  const storage = new InMemoryStore({ id: workflow.id });
  return new Mastra({ workflows: { workflow }, storage, logger: false }).getWorkflow("workflow");
}

async function resumeWorkflow(attempt, approve = () => true) {
  const approved = createStep({
    id: "approve",
    inputSchema: intent,
    outputSchema: intent,
    suspendSchema: intent,
    resumeSchema: z.object({ approved: z.literal(true) }),
    execute: async ({ inputData, resumeData, suspend }) => {
      if (!resumeData?.approved) return suspend(inputData);
      return inputData;
    },
  });
  const effect = createStep({
    id: "effect",
    inputSchema: intent,
    outputSchema: z.string(),
    retries: 1,
    execute: async ({ inputData }) => (await attempt(inputData)).text,
  });
  const workflow = registered(
    createWorkflow({
      id: "approval",
      inputSchema: intent,
      outputSchema: z.string(),
      retryConfig: { attempts: 1, delay: 0 },
    })
      .then(approved)
      .then(effect)
      .commit(),
  );
  const first = await workflow.createRun({ runId });
  const paused = await first.start({ inputData: input });
  const stored = await workflow.getWorkflowRunById(runId);
  assert.equal(paused.status, "suspended");
  assert.equal(stored.status, "suspended");
  const decision = await approve(paused.suspendPayload.approve);
  assert.equal(decision, true);
  const resumed = await workflow.createRun({ runId });
  const outcome = await resumed.resume({ step: approved, resumeData: { approved: decision } });
  assert.equal(outcome.status, "success");
  return [stored.status, outcome.status];
}

async function compare(route, fault, receiverDedup = false) {
  const effects = [];
  const turns = [];
  const gate = approvedEffect();
  const receipts = new Map();
  const send = (args) => {
    assert.deepEqual(args, input);
    if (receiverDedup && receipts.has(args.actionId)) return receipts.get(args.actionId);
    const result = { receipt: `ack-${effects.length + 1}`, summary: `${args.title}已存档` };
    effects.push({ actionId: args.actionId, result });
    receipts.set(args.actionId, result);
    return result;
  };
  const crash = new Error("fixture: after tool return");
  const attempt = async (args) => {
    const execute = route === "workflow" ? send : (received) => gate.dispatch(received, send);
    const run = route === "pi" ? piTurn : mastraTurn;
    const turn = await run(args, `model-call-${turns.length + 1}`, execute);
    turns.push(turn);
    if (fault && turns.length === 1) throw crash;
    return turn;
  };
  let states;
  if (route === "workflow") states = await resumeWorkflow(attempt);
  else {
    if (fault) await assert.rejects(attempt(input), (error) => error === crash);
    await attempt(input);
    states = ["approved", gate.row.status];
  }
  const duplicate = route === "workflow" && fault && !receiverDedup;
  assert.equal(turns.length, fault ? 2 : 1);
  assert.equal(effects.length, duplicate ? 2 : 1);
  assert.equal(turns.at(-1).result.receipt, duplicate ? "ack-2" : "ack-1");
  return {
    route,
    faultAfterTool: fault,
    receiverDedup,
    states,
    calls: turns.map((t) => t.call.id),
    returned: turns.map((t) => t.result.receipt),
    effects,
    last: turns.at(-1),
  };
}

async function lostReceipt() {
  const gate = approvedEffect();
  const accepted = [];
  const receive = (args) => {
    accepted.push(args.actionId);
    return { receipt: "ack-1" };
  };
  await gate.dispatch(input, receive, true);
  const before = gate.row.status;
  const first = await gate.dispatch(input, receive);
  const second = await gate.dispatch(input, receive);
  assert.equal(first.uncertain, true);
  assert.deepEqual(second, first);
  assert.deepEqual(accepted, [input.actionId]);
  assert.equal(gate.row.status, "uncertain");
  return { before, after: gate.row.status, stillUncertain: second.uncertain, accepted };
}

export async function runtimeObservations() {
  const trials = [];
  for (const fault of [false, true]) {
    for (const route of ["pi", "workflow", "hybrid"]) trials.push(await compare(route, fault));
  }
  trials.push(await compare("workflow", true, true));
  return { experiment: "EXP-02", input, trials, lostReceipt: await lostReceipt() };
}

export async function parallel() {
  const both = Promise.withResolvers();
  const secondFinished = Promise.withResolvers();
  const entered = [];
  const completion = [];
  let active = 0;
  let peak = 0;
  const branch = (id, title) =>
    createStep({
      id,
      inputSchema: intent,
      outputSchema: z.object({ call: z.any(), result: receipt, text: z.string() }),
      execute: async ({ inputData, abortSignal }) => {
        const turn = await mastraTurn(
          { ...inputData, title },
          "same-call",
          async (args) => {
            entered.push(id);
            peak = Math.max(peak, ++active);
            if (active === 2) both.resolve();
            await both.promise;
            if (id === "a") await secondFinished.promise;
            active--;
            return { receipt: `read-${id}`, summary: `${args.title}已核对` };
          },
          abortSignal,
          "read_section",
        );
        completion.push(id);
        if (id === "b") secondFinished.resolve();
        return turn;
      },
    });
  const workflow = registered(
    createWorkflow({
      id: "parallel",
      inputSchema: intent,
      outputSchema: z.object({ a: z.any(), b: z.any() }),
    })
      .parallel([branch("a", "正文"), branch("b", "附表")])
      .commit(),
  );
  const run = await workflow.createRun({ runId: "branches" });
  const outcome = await run.start({ inputData: input });
  assert.equal(outcome.status, "success");
  assert.deepEqual(completion, ["b", "a"]);
  assert.equal(peak, 2);
  return {
    entered: entered.sort(),
    peak,
    completion,
    turns: { a: outcome.result.a, b: outcome.result.b },
  };
}

export async function cancel(mode) {
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  const finished = Promise.withResolvers();
  const effects = [];
  const step = createStep({
    id: "before-write",
    inputSchema: intent,
    outputSchema: z.string(),
    execute: async ({ inputData, abortSignal }) => {
      const turn = await mastraTurn(
        inputData,
        "cancel-call",
        async (args, toolSignal) => {
          started.resolve();
          await release.promise;
          finished.resolve({ toolAborted: toolSignal?.aborted, stepAborted: abortSignal.aborted });
          if (!toolSignal?.aborted && !abortSignal.aborted) effects.push(args.actionId);
          return { receipt: "withheld", summary: "已停止" };
        },
        abortSignal,
      );
      return turn.text;
    },
  });
  const workflow = registered(
    createWorkflow({
      id: "cancel",
      inputSchema: intent,
      outputSchema: z.string(),
    })
      .then(step)
      .commit(),
  );
  const run = await workflow.createRun({ runId: "cancel" });
  const running = run.start({ inputData: input });
  await started.promise;
  const cancelling = run.cancel();
  if (mode === "wait") await cancelling;
  release.resolve();
  await cancelling;
  const signals = await finished.promise;
  const outcome = await running;
  const stored = await workflow.getWorkflowRunById("cancel");
  assert.deepEqual(signals, { toolAborted: mode === "wait", stepAborted: mode === "wait" });
  assert.equal(stored.status, "canceled");
  assert.deepEqual(effects, mode === "race" ? [input.actionId] : []);
  return { signals, outcome: outcome.status, stored: stored.status, effects };
}

export async function approvedTurn(approve) {
  let turn;
  const effects = [];
  const states = await resumeWorkflow(async (args) => {
    const gate = approvedEffect();
    turn = await mastraTurn(args, "model-call-1", (candidate) =>
      gate.dispatch(candidate, (received) => {
        effects.push(received.actionId);
        return { receipt: "ack-1", summary: `${received.title}已存档` };
      }),
    );
    return turn;
  }, approve);
  assert.deepEqual(effects, [input.actionId]);
  return { states, effects, turn };
}
