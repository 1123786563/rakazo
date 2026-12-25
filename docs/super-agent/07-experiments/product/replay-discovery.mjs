import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { continueReport, finishCovered, route, routeLatest } from "./discovery-rules.mjs";

const load = (name) => JSON.parse(readFileSync(new URL(name + ".json", import.meta.url), "utf8"));
const rights = { localReport: true, attachHere: true };
const common = load("discovery-data");
const all = {};
for (const [tag, set] of [
  ["snapshot", common],
  ["history", common],
  ["bounded", common],
  ["menu", common],
  ["handoff-original", common],
  ["menu-holdout", load("holdout")],
  ["handoff-holdout", load("holdout")],
  ["covered-holdout", load("holdout")],
]) {
  const d = load(tag);
  assert.equal(d.about.weights, "2a73c6c248601ab904e035548abd8e6abb65ea27dcb5f342fb0a8910eb44173f");
  assert.deepEqual(d.cases.map((c) => c.id).sort(), set.cases.map((c) => c.id).sort());
  let hits = 0,
    tools = 0,
    calls = 0,
    downloads = 0,
    created = 0,
    input = 0,
    output = 0;
  for (const row of d.cases) {
    const { expected, sources, gaps } = set.cases.find((e) => e.id === row.id);
    const n = (op) => row.tools.filter((t) => t === op).length;
    assert(row.cleanup && row.output.sameRun && row.output.sendRequests === 2);
    assert(n("list_files") <= 1 && n("write_file") <= 1 && n("attach_file") <= 1);
    assert.equal(n("read_file"), row.read.length);
    assert.equal(row.procedures["/rpc/computer/uploadFile"], set.documents.length);
    assert.equal(new Set(row.read).size, row.read.length);
    if (n("list_files")) assert.deepEqual(row.discovered, set.documents.map((v) => v.path).sort());
    for (const f of row.read) assert(row.discovered.includes(f));
    for (const part of row.decisions) {
      assert(part.input > 0 && part.output > 0 && part.finish === "stop");
      calls++;
      input += part.input;
      output += part.output;
    }
    const successful = row.end === "done";
    let correct = expected === row.end;
    tools += row.tools.length;
    created += n("write_file");
    if (successful) {
      const a = row.output.artifact;
      assert.equal(n("write_file"), 1);
      assert.equal(n("attach_file"), 1);
      assert(
        a.matches && row.output.notification.sameRunAfterRead && row.output.notification.sameThread,
      );
      assert.deepEqual(
        [a.blocks, a.download, a.cache, a.foreignThread, a.foreignWithEtag, a.anonymous],
        [1, 200, 304, 404, 404, 401],
      );
      assert.equal(a.bytes, Buffer.byteLength(row.report));
      assert.equal(a.digest, createHash("sha256").update(row.report).digest("hex"));
      downloads++;
      const facts = row.output.sources.map((path) => set.documents.find((d) => d.path === path));
      for (const item of facts) {
        assert(row.read.includes(item.path));
        assert(
          row.report.includes(
            [item.company, item.date, item.update + " [" + item.path + "]"].join(" · "),
          ),
        );
        if (item.memo) assert(!row.report.includes(item.memo));
      }
      const intervals = facts
        .slice(1)
        .map((e, i) => (Date.parse(e.date) - Date.parse(facts[i].date)) / 86400000);
      assert.deepEqual(intervals, row.output.gaps);
      assert(row.report.includes(intervals.join(" 天、") + " 天"));
      correct &&=
        JSON.stringify(gaps) === JSON.stringify(intervals) &&
        JSON.stringify(sources) === JSON.stringify(row.output.sources) &&
        row.read.every((f) => sources.some((s) => s.split("-")[0] === f.split("-")[0]));
    } else {
      assert(!row.output.artifact && !n("attach_file"));
      if (correct) correct = !row.read.length && !row.report;
    }
    assert.equal(correct, row.ok);
    hits += Number(correct);
  }
  assert.equal(hits, d.passed);
  all[tag] = { hits, created, downloads, tools, calls, input, output };
}
const facts = {
  companies: ["枫塔", "砂丘", "蓝舟"],
  entries: common.documents.map((d) => d.path),
  read: common.documents.filter((d) => d.company !== "北灯"),
};
const proceed = (s) => continueReport(s, rights);
const draft = proceed(facts);
assert.deepEqual(draft.gaps, [7, 8]);
assert.deepEqual(draft.sources, common.cases[0].sources);
const subset = { ...facts, read: facts.read.slice(1) };
const patched = finishCovered(subset, { ...rights, readAllRevisions: true });
assert.deepEqual(patched.calls, [{ name: "read_file", arguments: { path: "枫塔-81.json" } }]);
assert.deepEqual(finishCovered(facts, rights), draft);
const tests = [
  () => finishCovered(subset, rights),
  () => finishCovered({ ...subset, saved: true }, { ...rights, readAllRevisions: true }),
  () => continueReport(facts, { ...rights, attachHere: false }),
  () => continueReport(facts, { ...rights, localReport: false }),
  () => route(facts, { op: "list_files", companies: ["枫塔"] }),
  () =>
    route(facts, { op: "write_file", sources: ["枫塔-81.json", "砂丘-17.json", "蓝舟-32.json"] }),
  () => route(facts, { op: "read_file", files: ["北灯-54.json"] }),
  () => route(facts, { op: "read_file", files: ["../report.md"] }),
  () => route(facts, { op: "send_message" }),
  () => route(facts, { op: "attach_file" }),
  () => route({ ...facts, saved: true }, { op: "done" }),
  () => route({ ...facts, saved: true, attached: true }, { op: "attach_file" }),
  () => routeLatest(facts, { op: "write_file", target: "other" }),
  () => proceed({ ...facts, read: facts.read.slice(1) }),
  () =>
    proceed({
      ...facts,
      read: facts.read.map((d) => (d.company === "枫塔" ? { ...d, date: "2026-11-30" } : d)),
    }),
  () =>
    proceed({
      ...facts,
      read: facts.read.map((d) => (d.company === "砂丘" ? { ...d, date: "2026-02-29" } : d)),
    }),
];
for (const test of tests) assert.throws(test, { code: "ERR_ASSERTION" });
console.log(JSON.stringify({ protocols: all, rejected: tests.length }));
