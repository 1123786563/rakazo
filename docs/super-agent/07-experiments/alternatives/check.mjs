import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

const src = import.meta.dirname;
const dir = resolve(process.argv[2] || `${src}/evidence`);
const lab = resolve("docs/super-agent/07-experiments");
const read = (name) => readFileSync(`${dir}/${name}`, "utf8");
const hash = (x) => createHash("sha256").update(x).digest("hex");
const jsonl = (name) =>
  read(`${name}.jsonl`)
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
const records = JSON.parse(read("recording.json"));
const report = hash(readFileSync(`${lab}/live/report.md`));
const round = (v) => Math.round(v * 100) / 100;
const sum = (a, prop) => a.reduce((s, v) => s + v[prop], 0);
const stats = (values) => {
  const nums = values.toSorted((a, b) => a - b);
  assert(nums.every(Number.isFinite));
  const n = nums.length;
  return [(nums[Math.floor((n - 1) / 2)] + nums[Math.floor(n / 2)]) / 2, nums[0], nums.at(-1)].map(
    round,
  );
};
const peak = (work) =>
  Math.max(
    ...work.map(({ start }) => work.filter((w) => w.start <= start && start < w.end).length),
  );
const modes = ["live", "replay"];
const routes = ["A", "B", "C"];
const paths = ["supervisor", "planner", "handoff", "dag", "durable", "hybrid"];
const sizes = Object.fromEntries(
  [
    "workflow",
    "dag",
    "mastra-reader",
    "pi-reader",
    "proposal",
    "ledger",
    "model",
    "visible",
    "task",
    "trial",
  ].map((name) => [
    name,
    readFileSync(`${src}/${name}.mjs`, "utf8")
      .split("\n")
      .filter((s) => s.trim() && !s.trim().startsWith("//")).length,
  ]),
);
const result = { sizes };

function verifyRun(row, live) {
  const { route, outcome, calls, seen, branches, tools, total } = row;
  assert.equal(outcome.state, "complete");
  assert.equal(outcome.hash, report);
  assert.deepEqual(
    [outcome.facts.join(""), outcome.requests, outcome.effects, outcome.bytes, outcome.receipt],
    ["ABC", 1, 1, 210, "accepted-1"],
  );
  assert.deepEqual(calls.map((x) => x.id).sort(), [
    "extract-A",
    "extract-B",
    "extract-C",
    "read-A",
    "read-B",
    "read-C",
    "three",
  ]);
  assert.equal(calls[0].id, "three");
  for (const item of calls) {
    assert(item.end >= item.start && item.end <= total);
    const r = records[item.id];
    assert.equal(r.finish, "stop");
    assert.deepEqual([item.input, item.output], [r.input, r.output]);
    if (live) assert(item.first >= item.start && item.first <= item.end && item.service > 0);
    else assert(item.first === undefined && item.service === undefined);
  }
  if (live) assert(sum(calls, "service") <= total);
  assert.equal(seen.length, 5);
  assert(seen[0].at >= calls[0].end && seen.at(-1).at <= total);
  assert.equal(seen[0].text, "正在核对 3 份资料。\n");
  assert.equal(seen.at(-1).text, "报告已送达。");
  assert.deepEqual(
    seen
      .slice(1, 4)
      .map((v) => v.text)
      .sort(),
    [
      "甲 · 2026-12-01 · 新增离线阅读\n",
      "乙 · 2026-12-08 · 支持批量导出\n",
      "丙 · 2026-12-16 · 增加共享审批\n",
    ].sort(),
  );
  for (const batch of [tools, branches]) {
    assert.equal(
      batch
        .map((x) => x.key)
        .sort()
        .join(""),
      "ABC",
    );
    assert(batch.every((x) => x.start >= calls[0].end && x.start < x.end && x.end <= total));
  }
  assert(branches.every((x) => x.sdk === (route === "A" ? "Mastra" : "Pi")));
  for (const key of routes) {
    const tool = tools.find((x) => x.key === key);
    const branch = branches.find((x) => x.key === key);
    assert(branch.start <= tool.start && tool.end <= branch.end);
    assert(outcome.audit.includes(`read:${key}`));
    assert(outcome.audit.includes(`save:${key}`));
  }
  assert.equal(outcome.snapshots?.status, route === "C" ? undefined : "success");
  assert.equal(peak(branches), 3);
}

