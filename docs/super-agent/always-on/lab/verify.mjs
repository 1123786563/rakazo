import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = fileURLToPath(new URL("./", import.meta.url));
const root = resolve(here, "..");
const saved = (name) => JSON.parse(readFileSync(join(root, "results", `${name}.json`), "utf8"));
const read = (file) => readFileSync(join(root, file), "utf8");
const run = (args, zone = "UTC") =>
  JSON.parse(
    execFileSync(process.execPath, args, {
      cwd: root,
      encoding: "utf8",
      env: { ...process.env, TZ: zone },
    }),
  );
const pg = [
  "events",
  "races",
  "recovery",
  "isolation",
  "continuity",
  "approval",
  "delivery",
  "budget",
  "commands",
  "product",
  "handoff",
  "databaseRestart",
];
function folds(values, each) {
  assert.equal(values.length, 5);
  values.forEach((sample, index) => {
    assert.equal(sample.round, index + 1);
    each(sample, index % 2 ? "BA" : "AB");
  });
}
function pair(rows, order, prop = "arm") {
  assert.equal(rows.map((x) => x[prop]).join(""), order);
  return rows.find((x) => x[prop] === "B");
}
for (const name of pg) {
  if (["approval", "delivery", "product", "recovery"].includes(name)) continue;
  const data = saved(name);
  folds(data.trials ?? data, (sample, order) => pair(sample.rows, order));
}
const product = saved("product");
folds(product, (r, order) => {
  pair(r.late, order);
  assert(
    r.lifecycle.every(
      (x) =>
        x.winners === 1 && x.stale === false && x.replay === false && x.completed.completed === 1,
    ),
  );
});
let kills = 0;
folds(saved("recovery"), (sample, order) => {
  assert.equal(sample.rows.length, 10);
  for (const point of ["receiving", "accepted", "progress", "closing", "closed"]) {
    const rows = sample.rows.filter((r) => r.point === point);
    const b = pair(rows, order);
    assert(rows.every((x) => x.signal === "SIGKILL"));
    assert.equal(b.after.observations, 1);
    assert.equal(b.after.accepted, 1);
    kills += rows.length;
  }
});
const approvals = saved("approval");
assert.equal(new Set(approvals.cases.map((t) => t.name)).size, 36);
folds(approvals.rounds, ({ runs }, order) => {
  pair(runs, order, "variant");
  for (const { variant, observed, unsafe } of runs) {
    assert.equal(observed.length, approvals.cases.length);
    assert.equal(
      observed.reduce((n, i) => n + approvals.outcomes[i].unsafe, 0),
      unsafe,
    );
    assert.equal(unsafe, variant === "A" ? 23 : 0);
  }
});
const { trials } = saved("delivery");
assert.equal(trials.length, 10);
for (let n = 1; n <= 5; n++) {
  const rows = trials.filter((x) => x.round === n);
  const b = pair(rows, n % 2 ? "AB" : "BA", "variant");
  for (const row of rows) {
    assert.equal(Object.keys(row.observations).length, 8);
    for (const [key, value] of Object.entries(row.observations)) {
      assert.equal(value.failure, "ECONNRESET");
      if (key.endsWith(".after")) assert.equal(value.effects, row === b ? 1 : 2);
    }
  }
}
const regression = saved("regression");
assert.equal(regression.files.length, 13);
assert.equal(
  regression.files.reduce((total, f) => total + f.passed, 0),
  regression.total,
);
assert.equal(regression.failed + regression.pending, 0);
const quality = run(["lab/quality.mjs"]);
assert.deepEqual(quality.trials, saved("quality").trials);
for (const zone of ["UTC", "Asia/Tokyo"]) {
  const now = run(["--import", "tsx", "lab/timers.mts"], zone);
  const before = saved("timers");
  for (const key of ["daily", "oneShotParsing", "delivery"])
    assert.deepEqual(now[key], before[key]);
}
const inference = run(["lab/score.mjs"]);
assert.deepEqual(inference, saved("inference"));
const calls = inference.primary.calls + inference.followup.calls;
assert.equal(calls, 1560);
const path = process.argv[2];
if (path) {
  for (const name of [...pg, "regression"]) {
    const fresh = JSON.parse(readFileSync(resolve(path, `${name}.json`), "utf8"));
    assert.deepEqual(fresh, saved(name), name);
  }
}
const labels = [
  "责任边界",
  "数据结构",
  "状态转换",
  "接口契约",
  "事务边界",
  "并发控制",
  "正常流程",
  "异常恢复",
  "权限校验",
  "验收标准",
];
const sections = read("mechanisms.md").split(/^## /m).slice(1);
assert.equal(sections.length, 12);
for (const section of sections) {
  const actual = [...section.matchAll(/^\|\s*([^|]+?)\s*\|/gm)]
    .map((m) => m[1].trim())
    .filter((x) => labels.includes(x));
  assert.deepEqual(actual, labels);
}
let anchors = 0,
  documents = 0;
for (const file of readdirSync(root).filter((f) => f.endsWith(".md"))) {
  const doc = read(file);
  assert.equal((doc.match(/^`{3}/gm) ?? []).length % 2, 0, file);
  for (const [, href] of doc.matchAll(/\]\(([^)\s]+)\)/g)) {
    if (href.startsWith("https://")) continue;
    const [name, fragment] = href.split("#");
    if (name.endsWith("/")) {
      assert(readdirSync(join(root, name)).length > 0, href);
      continue;
    }
    const target = read(decodeURIComponent(name || file));
    if (fragment?.startsWith("L")) {
      const n = Number(fragment.slice(1));
      assert(n > 0 && target.split("\n")[n - 1]?.trim(), href);
      anchors++;
    } else if (fragment) {
      const slugs = [...target.matchAll(/^#+\s+(.+)$/gm)].map((m) =>
        m[1].trim().toLowerCase().replaceAll(" ", "-"),
      );
      assert(slugs.includes(decodeURIComponent(fragment)), href);
    }
  }
  documents++;
}
console.log({
  documents,
  anchors,
  mechanisms: sections.length,
  dimensions: labels.length,
  kills,
  calls,
  passed: regression.passed,
  compared: path ? pg.length + 1 : 0,
});
