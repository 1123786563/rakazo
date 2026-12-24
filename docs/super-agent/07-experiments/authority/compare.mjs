import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { resolve } from "node:path";

const base = "16b0fdafb452cc99d1d1a88a6212f21c837873c0";
const B19 = "a6ca721901279e8490cd3f3168be79df5347b82d";
const E01 = "61ea66d23345ae96fb967e3466f37d9d9a2c6b9b";

import { fromWorkspace } from "../workspace.mjs";

const { toolEffectIdempotencyKey } = await fromWorkspace("@rakazo/core/node/approval-effect-key");
const { approvalEffectStatusSources } = await fromWorkspace("@rakazo/core");

import { deliveryKey } from "./delivery-key.ts";
import { chooseGoalSnapshot } from "./revision.ts";

const require = createRequire(resolve(process.argv[2], "package.json"));
const { Mastra } = require("@mastra/core/mastra");
const { InMemoryStore } = require("@mastra/core/storage");
const { createStep, createWorkflow } = require("@mastra/core/workflows");
const { createTool } = require("@mastra/core/tools");
const { z } = require("zod");
const version = require("./node_modules/@mastra/core/package.json").version;
assert.equal(version, "1.91.0");

const scope = ["local", "fixture", "space", "goal"];
const businessKey = (recipient = "recipient") => deliveryKey("goal", "1", recipient, "mail");
const key = businessKey();
const frozen = { key, digest: "v1", epoch: 1, fence: 1 };
const runKey = (run) => toolEffectIdempotencyKey(run, "send", { digest: frozen.digest });
assert.notEqual(runKey("r1"), runKey("r2"));
assert.equal(runKey("r1"), runKey("r1"));
assert.equal(approvalEffectStatusSources("completed").in.includes("uncertain"), false);

// 接收方替身按收到的键去重。请求数与外部实际落单数分别计量。
function receiver() {
  const receipts = new Map();
  let calls = 0,
    afterRevoke = 0;
  return {
    write(id, revoked) {
      ++calls;
      if (revoked) ++afterRevoke;
      if (!receipts.has(id)) receipts.set(id, { key: id, digest: "v1", ref: "accepted" });
      if (calls === 1) throw new Error("受理后丢回执");
      return receipts.get(id);
    },
    lookup: (id) => receipts.get(id),
    counts: () => ({ calls, effects: receipts.size, afterRevoke }),
  };
}

// 重排和撤销发生在第一次写入与步骤重试之间。对照组额外重查当前授权。
async function snapshot(stable, recheck = false) {
  const dest = receiver();
  let run = "r1",
    revoked = false;
  const input = z.object({ key: z.string() });
  const decision = z.object({ approved: z.literal(true) });
  const approved = input.extend(decision.shape);
  const approval = createStep({
    id: "approval",
    inputSchema: input,
    suspendSchema: input,
    resumeSchema: decision,
    outputSchema: approved,
    async execute({ inputData, resumeData, suspend }) {
      if (!resumeData?.approved) return suspend(inputData);
      return { ...inputData, approved: true };
    },
  });
  const send = createStep({
    id: "send",
    retries: 1,
    inputSchema: approved,
    outputSchema: z.string(),
    async execute({ inputData }) {
      assert.equal(inputData.approved, true);
      if (recheck && revoked) return "blocked";
      try {
        return dest.write(stable ? inputData.key : runKey(run), revoked).ref;
      } catch (error) {
        run = "r2";
        revoked = true;
        throw error;
      }
    },
  });
  const workflow = createWorkflow({
    id: "plan",
    inputSchema: input,
    outputSchema: z.string(),
    retryConfig: { attempts: 1, delay: 0 },
  })
    .then(approval)
    .then(send)
    .commit();
  const app = new Mastra({
    workflows: { workflow },
    storage: new InMemoryStore({ id: "local" }),
    logger: false,
  });
  const flow = app.getWorkflow("workflow");
  const options = { runId: "fixture" };
  const initial = await flow.createRun(options);
  assert.equal((await initial.start({ inputData: { key } })).status, "suspended");
  assert.equal((await flow.getWorkflowRunById(options.runId)).status, "suspended");
  const resumed = await flow.createRun(options);
  const result = await resumed.resume({ step: approval, resumeData: { approved: true } });
  assert.equal(result.status, "success");
  assert.equal(result.result, recheck ? "blocked" : "accepted");
  assert.deepEqual(dest.counts(), {
    calls: recheck ? 1 : 2,
    effects: stable || recheck ? 1 : 2,
    afterRevoke: recheck ? 0 : 1,
  });
  return { ...dest.counts(), workflow: result.status, decision: result.result };
}

