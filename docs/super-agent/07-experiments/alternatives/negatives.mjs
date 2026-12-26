import assert from "node:assert/strict";
import { Mastra } from "@mastra/core/mastra";
import { InMemoryStore } from "@mastra/core/storage";
import { createStep, createWorkflow } from "@mastra/core/workflows";
import { z } from "zod";
import { cancel, runtimeObservations } from "./mastra.mjs";

export async function negatives() {
  const pause = createStep({
    id: "pause",
    inputSchema: z.boolean(),
    outputSchema: z.boolean(),
    suspendSchema: z.boolean(),
    resumeSchema: z.object({ ok: z.boolean() }),
    execute: async ({ inputData, suspend, resumeData }) =>
      resumeData?.ok ? inputData : suspend(inputData),
  });
  const graph = createWorkflow({ id: "pause", inputSchema: z.boolean(), outputSchema: z.boolean() })
    .then(pause)
    .commit();
  const app = new Mastra({
    logger: false,
    storage: new InMemoryStore({ id: "fixture" }),
    workflows: { graph },
  });
  const run = await app.getWorkflow("graph").createRun({ runId: "pause" });
  const paused = await run.start({ inputData: true });
  assert.equal(paused.status, "suspended");
  const resumed = await app.getWorkflow("graph").createRun({ runId: "pause" });
  let boolean;
  await assert.rejects(resumed.resume({ step: "pause", resumeData: { ok: true } }), (error) => {
    boolean = error.message;
    return error instanceof TypeError && boolean.includes("__workflow_meta");
  });
  const history = await runtimeObservations();
  const effects = history.trials
    .filter((row) => row.faultAfterTool)
    .map((row) => ({
      route: row.route,
      dedup: row.receiverDedup,
      writes: row.effects.length,
    }));
  assert.deepEqual(
    effects.map((item) => item.writes),
    [1, 2, 1, 1],
  );
  return {
    pause: paused.status,
    boolean,
    effects,
    race: await cancel("race"),
    wait: await cancel("wait"),
  };
}
