import assert from "node:assert/strict";
import { deserialize, serialize } from "node:v8";
import { Mastra } from "@mastra/core/mastra";
import { InMemoryDB, MastraCompositeStore, WorkflowsInMemory } from "@mastra/core/storage";
import { createStep, createWorkflow } from "@mastra/core/workflows";
import { z } from "zod";

// Single writer. Preserve v1 snapshot types and flush before returning to the SDK.
function snapshotStore(db) {
  const memory = new InMemoryDB();
  const saved = db.prepare("SELECT data FROM snapshot WHERE id=1").get();
  if (saved) {
    for (const [key, row] of deserialize(saved.data)) memory.workflows.set(key, row);
  }
  const workflows = new WorkflowsInMemory({ db: memory });
  const persist = db.prepare(
    "INSERT INTO snapshot VALUES(1,?,?,1) ON CONFLICT(id) DO UPDATE SET data=excluded.data,status=excluded.status,writes=writes+1",
  );
  for (const method of [
    "persistWorkflowSnapshot",
    "updateWorkflowResults",
    "updateWorkflowState",
  ]) {
    const original = workflows[method].bind(workflows);
    workflows[method] = async (args) => {
      const result = await original(args);
      const current = await workflows.loadWorkflowSnapshot(args);
      persist.run(serialize(memory.workflows), current.status);
      return result;
    };
  }
  return new MastraCompositeStore({ id: "local", domains: { workflows } });
}

export async function workflow({ keys, work, ledger, durable, killPaused }) {
  const ids = z.array(z.string());
  const read = (key) =>
    createStep({
      id: `read-${key}`,
      inputSchema: ids,
      outputSchema: z.boolean(),
      retries: 1,
      execute: async ({ inputData, abortSignal }) => {
        assert(inputData.includes(key));
        ledger.record(`step:${key}`);
        return work(key, abortSignal);
      },
    });
  const join = createStep({
    id: "join",
    inputSchema: z.record(z.string(), z.boolean()),
    outputSchema: z.boolean(),
    execute: async ({ inputData }) => {
      const available = keys.every((k) => inputData[`read-${k}`]);
      ledger.record(available ? "join" : "gap");
      return available;
    },
  });
  let graph = createWorkflow({
    id: "collect",
    inputSchema: ids,
    outputSchema: z.boolean(),
    options: { storageVersion: 1 },
    retryConfig: { attempts: 1, delay: 0 },
  })
    .parallel(keys.map(read))
    .then(join);
  if (durable) {
    graph = graph.then(
      createStep({
        id: "review",
        inputSchema: z.boolean(),
        outputSchema: z.boolean(),
        suspendSchema: z.object({ ready: z.boolean() }),
        resumeSchema: z.object({ ok: z.boolean() }),
        execute: async ({ inputData, suspend, resumeData }) =>
          resumeData?.ok ? inputData : suspend({ ready: inputData }),
      }),
    );
  }
  const registered = new Mastra({
    logger: false,
    storage: snapshotStore(ledger.db),
    workflows: { collect: graph.commit() },
  }).getWorkflow("collect");
  const id = "attempt";
  const prior = (await registered.getWorkflowRunById(id))?.status;
  if (prior === "success") {
    ledger.record("recheck");
    return keys.every(ledger.load);
  }
  const run = await registered.createRun({ runId: id });
  let result;
  if (prior === "running") {
    ledger.record("restart");
    result = await run.restart();
  } else if (prior === "suspended") {
    result = { status: prior };
  } else {
    assert.equal(prior, undefined);
    result = await run.start({ inputData: keys });
  }
  if (result.status === "suspended") {
    assert(durable);
    assert.equal((await registered.getWorkflowRunById(id)).status, "suspended");
    ledger.record("suspended");
    if (killPaused) process.kill(process.pid, "SIGKILL");
    const active = await registered.createRun({ runId: id });
    result = await active.resume({ step: "review", resumeData: { ok: true } });
    ledger.record("resumed");
  }
  if (result.status !== "success") throw result.error || Error(result.status);
  assert.equal((await registered.getWorkflowRunById(id)).status, "success");
  return result.result;
}
