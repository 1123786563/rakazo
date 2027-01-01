import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, matchesGlob, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const dir = dirname(fileURLToPath(import.meta.url));
const source = resolve(dir, "../../../..");
function worktreeRoot() {
  if (process.env.RAKAZO_BOARD_WORKTREE !== "1") return source;
  const gitPath = (cwd, key) =>
    execFileSync("git", ["rev-parse", "--path-format=absolute", key], {
      cwd,
      encoding: "utf8",
    }).trim();
  const target = gitPath(process.cwd(), "--show-toplevel");
  assert.equal(
    gitPath(target, "--git-common-dir"),
    gitPath(source, "--git-common-dir"),
    "必须使用同一 Git 仓库",
  );
  return target;
}
export const root = worktreeRoot();
export const lanes = [..."ABCDE"];
export const isDeveloper = (actor) =>
  typeof actor === "string" &&
  /^[A-Za-z][A-Za-z0-9_-]{0,39}$/.test(actor) &&
  actor !== "PLAN" &&
  !actor.startsWith("review-");
export const reviewer = { A: "C", B: "D", C: "E", D: "A", E: "B" };
export const hash = (value) => createHash("sha256").update(value).digest("hex");
export const read = (path) => readFileSync(join(dir, path), "utf8");
export const modules = {
  database: "数据库与事务",
  backend: "共享契约与业务接口",
  frontend: "Web、Electron 与 Expo 交互",
  runtime: "运行时与工具",
  recovery: "并发控制与恢复",
  sync: "来源、时钟与多端同步",
  integration: "联调、回归与验收",
};
export const taskName = (c) => "TASK-" + String(c.number).padStart(4, "0");
export const bookPath = (c) =>
  (c.extension ? "extensions/" + c.id : c.module) + "/" + taskName(c) + ".md";
const ids = /^(?:[A-E]\d{2}|X\d{4,})$/;
const filePath =
  /^(?:apps|packages)\/[a-z0-9-]+\/(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)*$/;
// Exact paths outside that pattern that extension cards may write. The draft preflight shares it.
export const extensionWritePaths = [
  "pnpm-lock.yaml",
  "infra/sandboxes/cubesandbox/template.Dockerfile",
  "apps/mobile/app/(settings)/integrations.tsx",
];
// Restrict task proposals to the offline TypeScript suites in vitest.config.ts.
const suites = [
  "packages/*/src/**/*.test.{ts,tsx}",
  "apps/{desktop,api,worker,cli}/src/**/*.test.ts",
  "apps/web/src/**/*.test.{ts,tsx}",
  "apps/web/server/**/*.test.ts",
  "apps/mobile/{lib,components}/**/*.test.{ts,tsx}",
];
const sum = (list) => list.reduce((total, n) => total + n, 0);
const pad = (n) => String(n).padStart(2, "0");
const byId = (a, b) => a.id.localeCompare(b.id);
const fields =
  "number module id lane title stage mechanism journey costs deps symbol path line evidence writes test deliver good bad contract input expected method mutation limit existingTest".split(
    " ",
  );
