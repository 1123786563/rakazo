import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";
import { cases, prompts } from "../handoff/partition/cases.prompt.ts";

const api = createRequire(new URL("../../../../apps/api/package.json", import.meta.url));
const { PiAgentRuntime } = await import(pathToFileURL(api.resolve("@rakazo/adapters")));
const requireBridge = createRequire(resolve(".tmp/sa-audit/bridge/package.json"));
const { Agent } = await import(pathToFileURL(requireBridge.resolve("@mastra/core/agent")));
const id = "Qwen3-4B-Instruct-2507-4bit";
const child = spawn(
  "python3",
  [resolve(import.meta.dirname, "../product/inference.py"), resolve(".tmp/sa-audit/open", id)],
  { stdio: ["pipe", "pipe", "inherit"] },
);
const done = once(child, "exit");
const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
async function read() {
  const row = await lines.next();
  assert(!row.done, "MLX worker closed");
  return JSON.parse(row.value);
}

const expected = {
  original: "甲乙丙",
  reverse: "甲乙丙",
  renamed: "甲乙丙",
  precise: "甲丙",
  negative: "乙丙",
  one: "乙",
  change: "丙甲",
  english: "甲乙丙丁",
  subset: "甲丁乙",
  unnamed: null,
  missing: null,
  denied: null,
};
const rows = [];
try {
  const model = await read();
  for (const [index, [key, facts]] of Object.entries(cases).entries()) {
    const prompt = JSON.stringify(facts);
    const target = expected[key];
    const wanted = target ? [...target].map((name) => facts.files[name]).sort() : [];
    for (const engine of index % 2 ? ["Mastra", "Pi"] : ["Pi", "Mastra"]) {
      let raw;
      let calls = 0;
      async function infer(system, user) {
        assert.equal(++calls, 1);
        assert.equal(system, prompts.sources);
        assert.equal(user, prompt);
        child.stdin.write(
          JSON.stringify([
            { role: "system", content: system },
            { role: "user", content: user },
          ]) + "\n",
        );
        raw = await read();
        return raw;
      }
      const start = performance.now();
      let text = "";
      if (engine === "Mastra") {
        const agent = new Agent({
          id: "paired-planner",
          name: "Planner",
          instructions: prompts.sources,
          model: {
            specificationVersion: "v3",
            provider: "mlx",
            modelId: id,
            supportedUrls: {},
            async doGenerate({ prompt: messages }) {
              assert.deepEqual(
                messages.map((m) => m.role),
                ["system", "user"],
              );
              const r = await infer(messages[0].content, messages[1].content[0].text);
              return {
                content: [{ type: "text", text: r.text }],
                finishReason: { unified: r.finish, raw: r.finish },
                usage: { inputTokens: { total: r.input }, outputTokens: { total: r.output } },
                warnings: [],
              };
            },
          },
        });
        text = (await agent.generate(prompt, { maxSteps: 1 })).text;
      } else {
        const pi = new PiAgentRuntime({
          async modelFetch(_url, init) {
            const { messages, tools } = JSON.parse(String(init.body));
            assert(!tools?.length);
            assert.deepEqual(
              messages.map((m) => m.role),
              ["system", "user"],
            );
            const value = (m) => (typeof m.content === "string" ? m.content : m.content[0].text);
            const r = await infer(...messages.map(value));
            const chunk = {
              id: "paired-planner",
              choices: [
                {
                  index: 0,
                  delta: { role: "assistant", content: r.text },
                  finish_reason: r.finish,
                },
              ],
              usage: {
                prompt_tokens: r.input,
                completion_tokens: r.output,
                total_tokens: r.input + r.output,
              },
            };
            return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, {
              headers: { "content-type": "text/event-stream" },
            });
          },
        });
        const events = [];
        for await (const event of pi.run(
          {
            botId: "planner",
            threadId: "fixture",
            runId: key,
            history: [],
            instructions: prompts.sources,
            prompt,
            tools: [],
            model: {
              provider: "openai-compatible",
              id,
              baseUrl: "http://127.0.0.1:9/v1",
              allowPrivateEndpoint: true,
              contextWindow: 8192,
              maxTokens: 140,
            },
          },
          { operationId: "plan", traceId: key, spaceId: "fixture", userId: "fixture" },
        )) {
          events.push(event.type);
          if (event.type === "text") text += event.text;
        }
        assert.equal(events.at(-1), "done");
      }
      assert.equal(calls, 1);
      assert.equal(text.trim(), raw.text.trim());
      let valid = false;
      let correct = false;
      try {
        const p = JSON.parse(text);
        valid =
          Object.keys(p).sort().join(",") === "files,output" &&
          p.output === "report" &&
          Array.isArray(p.files) &&
          new Set(p.files).size === p.files.length &&
          p.files.every((f) => Object.values(facts.files).includes(f));
        correct = valid && JSON.stringify([...p.files].sort()) === JSON.stringify(wanted);
      } catch (error) {
        if (!(error instanceof SyntaxError)) throw error;
      }
      rows.push({
        key,
        engine,
        wanted,
        valid,
        correct,
        milliseconds: Math.round(performance.now() - start),
        ...raw,
      });
    }
  }
  console.log(JSON.stringify({ id, model, rows }, null, 2));
} finally {
  child.stdin.end();
  assert.deepEqual(await done, [0, null]);
}
