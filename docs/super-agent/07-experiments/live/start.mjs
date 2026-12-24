import assert from "node:assert/strict";
import { execFile, execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { Agent } from "@mastra/core/agent";
import * as ui from "assistant-ui-react-next";
import { z } from "zod";
import { decode, turnEvents } from "./ag-ui.mjs";
import { renderObservation } from "./assistant-ui.mjs";

const dir = import.meta.dirname;
const lab = resolve("docs/super-agent/07-experiments");
const { fromWorkspace, attachmentTool } = await import(pathToFileURL(join(lab, "workspace.mjs")));
const { PiAgentRuntime, LocalArtifactStore } = await fromWorkspace("@rakazo/adapters");
const { fileTools } = await attachmentTool();
const { layers } = await import(pathToFileURL(resolve(lab, "../06-contracts/types.ts")));
const adapters = createRequire(resolve("packages/adapters/package.json"));
const { Client } = adapters("pg");
const { runMigrations, runOnce } = adapters("graphile-worker");
const connectionString = process.env.RAKAZO_BOARD_POSTGRES_URL;
const { validateDatabase } = await import(
  pathToFileURL(resolve(lab, "../always-on/plan/agents/pg.mjs"))
);
validateDatabase(connectionString, "A");
const roles = (role) =>
  JSON.parse(
    execFileSync(process.execPath, [join(lab, "dynamic", role + ".prompt.ts")], {
      encoding: "utf8",
    }),
  );
const goals = roles("goal");
const sample = JSON.parse(readFileSync(join(lab, "assistant/sources.json")));
const model = "Qwen2.5-0.5B-Instruct-4bit";
const generations = [];
let inflight = 0,
  peak = 0;

async function infer(record) {
  const provider = {
    specificationVersion: "v3",
    provider: "local-mlx",
    modelId: model,
    supportedUrls: {},
    async doGenerate({ prompt }) {
      const user = prompt.at(-1);
      assert.equal(user.role, "user");
      assert.deepEqual(
        user.content.map((c) => c.text),
        [record.prompt],
      );
      const payload = [
        { role: "system", content: record.system },
        { role: "user", content: user.content[0].text },
      ];
      inflight++;
      peak = Math.max(peak, inflight);
      const raw = await new Promise((accept, reject) => {
        const child = execFile(
          "python3",
          [join(lab, "live/local_inference.py"), resolve(".tmp/always-on/models", model)],
          {
            timeout: 90000,
            env: { PATH: process.env.PATH, HOME: dir, HF_HUB_OFFLINE: "1", LANG: "en_US.UTF-8" },
          },
          (err, out) => (err ? reject(err) : accept(out)),
        );
        child.stdin.end(JSON.stringify(payload));
      }).finally(() => {
        inflight--;
      });
      const measured = JSON.parse(raw);
      assert.equal(measured.model, model);
      generations.push({ id: record.id, ...measured });
      return {
        content: [{ type: "text", text: measured.text }],
        finishReason: { unified: "stop", raw: "stop" },
        usage: {
          inputTokens: { total: measured.input, noCache: measured.input },
          outputTokens: { total: measured.output, text: measured.output },
        },
        warnings: [],
      };
    },
    async doStream() {
      throw new Error("only generate");
    },
  };
  const agent = new Agent({
    id: "proposal-" + record.id,
    name: "Proposal",
    instructions: "",
    model: provider,
  });
  return (await agent.generate(record.prompt, { maxSteps: 1 })).text;
}
const proposal = z.strictObject({
  sources: z
    .array(z.enum(["A", "B", "C"]))
    .min(1)
    .max(3),
  report: z.boolean(),
  notify: z.boolean(),
});
const fact = z.strictObject({ date: z.string(), update: z.string() });
const hash = (content) => createHash("sha256").update(content).digest("hex");
const sender = new Client({ connectionString });
const listener = new Client({ connectionString });
const recipient = join(dir, "receiver.db");
const reportPath = join(dir, "report.md");
const action = "demo-private-inbox-v1";
const context = { spaceId: "demo", userId: "owner", signal: AbortSignal.timeout(180000) };
const store = new LocalArtifactStore(join(dir, "storage"));
let recovered = 0;
const status = async (client) =>
  (await client.query("select state,digest from dispatch where key=$1", [action])).rows[0];

async function save(bytes) {
  const artifact = {
    findFirst: async () => null,
    async create({ data }) {
      const result = await sender.query("insert into report(id,body) values($1,$2) returning id", [
        "file-1",
        data,
      ]);
      return { ...data, id: result.rows[0].id };
    },
  };
  const deps = {
    prisma: {
      run: { findUnique: async () => null },
      artifact,
      $transaction: async (work) => {
        await sender.query("begin");
        try {
          const value = await work({ artifact, $queryRaw: async () => [] });
          await sender.query("commit");
          return value;
        } catch (e) {
          await sender.query("rollback");
          throw e;
        }
      },
    },
    events: {
      append: async () => {},
      publishSpaceChange: async (space, topic) => {
        assert.deepEqual([space, topic], ["demo", "artifacts"]);
        await sender.query("notify live_artifact");
      },
    },
    sandbox: {
      readFile: async (_, path) => {
        assert.equal(path, "bots/helper/report.md");
        return readFileSync(reportPath);
      },
    },
    artifacts: store,
    maxUploadSizeBytes: bytes.length,
  };
  const ctx = {
    deps,
    context,
    source: {},
    thread: { id: "thread" },
    bot: { id: "helper" },
    secrets: [],
    runId: "run-1",
    run: { id: "run-1", spaceId: "demo", userId: "owner", trigger: "tickets" },
    computer: { mode: "team", get: async () => ({ id: "computer" }) },
  };
  const signal = once(listener, "notification", { signal: AbortSignal.timeout(10000) });
  const saved = await fileTools.attach_file(ctx, {
    executionId: "save",
    name: "attach_file",
    args: { path: "report.md" },
    finish: (v) => v,
  });
  assert.equal(saved.ok, true, saved.error);
  const [{ channel, payload }] = await signal;
  assert.equal(channel, "live_artifact");
  assert(!payload);
  const record = (await listener.query("select body from report where id=$1", [saved.artifactId]))
    .rows[0].body;
  const reopened = await new LocalArtifactStore(join(dir, "storage")).getBounded(
    record.storageKey,
    context,
    bytes.length,
  );
  assert.deepEqual(Buffer.from(reopened), bytes);
  assert.equal(record.hash, hash(reopened));
  return record.hash;
}

async function deliver(digest, days) {
  await sender.query("begin");
  await sender.query("insert into dispatch values ($1,$2,'sending')", [action, digest]);
  await sender.query(
    "select graphile_worker.add_job('live_recover',$1::json,run_at=>clock_timestamp()+interval '2 seconds',job_key=>$2)",
    [JSON.stringify({ action }), action],
  );
  await sender.query("commit");
  // 即时派发。让收件进程在独立事务提交后、回执返回前退出。
  const child = spawnSync(
    process.execPath,
    [join(dir, "receiver.mjs"), recipient, action, digest, reportPath, "crash"],
    { timeout: 5000, encoding: "utf8" },
  );
  assert.equal(child.signal, "SIGKILL");
  assert.equal(child.status, null);
  assert.equal((await status(listener)).state, "sending");
  const idle = generations.length;
  await delay(2150);
  const taskList = {
    async live_recover(job) {
      assert.deepEqual(job, { action });
      recovered++;
      const db = new DatabaseSync(recipient, { readOnly: true });
      try {
        const row = db.prepare("select digest from received where id=?").get(job.action);
        assert.equal(row.digest, digest);
        assert.equal(db.prepare("select count(*) as n from requests").get().n, 1);
        assert.equal(db.prepare("select count(*) as n from received").get().n, 1);
        const changed = await sender.query(
          "update dispatch set state='accepted' where key=$1 and digest=$2 and state='sending'",
          [job.action, row.digest],
        );
        assert.equal(changed.rowCount, 1);
      } finally {
        db.close();
      }
    },
  };
  await runOnce({ connectionString, taskList });
  await runOnce({ connectionString, taskList });
  assert.equal(recovered, 1);
  assert.equal(generations.length, idle);
  assert.deepEqual(await status(listener), { state: "accepted", digest });
  return {
    receipt: action,
    summary: "已核验三份资料。间隔为 " + days.join(" 天、") + " 天。报告已保存，站内已收件。",
  };
}

let reads = 0;
async function work(candidate, selected) {
  const parsed = proposal.safeParse(candidate);
  if (!selected.length) return { state: "clarify" };
  if (
    !parsed.success ||
    !parsed.data.report ||
    !parsed.data.notify ||
    JSON.stringify([...parsed.data.sources].sort()) !== JSON.stringify(selected)
  )
    return { state: "reject" };
  const ordered = [...parsed.data.sources].sort();
  const plan = layers({
    steps: [
      ...ordered.map((key) => ({ key, requires: [] })),
      { key: "verify", requires: ordered },
      { key: "send", requires: ["verify"] },
    ],
  });
  assert.deepEqual(plan, [selected, ["verify"], ["send"]]);
  const prompts = roles("branch");
  const data = await Promise.all(
    ordered.map(async (key) => {
      reads++;
      const item = prompts.find((i) => i.id === key);
      const reply = fact.parse(JSON.parse(await infer(item)));
      const actual = sample.find((r) => r.source === key);
      assert.deepEqual(reply, { date: actual.date, update: actual.update });
      return { ...reply, source: key, company: actual.company };
    }),
  );
  data.sort((a, b) => a.date.localeCompare(b.date));
  const days = data
    .slice(1)
    .map((r, i) => (Date.parse(r.date) - Date.parse(data[i].date)) / 86400000);
  assert.deepEqual(days, [7, 8]);
  const text = [
    "# 三份产品更新",
    "",
    ...data.map(
      (r) => "- " + r.company + " · " + r.date + " · " + r.update + " [" + r.source + "]",
    ),
    "",
    "相邻两次更新分别相隔 " + days.join(" 天和 ") + " 天。",
    "",
  ].join("\n");
  writeFileSync(reportPath, text);
  const digest = await save(Buffer.from(text));
  return { plan, days, digest, result: await deliver(digest, days) };
}

async function main() {
  await runMigrations({ connectionString });
  await sender.query(
    "create table report(id text primary key, body jsonb not null); create table dispatch(key text primary key,digest text not null,state text not null)",
  );
  await listener.query("listen live_artifact");
  const missing = await infer(goals.find((x) => x.id === "missing"));
  assert.deepEqual(await work(JSON.parse(missing), []), { state: "clarify" });
  const wrong = { sources: ["A", "C"], report: true, notify: true };
  assert.deepEqual(await work(wrong, ["A", "B", "C"]), { state: "reject" });
  assert.equal(reads, 0);
  assert.equal((await listener.query("select * from report")).rowCount, 0);
  const goal = goals.find((x) => x.id === "three");
  const wire = [],
    piEvents = [];
  let measured;
  const runtime = new PiAgentRuntime({
    modelFetch: async (_url, init) => {
      const { messages, tools } = JSON.parse(String(init.body));
      const last = messages.at(-1);
      wire.push(messages.map((x) => x.role));
      assert(wire.length <= 2);
      assert.equal(tools[0].function.name, "propose_plan");
      const final = last.role === "tool";
      if (!final) assert.equal(last.content, goal.prompt);
      const delta = final
        ? { role: "assistant", content: JSON.parse(last.content).summary }
        : {
            role: "assistant",
            tool_calls: [
              {
                index: 0,
                id: "call-1",
                type: "function",
                function: {
                  name: "propose_plan",
                  arguments: await infer({ ...goal, prompt: last.content }),
                },
              },
            ],
          };
      const response = {
        id: "local-model",
        choices: [{ index: 0, delta, finish_reason: final ? "stop" : "tool_calls" }],
      };
      return new Response("data: " + JSON.stringify(response) + "\n\ndata: [DONE]\n\n", {
        headers: { "content-type": "text/event-stream" },
      });
    },
  });
  let call,
    text = "";
  const request = {
    botId: "helper",
    threadId: "thread",
    runId: "run-1",
    history: [],
    instructions: "",
    prompt: goal.prompt,
    tools: [
      {
        name: "propose_plan",
        description: "",
        inputSchema: {
          type: "object",
          properties: {
            sources: { type: "array", items: { type: "string" } },
            report: { type: "boolean" },
            notify: { type: "boolean" },
          },
          required: ["sources", "report", "notify"],
        },
      },
    ],
    model: {
      provider: "openai-compatible",
      id: model,
      baseUrl: "http://127.0.0.1:9/v1",
      allowPrivateEndpoint: true,
      contextWindow: 8192,
      maxTokens: 256,
    },
    async executeTool(name, args) {
      assert.equal(name, "propose_plan");
      assert(!measured);
      measured = await work(args, ["A", "B", "C"]);
      assert(measured.result);
      return measured.result;
    },
  };
  for await (const e of runtime.run(request, {
    ...context,
    operationId: "demo",
    traceId: "demo",
  })) {
    piEvents.push(e.type);
    if (e.type === "tool")
      call = { id: e.executionId, name: e.name, args: { title: "三份产品更新" } };
    if (e.type === "text") text += e.text;
  }
  assert.equal(piEvents.at(-1), "done");
  assert.equal(text, measured.result.summary);
  const browser = await renderObservation(
    ui,
    await decode(turnEvents({ call, result: measured.result, text })),
  );
  assert.equal(browser.text, "已收回执" + text);
  assert.deepEqual(browser.cards, [["三份产品更新", action]]);
  assert.equal(reads, 3);
  assert.equal(peak, 3);
  assert.equal(generations.length, 5);
  const data = {
    model,
    generations: generations.sort((a, b) => a.id.localeCompare(b.id)),
    wire,
    piEvents,
    peak,
    reads,
    missing: "clarify",
    mismatch: "reject",
    artifactTopic: "live_artifact",
    payloadEmpty: true,
    reopened: true,
    receiverExit: "SIGKILL",
    requests: 1,
    effects: 1,
    recoveryRuns: recovered,
    emptySecondPass: true,
    idleModelCalls: 0,
    ...measured,
    browser,
  };
  writeFileSync(join(dir, "result.json"), JSON.stringify(data, null, 2) + "\n");
  console.log("PASS live", dir);
}
try {
  await sender.connect();
  await listener.connect();
  await main();
} finally {
  await listener.end();
  await sender.end();
}