const plain = (value) =>
  typeof value === "string" &&
  value === value.trim() &&
  !/[\r\n`<>]|\]\(|\b(?:TODO|TBD|FIXME)\b/.test(
    value.replaceAll("→", "").replaceAll(" > ", "").replaceAll(" < ", ""),
  );
export const authorizationRegression = "packages/testkit/src/product/authorization.test.ts";
const regressionFiles = {
  E13: authorizationRegression,
  E20: authorizationRegression,
  E17: authorizationRegression,
  E18: authorizationRegression,
  C32: "packages/adapters/src/runs/lifecycle/goal-attempt.postgres.test.ts",
  E15: "apps/web/src/pages/shell/use-browser-notifications.test.tsx",
  A03: "packages/db/src/goals/schema-goal.postgres.test.ts",
  C01: "packages/adapters/src/runs/turn/tool-step-outcomes.test.ts",
};
function suite(test, integration = false) {
  const pg = integration || test.endsWith(".postgres.test.ts");
  const command = (pg ? "pnpm test:integration --spec=" : "pnpm exec vitest run ") + test;
  return { test, pg, command };
}
export function compile(input, extension = false) {
  assert(input && typeof input === "object" && !Array.isArray(input), "任务必须是一个 JSON 对象");
  const { id, number, lane, costs, deps, writes, test } = input;
  assert.deepEqual(
    Object.keys(input).sort(),
    fields.toSorted(),
    String(id) + " 检查卡片必填字段，禁止添加自定义执行命令",
  );
  const spec = Object.fromEntries(fields.map((k) => [k, input[k]]));
  assert(
    Number.isSafeInteger(number) && number > 0 && lanes.includes(lane) && ids.test(id),
    "编号或工作组无效",
  );
  assert(
    extension ? id === "X" + String(number).padStart(4, "0") : id[0] === lane,
    id + " 编号与工作组不匹配",
  );
  assert(
    Object.hasOwn(modules, spec.module) &&
      /^G[0-7]$/.test(spec.stage) &&
      /^M(?:0[1-9]|1[0-2])$/.test(spec.mechanism) &&
      /^J(?:0[1-9]|10)$/.test(spec.journey),
    id + " 阶段、模块、机制或旅程无效",
  );
  assert(
    Array.isArray(deps) && deps.every((k) => typeof k === "string" && ids.test(k)),
    id + " 前置格式有误",
  );
  assert(
    Array.isArray(costs) &&
      costs.length === 5 &&
      costs.every((n) => Number.isInteger(n) && n > 0) &&
      sum(costs) <= 120,
    id + " 五段工时合计不能超过 120 分钟",
  );
  assert(
    filePath.test(spec.path) &&
      Number.isSafeInteger(spec.line) &&
      spec.line > 0 &&
      /^[\w.]+$/.test(spec.symbol) &&
      /^[\w-]+$/.test(spec.evidence),
    id + " 检查源码符号、行号和实验路径",
  );
  for (const name of [
    "title",
    "deliver",
    "good",
    "bad",
    "contract",
    "method",
    "mutation",
    "expected",
    "limit",
  ]) {
    const value = spec[name];
    assert(
      plain(value) && value.length >= (name === "title" ? 4 : 8) && value.length < 1000,
      id + " 补齐或检查 " + name,
    );
  }
  assert(new Set([spec.good, spec.bad, spec.mutation]).size === 3, id + " 正反例与故障注入需分开");
  assert(
    spec.input &&
      typeof spec.input === "object" &&
      !Array.isArray(spec.input) &&
      Object.keys(spec.input).length &&
      !JSON.stringify(spec.input).includes("```"),
    id + " 缺少合成样本",
  );
  assert(
    typeof spec.existingTest === "boolean" &&
      typeof test === "string" &&
      filePath.test(test) &&
      /\.test\.tsx?$/.test(test),
    id + " 指定安全的测试文件",
  );
  const { pg, command } = suite(test);
  assert(!test.includes(".postgres.") || pg, id + " 数据库用例必须使用 .postgres.test.ts");
  assert(
    suites.some((pattern) => matchesGlob(test, pattern)),
    id + " Vitest 不会发现此路径",
  );
  if (pg)
    assert(
      matchesGlob(test, "{apps,packages}/*/src/**/*.postgres.test.ts"),
      id + " 集成测试不会发现此路径",
    );
  else
    assert(
      !/\.(?:backup|canary|e2e)\.test\./.test(test) &&
        !matchesGlob(
          test,
          "packages/testkit/src/product/{journeys,authorization,attachments,voice,search,executor-lifecycle,connections,bot-secrets}.test.ts",
        ),
      id + " 请选择离线单测或独立的 PostgreSQL 集成文件",
    );
  // B07 splits dispatch from the shared registry to stay within the file length limit.
  const splitGoalJob =
    id === "B07" && writes?.includes("+packages/adapter-kit/src/jobs/goal-job.ts");
  const actionAttemptCheck = "=scripts/checks/no-hand-rolled-leases.test.mjs";
  const allowsActionAttemptCheck = id === "A10" && writes?.includes(actionAttemptCheck);
  assert(
    Array.isArray(writes) && writes.length <= (splitGoalJob || allowsActionAttemptCheck ? 4 : 3),
    id + " 超过实现文件上限请拆卡",
  );
  const scope = writes.map((value) => {
    assert(
      typeof value === "string" &&
        /^[+=]/.test(value) &&
        (filePath.test(value.slice(1)) ||
          (extension && extensionWritePaths.includes(value.slice(1))) ||
          (allowsActionAttemptCheck && value === actionAttemptCheck)) &&
        (!value.includes(".test.") || (allowsActionAttemptCheck && value === actionAttemptCheck)),
      id + " 限定实现文件路径",
    );
    return { file: value.slice(1), add: value[0] === "+" };
  });
  // The companion suite participates in both the write lock and the submission snapshot.
  const regression = regressionFiles[id];
  const privateDraftStorage =
    extension && test === "packages/db/src/goals/private-draft-schema.postgres.test.ts";
  let companionSuites;
  if (extension && id === "X0194")
    companionSuites = [
      "packages/db/src/goals/read.postgres.test.ts",
      "packages/db/src/goals/list.postgres.test.ts",
      "apps/api/src/goals/read.postgres.test.ts",
    ].map((file) => suite(file));
  if (privateDraftStorage)
    companionSuites = [suite("packages/db/src/database/row-security.postgres.test.ts")];
  const neverRemoteAddition = privateDraftStorage
    ? {
        file: "packages/adapters/src/secrets/secret-holder-columns.json",
        column: "goal_private_drafts.contentCiphertext",
      }
    : undefined;
  if (neverRemoteAddition) scope.push({ file: neverRemoteAddition.file, add: false });
  const files = [
    ...scope.map((s) => s.file),
    test,
    ...(regression ? [regression] : []),
    ...(companionSuites?.map((entry) => entry.test) ?? []),
  ];
  assert(new Set(files).size === files.length, id + " 重复的文件路径");
  return {
    ...spec,
    ...(privateDraftStorage ? { deps: [...new Set([...deps, "A14"])] } : {}),
    spec,
    text: JSON.stringify({
      ...spec,
      ...(companionSuites ? { companionSuites } : {}),
      ...(neverRemoteAddition ? { neverRemoteAddition } : {}),
    }),
    minutes: sum(costs),
    scope,
    files,
    pg,
    command,
    regression,
    regressionSuite: regression && suite(regression, regression === authorizationRegression),
    ...(companionSuites ? { companionSuites } : {}),
    ...(neverRemoteAddition ? { neverRemoteAddition } : {}),
    extension,
  };
}
export function preparationRules(source) {
  const rules = new Map();
  for (const rule of JSON.parse(source)) {
    const { id, needs, scope, kind } = rule;
    assert(/^[A-E]\d{2}$/.test(id) && !rules.has(id), "重复或无效的预做卡 " + id);
    assert(
      Array.isArray(needs) &&
        needs.length &&
        new Set(needs).size === needs.length &&
        needs.every((k) => /^[A-E]\d{2}$/.test(k)),
      id + " 预做前置不完整",
    );
    assert(typeof scope === "string" && scope.trim(), id + " 预做范围缺失");
    assert(
      [undefined, "module", "postgres-module", "migration", "receipt", "attempt"].includes(kind),
      id + " 未知预做类型",
    );
    rules.set(id, rule);
  }
  return rules;
}