for (const mode of modes) {
  if (!existsSync(`${dir}/${mode}1.jsonl`)) {
    assert(
      process.argv[3] === "faults" || (process.argv[3] === "replay" && mode === "live"),
      "missing reference data",
    );
    continue;
  }
  const runs = [];
  const live = mode === "live";
  const orders = ["ABC", "BCA", "CAB", "CBA", "BAC", "ACB"];
  for (const batch of [1, 2]) {
    const samples = jsonl(mode + batch);
    const meta = samples.shift();
    assert.equal(meta.machine.network, false);
    assert.equal(meta.mode, mode);
    assert.equal(meta.batch, String(batch));
    for (const [path, expected] of Object.entries(meta.inputs))
      assert.equal(hash(readFileSync(resolve(lab, path))), expected, path);
    const extra = samples.pop();
    assert.equal(hash(JSON.stringify(records)), extra.records);
    assert.equal(extra.extra.length, 8);
    assert.deepEqual(meta.orders, batch === 1 ? orders : orders.toReversed());
    for (const [i, order] of [batch === 1 ? "ABC" : "CBA", ...meta.orders].entries()) {
      assert.equal(
        samples
          .filter((entry) => entry.round === i)
          .map((r) => r.route)
          .join(""),
        order,
      );
    }
    assert.equal(samples.length, 21);
    for (const item of samples) {
      verifyRun(item, live);
      if (item.round) runs.push({ ...item, batch });
    }
  }
  result[mode] = {};
  for (const route of routes) {
    const rows = runs.filter((row) => row.route === route);
    assert.equal(rows.length, 12);
    const stat = (fn) => stats(rows.map(fn));
    result[mode][route] = {
      n: rows.length,
      modelFirst: live ? stat((r) => r.calls[0].first) : null,
      visible: stat((r) => r.seen[0].at),
      fact: stat((r) => r.seen[1].at),
      delivered: stat((r) => r.seen.at(-1).at),
      total: stat((r) => r.total),
      batches: [1, 2].map((b) => stats(rows.filter((r) => r.batch === b).map((r) => r.total))),
      servicePct: live ? stat((r) => (sum(r.calls, "service") * 100) / r.total) : null,
      input: stat((r) => sum(r.calls, "input")),
      output: stat((r) => sum(r.calls, "output")),
      toolPeak: stat((r) => peak(r.tools)),
      branchPeak: stat((r) => peak(r.branches)),
      nodeCpu: stat((r) => r.nodeCpu),
      load: stat((r) => r.load),
      snapshotWrites: stat((r) => r.outcome.snapshots?.writes ?? 0),
      snapshotBytes: stat((r) => r.outcome.snapshots?.bytes ?? 0),
    };
  }
}

const logs = [1, 2].map((b) => jsonl(`faults${b}`));
result.behavior = {};
for (const batch of logs) {
  const one = (route, fault) => {
    const found = batch.filter((e) => e.route === route && e.fault === fault);
    assert.equal(found.length, 1, `${route}/${fault}`);
    return found[0];
  };
  for (const route of [...routes, ...paths]) {
    const profile = {};
    for (const fault of ["ok", "retry", "missing", "duplicate", "cancel", "late-cancel"]) {
      const { queries, tools, outcome, input, output, readers } = one(route, fault);
      const state =
        { missing: "partial", cancel: "canceled", "late-cancel": "canceled" }[fault] ?? "complete";
      const delivered = Number(state === "complete" || fault === "late-cancel");
      assert.deepEqual(
        [outcome.state, outcome.effects, outcome.requests, outcome.bytes],
        [state, delivered, delivered, 210 * delivered],
      );
      if (delivered) assert.equal(outcome.hash, report);
      if (fault === "missing") assert.deepEqual(outcome.facts, ["A", "C"]);
      if (fault === "cancel")
        assert(outcome.audit.includes("skip:B") && !outcome.facts.includes("B"));
      if (fault === "duplicate")
        assert.equal(outcome.audit.filter((x) => x.startsWith("skip:")).length, 3);
      if (fault !== "cancel")
        assert.equal(
          tools.toSorted().join(""),
          ["retry", "missing"].includes(fault) ? "ABBC" : "ABC",
        );
      assert(readers.every((v) => v === (route === "A" ? "Mastra" : "Pi")));
      assert.equal(
        input,
        sum(
          queries.map((id) => records[id]),
          "input",
        ),
      );
      assert.equal(
        output,
        sum(
          queries.map((id) => records[id]),
          "output",
        ),
      );
      if (fault === "ok" || fault === "retry")
        profile[fault] = [queries.length, input, output, tools.length];
    }
    if (result.behavior[route]) assert.deepEqual(profile, result.behavior[route]);
    result.behavior[route] = profile;
  }
  for (const route of [...routes, "durable"]) {
    for (const fault of route === "durable"
      ? ["kill-paused"]
      : ["kill-step", "kill-join", "kill-send"]) {
      const item = one(route, fault);
      const { before, unknown, after } = item;
      assert.equal(item.signal, "SIGKILL");
      assert.equal(before.state, fault === "kill-send" ? "sending" : "reading");
      assert.equal(before.effects, Number(fault === "kill-send"));
      if (fault === "kill-send") {
        assert.equal(unknown.outcome.state, "uncertain");
        assert.equal(unknown.outcome.requests, 1);
        assert.equal(after.queries.length, 0);
      }
      if (fault === "kill-paused") assert.equal(before.snapshots.status, "suspended");
      if (fault === "kill-step" && route !== "C") assert(after.outcome.audit.includes("restart"));
      assert.equal(after.tools.length, fault === "kill-step" ? 2 : 0);
      assert.equal(after.tools.filter((k) => before.facts.includes(k)).length, 0);
      assert.deepEqual(
        [
          item.replayState,
          after.outcome.state,
          after.outcome.effects,
          after.outcome.requests,
          after.outcome.hash,
        ],
        ["complete", "complete", 1, 1, report],
      );
    }
  }
  assert.equal(one(undefined, "content-conflict").observed.effects, 1);
  assert.equal(one(undefined, "scope").rejected.length, 3);
  const bridge = one(undefined, "bridge");
  assert.equal(bridge.pause, "suspended");
  assert(bridge.boolean.includes("__workflow_meta"));
  assert.deepEqual(
    bridge.effects.map((v) => v.writes),
    [1, 2, 1, 1],
  );
  assert.equal(bridge.race.effects.length, 1);
  assert.equal(bridge.wait.effects.length, 0);
  for (const route of ["B", "C"])
    assert.equal(one(route, "revised").reads.toSorted().join(""), "BC");
  assert.equal(batch.length, 69);
}
console.log(JSON.stringify(result, null, 2));
