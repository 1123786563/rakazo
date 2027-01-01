// Stateless translation. All eligibility, ownership, transitions and write checks belong to Always-on.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pins } from "../../../../tools/orchestration/registrations.mjs";
import { graph, hash, root } from "../../always-on/plan/plan.mjs";
import { sources } from "../agents/handoff.mjs";

export const book = JSON.parse(readFileSync(new URL("../backlog.json", import.meta.url)));
export const rows = new Map(book.tasks.map((t) => [t.id, t]));
export const tasks = book.tasks.filter((t) => t.scope === "increment");
export const pilot = book.pilot.gate;
export const early = new Set(book.source_rules.private_roots);
const bySource = new Map();
for (const [id, receipt] of Object.entries(pins)) {
  assert(!bySource.has(receipt.source), receipt.source + " 重复登记");
  bySource.set(receipt.source, { ...receipt, id });
}
const disk = { exists: (f) => existsSync(join(root, f)), read: (f) => readFileSync(join(root, f)) };
// Registration can precede the implementation. A partial set of files
// is neither an untouched private root nor a complete local module.
export function landing(t, io = disk) {
  const pin = bySource.get(t.id);
  if (!pin) {
    for (const file of t.allowed_files) assert(!io.exists(file), file + " 未登记却有文件");
    return null;
  }
  const dir = "docs/super-agent/always-on/08-tasks/extensions/" + pin.id;
  const spec = JSON.parse(io.read(dir + "/spec.json"));
  assert.equal(hash(JSON.stringify(spec)), pin.specHash, pin.id + " 登记规格哈希不符");
  const bookFile = "docs/super-agent/09-tasks/" + t.owner + "/" + t.id + ".md";
  assert(io.exists(bookFile), bookFile + " 缺失");
  assert.equal(hash(io.read(bookFile)), pin.bookHash, bookFile + " 与登记不符");
  const missing = t.allowed_files.filter((file) => !io.exists(file));
  if (missing.length)
    assert.equal(missing.length, t.allowed_files.length, missing.join(", ") + " 已登记但缺失");
  return { candidate: pin.candidate, native: pin.id, spec, landed: missing.length === 0 };
}