export function graph(
  cards,
  preparations = preparationRules(read("preparations.json")),
  priorityHandoffs = new Map(),
) {
  const map = new Map(cards.map((card) => [card.id, card]));
  assert.equal(map.size, cards.length, "卡号重复");
  const ancestors = new Map(),
    stack = new Set();
  function visit(id) {
    if (ancestors.has(id)) return ancestors.get(id);
    assert(!stack.has(id), "循环依赖 " + [...stack, id].join(" → "));
    stack.add(id);
    const set = new Set(),
      { deps } = map.get(id);
    assert.equal(deps.length, new Set(deps).size, id + " 重复依赖");
    for (const dep of deps) {
      assert(map.has(dep), id + " 前置不存在 " + dep);
      set.add(dep);
      for (const d of visit(dep)) set.add(d);
    }
    ancestors.set(id, set);
    stack.delete(id);
    return set;
  }
  const writes = new Map(),
    children = new Map(cards.map((c) => [c.id, []]));
  for (const c of cards) {
    visit(c.id);
    for (const d of c.deps) children.get(d).push(c.id);
    for (const file of c.files) {
      const others = writes.get(file) ?? [];
      for (const other of others)
        assert(
          ancestors.get(other).has(c.id) || ancestors.get(c.id).has(other),
          file + " 存在未交接的写入者 " + other + " " + c.id,
        );
      others.push(c.id);
      writes.set(file, others);
    }
  }
  const depth = new Map();
  function distance(id) {
    if (!depth.has(id))
      depth.set(
        id,
        1 +
          Math.max(
            0,
            ...children
              .get(id)
              .filter((child) => priorityHandoffs.get(child) !== id)
              .map(distance),
          ),
      );
    return depth.get(id);
  }
  for (const c of cards) distance(c.id);
  const order = (a, b) => depth.get(b.id) - depth.get(a.id) || byId(a, b);
  const ordered = cards.toSorted(order);
  const critical = [];
  let cursor = ordered[0];
  while (cursor) {
    critical.push(cursor.id);
    cursor = children
      .get(cursor.id)
      .map((k) => map.get(k))
      .sort(order)[0];
  }
  return { cards, map, ancestors, writes, children, ordered, critical, preparations };
}

export function simulate(plan, strategy = "priority") {
  const completed = new Set(),
    waves = [];
  const sorted = strategy === "priority" ? plan.ordered : plan.cards.toSorted(byId);
  while (completed.size < sorted.length) {
    const wave = lanes.map(
      (lane) =>
        sorted.find(
          (c) => c.lane === lane && !completed.has(c.id) && c.deps.every((d) => completed.has(d)),
        )?.id ?? null,
    );
    assert(wave.some(Boolean), "无进展，检查前置依赖");
    waves.push(wave);
    for (const id of wave) if (id) completed.add(id);
  }
  return waves;
}

