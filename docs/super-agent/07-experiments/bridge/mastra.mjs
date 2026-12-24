import assert from "node:assert/strict";
import { Agent } from "@mastra/core/agent";
import { Mastra } from "@mastra/core/mastra";
import { InMemoryStore } from "@mastra/core/storage";
import { createTool } from "@mastra/core/tools";
import { createStep, createWorkflow } from "@mastra/core/workflows";
import { z } from "zod";

const intent = z.object({ actionId: z.string() });
const approval = z.object({ approved: z.literal(true) });
const receipt = z.object({ receipt: z.string() });
const inputData = { actionId: "fixture-action" };

function scriptedModel(nextCallId) {
  return {
    specificationVersion: "v3",
    provider: "local-fixture",
    modelId: "offline-tool-call",
    supportedUrls: {},
    async doGenerate({ prompt }) {
      const hasResult = prompt.some((message) => message.role === "tool");
      return {
        content: hasResult
          ? [{ type: "text", text: "Effect recorded" }]
          : [
              {
                type: "tool-call",
                toolCallId: nextCallId(),
                toolName: "record_effect",
                input: JSON.stringify(inputData),
              },
            ],
        finishReason: {
          unified: hasResult ? "stop" : "tool-calls",
          raw: hasResult ? "stop" : "tool_calls",
        },
        usage: {
          inputTokens: { total: 1, noCache: 1 },
          outputTokens: { total: 1, text: 1 },
        },
        warnings: [],
      };
    },
    async doStream() {
      throw new Error("Fixture uses generate");
    },
  };
}

function fixtureAgent(commit) {
  const toolCalls = [];
  let generatedCalls = 0;
  const recordEffect = createTool({
    id: "record_effect",
    description: "Record the approved fixture action",
    inputSchema: intent,
    outputSchema: receipt,
    execute: ({ actionId }) => {
      toolCalls.push(actionId);
      return commit(actionId);
    },
  });
  const agent = new Agent({
    id: "fixture",
    name: "Fixture",
    instructions: "Record the approved fixture action.",
    model: scriptedModel(() => `model-call-${++generatedCalls}`),
    tools: { record_effect: recordEffect },
  });
  return {
    toolCalls,
    async execute() {
      const result = await agent.generate("Record the approved fixture action.", {
        maxSteps: 2,
      });
      assert.equal(result.text, "Effect recorded");
      return result.text;
    },
  };
}

async function snapshotOwner() {
  const downstreamEffects = [];
  const candidate = fixtureAgent((actionId) => {
    downstreamEffects.push(actionId);
    return { receipt: `effect-${downstreamEffects.length}` };
  });
  let attempts = 0;
  const step = createStep({
    id: "approval-and-effect",
    inputSchema: intent,
    resumeSchema: approval,
    suspendSchema: intent,
    outputSchema: z.object({ text: z.string() }),
    retries: 1,
    execute: async ({ inputData, resumeData, suspend }) => {
      if (!resumeData?.approved && attempts === 0) {
        await suspend(inputData);
        return;
      }
      attempts += 1;
      const text = await candidate.execute();
      if (attempts === 1) throw new Error("Injected interruption after the tool effect");
      return { text };
    },
  });
  const workflow = createWorkflow({
    id: "snapshot-fixture",
    inputSchema: intent,
    outputSchema: z.object({ text: z.string() }),
    retryConfig: { attempts: 1, delay: 0 },
  })
    .then(step)
    .commit();
  const storage = new InMemoryStore({ id: "snapshot-fixture" });
  const mastra = new Mastra({ workflows: { workflow }, storage, logger: false });
  const registered = mastra.getWorkflow("workflow");
  const started = await registered.createRun({ runId: "snapshot-fixture-run" });
  assert.equal((await started.start({ inputData })).status, "suspended");
  const persisted = await registered.getWorkflowRunById("snapshot-fixture-run");
  assert.equal(persisted.status, "suspended");
  const resumed = await registered.createRun({ runId: "snapshot-fixture-run" });
  const outcome = await resumed.resume({ step, resumeData: { approved: true } });
  assert.equal(outcome.status, "success");
  assert.deepEqual(downstreamEffects, ["fixture-action", "fixture-action"]);
  return {
    suspendedSnapshot: persisted.status,
    resumedStatus: outcome.status,
    postEffectFaults: 1,
    toolCalls: candidate.toolCalls,
    downstreamEffects,
  };
}

async function rakazoOwner() {
  const downstreamEffects = [];
  const receipts = new Map();
  const candidate = fixtureAgent((actionId) => {
    if (receipts.has(actionId)) return receipts.get(actionId);
    downstreamEffects.push(actionId);
    const result = { receipt: `effect-${downstreamEffects.length}` };
    receipts.set(actionId, result);
    return result;
  });
  async function attempt(interrupt) {
    await candidate.execute();
    if (interrupt) throw new Error("Injected interruption after the tool effect");
  }

  await assert.rejects(attempt(true), /Injected interruption/);
  await attempt(false);
  assert.deepEqual(downstreamEffects, ["fixture-action"]);
  assert.equal(candidate.toolCalls.length, 2);
  return {
    postEffectFaults: 1,
    toolCalls: candidate.toolCalls,
    downstreamEffects,
    storedReceipt: receipts.get(inputData.actionId),
    scope: "fixture idempotent effect sink and receipt; no Mastra workflow state",
  };
}

console.log(
  JSON.stringify(
    {
      experiment: "EXP-02",
      rakazoBaseline: "See the separate real Pi executor and checkpoint test command in README.md",
      mastraSnapshotOwner: await snapshotOwner(),
      rakazoSingleOwnerWithMastraCandidate: await rakazoOwner(),
    },
    null,
    2,
  ),
);
