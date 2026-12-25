import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { runFileTrial } from "./session.mjs";

const dataDir = dirname(process.env.RAKAZO_TEST_RESULT);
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
const scenario = (name) =>
  JSON.parse(
    execFileSync(
      process.execPath,
      [resolve(import.meta.dirname, "../dynamic/" + name + ".prompt.ts")],
      { encoding: "utf8" },
    ),
  );
const ask = scenario("goal").find((g) => g.id === "three");
const branches = scenario("branch");
const inputs = JSON.parse(
  readFileSync(new URL("../assistant/sources.json", import.meta.url), "utf8"),
);
const observed = [];
const output = {};
const state = { output };
const name = "report.md";
let requested, report;
const diagnostic = (...items) => console.error("SA_DIAG", ...items);
function tool(name, num, args) {
  return { type: "tool", name, id: "delivery-" + num, arguments: args };
}
function reply(r, num) {
  const t = r.messages.findLast((m) => m.role === "tool");
  assert.equal(t?.tool_call_id, "delivery-" + num);
  const body = JSON.parse(String(t.content));
  if (body.error) diagnostic("tool_error", num, Object.keys(body));
  return body;
}
const steps = [
  {
    expect(r) {
      const last = r.messages.findLast((m) => m.role === "user");
      assert(JSON.stringify(last?.content).includes(ask.prompt));
      const proposal = JSON.parse(predict(ask.system, ask.prompt));
      assert.deepEqual(Object.keys(proposal).sort(), ["notify", "report", "sources"]);
      assert.equal(proposal.report, true);
      assert.equal(proposal.notify, true);
      requested = proposal.sources;
      assert.deepEqual(
        [...requested].sort(),
        inputs.map((v) => v.source),
      );
      output.plan = proposal;
      output.offered = r.tools
        .map((t) => t.function.name)
        .filter((t) => ["read_file", "write_file", "attach_file"].includes(t))
        .sort();
    },
    response: () => tool("read_file", 0, { path: requested[0] + ".json" }),
  },
];
for (let n = 0; n < 3; n++) {
  steps.push({
    expect(r) {
      const result = reply(r, n);
      const source = requested[n];
      const raw = JSON.parse(result.content);
      assert.equal(raw.source, source);
      const data = { date: raw.date, update: raw.update };
      const extracted = JSON.parse(
        predict(branches.find((b) => b.id === source).system, JSON.stringify(data)),
      );
      assert.deepEqual(extracted, data);
      observed.push({ source, company: raw.company, ...extracted });
      if (n === 2) {
        observed.sort((a, b) => a.date.localeCompare(b.date));
        const gaps = observed
          .slice(1)
          .map((o, i) => (Date.parse(o.date) - Date.parse(observed[i].date)) / 86400000);
        assert.deepEqual(gaps, [7, 8]);
        output.gaps = gaps;
        report = [
          "# 三份产品更新",
          "",
          ...observed.map(
            (o) => "- " + o.company + " · " + o.date + " · " + o.update + " [" + o.source + "]",
          ),
          "",
          "相邻两次更新分别相隔 " + gaps.join(" 天和 ") + " 天。",
          "",
        ].join("\n");
        assert.equal(report, readFileSync(new URL("../live/report.md", import.meta.url), "utf8"));
      }
    },
    response: () =>
      n < 2
        ? tool("read_file", n + 1, { path: requested[n + 1] + ".json" })
        : tool("write_file", 3, { path: name, content: report }),
  });
}
steps.push(
  {
    expect(r) {
      assert.equal(reply(r, 3).ok, true);
    },
    response: () => tool("attach_file", 4, { path: name, name }),
  },
  {
    expect(r) {
      const result = reply(r, 4);
      assert.equal(result.ok, true);
      assert(result.artifactId);
      state.attachment = result.artifactId;
      state.report = report;
    },
    response: { type: "text", text: "三份资料已核验，报告已附在当前对话。" },
  },
);
const { tools, procedures, cleanup } = await runFileTrial({
  id: "assistant-artifact",
  prompt: ask.prompt,
  state,
  steps,
  files: inputs.map((i) => ({ path: i.source + ".json", content: JSON.stringify(i) })),
  allow: ["read_file", "write_file", "attach_file"],
  grade: (e) => e.text.includes("报告已附在当前对话") && output.artifact?.matches === true,
});
assert.deepEqual(tools, ["read_file", "read_file", "read_file", "write_file", "attach_file"]);
assert.equal(generations.length, 4);
assert.equal(output.artifact.matches, true);
writeFileSync(
  process.env.RAKAZO_TEST_RESULT,
  JSON.stringify({ output, procedures, tools, generations, cleanup }),
);