// 受限混合只让 Mastra 提议动作。认领、撤销、查单和重连时序均为内存模型。
const proposal = createTool({
  id: "propose",
  description: "返回候选动作",
  inputSchema: z.object({
    key: z.string(),
    digest: z.string(),
    epoch: z.number(),
    fence: z.number(),
  }),
  execute: (input) => ({ ...input }),
});
async function singleOwner(hybrid, lookup) {
  const dest = receiver();
  let epoch = 1,
    fence = 1,
    revision = 8,
    outcome = "ready",
    revoked = false;
  const snapshot = () => ({ scope, revision: String(revision), revoked, outcome });
  function send(p) {
    if (p.key !== key || p.digest !== frozen.digest) return "conflict";
    if (revoked || p.epoch !== epoch || p.fence !== fence) return "denied";
    if (outcome !== "ready") return "reconcile";
    outcome = "inflight";
    try {
      dest.write(p.key, revoked);
    } catch (error) {
      assert.equal(error.message, "受理后丢回执");
      outcome = "uncertain";
      ++revision;
    }
    return outcome;
  }
  const plan = (p) => (hybrid ? proposal.execute(p) : p);
  assert.equal(send({ ...frozen, digest: "v2" }), "conflict");
  assert.equal(send({ ...frozen, key: businessKey("changed") }), "conflict");
  assert.equal(send({ ...frozen, epoch: 0 }), "denied");
  assert.equal(send(await plan(frozen)), "uncertain");
  const stale = snapshot();
  ++fence;
  assert.equal(send(frozen), "denied");
  const reordered = await plan({ ...frozen, key: businessKey(), fence });
  assert.equal(send(reordered), "reconcile");
  revoked = true;
  ++epoch;
  ++revision;
  assert.equal(send(reordered), "denied");
  const reconnected = snapshot();
  assert.equal(chooseGoalSnapshot(scope, stale, reconnected), "accept");
  assert.equal(chooseGoalSnapshot(scope, reconnected, stale), "discard");
  assert.equal(
    chooseGoalSnapshot(["local", "other", "space", "goal"], reconnected, stale),
    "clear",
  );
  function reconcile(receipt) {
    if (
      outcome !== "uncertain" ||
      receipt?.key !== key ||
      receipt.digest !== frozen.digest ||
      receipt.ref !== "accepted"
    )
      return;
    outcome = "accepted";
    ++revision;
  }
  reconcile({ key, digest: "v2", ref: "accepted" });
  assert.equal(snapshot().outcome, "uncertain");
  const receipt = lookup ? dest.lookup(key) : undefined;
  reconcile(receipt);
  reconcile(receipt);
  const latest = snapshot();
  const phone = chooseGoalSnapshot(scope, reconnected, latest) === "accept" ? latest : reconnected;
  assert.deepEqual(phone, {
    scope,
    revision: lookup ? "11" : "10",
    revoked: true,
    outcome: lookup ? "accepted" : "uncertain",
  });
  assert.equal(chooseGoalSnapshot(scope, phone, reconnected), "discard");
  assert.deepEqual(dest.counts(), { calls: 1, effects: 1, afterRevoke: 0 });
  return {
    ...dest.counts(),
    revoked: phone.revoked,
    onReconnect: reconnected.outcome,
    final: phone.outcome,
  };
}

console.log(
  JSON.stringify(
    {
      base,
      B19,
      E01,
      node: process.version,
      mastra: version,
      rakazo: await singleOwner(false, true),
      noLookup: await singleOwner(false, false),
      snapshotRunKey: await snapshot(false),
      snapshotStableKey: await snapshot(true),
      snapshotLiveCheck: await snapshot(true, true),
      restricted: await singleOwner(true, true),
      status: "PASS",
    },
    null,
    2,
  ),
);
