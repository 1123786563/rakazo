import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { fileHash, parseCheck, preflight, verify } from "../dispatch/checks.mjs";
import { compilePlan } from "../dispatch/plan.mjs";

const [id, option, ...extra] = process.argv.slice(2);
const all = id === "--all";
if (!id || extra.length || (option && (option !== "--implementation" || all))) {
  console.error(
    "用法  node docs/super-agent/planning/check-card.mjs 卡号 [--implementation] 或 --all",
  );
  process.exit(2);
}

process.chdir(fileURLToPath(new URL("../../../", import.meta.url)));
const load = (name) => JSON.parse(readFileSync(new URL(name, import.meta.url), "utf8"));
const rows = load("backlog.json");
const details = load("walkthroughs.json");
const plan = compilePlan({ rows, details });
const cases = new Map();
const anchors = new Set();

function inspect(task) {
  const g = details[task.id];
  const [location, symbol] = g.anchor.split(" · ");
  const [source, line] = location.split(":");
  parseCheck(task);
  preflight({ ...task, read: source }, g);
  if (!readFileSync(source, "utf8").split("\n")[Number(line) - 1]?.includes(symbol))
    console.warn(task.id, "符号仍在，行号发生变化，请重新定位", g.anchor);
  anchors.add(g.anchor);
  let upstream = "";
  if (!fileHash(task.read, true)) {
    const earlier = new Set(plan.inputs(task));
    for (const key of earlier) {
      const parent = plan.tasks.get(key);
      if (parent.file === task.read) {
        upstream = key;
        break;
      }
      for (const dep of plan.inputs(parent)) earlier.add(dep);
    }
    assert(upstream, "缺少输入，前置任务也未交付该文件 " + task.read);
  }
  assert.equal(g.cardPath, "tasks/" + task.owner + "/" + task.id + ".md");
  const doc = readFileSync("docs/super-agent/" + g.cardPath, "utf8");
  assert(doc.startsWith("# " + task.id + " ") && doc.includes(task.file));
  for (const path of g.companions ?? []) {
    assert(fileHash(path) && doc.includes(path) && task.limit.includes(path));
  }
  assert(
    g.exercise && g.evidence && g.negative && g.budget && g.check === task.verify.split("；")[0],
  );
  let minutes = 0;
  for (const [i, s] of g.chunks.entries()) {
    assert.equal(s.id, task.id + "." + (i + 1));
    assert([5, 10, 15].includes(s.minutes) && s.action && s.result && doc.includes(s.id));
    minutes += s.minutes;
  }
  assert.equal(minutes, task.minutes);
  if (g.fixture) {
    const [owner, key] = g.focus.split(".");
    assert.equal(owner, task.owner);
    if (!cases.has(owner)) cases.set(owner, load("cases/" + owner + ".json"));
    const sample = cases.get(owner)[key];
    if (["接入", "联调"].includes(task.kind)) {
      const sampleTask = rows.find((t) => t.kind === "验证" && details[t.id].group === g.focus);
      assert(sampleTask && sampleTask.end <= task.start);
      for (const name of g.related) {
        const test = rows.find((t) => t.kind === "验证" && details[t.id].group === name);
        assert(
          test &&
            parseCheck(task)
              .slice(4)
              .some((dir) => test.file.startsWith(dir + "/")),
        );
      }
    } else {
      assert.equal(sample.source, source + "#" + symbol);
    }
    for (const name of ["input", "expect", "change", "reject"])
      assert.deepEqual(g.fixture[name], sample[name]);
    const { input, expect, change, reject } = g.fixture;
    assert(Object.keys(change).length);
    for (const key of Object.keys(change)) {
      assert(Object.hasOwn(input, key));
      assert.notDeepEqual(input[key], change[key]);
    }
    assert.notDeepEqual(expect, reject);
  }
  return upstream;
}

try {
  if (!all && !plan.tasks.has(id)) throw Error("未知卡号 " + id);
  let waiting = 0;
  for (const task of all ? rows : [plan.tasks.get(id)]) {
    const parent = inspect(task);
    if (parent) waiting++;
    if (all) continue;
    const g = details[id];
    console.log(id, "计划预检通过", g.anchor, g.chunks.length + " 步", task.minutes + " 分钟");
    console.log("交付文件", task.file, ...(g.companions ?? []));
    if (parent) console.log("等待前置文件", parent, task.read);
    if (option) {
      const proof = verify(task, g, null, false);
      console.log("机器检查通过", proof.check, proof.tests ?? "");
      console.log("仍需核实", g.evidence, g.budget);
    }
  }
  if (all)
    console.log(
      "计划预检通过",
      rows.length,
      "张卡",
      anchors.size,
      "个源码入口",
      waiting,
      "张卡将读取前置新建的文件",
    );
  console.log("未领取或回写任务。预检不证明实现已完成。");
} catch (error) {
  console.error(id, error.message);
  process.exitCode = 1;
}