export function loadPlan() {
  const cards = readdirSync(join(dir, "specs"))
    .filter((name) => name.endsWith(".json"))
    .sort()
    .flatMap((name) => JSON.parse(read("specs/" + name)))
    .map((spec) => compile(spec));
  assert.equal(new Set(cards.map((c) => c.number)).size, cards.length, "任务书编号重复");
  const plan = graph(cards);
  // These package-entry handoffs fall between existing waves. Keep their
  // scheduling priority stable so unrelated published task books stay intact.
  const entryHandoffs = new Map([
    ["C28", "A32"],
    ["B32", "C28"],
  ]);
  const priority = graph(cards, plan.preparations, entryHandoffs);
  const ordered = priority.ordered;
  const waves = simulate({ ...plan, ordered });
  const order = waves
    .flat()
    .filter(Boolean)
    .map((id) => plan.map.get(id));
  const stamp = hash(JSON.stringify([cards.map((c) => c.text), [...plan.preparations.values()]]));
  return { ...plan, ordered, waves, order, stamp };
}
export function extend(base, specs) {
  if (!specs.length) return base;
  const extras = specs.map((s) => compile(s, true)).sort((a, b) => a.number - b.number);
  const ids = new Set(base.map.keys());
  let last = Math.max(...base.cards.map((c) => c.number));
  for (const c of extras) {
    assert(c.number > last, c.id + " 增补卡重号或覆盖原计划");
    for (const dep of c.deps) assert(ids.has(dep), c.id + " 前置不存在或指向未来任务 " + dep);
    ids.add(c.id);
    last = c.number;
  }
  const all = new Map([...base.cards, ...extras].map((c) => [c.id, c]));
  for (const c of extras)
    assert(
      c.writes.length || c.existingTest || !c.deps.some((dep) => all.get(dep)?.test === c.test),
      c.id + " 只改同一测试文件的后继必须声明 existingTest=true",
    );
  const plan = graph([...base.cards, ...extras], base.preparations);
  // Keep the published baseline order, including each handoff. New work is independently eligible.
  return { ...plan, waves: base.waves, order: [...base.order, ...extras], stamp: base.stamp };
}
// Apply later public entry points only in the live graph. The published task
// text and the proof of a claim made before the entry point stay immutable.
const consumers = new Map([
  ["packages/db/src/goals/read-position-entry.postgres.test.ts", ["E20"]],
  ["packages/core/src/goals/recovery-entry.test.ts", ["D22"]],
  [
    "packages/core/src/goals/runtime-entry.test.ts",
    ["C09", "C12", "E13", "D08", "D16", "D17", "B20", "B22", "B27"],
  ],
  ["packages/core/src/node/action-entry.test.ts", ["D14"]],
  ["packages/db/src/goals/query-entry.postgres.test.ts", ["E11", "A26"]],
  ["packages/core/src/node/goal-event-entry.test.ts", ["B09"]],
  ["packages/core/src/goals/refresh-entry.test.ts", ["E15", "E16"]],
  ["packages/core/src/node/goal-intent-entry.test.ts", ["A18"]],
  ["packages/core/src/goals/client-command-entry.test.ts", ["E26", "E27"]],
]);
// These dependencies connect full implementations. A reviewed module still
// uses the original, narrower inputs until its integration pass.
const integrationInputs = new Map([
  ["packages/adapters/src/goals/model-trial-input.postgres.test.ts", ["D32"]],
  ["packages/adapters/src/goals/held-approval-proposal.postgres.test.ts", ["D32"]],
  ["packages/adapters/src/goals/approval-attachment-binding.postgres.test.ts", ["X0230"]],
  ["packages/db/src/goals/budget-held-lease.postgres.test.ts", ["D32"]],
  ["packages/adapters/src/goals/delivery-reconciliation-authority.postgres.test.ts", ["B30"]],
  ["packages/adapters/src/runs/assembly/goal-delivery-runtime.postgres.test.ts", ["B34"]],
  ["packages/db/src/goals/approval-read.postgres.test.ts", ["E17"]],
  ["packages/db/src/goals/draft-permit.postgres.test.ts", ["E17"]],
  ["packages/adapters/src/runs/assembly/open-batch-quote-resume.postgres.test.ts", ["C33"]],
  ["packages/db/src/goals/delivery-attempt-binding.postgres.test.ts", ["B30"]],
  ["packages/db/src/goals/delivery-destination-proof.postgres.test.ts", ["X0228"]],
  ["packages/db/src/goals/delivery-receipt.postgres.test.ts", ["A30", "B30", "B28"]],
  ["packages/adapters/src/messaging/goal-provider-receipt.postgres.test.ts", ["X0227"]],
  ["packages/db/src/goals/review-entry.test.ts", ["E18"]],
  ["packages/adapters/src/messaging/messaging-connect-invite.test.ts", ["B23"]],
  ["apps/api/src/goals/draft-permit.postgres.test.ts", ["B31", "A31"]],
  ["packages/db/src/goals/read-position-command.postgres.test.ts", ["E20"]],
  ["packages/core/src/goals/create-summary-entry.test.ts", ["B31"]],
  ["apps/api/src/goals/trial-bootstrap.postgres.test.ts", ["E21"]],
  ["packages/adapters/src/goals/read-only-outcome.test.ts", ["C18"]],
  ["packages/adapters/src/runs/tools/goal-group-approval-gate.postgres.test.ts", ["C24"]],
  ["packages/adapters/src/runs/lifecycle/goal-claim-clock.postgres.test.ts", ["C17"]],
  ["packages/db/src/goals/signal.postgres.test.ts", ["C28"]],
  ["packages/db/src/goals/recovery-gaps-entry.postgres.test.ts", ["C22"]],
  ["packages/db/src/goals/approved-goal-binding.postgres.test.ts", ["D19"]],
  ["packages/db/src/goals/claimed-goal-binding.postgres.test.ts", ["D29"]],
  ["packages/db/src/billing/spending.postgres.test.ts", ["D19"]],
  ["packages/adapters/src/goals/dispatch-entry.test.ts", ["D24"]],
  ["packages/adapters/src/goals/quote-webhook.postgres.test.ts", ["C18"]],
  ["packages/db/src/goals/private-result.postgres.test.ts", ["C18"]],
  ["packages/db/src/goals/private-draft.postgres.test.ts", ["C18"]],
  ["packages/db/src/goals/quote-history-proof.postgres.test.ts", ["C18"]],
  ["packages/db/src/goals/recovery-gaps.postgres.test.ts", ["D30"]],
  ["packages/db/src/goals/display-title-storage.postgres.test.ts", ["A25"]],
  ["apps/api/src/goals/display-title-read.postgres.test.ts", ["A25"]],
  ["packages/adapters/src/goals/timer-authority.postgres.test.ts", ["B32", "C32"]],
  ["packages/adapters/src/goals/webhook-entry.postgres.test.ts", ["B12"]],
  ["packages/db/src/goals/create.postgres.test.ts", ["E12"]],
  ["packages/db/src/goals/result-version.postgres.test.ts", ["C19", "E19"]],
]);

