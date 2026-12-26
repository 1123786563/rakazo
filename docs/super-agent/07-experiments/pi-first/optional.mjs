// 显式运行的兼容实验。普通验收不导入这个文件。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { invoke } from "../../05-contracts/enterprise.ts";
import { fixture } from "./fixture.mjs";

const folder = resolve(process.argv[2] ?? ".tmp/sa-audit/bridge");
const read = (name) => readFileSync(resolve(folder, name));
assert.deepEqual(
  read("package-lock.json"),
  readFileSync(new URL("../bridge/package-lock.json", import.meta.url)),
);
const sdk = JSON.parse(read("node_modules/@mastra/core/package.json")).version;
assert.equal(sdk, "1.91.0");
const req = createRequire(resolve(folder, "package.json"));
const imported = (name) => import(pathToFileURL(req.resolve(name)));
let agentLoads = 0,
  workflowLoads = 0;
const events = [];
const binding = {
  async agent() {
    agentLoads++;
    const { Agent } = await imported("@mastra/core/agent");
    const a = new Agent({
      id: "enterprise-reader",
      name: "Reader",
      instructions: "",
      model: {
        specificationVersion: "v3",
        provider: "offline",
        modelId: "fixture",
        supportedUrls: {},
        async doGenerate({ prompt }) {
          const refs = JSON.parse(prompt.at(-1).content[0].text);
          assert.deepEqual(refs, ["a", "b"]);
          return {
            content: [{ type: "text", text: JSON.stringify({ refs }) }],
            finishReason: { unified: "stop", raw: "stop" },
            warnings: [],
            usage: { inputTokens: { total: 10 }, outputTokens: { total: 5 } },
          };
        },
        async doStream() {
          throw Error("stream disallowed");
        },
      },
    });
    return {
      async propose(request, signal) {
        const data = await a.generate(JSON.stringify(request.inputRefs), {
          maxSteps: 1,
          abortSignal: signal,
        });
        assert.equal(data.toolCalls.length, 0);
        return {
          ...instances.get(request.instanceRef).output,
          sourceRefs: JSON.parse(data.text).refs,
        };
      },
    };
  },
  async workflow() {
    workflowLoads++;
    const { Mastra } = await imported("@mastra/core/mastra");
    const { InMemoryStore } = await imported("@mastra/core/storage");
    const { createStep, createWorkflow } = await imported("@mastra/core/workflows");
    const { RequestContext } = await imported("@mastra/core/request-context");
    const { z } = await imported("zod");
    const input = z.object({ instanceRef: z.string() });
    const step = createStep({
      id: "manager",
      inputSchema: input,
      outputSchema: z.boolean(),
      suspendSchema: input,
      resumeSchema: z.object({ approve: z.boolean() }),
      async execute({ inputData, resumeData, requestContext, suspend }) {
        if (!resumeData) return suspend(inputData);
        assert.equal(requestContext.get("principal"), "current-reviewer");
        return resumeData.approve;
      },
    });
    const graph = createWorkflow({
      id: "enterprise-fixture",
      inputSchema: input,
      outputSchema: z.boolean(),
    })
      .then(step)
      .commit();
    const engine = new Mastra({
      logger: false,
      storage: new InMemoryStore({ id: "storage" }),
      workflows: { graph },
    }).getWorkflow("graph");
    const waiting = (instanceRef) => ({
      kind: "waiting",
      instanceRef,
      checkpoint: instances.get(instanceRef).checkpoint,
    });
    const run = async (runId) => engine.createRun({ runId });
    return {
      async start({ instanceRef }, signal) {
        signal.throwIfAborted();
        const result = await (await run(instanceRef)).start({ inputData: { instanceRef } });
        assert.equal(result.status, "suspended");
        assert.equal(result.suspendPayload.manager.instanceRef, instanceRef);
        return waiting(instanceRef);
      },
      async inspect({ instanceRef }) {
        const s = await engine.getWorkflowRunById(instanceRef);
        events.push([instanceRef, "status", s.status]);
        if (s.status === "suspended") return waiting(instanceRef);
        if (s.status === "canceled") return { kind: "cancelled", instanceRef };
        if (s.status === "success")
          return s.result === true
            ? instances.get(instanceRef).output
            : { kind: "failed", code: "DENIED", instanceRef };
        return { kind: "uncertain", instanceRef };
      },
      async resume({ instanceRef, checkpoint, decision }, signal) {
        signal.throwIfAborted();
        const requestContext = new RequestContext();
        requestContext.set("principal", "current-reviewer");
        const result = await (await run(instanceRef)).resume({
          step: checkpoint.stepRef,
          resumeData: { approve: decision === "approve" },
          requestContext,
        });
        assert.equal(result.status, "success");
        assert.equal(result.result, decision === "approve");
        return result.result
          ? instances.get(instanceRef).output
          : { kind: "failed", code: "DENIED", instanceRef };
      },
      async cancel({ instanceRef }) {
        await (await run(instanceRef)).cancel();
        return this.inspect({ instanceRef });
      },
    };
  },
};
let handle;
const registry = { agent: binding.agent, workflow: () => (handle ??= binding.workflow()) };
const instances = new Map(
  ["agent", "approve", "deny", "cancel"].map((id) => [id, fixture(registry, id)]),
);
async function ask(id, op, expected) {
  const fx = instances.get(id);
  const command = fx.command(op);
  const result = await invoke(fx.pin, command, () => fx.permit, AbortSignal.timeout(15000));
  assert.equal(result.ok ? result.value.kind : result.code, expected, JSON.stringify(result));
  assert.equal(result.value.instanceRef, id);
  if (expected === "waiting") assert.deepEqual(result.value.checkpoint, fx.checkpoint);
  if (expected === "failed") assert.equal(result.value.code, "DENIED");
  events.push([id, op, expected]);
}
await ask("agent", "propose", "candidate");
assert.equal(workflowLoads, 0);
for (const id of ["approve", "deny", "cancel"]) {
  await ask(id, "start", "waiting");
  await ask(id, "inspect", "waiting");
}
// 同一工作流定义下同时保留三个待审实例。先拒绝一个，再取消另一个，最后批准剩下的实例。
instances.get("deny").permit.resume.decision = "deny";
await ask("deny", "resume", "failed");
await ask("approve", "inspect", "waiting");
await ask("cancel", "cancel", "cancelled");
await ask("approve", "resume", "candidate");
await ask("deny", "inspect", "failed");
await ask("approve", "inspect", "candidate");
await ask("cancel", "inspect", "cancelled");
assert.equal(agentLoads, 1);
assert.equal(workflowLoads, 1);
console.log(
  JSON.stringify(
    {
      sdk,
      agentLoads,
      workflowLoads,
      events,
      model: "fixture",
      storage: "memory",
      production: "NOT_VERIFIED",
    },
    null,
    2,
  ),
);
