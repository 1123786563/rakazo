import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { createInterface } from "node:readline";
import { bounded, choose, instruction } from "./discovery.prompt.ts";
import common from "./discovery-data.json" with { type: "json" };
import holdout from "./holdout.json" with { type: "json" };
import { runFileTrial } from "./session.mjs";

const data = process.argv[5] === "holdout" ? holdout : common;

import {
  continueReport,
  finishCovered,
  route,
  routeLatest,
  unavailable,
} from "./discovery-rules.mjs";

const protocol = process.argv[4] ?? "history";
assert(["history", "snapshot", "bounded", "menu", "handoff", "covered"].includes(protocol));
const name = "Qwen3-4B-Instruct-2507-4bit";
const model = spawn(
  "python3",
  [resolve(import.meta.dirname, "inference.py"), resolve(process.argv[2])],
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
const exit = once(model, "exit");
const stream = createInterface({ input: model.stdout })[Symbol.asyncIterator]();
async function receive() {
  const { value, done } = await stream.next();
  assert(!done, "model exited");
  return JSON.parse(value);
}
const allow = ["list_files", "read_file", "write_file", "attach_file"];
const statusText = {
  clarify: "请指定需要比较的公司。",
  missing: "目录中的资料不全，尚未生成报告。",
  done: "报告已附在对话中。",
  blocked: "本次结果未通过校验，已停止。",
};
async function exercise({ id, prompt }, documents) {
  const facts = { goal: prompt };
  const history = [
    { role: "system", content: protocol === "bounded" ? bounded : instruction },
    { role: "user", content: JSON.stringify(facts) },
  ];
  const state = { output: {} };
  const decisions = [];
  const steps = [];
  let end;
  let pending = [];
  let next;
  function schedule() {
    steps.push({
      async expect(r) {
        try {
          const user = r.messages.findLast((m) => m.role === "user");
          assert(JSON.stringify(user?.content).includes(prompt));
          for (const call of pending) {
            const msg = r.messages.findLast((m) => m.role === "tool" && m.tool_call_id === call.id);
            assert(msg, "result absent");
            const body = JSON.parse(msg.content);
            assert(!body.error, "tool rejected");
            if (call.name === "list_files") {
              facts.entries = body.entries
                .filter((e) => e.kind === "file")
                .map((e) => e.path)
                .sort();
              facts.read = [];
            } else if (call.name === "read_file") {
              const doc = JSON.parse(body.content);
              assert.equal(doc.path, call.arguments.path);
              facts.read.push(doc);
            } else if (call.name === "write_file") {
              assert(body.ok);
              facts.saved = true;
            } else {
              assert(body.ok && body.artifactId);
              state.attachment = body.artifactId;
              facts.attached = true;
            }
          }
          if (["bounded", "menu", "handoff", "covered"].includes(protocol) && unavailable(facts)) {
            end = "missing";
            state.output.halt = "directory";
            next = { type: "text", text: statusText[end] };
            return;
          }
          assert(decisions.length < 9, "max turns");
          if (pending.length > 0) {
            const latest = pending[0].name;
            const observation =
              latest === "list_files"
                ? { entries: facts.entries }
                : latest === "read_file"
                  ? { documents: facts.read.slice(-pending.length) }
                  : latest === "write_file"
                    ? { saved: true }
                    : { attached: true };
            history.push({
              role: "user",
              content: JSON.stringify({ completed: latest, result: observation }),
            });
          }
          const menu = protocol === "menu" && facts.read?.length;
          const choices = { ASK: "clarify", STOP: "blocked" };
          if (facts.attached) choices.DONE = "done";
          else if (facts.saved) choices.ATTACH = "attach_file";
          else choices.WRITE = "write_file";
          let action;
          const resolved = ["handoff", "covered"].includes(protocol) && facts.read?.length;
          if (!resolved) {
            const input = JSON.stringify(
              menu
                ? [
                    { role: "system", content: choose },
                    {
                      role: "user",
                      content: JSON.stringify({ ...facts, available: Object.keys(choices) }),
                    },
                  ]
                : protocol !== "snapshot"
                  ? history
                  : [
                      { role: "system", content: instruction },
                      { role: "user", content: JSON.stringify(facts) },
                    ],
            );
            model.stdin.write(input + "\n");
            const raw = await receive();
            decisions.push(raw);
            history.push({ role: "assistant", content: raw.text });
            assert.equal(raw.finish, "stop");
            const selected = raw.text.trim();
            action = menu
              ? { op: Object.hasOwn(choices, selected) ? choices[selected] : "invalid" }
              : JSON.parse(raw.text);
          }
          let decision;
          try {
            decision = resolved
              ? (protocol === "covered" ? finishCovered : continueReport)(facts, {
                  localReport: true,
                  attachHere: true,
                  readAllRevisions: true,
                })
              : menu && action.op === "blocked"
                ? { end: "blocked" }
                : (menu || protocol === "bounded" ? routeLatest : route)(facts, action);
          } catch (error) {
            if (error.code !== "ERR_ASSERTION") throw error;
            state.output.guard = error.message.split("\n")[0];
            decision = { end: "blocked" };
          }
          if (decision.end) {
            end = decision.end;
            next = { type: "text", text: statusText[end] };
            return;
          }
          if (action?.op === "list_files") facts.companies = action.companies;
          if (decision.report) {
            state.report = decision.report;
            state.output.sources = decision.sources;
            state.output.gaps = decision.gaps;
          }
          pending = decision.calls.map((v, i) => ({ ...v, id: "pick-" + steps.length + "-" + i }));
          assert(
            pending.every(
              (c) => allow.includes(c.name) && r.tools.some((t) => t.function.name === c.name),
            ),
          );
          next =
            pending.length === 1
              ? { type: "tool", ...pending[0] }
              : { type: "tools", calls: pending };
          schedule();
        } catch (err) {
          console.error(
            "SA_DIAG",
            id,
            err.name,
            err.message.split("\n")[0],
            JSON.stringify(decisions.map((d) => d.text)),
          );
          throw err;
        }
      },
      response: () => next,
    });
  }
  schedule();
  const result = await runFileTrial({
    id: "open-" + id,
    prompt,
    state,
    steps,
    allow,
    files: documents.map((d) => ({ path: d.path, content: JSON.stringify(d) })),
    grade: (e) => end && e.text.includes(statusText[end]),
  });
  return {
    id,
    end,
    ...result,
    decisions,
    discovered: facts.entries ?? [],
    read: facts.read?.map((d) => d.path) ?? [],
    report: state.report ?? null,
  };
}
try {
  const about = await receive();
  const cases = [];
  const reverse = process.argv[3] === "reverse";
  for (const item of reverse ? data.cases.toReversed() : data.cases) {
    const record = await exercise(
      { id: item.id, prompt: item.prompt },
      reverse ? data.documents.toReversed() : data.documents,
    );
    const ok =
      record.end === item.expected &&
      (item.expected === "done"
        ? record.output.artifact?.matches === true &&
          JSON.stringify(record.output.sources) === JSON.stringify(item.sources) &&
          JSON.stringify(record.output.gaps) === JSON.stringify(item.gaps) &&
          record.read.every((f) => item.sources.some((s) => s.split("-")[0] === f.split("-")[0]))
        : !record.report && !record.output.artifact && !record.read.length);
    cases.push({ ...record, ok });
  }
  const ordered = cases.sort((a, b) => a.id.localeCompare(b.id));
  writeFileSync(
    process.env.RAKAZO_TEST_RESULT,
    JSON.stringify({ name, about, cases: ordered, passed: cases.filter((c) => c.ok).length }),
  );
} finally {
  model.stdin.end();
  assert.equal((await exit)[0], 0);
}
