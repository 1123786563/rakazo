import assert from "node:assert/strict";
import { Agent } from "@mastra/core/agent";
import { Mastra } from "@mastra/core/mastra";
import { InMemoryStore } from "@mastra/core/storage";
import { createTool } from "@mastra/core/tools";
import { createStep, createWorkflow } from "@mastra/core/workflows";
import { z } from "zod";

// 只替换模型的 v3 传输。第二步从 Mastra 回送的工具结果取正文。
function model({ file, fail, trace }) {
  return {
    specificationVersion: "v3",
    provider: "fixture",
    modelId: "offline",
    supportedUrls: {},
    async doGenerate() {
      throw new Error("stream required");
    },
    async doStream({ prompt }) {
      trace.prompts.push(prompt.map((m) => m.role));
      const last = prompt.at(-1);
      const call = file && last.role !== "tool";
      const input = JSON.stringify({ fileId: file?.id, title: file?.name });
      const parts = [];
      if (call) {
        parts.push(
          { type: "tool-input-start", id: "c1", toolName: "intervals" },
          { type: "tool-input-delta", id: "c1", delta: input },
          { type: "tool-input-end", id: "c1" },
          { type: "tool-call", toolName: "intervals", toolCallId: "c1", input },
        );
      } else {
        const text = file ? last.content[0].output.value.summary : "请提供三个日期。";
        parts.push(
          { type: "text-start", id: "text" },
          { type: "text-delta", id: "text", delta: text.slice(0, 3) },
        );
        if (fail) parts.push({ type: "error", error: new Error("fixture-model-error") });
        else
          parts.push(
            { type: "text-delta", id: "text", delta: text.slice(3) },
            { type: "text-end", id: "text" },
          );
      }
      return {
        stream: ReadableStream.from([
          { type: "stream-start", warnings: [] },
          ...parts,
          {
            type: "finish",
            finishReason: { unified: call ? "tool-calls" : fail ? "error" : "stop" },
            usage: { inputTokens: { total: 1, noCache: 1 }, outputTokens: { total: 1, text: 1 } },
          },
        ]),
      };
    },
  };
}

export function approval() {
  const schema = z.strictObject({ id: z.string(), name: z.string() });
  const approve = createStep({
    id: "check",
    inputSchema: schema,
    outputSchema: schema,
    suspendSchema: schema,
    resumeSchema: z.strictObject({ approved: z.literal(true) }),
    execute: async ({ inputData, resumeData, suspend }) =>
      resumeData?.approved ? inputData : suspend(inputData),
  });
  const flow = createWorkflow({ id: "read", inputSchema: schema, outputSchema: schema })
    .then(approve)
    .commit();
  const workflow = new Mastra({
    workflows: { flow },
    storage: new InMemoryStore({ id: "probe" }),
    logger: false,
  }).getWorkflow("flow");
  return async (file, decision) => {
    const run = await workflow.createRun({ runId: "read-file" });
    if (!decision) {
      const paused = await run.start({ inputData: file });
      assert.equal(paused.status, "suspended");
      return { status: paused.status, file: paused.suspendPayload.check };
    }
    const resumed = await run.resume({ step: approve, resumeData: decision });
    assert.equal(resumed.status, "success");
    return { status: resumed.status, file: resumed.result };
  };
}

export async function stream({ runId, prompt, file, bytes, fail, trace, publish }) {
  const intervals = createTool({
    id: "intervals",
    description: "",
    inputSchema: z.strictObject({ fileId: z.string(), title: z.string() }),
    outputSchema: z.strictObject({ receipt: z.string(), summary: z.string(), rows: z.number() }),
    async execute({ fileId, title }) {
      assert.deepEqual({ id: fileId, name: title }, file);
      const dates = bytes
        .toString()
        .trim()
        .split("\n")
        .map((day) => Date.parse(day));
      const gaps = dates.slice(1).map((day, i) => (day - dates[i]) / 86400000);
      const receipt = `ack-${trace.executions.length + 1}`;
      trace.executions.push({ title, gaps, receipt });
      return { receipt, summary: `相隔 ${gaps.join(" 天和 ")} 天。`, rows: dates.length };
    },
  });
  const agent = new Agent({
    id: "probe",
    name: "Probe",
    instructions: "",
    tools: file ? { intervals } : {},
    model: model({ file, fail, trace }),
  });
  const runtime = new Mastra({ agents: { agent }, logger: false });
  const output = await runtime
    .getAgent("agent")
    .stream(prompt, { runId, maxSteps: 2, maxRetries: 0 });
  let failed = false;
  let text = "";
  const parts = [];
  trace.mastra.push(parts);
  for await (const part of output.fullStream) {
    assert.equal(part.runId, runId);
    const p = part.payload;
    // 保留来源次序和相关字段。剔除 SDK 随机号、时间、堆栈和内部工具参数。
    parts.push({
      type: part.type,
      reason: p.stepResult?.reason,
      toolCallId: p.toolCallId,
      toolName: p.toolName,
      title: p.args?.title,
      result: p.result,
      text: p.text,
      error: p.error?.message,
    });
    if (failed) continue;
    switch (part.type) {
      case "start":
        await publish({ kind: "started" });
        break;
      case "tool-call":
        await publish({ kind: "called", id: p.toolCallId, name: p.toolName, title: p.args.title });
        break;
      case "tool-result":
        await publish({ kind: "returned", id: p.toolCallId, result: p.result });
        break;
      case "text-start":
        await publish({ kind: "writing" });
        break;
      case "text-delta":
        text += p.text;
        await publish({ kind: "fragment", text: p.text });
        break;
      case "text-end":
        await publish({ kind: "written" });
        break;
      case "error":
        failed = true;
        await publish({ kind: "failed", code: "MODEL_FAILED", text });
        break;
      case "finish":
        assert.equal(p.stepResult.reason, "stop");
        assert.equal(text, p.output.text);
        await publish({ kind: "answered", text });
        break;
    }
  }
}