// Published numbers follow registration order. Rehearsal numbers follow the conversion.
export function checkPrivateSpec({ candidate, native, spec }, card) {
  assert.equal(spec.id, native, native + " 登记编号不符");
  assert.equal(spec.number, Number(native.slice(1)), native + " 登记序号不符");
  assert.equal(card.id, candidate, candidate + " 登记候选不符");
  assert.deepEqual(
    card,
    { ...spec, id: candidate, number: Number(candidate.slice(1)) },
    candidate + " 已登记规格与再生结果不符",
  );
}
export const seeds = new Set(["TASK-3001", "TASK-3003", "TASK-3004", ...early]);
const anchors = {
  pilot: "apps/api/src/router-test-support.ts appHandler",
  events: "packages/contracts/src/threads/events.ts ProductEventType",
  computer: "apps/api/src/routes/computer.ts computerRoutes",
  runtime: "packages/db/src/runs/run-turn-checkpoint.ts saveRunTurnCheckpoint",
  mobile: "apps/mobile/lib/thread/thread-answer.ts answerThreadMessage",
  web: "apps/web/src/pages/shell/chat/use-thread-sync.ts useThreadSync",
  api: "apps/api/src/routes/threads.ts threadsRoutes",
};
function anchor(t) {
  const fallback =
    t.milestone === "M0"
      ? "pilot"
      : t.module === "K13"
        ? "computer"
        : t.test_path.startsWith("apps/mobile/")
          ? "mobile"
          : t.test_path.startsWith("apps/web/")
            ? "web"
            : t.test_path.startsWith("apps/api/")
              ? "api"
              : t.module === "K08"
                ? "runtime"
                : "events";
  for (const ref of [...t.read_first, anchors[fallback]]) {
    const match = /^((?:apps|packages)\/[\w./-]+)(?:#L(\d+))? ([\w.]+)/.exec(ref);
    if (!match) continue;
    const [, path, n, symbol] = match;
    const lines = readFileSync(join(root, path), "utf8").split("\n");
    const line = lines[n - 1]?.includes(symbol)
      ? Number(n)
      : lines.findIndex((l) => l.includes(symbol)) + 1;
    if (line) return { path, line, symbol };
  }
  throw Error(t.id + " 缺少源码锚点");
}
const domains = {
  K01: "E 10 09 product",
  K02: "C 04 01 inference",
  K03: "A 05 01 commands",
  K04: "C 04 03 inference",
  K05: "C 04 03 inference",
  K06: "C 05 04 recovery",
  K07: "C 04 04 isolation",
  K08: "C 04 04 product",
  K09: "D 06 09 retrieval",
  K10: "D 06 09 retrieval",
  K11: "D 08 06 isolation",
  K12: "B 08 07 handoff",
  K13: "C 08 06 isolation",
  K14: "D 07 06 approval",
  K15: "C 12 03 quality",
  K16: "C 09 04 recovery",
  K17: "B 10 07 delivery",
  K18: "B 03 02 timers",
  K19: "E 10 09 delivery",
  K20: "D 12 08 budget",
};
function clean(s) {
  return String(s)
    .replaceAll("<", "＜")
    .replaceAll(">", "＞")
    .replaceAll("`", "’")
    .replaceAll("](", "] (")
    .replace(/\s+/g, " ")
    .trim();
}
function spec(t, id, number, deps, writes, test, existingTest) {
  const database = test.startsWith("packages/db/");
  const ui = /^apps\/(web|mobile|desktop)\/|^packages\/(ui-|chat-ui)/.test(test);
  const [role, mechanism, journey, evidence] = domains[t.module].split(" ");
  const lane = database ? "A" : ui ? "E" : role;
  const module = database
    ? "database"
    : ui
      ? "frontend"
      : t.kind === "verification"
        ? "integration"
        : lane === "C"
          ? "runtime"
          : lane === "B"
            ? "sync"
            : "backend";
  const stage =
    t.kind === "verification"
      ? "G7"
      : database
        ? "G1"
        : ui
          ? "G5"
          : t.milestone === "M0"
            ? "G0"
            : { A: "G1", B: "G6", C: "G3", D: "G4", E: "G5" }[lane];
  const q = t.time_breakdown;
  const costs = [q.reading, q.coding, q.testing, q.correction, q.submission];
  const gatePath = t.allowed_files.find((f) => book.source_rules.path_gates.includes(f));
  const gate = early.has(t.id)
    ? "仅限未接线的新模块与离线测试，禁止公开导出、接入产品或外发。"
    : t.acceptance_role === "TL"
      ? "另需技术负责人核实证据，不能用本地审核替代签收。"
      : "仅限所列文件并验证失败分支。";
  assert.equal(
    costs.reduce((a, b) => a + b),
    t.estimated_minutes,
  );
  assert(t.estimated_minutes <= 60);
  return {
    number,
    module,
    id,
    lane,
    title: clean(t.title),
    stage,
    mechanism: "M" + mechanism,
    journey: "J" + journey,
    costs,
    deps,
    ...anchor(t),
    evidence,
    writes,
    test,
    deliver: clean(t.id + " · " + t.objective),
    good: clean("验收要求：" + t.acceptance_criteria.join("。")),
    bad: clean("拒绝边界应满足：" + t.exceptions),
    contract: clean("输入与输出约定 " + t.input_contract + " / " + t.output_contract),
    input: { fixture: t.input_example },
    expected: clean("预期观测值 " + JSON.stringify(t.expected_result) + "。"),
    method: clean(t.implementation_steps.join(" ")),
    mutation: clean(
      "在隔离副本只移除实现中的保护，保留测试并复现故障，恢复保护后复测。故障条件：" + t.exceptions,
    ),
    limit: clean(
      gate +
        " " +
        (gatePath ? "原生写入规则尚未支持 " + gatePath + "，获批兼容后才能导入。" : "") +
        " 参阅 docs/super-agent/09-tasks/" +
        t.owner +
        "/" +
        t.id +
        ".md。" +
        t.preconditions,
    ),
    existingTest,
  };
}

// The budget keeps one source row. The two submitted parts have disjoint
// ownership, separate tests and a mandatory review between them.
function sections(t) {
  const first = book.splits[t.id];
  if (!first) {
    if (t.mode !== "schema") return [t];
    // The source calendar uses 45-minute slots. Retain the extra Prisma
    // validation and client generation budget in the executable candidate.
    const q = t.time_breakdown;
    return [
      {
        ...t,
        estimated_minutes: t.estimated_minutes + 15,
        time_breakdown: { ...q, testing: q.testing + 15 },
      },
    ];
  }
  const second = t.allowed_files.filter((f) => !first.allowed_files.includes(f));
  assert(first.allowed_files.includes(first.test_path) && second.includes(t.test_path));
  assert(first.allowed_files.every((f) => t.allowed_files.includes(f)));
  return [
    { ...t, ...first, objective: first.title },
    { ...t, allowed_files: second },
  ];
}

export function convert(upstream, advance = true, published = sources()) {
  assert.equal(rows.size, book.tasks.length);
  // extend() checks the published graph before livePlan() applies runtime
  // handoffs. X0195 still reserves the DB export there even after B20 supplied it.
  const seen = new Set(),
    order = [],
    visiting = new Set();
  function visit(t) {
    if (seen.has(t.id) || t.upstream) return;
    assert(!visiting.has(t.id), "循环 " + t.id);
    visiting.add(t.id);
    for (const key of t.depends_on)
      if (!advance || !early.has(t.id) || key !== pilot) visit(rows.get(key));
    visiting.delete(t.id);
    seen.add(t.id);
    order.push(t);
  }
  for (const k of seeds) visit(rows.get(k));
  visit(rows.get(pilot));
  for (const t of tasks) visit(t);
  let number = Math.max(...upstream.cards.map((c) => c.number));
  const mapped = new Map(),
    specs = [],
    audit = [],
    prior = new Map();
  for (const t of order) {
    const targets = [];
    const raw = t.depends_on
      .filter((k) => !advance || !early.has(t.id) || k !== pilot)
      .map((k) => rows.get(k).upstream || mapped.get(k)?.at(-1));
    assert(raw.every(Boolean), t.id);
    const deps = new Set(raw);
    for (const id of t.external_inputs) deps.add(id);
    const bypass = advance && early.has(t.id);
    if (bypass) {
      assert.deepEqual(t.depends_on, [pilot]);
      assert.equal(deps.size, 0);
      assert(!t.preconditions && t.acceptance_role !== "TL" && t.allowed_files.length === 2);
      deps.clear();
    }
    if (!bypass && t.milestone !== "M0" && t.depends_on.some((k) => early.has(k)))
      deps.add(mapped.get(pilot).at(-1));
    const locks = [];
    const native = bypass ? landing(t) : null;
    if (bypass) {
      for (const file of t.allowed_files) {
        assert(!upstream.writes.has(file) && !prior.has(file), file);
        // The only card that may already publish this path is the row's own native identity.
        assert(
          [...(published.writes.get(file) ?? [])].every((key) => native?.native === key),
          file,
        );
      }
    }
    const parts = sections(t);
    for (const part of parts) {
      const id = "X" + String(++number).padStart(4, "0");
      // A landed module reproduces its registered spec, written before the files existed.
      const exists = (f) =>
        prior.has(f) || upstream.writes.has(f) || (!native && existsSync(join(root, f)));
      const test = part.test_path;
      const writes = part.allowed_files
        .filter((f) => f !== test)
        .map((f) => (exists(f) ? "=" : "+") + f);
      const inputs = targets.length ? [targets.at(-1)] : [...deps];
      for (const file of part.allowed_files) {
        for (const plan of [published, upstream]) {
          for (const key of plan.writes.get(file) ?? []) {
            // The registered native card is not a rehearsal node; its files are self.
            if (key === native?.native) continue;
            if (!inputs.includes(key)) inputs.push(key);
            locks.push(key);
          }
        }
      }
      const card = spec(part, id, number, inputs, writes, test, exists(test));
      specs.push(card);
      if (native) checkPrivateSpec(native, card);
      for (const f of part.allowed_files) prior.set(f, id);
      targets.push(id);
    }
    mapped.set(t.id, targets);
    audit.push({
      source: t.id,
      targets,
      action:
        targets.length > 1
          ? "SPLIT"
          : t.mode === "schema" || bypass || locks.length
            ? "REBASE"
            : "MIGRATE",
      locks: [...new Set(locks)],
      bypass,
      landed: native?.landed ?? false,
      pendingLanding: native?.landed === false,
    });
  }
  const additions = specs.map((c) => ({
    ...c,
    files: [...c.writes.map((f) => f.slice(1)), c.test],
  }));
  const draft = graph([...upstream.cards, ...additions]);
  const original = graph([...published.cards, ...additions]);
  const rawCount = specs.reduce((n, c) => n + c.deps.length, 0);
  for (const c of specs) {
    // Preserve every commit that an agent must materialize directly, including same-file writers.
    const retained = c.deps.filter((d) =>
      [original, draft].some(
        (plan) =>
          !c.deps.some((other) => plan.ancestors.get(other).has(d)) ||
          plan.map.get(d).files.some((f) => plan.map.get(c.id).files.includes(f)),
      ),
    );
    c.deps = retained;
  }
  return { mapped, specs, audit, rawCount, draft, original };
}
