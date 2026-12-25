import assert from "node:assert/strict";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { cpus, loadavg, totalmem } from "node:os";
import { elapsed, engine, local, now } from "./model.mjs";
import { propose } from "./proposal.mjs";
import { choice, digest, expected, goals, lab, sources } from "./task.mjs";
import { trial } from "./trial.mjs";

const [mode, batch, weights] = process.argv.slice(2);
assert(["live", "replay"].includes(mode) && ["1", "2"].includes(batch));
const dir = import.meta.dirname;
const name = mode + batch;
const log = `${dir}/${name}.jsonl`;
const read = (p) => JSON.parse(readFileSync(p, "utf8"));
const pkg = (id, base = dir) => read(`${base}/node_modules/${id}/package.json`).version;
const write = (row) => appendFileSync(log, `${JSON.stringify(row)}\n`);
const records = mode === "replay" ? read(`${dir}/recording.json`) : {};
const boot = now();
const mlx = mode === "live" ? await local(weights) : null;
const setup = elapsed(boot);
const runtime = {
  node: process.versions.node,
  sqlite: process.versions.sqlite,
  tsx: pkg("tsx", "."),
  mastra: pkg("@mastra/core"),
  zod: pkg("zod"),
  agUi: pkg("@ag-ui/client"),
  pi: pkg("@earendil-works/pi-agent-core", "packages/adapters"),
  piAi: pkg("@earendil-works/pi-ai", "packages/adapters"),
};
const machine = {
  os: process.platform,
  arch: process.arch,
  logical: cpus().length,
  memory: totalmem(),
  network: process.permission.has("net"),
};
assert.equal(machine.network, false);
const inputs = Object.fromEntries(
  [
    "bridge/package-lock.json",
    "dynamic/goal.prompt.ts",
    "dynamic/branch.prompt.ts",
    "assistant/sources.json",
    "product/weights.json",
    "product/discovery-rules.mjs",
    "live/report.md",
    "../06-contracts/types.ts",
  ].map((file) => [file, digest(readFileSync(`${lab}/${file}`))]),
);
const orders = ["ABC", "BCA", "CAB", "CBA", "BAC", "ACB"];
if (batch === "2") orders.reverse();
write({ mode, batch, runtime, machine, inputs, model: mlx?.info, setup, orders });
try {
  for (const [round, order] of [batch === "1" ? "ABC" : "CBA", ...orders].entries()) {
    for (const route of order) {
      const load = loadavg()[0];
      const cpu = process.cpuUsage();
      const measurement = await trial({
        dir: `${dir}/${name}-${round}${route}`,
        route,
        mlx,
        records,
      });
      const cost = process.cpuUsage(cpu);
      const { outcome, seen, calls, branches, tools } = measurement;
      assert.equal(outcome.state, "complete");
      assert.equal(outcome.hash, digest(expected));
      assert.equal(outcome.requests, 1);
      assert.equal(outcome.effects, 1);
      assert.equal(calls.length, 7);
      assert.equal(seen.length, 5);
      assert.equal(seen.at(-1).text, "报告已送达。");
      for (const row of sources) {
        assert(seen.some((x) => x.text.includes(`${row.company} · ${row.date} · ${row.update}`)));
      }
      assert.equal(branches.length, 3);
      assert.equal(tools.length, 3);
      write({ round, load, nodeCpu: (cost.user + cost.system) / 1000, ...measurement });
      console.log(name, round, route, measurement.total);
    }
  }
  const extra = [];
  const query = engine(mlx, records, extra, now());
  for (const task of [
    choice(["A", "B", "C"]),
    choice(["B", "C"]),
    choice(["B", "C"], "B"),
    choice(["C"]),
    choice([]),
    ...goals.filter((g) => ["missing", "revised", "unavailable"].includes(g.id)),
  ])
    await propose(query, task);
  const ordered = Object.fromEntries(
    Object.keys(records)
      .sort()
      .map((id) => [id, records[id]]),
  );
  write({ extra, records: digest(JSON.stringify(ordered)) });
  writeFileSync(`${dir}/${name}-recording.json`, `${JSON.stringify(ordered, null, 2)}\n`);
} finally {
  await mlx?.close();
}
