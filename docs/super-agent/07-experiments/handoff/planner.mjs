import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";
import data from "../assistant/sources.json" with { type: "json" };
import { fromSources, partition } from "./partition/assign.mjs";
import { prompts } from "./partition/cases.prompt.ts";
import { choose, extract, goal, plan } from "./team.prompt.ts";

const weights = resolve(".tmp/sa-audit/open/Qwen3-4B-Instruct-2507-4bit");
const inventory = Object.fromEntries(data.map((d) => [d.company, d.source + ".json"]));

export function compose(rows, originals) {
  const ordered = rows.toSorted((a, b) => a.date.localeCompare(b.date));
  assert.deepEqual(
    ordered,
    originals
      .map(({ source, company, date, update }) => ({ source, company, date, update }))
      .toSorted((a, b) => a.date.localeCompare(b.date)),
  );
  const gaps = ordered
    .slice(1)
    .map((row, i) => (Date.parse(row.date) - Date.parse(ordered[i].date)) / 86400000);
  assert(gaps.every((g) => Number.isSafeInteger(g) && g >= 0));
  return [
    "# 三份产品更新",
    "",
    "| 公司 | 发布日期 | 产品变化 | 来源 |",
    "| --- | --- | --- | --- |",
    ...ordered.map(
      (v) => "| " + [v.company, v.date, v.update, v.source + ".json"].join(" | ") + " |",
    ),
    "",
    "按发布时间排序，" +
      ordered.map((v) => v.company).join("、") +
      "相邻两次更新分别相隔 " +
      gaps.join(" 天和 ") +
      " 天。",
    "最新一份来自" + ordered.at(-1).company + "，变化为" + ordered.at(-1).update + "。",
    "",
  ].join("\n");
}

export async function pool(log, runtime = "pi") {
  assert(["pi", "legacy-mastra"].includes(runtime));
  const native = runtime === "pi";
  const pi = native ? await import("../personal-agent/pi-plan.mjs") : null;
  const Agent = native
    ? null
    : (
        await import(
          pathToFileURL(
            createRequire(resolve(".tmp/sa-audit/bridge/package.json")).resolve(
              "@mastra/core/agent",
            ),
          )
        )
      ).Agent;
  log.planner = runtime;
  const workers = await Promise.all(
    [0, 1].map(async () => {
      const child = spawn(
        "python3",
        [resolve(import.meta.dirname, "../product/inference.py"), weights],
        {
          stdio: ["pipe", "pipe", "inherit"],
          env: {
            PATH: process.env.PATH,
            HOME: process.env.HOME,
            LANG: "en_US.UTF-8",
            HF_HUB_OFFLINE: "1",
          },
        },
      );
      const exited = once(child, "exit");
      const stream = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
      const receive = async () => {
        const row = await stream.next();
        assert(!row.done);
        return JSON.parse(row.value);
      };
      log.model = await receive();
      return {
        async request(messages) {
          child.stdin.write(JSON.stringify(messages) + "\n");
          return receive();
        },
        close() {
          child.stdin.end();
          return exited;
        },
      };
    }),
  );
  const infer = async (role, system, facts, slot) => {
    const input = JSON.stringify(facts);
    const query = async () => {
      const from = Date.now();
      log.start ??= from;
      const origin = log.start;
      const raw = await workers[slot].request([
        { role: "system", content: system },
        { role: "user", content: input },
      ]);
      assert.equal(raw.finish, "stop");
      log.generations.push({
        role,
        slot,
        start: from - origin,
        finishMs: Date.now() - origin,
        ...raw,
      });
      return raw;
    };
    if (native) {
      return JSON.parse(await pi.propose(query, { id: role, system, prompt: input }));
    }
    const model = {
      specificationVersion: "v3",
      provider: "mlx",
      modelId: "local-reader",
      supportedUrls: {},
      async doGenerate({ prompt }) {
        assert.equal(prompt.at(-1).content.at(-1).text, input);
        const raw = await query();
        return {
          content: [{ type: "text", text: raw.text }],
          finishReason: { unified: "stop", raw: "stop" },
          usage: {
            inputTokens: { total: raw.input, noCache: raw.input },
            outputTokens: { total: raw.output, text: raw.output },
          },
          warnings: [],
        };
      },
      async doStream() {
        throw Error("generate only");
      },
    };
    const agent = new Agent({ id: "delegate-" + role, name: role, instructions: "", model });
    return JSON.parse((await agent.generate(input, { maxSteps: 1 })).text);
  };
  return {
    async probe(system, facts) {
      return infer("plan", system, facts, 0);
    },
    async propose(flat = false) {
      const proposal = await infer(
        "plan",
        flat ? prompts.sources : plan,
        { goal, files: inventory },
        0,
      );
      const permitted = Object.values(inventory);
      const groups = flat
        ? fromSources(proposal, permitted, permitted)
        : partition(proposal, permitted);
      log.proposal = proposal;
      log.groups = groups;
      return groups;
    },
    async select(assigned, read, slot) {
      const result = await infer("select-" + slot, choose, { assigned, read }, slot);
      assert.equal(result.tool, "read_file");
      assert(result.files.length && new Set(result.files).size === result.files.length);
      assert(result.files.every((x) => assigned.includes(x) && !read.includes(x)));
      return result.files[0];
    },
    async extract(raw, slot) {
      const result = await infer("extract-" + slot, extract, raw, slot);
      assert.deepEqual(result, { date: raw.date, update: raw.update });
      return { source: raw.source, company: raw.company, ...result };
    },
    async close() {
      await Promise.all(workers.map((w) => w.close()));
    },
  };
}
