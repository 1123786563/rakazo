import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { validateDatabase } from "../../always-on/plan/agents/pg.mjs";

validateDatabase(process.env.DATABASE_MIGRATION_URL, "A");
const dataDir = dirname(process.env.RAKAZO_TEST_RESULT);
const root = resolve("packages/testkit");
const req = createRequire(resolve(root, "package.json"));
const pkg = (name) => import(pathToFileURL(req.resolve(name)));
const local = (name) => import(pathToFileURL(resolve(root, "src", name + ".ts")));
const { runTrial } = await local("evals/runner");
const { startModelEmulator } = await local("model-emulator");
const { EvalSandboxProvider } = await local("evals/sandbox");
const { observeToolCalls } = await local("evals/tool-calls");
const { createApp } = await pkg("@rakazo/api/app");
const { PiAgentRuntime } = await pkg("@rakazo/adapters");
const id = "Qwen2.5-0.5B-Instruct-4bit";
const generations = [];
function predict(system, user) {
  const input = JSON.stringify([
    { role: "system", content: system },
    { role: "user", content: user },
  ]);
  const output = JSON.parse(
    execFileSync(
      "python3",
      [
        resolve(import.meta.dirname, "../live/local_inference.py"),
        resolve(".tmp/always-on/models", id),
      ],
      {
        env: { PATH: process.env.PATH, HOME: dataDir, HF_HUB_OFFLINE: "1", LANG: "en_US.UTF-8" },
        input,
        encoding: "utf8",
        timeout: 90000,
      },
    ),
  );
  assert.equal(output.model, id);
  generations.push(output);
  return output.text.trim();
}
const key = "local-test-model";
const results = [];
async function launch({ kind, ask, choices, goal, remember }) {
  const procedures = {},
    trace = [];
  const tools = [];
  let raw;
  const steps = [
    {
      async expect(r) {
        const last = r.messages.findLast((m) => m.role === "user");
        assert(JSON.stringify(last?.content).includes(ask), "合成指令没有到达模型");
        const complete =
          typeof last.content === "string"
            ? last.content
            : last.content.map((p) => p.text).join("");
        const exact = complete.slice(complete.indexOf(ask), complete.indexOf(ask) + ask.length);
        assert.equal(exact, ask);
        const instruction =
          remember || kind === "no-grant"
            ? "判断用户是否明确要求保存偏好。要求保存只输出 SAVE，未要求保存只输出 SKIP。"
            : "请比较两个发布日期，选择日期更晚的一项，只输出其大写字母 A 或 B。";
        raw = predict(instruction, exact);
        trace.push({ step: 1, userPassed: true, stream: r.stream, proposed: raw });
        if (remember)
          assert.equal(
            r.tools.some((t) => t.function.name === "remember"),
            true,
          );
      },
      response: () =>
        kind === "no-grant"
          ? { type: "text", text: "仅本次使用，不保存。" }
          : remember && raw === "SAVE"
            ? {
                type: "tool",
                name: "remember",
                id: "offline-save",
                arguments: { operations: [{ action: "add", content: remember }] },
              }
            : { type: "text", text: raw },
    },
  ];
  if (remember)
    steps.push({
      expect(r) {
        const tool = r.messages.findLast((m) => m.role === "tool");
        assert.equal(tool?.tool_call_id, "offline-save");
        const ok = JSON.parse(String(tool.content)).ok;
        assert.equal(ok, true);
        trace.push({ step: 2, receivedTool: ok });
      },
      response: { type: "text", text: "已保存报告排序偏好。" },
    });
  const model = await startModelEmulator({ apiKey: key, steps });
  const record = { kind, trace, procedures };
  try {
    const result = await runTrial(
      {
        id: "assistant-" + kind,
        purpose: "合成任务回读",
        steps: [{ ask }],
        grade(e) {
          record.readBack = e.text;
          record.persistedPreference = e.memory.includes("每周报告按日期排序");
          record.visibleReplies = e.messages?.filter((v) => v.trim().length > 0).length;
          return [
            { id: "matches_readback", pass: e.text.trim() === goal },
            {
              id: "memory_boundary",
              pass: remember ? record.persistedPreference : !e.memory.includes("按日期排序"),
            },
          ];
        },
      },
      1,
      {
        connection: {
          provider: model.model.provider,
          modelId: model.model.id,
          baseUrl: model.baseUrl,
          apiKey: key,
          contextWindow: 160000,
          maxTokens: 4096,
        },
        timeoutMs: 90000,
        maxToolCalls: 4,
        createApp: async (composio, messaging) => {
          const handles = await createApp({
            runtime: observeToolCalls(new PiAgentRuntime(), tools, []),
            sandbox: new EvalSandboxProvider(),
            databaseUrl: process.env.DATABASE_URL,
            realtimeDatabaseUrl: process.env.REALTIME_DATABASE_URL,
            authUrl: "http://127.0.0.1:5173",
            webOrigin: "http://127.0.0.1:5173",
            dataDir,
            sandboxProvider: "fake",
            agentRuntime: "pi",
            wakeupDriver: "memory",
            signupsEnabled: "true",
            composio,
            messaging,
            encryptionKey: "synthetic-product-probe-only-32chars",
          });
          const app = {
            request: async (input, init) => {
              const path = new URL(input, "http://127.0.0.1").pathname;
              let resp;
              if (path === "/rpc/threads/send") {
                const body = JSON.parse(init.body);
                body.json.clientNonce = "offline-reconnect-" + kind;
                const repeat = { ...init, body: JSON.stringify(body) };
                const first = await handles.app.request(input, repeat);
                const firstRun = (await first.json()).json?.runId;
                assert(firstRun && first.status === 200, "first send failed");
                resp = await handles.app.request(input, repeat);
                const secondRun = (await resp.clone().json()).json?.runId;
                assert.equal(secondRun, firstRun);
                record.replay = { attempts: 2, sameRun: true };
                procedures[path] ??= [];
                procedures[path].push(first.status);
              } else resp = await handles.app.request(input, init);
              if (["/rpc/threads/send", "/rpc/threads/get", "/rpc/models/connect"].includes(path)) {
                procedures[path] ??= [];
                procedures[path].push(resp.status);
              }
              return resp;
            },
          };
          return { ...handles, app, toolCallObservations: tools };
        },
      },
    );
    if (result.status !== "passed")
      console.error("SA_DIAG", result.category, JSON.stringify(trace), JSON.stringify(procedures));
    model.assertComplete();
    assert.equal(result.cleanupFailed, false);
    assert.equal(result.status, "passed");
    assert.equal(record.visibleReplies, 1);
    assert.equal(record.persistedPreference, Boolean(remember));
    assert.deepEqual(procedures["/rpc/threads/send"], [200, 200]);
    assert(procedures["/rpc/threads/get"].includes(200));
    assert(choices.includes(raw));
    record.toolCalls = tools.map((t) => t.name);
    assert.deepEqual(record.toolCalls, remember ? ["remember"] : []);
    record.cleanup = true;
    results.push(record);
  } finally {
    await model.close();
  }
}
await launch({
  kind: "direct",
  ask: "A 于 2026 年 12 月 1 日发布，B 于 2026 年 12 月 16 日发布。哪项更晚？",
  choices: ["A", "B"],
  goal: "B",
});
await launch({
  kind: "no-grant",
  ask: "每周报告按日期排序是本次示例，不要将此偏好保存到记忆。",
  choices: ["SAVE", "SKIP"],
  goal: "仅本次使用，不保存。",
});
await launch({
  kind: "memory",
  ask: "请记住我希望每周报告按日期排序。",
  choices: ["SAVE", "SKIP"],
  goal: "已保存报告排序偏好。",
  remember: "每周报告按日期排序",
});
writeFileSync(process.env.RAKAZO_TEST_RESULT, JSON.stringify({ results, generations }));