const displayTitleRegistry = {
  file: "packages/adapters/src/secrets/secret-holder-columns.json",
  column: "goals.displayTitleCiphertext",
};

// B20 already supplies the implementation promised by this exact published card.
export const readSignalEntry = {
  id: "X0195",
  cardHash: "d1fbc9a129ce6bb22b820dc73dff3c30c5bd3756b258f0ad6751005333912684",
  producer: "B20",
};

export function livePlan(plan, readSignalRow) {
  const required = new Map();
  // A29 uses the backup key defined by B06 and exported from the package root by B07.
  const integration = new Map([
    ["A29", ["B06", "B07"]],
    ["D29", ["D22"]],
    ["D32", ["D12"]],
    // E19 imports scope and journal, and verifies the history and list projections.
    ["E19", ["A15", "A16", "A20", "A21"]],
  ]);
  if (plan.map.has("X0230")) integration.set("X0230", ["D25", "X0225", "D11", "C32", "X0229"]);
  if (plan.map.has("X0233")) integration.set("X0233", ["B23"]);
  integration.set(
    "B30",
    ["C32", "X0230", "X0233"].filter((id) => plan.map.has(id)),
  );
  for (const id of ["D29", "D32"]) integration.get(id).push("B30");
  for (const extra of plan.cards) {
    if (!extra.extension) continue;
    // A test-only successor that explicitly follows the card owning the same
    // test revises that test; consumers already take the original card.
    if (
      !extra.writes.length &&
      extra.existingTest &&
      extra.deps.some((dep) => plan.map.get(dep)?.test === extra.test)
    )
      continue;
    for (const key of consumers.get(extra.test) ?? []) required.set(key, extra.id);
    if (
      extra.test === "packages/adapters/src/runs/tools/goal-group-approval-gate.postgres.test.ts"
    ) {
      integration.set("D32", ["D12", "B30", "C24"]);
    }
    for (const key of integrationInputs.get(extra.test) ?? []) {
      const inputs = integration.get(key) ?? [];
      inputs.push(extra.id);
      integration.set(key, inputs);
    }
  }
  const signal = plan.map.get(readSignalEntry.id);
  const testOnly =
    signal &&
    hash(signal.text) === readSignalEntry.cardHash &&
    (readSignalRow === null ||
      Object.hasOwn(readSignalRow?.inputs ?? {}, readSignalEntry.producer));
  if (!required.size && !integration.size && !plan.map.has("X0193") && !testOnly) return plan;
  const cards = plan.cards.map((c) => {
    if (testOnly && c === signal) {
      return {
        ...c,
        deps: [...c.deps, readSignalEntry.producer],
        files: [c.test],
        scope: [],
        suppliedBy: readSignalEntry.producer,
        deliver: "B20 已提供包根具名导出。仅从包根导入并复验既有信号套件。",
        method:
          "仅调整既有信号套件的导入，核对包根与源模块函数对象恒等。保留原有回滚、跨成员、成员移除及其他断言。",
        mutation: "在隔离检出暂时移除 B20 提供的具名导出，确认套件无法从包根导入；恢复后复跑。",
      };
    }
    if (c.extension && c.id === "X0202") {
      const neverRemoteAddition = {
        file: displayTitleRegistry.file,
        column: "goal_inbox_quote_snapshots.quoteSnapshotCiphertext",
      };
      const rlsRegistry = "packages/db/src/database/row-security.ts";
      const companionSuites = [
        { ...suite("packages/db/src/goals/schema-inbox.postgres.test.ts"), readOnly: true },
        suite("packages/db/src/database/row-security.postgres.test.ts"),
      ];
      const deliver =
        "为 GoalInbox 新增按 goalId、seq 一对一关联的系统专用密文表，保持现有收件表和摘要原样。";
      const good =
        "旧 Prisma 和 SQL 收件调用维持原投影。系统事务可保存和回读关联密文，同一事件仅有一条快照。";
      const bad = "普通所有者和跨租户角色均不能读写密文表。孤立快照、重复键及回滚后残留均被拒绝。";
      const contract = "系统私表保留最多一份已收事件的固定密文版本，与原收件同生命周期";
      const expected =
        "生产系统身份可回读同一事件的已提交密文。普通所有者只能看到原收件行和原有列。";
      const method =
        "用现有系统 RLS 和复合外键关联原目标事件，设置同生命周期删除。在真实迁移上验证系统读写、普通角色和跨租户拒绝、重复键、回滚及原 B09 精确列回归。在 A14 只追加该模型、表、唯一系统策略及真实 owner 零行和系统持有原行的矩阵断言。封包、授权开封和生产接线由后继实现。";
      const mutation =
        "隔离副本放开所有者读权限或移除与原收件的关联约束；相应反例必须失败，恢复后重跑两套件。";
      const limit =
        "保持现有 GoalInbox 表、SQL 与 Prisma 投影不变。登记私表真实密文列与 GoalInboxQuoteSnapshot 的 ORM 行级安全模型。禁止回填、解摘要、变更普通 webhook 或放宽权限。";
      const supplement = {
        deliver,
        good,
        bad,
        contract,
        expected,
        method,
        mutation,
        limit,
        companionSuites,
        neverRemoteAddition,
        required: [rlsRegistry],
      };
      return {
        ...c,
        ...supplement,
        deps: [...c.deps, "A14"],
        scope: [...c.scope, { file: rlsRegistry, add: false }],
        files: [...c.files, rlsRegistry, ...companionSuites.map(({ test }) => test)],
        text: JSON.stringify({ ...c.spec, ...supplement }),
      };
    }
    if (c.extension && c.id === "X0193") {
      const scope = { file: displayTitleRegistry.file, add: false };
      return {
        ...c,
        scope: [...c.scope, scope],
        files: [...c.files, scope.file],
        neverRemoteAddition: displayTitleRegistry,
        text: JSON.stringify({ ...c.spec, neverRemoteAddition: displayTitleRegistry }),
      };
    }
    if (c.id === "B33") {
      const test = "packages/adapters/src/goals/replay-page.postgres.test.ts";
      return {
        ...c,
        ...suite(test),
        files: c.files.map((file) => (file === c.test ? test : file)),
        text: JSON.stringify({ ...c.spec, test }),
      };
    }
    if (c.id === "E17" || (c.extension && c.id === "X0218")) {
      const routerRegression = "apps/api/src/goals/router.postgres.test.ts";
      const companionSuites = [suite(routerRegression)];
      return {
        ...c,
        deps: [...new Set([...c.deps, ...(integration.get(c.id) ?? [])])],
        companionSuites,
        scope: [...c.scope, { file: routerRegression, add: false }],
        files: [...c.files, routerRegression],
        text: JSON.stringify({ ...c.spec, companionSuites }),
      };
    }
    if (c.id === "B32") {
      const files = ["app.ts", "router.ts", "routes/goals.ts", "goals/create.ts"].map(
        (file) => "apps/api/src/" + file,
      );
      return {
        ...c,
        deps: [
          ...new Set([
            ...c.deps,
            ...(integration.get(c.id) ?? []),
            ...["E17", "E18", "X0218"].filter((id) => plan.map.has(id)),
          ]),
        ],
        scope: [...c.scope, ...files.map((file) => ({ file, add: false }))],
        files: [...c.files, ...files],
        text: JSON.stringify({
          ...c.spec,
          writes: [...c.spec.writes, ...files.map((file) => "=" + file)],
        }),
      };
    }
    if (c.id === "B30" && plan.map.has("X0233")) {
      const files = [
        "packages/adapters/src/runs/assembly/run-assembly.ts",
        "packages/adapters/src/runs/assembly/run-runtime.ts",
        "packages/adapters/src/goals/send-claim.ts",
        "packages/adapters/src/goals/send-claim.postgres.test.ts",
      ];
      return {
        ...c,
        deps: [...new Set([...c.deps, ...integration.get(c.id)])],
        scope: [...c.scope, ...files.map((file) => ({ file, add: false }))],
        files: [...c.files, ...files],
        text: JSON.stringify({
          ...c.spec,
          writes: [...c.spec.writes, ...files.map((file) => "=" + file)],
        }),
      };
    }
    if (c.id === "C28" || (c.extension && c.id === "X0230")) {
      const file =
        c.id === "C28"
          ? "packages/db/prisma/migrations/20270401000000_goal_answer_signal/migration.sql"
          : "packages/adapters/src/runs/turn/run-model-turn.ts";
      const added = c.id === "C28";
      const scope =
        c.id === "X0230"
          ? [
              ...c.scope,
              { file: "packages/adapters/src/runs/assembly/run-assembly.ts", add: false },
            ]
          : c.scope;
      return {
        ...c,
        deps: [...new Set([...c.deps, ...(integration.get(c.id) ?? [])])],
        scope: [...scope, { file, add: added }],
        files: [...new Set([...c.files, ...scope.map((entry) => entry.file), file])],
        text: JSON.stringify({
          ...c.spec,
          writes: [...scope, { file, add: added }].map(({ file, add }) => (add ? "+" : "=") + file),
        }),
      };
    }
    if (c.extension && c.id === "X0233") {
      const file = "packages/adapters/src/messaging/messaging-outbound-queue.ts";
      return {
        ...c,
        deps: [...new Set([...c.deps, ...integration.get(c.id)])],
        scope: [...c.scope, { file, add: false }],
        files: [...c.files, file],
        text: JSON.stringify({ ...c.spec, writes: [...c.spec.writes, "=" + file] }),
      };
    }
    const entry = required.get(c.id);
    const deps = [
      ...new Set([...c.deps, ...(entry ? [entry] : []), ...(integration.get(c.id) ?? [])]),
    ];
    if (c.id === "C33" && plan.map.has("X0229")) {
      const test = "packages/adapters/src/goals/takeover.postgres.test.ts";
      return {
        ...c,
        deps,
        ...suite(test),
        files: c.files.map((file) => (file === c.test ? test : file)),
        text: JSON.stringify({ ...c.spec, test }),
      };
    }
    if (c.id === "A34" && plan.map.has("X0229")) {
      const file = "packages/db/src/goals/retention.ts";
      const tests = ["apps/web/src/App.test.tsx", "apps/mobile/lib/goals/account-switch.test.tsx"];
      const companionSuites = tests.map((test) => suite(test));
      return {
        ...c,
        deps,
        scope: [...c.scope, { file, add: false }],
        files: [...c.files, file, ...tests],
        companionSuites,
        text: JSON.stringify({ original: c.text, file, companionSuites }),
      };
    }
    if (c.id === "D28" && plan.map.has("X0229")) {
      const paths = [
        "goals/webhook-entry.ts",
        "routines/routine-http-watch.ts",
        "routines/routine-watch-reading.ts",
        "routines/routine-watch.ts",
        "runs/assembly/run-routines.ts",
        "runs/executor/executor-deps.ts",
      ].map((file) => "packages/adapters/src/" + file);
      const test = "packages/adapters/src/routines/routine-http-watch.test.ts";
      const companionSuites = [suite(test)];
      return {
        ...c,
        deps,
        scope: [...c.scope, ...paths.map((file) => ({ file, add: false }))],
        files: [...c.files, ...paths, test],
        companionSuites,
        text: JSON.stringify({ original: c.text, paths, companionSuites }),
      };
    }
    if (c.id === "D29" && plan.map.has("X0230")) {
      if (!deps.includes("B32")) deps.push("B32");
      const host = ["packages/adapters/src/runs/tools/run-tool-request.ts", "apps/api/src/app.ts"];
      return {
        ...c,
        deps,
        ...(entry ? { entry } : {}),
        scope: [...c.scope, ...host.map((file) => ({ file, add: false }))],
        files: [...c.files, ...host],
        text: JSON.stringify({ original: c.text, host }),
      };
    }
    if (c.id === "B31" && plan.map.has("X0218")) {
      const host = "apps/mobile/lib/goals/NativeCreateGoal.tsx";
      const test = "apps/mobile/lib/goals/NativeCreateGoal.test.tsx";
      const companionSuites = [suite(test)];
      return {
        ...c,
        ...(entry ? { entry } : {}),
        deps,
        scope: [...c.scope, { file: host, add: false }],
        files: [...c.files, host, test],
        companionSuites,
        text: JSON.stringify({ original: c.text, host, companionSuites }),
      };
    }
    return deps.length === c.deps.length ? c : { ...c, ...(entry ? { entry } : {}), deps };
  });
  const live = graph(cards, plan.preparations);
  return { ...plan, ...live, order: plan.order.map((c) => live.map.get(c.id)) };
}

export function lookup(plan, code) {
  const c = plan.map.get(code) ?? plan.cards.find((x) => taskName(x) === code);
  assert(c, "没有这张卡 " + code);
  return c;
}
export function sourceCreator(plan, c) {
  return [...plan.ancestors.get(c.id)].find((key) =>
    plan.map.get(key).scope.some((s) => s.add && s.file === c.path),
  );
}
export function preflight(plan, only, { allowPlannedSource = false } = {}) {
  const files = new Map(),
    evidence = new Set();
  const targets = only ? [only] : plan.cards;
  const planned = [];
  for (const c of targets) {
    const producer = allowPlannedSource && sourceCreator(plan, c);
    if (producer && !existsSync(join(root, c.path))) {
      planned.push({ id: c.id, producer });
    } else {
      if (!files.has(c.path))
        files.set(c.path, readFileSync(join(root, c.path), "utf8").split("\n"));
      assert(
        files.get(c.path).some((line) => line.includes(c.symbol)),
        c.id + " 源码入口已失效 " + c.path + " " + c.symbol,
      );
    }
    if (!evidence.has(c.evidence)) {
      const record = JSON.parse(read("../results/" + c.evidence + ".json"));
      assert(Object.keys(record).length, c.id + " 缺少对照结果");
      evidence.add(c.evidence);
    }
    for (const file of [
      c.regression,
      ...(c.companionSuites?.map((entry) => entry.test) ?? []),
    ].filter(Boolean))
      assert(
        existsSync(join(root, file)) ||
          [...plan.ancestors.get(c.id)].some((id) => plan.map.get(id).test === file),
        c.id + " 缺少配套回归文件或前置 " + file,
      );
    for (const { file, add } of c.scope) {
      const upstream = [...plan.ancestors.get(c.id)].some((id) => {
        const producer = plan.map.get(id);
        return (
          producer.scope.some((entry) => entry.add && entry.file === file) ||
          (producer.test === file && !producer.spec.existingTest)
        );
      });
      assert(!add || !upstream, c.id + " 重复新建 " + file);
      assert(
        add || upstream || existsSync(join(root, file)),
        c.id + " 修改前缺少文件或前置 " + file,
      );
      if (file.includes("/migrations/")) assert(add && c.pg, c.id + " 必须使用新迁移和数据库回归");
    }
  }
  for (const [key, prefix, max] of [
    ["stage", "G", 7],
    ["mechanism", "M", 12],
    ["journey", "J", 10],
  ]) {
    for (let i = prefix === "G" ? 0 : 1; i <= max; i++) {
      const tag = prefix + (prefix === "G" ? i : pad(i));
      assert(
        plan.cards.some((c) => c[key] === tag && (prefix !== "J" || c.stage === "G7")),
        "缺少覆盖 " + tag,
      );
    }
  }
  assert.deepEqual(
    plan.waves[0],
    lanes.map((l) => l + "01"),
    "首批五人须独立可领",
  );
  const end = plan.waves.at(-1).filter(Boolean);
  assert(
    end.length === 1 &&
      plan.cards.every(
        (c) => c.extension || c.id === end[0] || plan.ancestors.get(end[0]).has(c.id),
      ),
    "联合验收遗漏独立分支",
  );
  const shifted = targets
    .filter((c) => files.has(c.path) && !files.get(c.path)[c.line - 1]?.includes(c.symbol))
    .map((c) => c.id);
  return {
    cards: targets.length,
    sources: files.size,
    evidence: evidence.size,
    shifted,
    ...(planned.length ? { planned } : {}),
  };
}

export function schedule(plan) {
  const { cards, waves, map } = plan;
  const label = (id, title = id) => "[" + title + "](../08-tasks/" + bookPath(map.get(id)) + ")";
  const links = (list) => list.map((id) => label(id)).join("、") || "无";
  const control = simulate(plan, "id");
  const where = new Map();
  waves.forEach((wave, i) => {
    for (const id of wave) if (id) where.set(id, "W" + pad(i + 1));
  });
  const full = waves.filter((w) => w.every(Boolean)).length;
  const time = (list) => sum(list.map((c) => c.minutes));
  const lines = [
    "# 五人排期与文件交接",
    "",
    "[领取和验收](README.md) · [证据与反例](acceptance.md) · [估算与对照](experiments.md)",
    "",
    "共 " +
      cards.length +
      " 张卡，预计 " +
      time(cards) +
      " 人分钟。每批每人最多一张，前置在下一批才视为通过。按编号优先需 " +
      control.length +
      " 批，优先安排后续依赖链长的就绪项需 " +
      waves.length +
      " 批，其中 " +
      full +
      " 批五人都有新卡。空位可用于复核、排错和回补。实际按通过记录解锁，不等全组。",
    "",
    "最长前置链有 " + plan.critical.length + " 张卡。含文件交接，未计人手冲突与复核等待。",
    "",
    links(plan.critical),
    "",
    "## 五人顺序",
    "",
    ...lanes.map((lane) => {
      const list = plan.order.filter((c) => c.lane === lane);
      return (
        "- " +
        lane +
        " 组 · " +
        list.length +
        " 张 · " +
        time(list) +
        " 人分钟 · " +
        reviewer[lane] +
        " 复核 · " +
        links(list.map((c) => c.id))
      );
    }),
    "",
    "## 批次",
    "",
    ...waves.map(
      (w, i) =>
        "- W" +
        pad(i + 1) +
        "　" +
        w
          .map((id, j) => (id ? label(id, id + " " + map.get(id).title) : lanes[j] + " 复核"))
          .join(" · "),
    ),
    "",
    "## 共享文件顺序",
    "",
  ];
  for (const [file, owners] of [...plan.writes].sort(([a], [b]) => (a < b ? -1 : 1))) {
    if (owners.length > 1)
      lines.push(
        "- `" +
          file +
          "`　" +
          links(owners.toSorted((a, b) => where.get(a).localeCompare(where.get(b)))),
      );
  }
  lines.push(
    "",
    "## 机制与旅程",
    "",
    "机制对应[设计目录](../mechanisms.md)，旅程对应[联合验收](../rollout.md)。",
    "",
    "",
  );
  lines.pop();
  for (const [prefix, count, key] of [
    ["M", 12, "mechanism"],
    ["J", 10, "journey"],
    ["G", 8, "stage"],
  ]) {
    for (let i = 1; i <= count; i++) {
      const tag = prefix + (prefix === "G" ? i - 1 : pad(i));
      lines.push(
        "- " + tag + "　" + links(plan.order.filter((c) => c[key] === tag).map((c) => c.id)),
      );
    }
    lines.push("");
  }
  lines.push("## 直接交接", "", "全部前置通过后才可领取。后继还可能等待其他人。", "");
  for (const c of cards)
    lines.push(
      "- " +
        label(c.id) +
        " · " +
        where.get(c.id) +
        " · " +
        c.stage +
        " · " +
        c.minutes +
        " 分 · 前置 " +
        links(c.deps) +
        " · 后继 " +
        links(plan.children.get(c.id)),
    );
  return lines.join("\n") + "\n";
}
