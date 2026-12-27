import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { preparation } from "./parallel.mjs";
import {
  authorizationRegression,
  bookPath,
  dir,
  modules,
  read,
  reviewer,
  sourceCreator,
  taskName,
} from "./plan.mjs";

const stages = [
  "基线与隔离",
  "存储与读取",
  "收件和时钟",
  "执行与进度",
  "权限、记忆与预算",
  "等待与三端",
  "可靠交付",
  "联合演练",
];
const stagesByMechanism = read("../mechanisms.md")
  .split(/^## /m)
  .slice(1)
  .map((section) => {
    const [heading] = section.split("\n");
    const item = (name) =>
      section
        .split("\n")
        .find((line) => line.startsWith("| " + name))
        ?.split("|")[2]
        .trim();
    return {
      heading,
      role: item("责任边界"),
      access: item("权限校验"),
      recovery: item("异常恢复"),
    };
  });
const journey = read("../rollout.md")
  .split("## 完整旅程的通过条件")[1]
  .split("## 观测")[0]
  .split("\n")
  .filter((row) => /^\| \d/.test(row))
  .map((row) =>
    row
      .split("|")
      .slice(2, 4)
      .map((s) => s.trim()),
  );
const evidenceNotes = {
  commands: "同键重放、旧修订和身份冲突",
  isolation: "普通应用角色与跨成员可见性",
  bridge: "多目标分发与原成员隔离",
  events: "快照、增量和绑定代去重",
  timers: "固定时钟和时区换算",
  races: "竞争认领和过时代写入",
  recovery: "进程退出后接管",
  approval: "授权撤销、重授与截止",
  budget: "有界预留、迟到费用与空闲调用数",
  delivery: "收方生效后断连与重复派发",
  compare: "新旧表、生成客户端与角色配置的对照",
  continuity: "跨轮步骤恢复及上下文取舍",
  retrieval: "受权资料的筛选、检索与缺证",
  databaseRestart: "整库重启与落盘恢复",
  quality: "独立标签与提醒处置",
  product: "现有运行路径的行为探针",
  handoff: "提交与接管之间的失败窗口",
  journey: "答复事务中断和原运行续接",
  "wall-clock": "真实租期与备份到期",
  inference: "上下文表达与决策准确性",
};
const ddl = {
  A02: [
    3,
    "Goal",
    "id 主键。spaceId、ownerId、creationKey 联合唯一。保留 membershipId、botId、threadId、creationHash、instructionRef、policyRef 和 endsAt。generation、revision、grantEpoch、nextSeq 从 1 开始，checkpointVersion 从 0 开始。",
  ],
  A04: [
    170,
    "GoalJournal",
    "goalId + commandKey 唯一。保存 revision、inputHash、actorKind、disposition、subjectRef、createdAt、reason 和 ruleVersion。按修订和稳定序号建立索引。",
  ],
  A05: [
    27,
    "GoalSource",
    "goalId + sourceId 主键。routineId 非空唯一。保存 bindingRef、ruleRef、replayUntil、epoch、mode、cursorVersion、cursorRef 和 enabled。",
  ],
  A06: [
    42,
    "GoalTimer",
    "goalId + timerId 复合引用来源。version > 0，dueAt 为带时区时刻，zone 记录原始时区，state 限 armed、fired、cancelled。仅索引 armed 行。",
  ],
  A07: [
    54,
    "GoalBatch",
    "goalId + batchId 主键，runId 可空唯一，删除 Run 时置空。保存 generation，state 限 open、closed、aborted。仅在 state='open' 时 goalId 唯一。",
  ],
  A08: [
    64,
    "GoalInbox",
    "goalId + seq 主键。goalId、sourceId、epoch、eventKey 联合唯一。保留 generation、kind、inputRef、payloadHash、sourceVersion、receivedAt、state、batchId。attached 时批号必填。",
  ],
  A09: [
    89,
    "GoalCheckpoint",
    "goalId + version 主键，goalId + stepKey 唯一。关联原批次，记录 generation、schemaVersion、progress 和 createdAt。progress 为有界 JSON 对象。",
  ],
  A10: [
    103,
    "GoalAction",
    "goalId + actionId 主键。effectId 唯一。关联 batchId、requestHash、intentRef、grantEpoch、connectionVersion、expiresAt、waitMessageId、attempt 和 receiptRef，confirmed 需凭证。",
  ],
  A11: [
    126,
    "GoalBudgetWindow",
    "goalId + startsAt 主键。endsAt 大于 startsAt。capMicros、heldMicros、spentMicros 为非负大整数。业务锁内再验证时间段与币种。",
  ],
  A12: [
    136,
    "GoalReservation",
    "callId 主键。goalId + startsAt 复合外键。upperMicros 为正，actualMicros 仅在 settled 时非空，保留付款主体和原定价归属。",
  ],
  A13: [
    147,
    "GoalOutbox",
    "goalId、deliveryKey、recipientKey、channel 组成主键。保留 generation、grantEpoch、actionId、bodyRef、payloadHash、notBefore、attempt、leaseUntil、receiptRef 与状态。",
  ],
};
const code = (text) => "`" + text + "`";
const joinList = (items, format) => items.map(format).join("、") || "无";
const waveLabel = (n) => "W" + String(n + 1).padStart(2, "0");
const command = "node docs/super-agent/always-on/plan/board.mjs";
const rootLink = (prefix, path, text) => "[" + text + "](" + prefix + path + ")";
const bookRoot = join(dir, "../08-tasks");
function fileChange(c, file) {
  if (c.id === "B12" && file === "apps/api/src/webhooks/webhook.ts")
    return "把已验签的原始正文和可信投递身份交给既有 inbound 入口，保留原认证和其他路由行为。";
  if (c.id === "X0202" && file === "packages/db/src/database/row-security.ts")
    return "仅将 GoalInboxQuoteSnapshot 登记到既有 ORM 行级安全模型集合。";
  if (c.neverRemoteAddition?.file === file)
    return (
      "范围补遗：仅在 `neverRemote` 新增 " +
      code(c.neverRemoteAddition.column) +
      "，保留其他登记与原检查。"
    );
  if (
    c.test === "packages/db/src/goals/result-version.postgres.test.ts" &&
    file.endsWith("schema.prisma")
  )
    return "只为 Goal 增加初值为 0 的 resultVersion BigInt，保留既有读位和检查点。";
  if (c.id === "B07" && file === c.path) return "在共享登记表加入 goal.recover 恢复项。";
  if (c.id === "B07" && file === "packages/adapter-kit/src/jobs/goal-job.ts")
    return "实现载荷校验、GoalJobHandlers 和 dispatchGoalJob。";
  if (c.id === "C01")
    return file === c.path
      ? "在共享 RUN_TRIGGERS 中加入 goal，保留既有触发类型。"
      : "在 BACKGROUND_RUN_TRIGGERS 中加入 goal，保留 tickets 分类。";
  if (file.endsWith("schema.prisma"))
    return "声明 " + code(ddl[c.id]?.[1] ?? c.title) + " 模型、关系和可空性。";
  if (file.endsWith("row-security.ts"))
    return "把新模型注册到现有访问控制清单，核对普通角色可用的操作。";
  if (file.endsWith("migration.sql")) return "在新迁移落实下方键、权限和约束，保留旧版读写能力。";
  if (c.id === "A10" && file === "scripts/checks/no-hand-rolled-leases.test.mjs")
    return "仅登记 GoalAction.attempt 的精确例外，说明该字段用于发送尝试计数。";
  if (c.id === "C13" && file.endsWith("/goal-claim.ts"))
    return "抽出认领时的目标、批次和代数检查，保持同一事务和锁顺序。普通执行仍走原入口。";
  if (c.id === "C15" && file.endsWith("/goal-claim.ts"))
    return "只抽取认领和续租共用的租期与接管余量，两个入口同时引用。保留原认领权限和锁序。";
  if (c.id === "C30" && file.endsWith("/run-lifecycle.ts"))
    return "接入真实关闭分支，目标运行先停写再移交。保存未成功时不得经普通重排清除租约。";
  if (c.id === "A28" && file === "packages/db/src/index.ts")
    return "仅为服务端调用具名导出 `purgeGoalIn` 和必需类型，保留原有导出与权限。";
  if (c.id === "C30" && file === "packages/db/src/index.ts")
    return "仅具名导出已有的目标检查点写入、租约错误和所需类型，保留 A26 受限入口。";
  if (c.id === "B20" && file === "packages/db/src/index.ts")
    return "为服务端的 C21、B22 具名导出发件登记、交付标识、目标变更通知和所需类型。保留 C09 的批次入口，不挂到客户端。";
  if (c.id === "C32" && file.endsWith("/run-attempt.ts"))
    return "复用执行前已有的 Run 读取，在认领前核对试用空间、版本与只读范围。旧消费者保留备份，普通任务沿用原流程。";
  if (c.id === "D17" && file.endsWith("/run-tool-request.ts"))
    return "仅传递由可信上下文判定的本人确认要求，不从工具参数或模型文本读取。";
  if (c.id === "D17" && file.endsWith("/run-tool-gate.ts"))
    return "对需本人确认的目标动作，在认领任何工具效果之前走既有待答流程，保留硬拒绝和非目标任务的行为。";
  if (c.id === "C09" && file === "packages/db/src/index.ts")
    return "导出 `openBatchIn`、其前置锁 `lockGoalForWork` 及本卡类型，保留原有导出。";
  if (file === "packages/adapters/src/index.ts") {
    if (c.id === "A32")
      return "仅向受信任服务端具名导出 `createGoalActivation` 和必要类型，供 API 及真实联测使用。保留既有导出。";
    if (c.id === "B32")
      return "仅向受信任服务端具名导出正式重排端口及必要类型，供 API 及真实联测使用。保留 A32 和其他既有导出。";
  }
  if (file.endsWith("/index.ts")) return "只导出本卡约定的受控调用和类型，保留原有导出。";
  if (file.endsWith("/GoalList.tsx")) return "在现有目标列表接入本卡交互，复用已鉴权状态。";
  if (file.endsWith("/app-contract.ts"))
    return "在共享 RPC 契约挂载本卡已支持的操作，保持旧输入可解析。";
  if (file.endsWith("/router.ts")) return "从登录上下文挂载受限路由，默认关闭未获准能力。";
  if (file.endsWith("/background-job-handlers.ts")) return "将对应阶段分派到同一个重读与接管入口。";
  return (
    (c.scope.length > 1 && c.scope[0].file !== file ? "接入调用方，落实 " : "实现 ") +
    code(c.contract.split(" → ")[0].replaceAll("|", "或")) +
    "。"
  );
}
function surface(c) {
  if (c.files.some((f) => f.startsWith("apps/mobile/")))
    return "Expo 沿用原生导航、选择器和系统确认。切账号、撤权或恢复前台时先清旧投影再鉴权回读。用原生操作复现第 10 节的差异。";
  if (c.files.some((f) => f.startsWith("apps/web/")))
    return "Web 和 Electron 复用同一界面。分别验证聚焦、断线和重复操作，界面只展示用户能理解的对象和状态。将两端 E2E 留给 CI。";
  if (c.files.some((f) => f.startsWith("apps/desktop/")))
    return "Electron 主进程只做已验证的原生交接，Web 页面负责鉴权后显示。退出和切账号后旧链接都不能直接执行动作。";
  if (c.stage === "G7")
    return "本卡不新增页面。按下方旅程对照适用端及独立后端记录，附同一版本的可复核证据。无端侧要求时明确标记后端观察范围。";
  return "本卡不新增页面。Web、Electron、Expo 仅消费已有授权投影或受控错误，内部键与原始数据不展示。";
}
const forbidden = [
  "packages/db/prisma/schema.prisma",
  "packages/db/src/threads/thread-ask.ts",
  "packages/adapters/src/runs/tools/run-tools.ts",
  "apps/api/src/router.ts",
  "apps/desktop/src/main/index.ts",
];
// The published line is part of a card's identity. When it has become empty, move
// only the rendered link to the named symbol and keep the approved specification intact.
function sourceLine(card) {
  const path = join(dir, "../../../..", card.path);
  if (!existsSync(path)) return card.line;
  const lines = readFileSync(path, "utf8").split("\n");
  if (lines[card.line - 1]?.trim()) return card.line;
  const found = lines.findIndex((line) => line.includes(card.symbol));
  return found === -1 ? card.line : found + 1;
}

export function renderCard(plan, c, { published = false } = {}) {
  const local = bookPath(c),
    prefix = relative(dirname(local), ".") + "/",
    research = prefix + "../",
    repo = research + "../../../";
  const pos = (id) => plan.waves.findIndex((w) => w.includes(id));
  const link = (id, full = false) => {
    const item = plan.map.get(id);
    return (
      "[" +
      taskName(item) +
      (full ? " " + item.title : "") +
      "](" +
      relative(dirname(local), bookPath(item)) +
      ")"
    );
  };
  const links = (ids) => joinList(ids, (id) => link(id));
  const w = pos(c.id),
    wave = w === -1 ? "增补" : waveLabel(w);
  const adj = plan.waves[w]?.filter((id) => id && id !== c.id) ?? [];
  const children = c.extension
    ? []
    : plan.children.get(c.id).filter((id) => !plan.map.get(id).extension);
  const m = stagesByMechanism[Number(c.mechanism.slice(1)) - 1];
  const [scenario, criterion] = journey[Number(c.journey.slice(1)) - 1];
  const relocate = (s) => s.replaceAll(/\]\((?!https?:)/g, "](" + research);
  const producer = sourceCreator(plan, c);
  const source = producer
    ? link(producer) + " 新建的 " + code(c.path + " · " + c.symbol)
    : rootLink(repo, c.path + "#L" + sourceLine(c), code(c.path + " · " + c.symbol));
  const slice = preparation(plan, c);
  const mechanism = rootLink(
    research,
    "mechanisms.md#" + m.heading.toLowerCase().replaceAll(" ", "-").replaceAll("&", ""),
    c.mechanism + " " + m.heading.split(" ")[1],
  );
  const project = (file, name) => rootLink(research, file, name);
  const guide = (file, name) => project("plan/" + file, name);
  const anchor = project("results/" + c.evidence + ".json", c.evidence + " 原始记录");
  const migration = c.files.some((f) => f.endsWith("migration.sql"));
  const env = c.pg
    ? "使用隔离 PostgreSQL 和项目 testkit。写入提交后换连接回读，失败事务验证零残留。"
    : "使用仓库 Vitest，直接调用业务函数或交互入口。时间、权限和外部边界用合成数据，保持离线。";
  const prior = plan.cards
    .filter((d) => plan.ancestors.get(c.id).has(d.id) && d.files.some((f) => c.files.includes(f)))
    .sort((a, b) => pos(a.id) - pos(b.id));
  const existing = c.existingTest || prior.some((d) => d.test === c.test);
  const rows = c.scope.map(
    ({ file, add }) =>
      "| " + code(file) + " | " + (add ? "新增" : "修改") + " | " + fileChange(c, file) + " |",
  );
  const extra = ddl[c.id];
  const contract =
    project("interfaces.md", "接口与错误语义") +
    " · " +
    project("database.md", "事务与锁序") +
    " · " +
    project("state-machines.md", "状态机");
  const limit = c.neverRemoteAddition
    ? c.limit.replace("及独立套件。", "、独立套件及第 4 节的密封列登记。")
    : c.id === "X0194"
      ? c.limit.replace(
          "只改三处读实现与独立套件。",
          "只改三处读实现、独立套件和第 4 节指定的三处旧测试。",
        )
      : c.limit;
  const todo = c.method.split("。").filter(Boolean);
  const out = [
    "# " + taskName(c) + " " + c.title,
    "",
    "## 基本信息",
    "",
    "- 所属模块　" + modules[c.module] + " · " + code(c.id),
    "- 所属阶段　" + wave + " · " + c.stage + " " + stages[Number(c.stage[1])],
    "- 建议开发人员　Dev " +
      c.lane +
      " 所在工作组 · 默认独立复核 Dev " +
      reviewer[c.lane] +
      "，实际人员以领取记录为准",
    "- 优先级　" + (c.module === "frontend" ? "P1" : "P0"),
    "- 预计编码时间　" + c.costs[1] + " 分钟",
    "- 预计测试时间　" + c.costs[2] + " 分钟",
    "- 预计总时间　" + c.minutes + " 分钟",
    "- 前置任务　" + (c.deps.length ? links(c.deps) : "无，可独立领取"),
    ...(slice
      ? [
          "- 可独立预做　" +
            links(slice.needs) +
            " 通过后按" +
            guide("README.md#独立预做", "预做规则") +
            "领取。" +
            slice.scope,
        ]
      : []),
    "- 可并行任务　" + (adj.length ? links(adj) : "按实时就绪表选择无写入冲突的任务"),
    "- 直接后继　" + (children.length ? links(children) : "见实时交接记录"),
    "- 关联接口契约　" + contract,
    "- 关联验证　" + anchor + " · " + project("experiments.md", "实验方法与局限"),
    "- 能力与验收　" +
      mechanism +
      " · " +
      project("rollout.md#完整旅程的通过条件", c.journey + " 联合验收") +
      " · " +
      guide("acceptance.md", "独立验收规则"),
    "",
    "## 1. 任务目标",
    "",
    c.deliver,
    "",
    "## 2. 背景",
    "",
    "**已有实现**　" + source + " 是本卡复用或对照的入口。",
    "",
    "**目标设计**　" + relocate(m.role),
    "",
    "**原型证据**　" +
      anchor +
      " 可核对" +
      (evidenceNotes[c.evidence] ?? "本项的隔离对照") +
      "。本卡的实现、接口和工时均为**提案**，仍需按第 10 节在产品路径验证。",
    "",
    "**风险**　" + limit,
    "",
    "## 3. 开始前需要阅读",
    "",
    "- 先看 " +
      source +
      " 和 " +
      rootLink(repo, "AGENTS.md", "仓库约束") +
      "。" +
      (migration ? "对照 " + project("integration.md", "兼容接入与普通角色回归") + "。" : ""),
    "- 对照 " +
      mechanism +
      " 和 " +
      project("rollout.md", c.stage + " 放行与回退") +
      "，核对 " +
      code(c.contract.split(" → ")[0]) +
      " 的边界。",
    "- " +
      (c.deps.length
        ? (slice ? "完整集成时读取 " : "读取 ") +
          links(c.deps) +
          " 的通过记录。合入对应产出后再建立本卡分支。"
        : "阅读" + guide("README.md", "首批领卡说明") + "。本卡不需要未实现的下游接口。"),
    "",
    "## 4. 修改范围",
    "",
    "| 文件路径 | 操作 | 修改内容 |",
    "| --- | --- | --- |",
    ...rows,
    "| " +
      code(c.test) +
      " | " +
      (existing ? "扩展" : "新增") +
      " | 保留原用例，覆盖第 10 节的成功和失败路径。 |",
    ...(c.regression
      ? [
          "| " +
            code(c.regression) +
            " | 扩展 | " +
            (c.id === "E15"
              ? "更新订阅能力断言，保留桌面通知覆盖，验证目标信号回读。"
              : c.id === "A03"
                ? "只更新策略上线前的本人不可读断言，保留无身份、越权和写入拒绝检查。"
                : c.id === "C32"
                  ? "为 C14 原有四个合法接手正例配置真实服务端 read 试用范围与兼容身份，更新原 policyRef 夹具，保留原断言。"
                  : c.regression === authorizationRegression
                    ? "为本卡新增路径补匿名 401 和实际登录无权限拒绝，保留完整授权矩阵与登录路径穷举。"
                    : "在既有穷举表中声明 goal 为 false，禁止回放历史工具输入与结果。") +
            " |",
        ]
      : []),
    ...(c.companionSuites?.map(({ test, readOnly }) => {
      const file = code(test);
      if (readOnly) return `| ${file} | 复验 | 保持既有精确断言原样并全量复验。 |`;
      if (c.id === "A34") {
        const mode = test.startsWith("apps/mobile/") ? "新增" : "扩展";
        return `| ${file} | ${mode} | 验证断流换账号后恢复前台时，旧账号迟到响应不能污染当前缓存。 |`;
      }
      if (c.id === "D28" && test === "packages/adapters/src/routines/routine-http-watch.test.ts") {
        return `| ${file} | 扩展 | 补同次观测的可信报价绑定及缺失或失效授权的回归，保留原观测断言。 |`;
      }
      if (c.id === "E17" && test === "apps/api/src/goals/router.postgres.test.ts") {
        return `| ${file} | 扩展 | 只将未装配答复服务的拒绝码改为 NOT_FOUND，保留其余拒绝和只读断言。 |`;
      }
      if (test === "packages/db/src/database/row-security.postgres.test.ts")
        return `| ${file} | 扩展 | 只新增本卡私表的精确模型、唯系统策略及真实回读矩阵。原有断言保持。 |`;
      if (c.id === "X0194")
        return `| ${file} | 扩展 | 仅在精确对象与键集合断言补入 \`displayTitle: null\` 和 \`displayTitle\` 键，保留原有断言。 |`;
      if (c.id === "B31")
        return `| ${file} | 扩展 | 保留原有断言，验证原生确认、范围变更后旧确认失效、取消和切换账号时零提交。 |`;
      return `| ${file} | 扩展 | 保留原有断言，覆盖本卡涉及的行为。 |`;
    }) ?? []),
    "",
    "只改表内文件。禁止修改 " +
      joinList(forbidden.filter((file) => !c.files.includes(file)).slice(0, 2), code) +
      " 和既有迁移历史。" +
      (prior.length ? "共享文件先等 " + links(prior.map((d) => d.id)) + " 的交接。" : "") +
      guide("schedule.md#共享文件顺序", "查看文件交接顺序") +
      "。",
    "",
    "## 5. 实现步骤",
    "",
    "1. 打开 " +
      code(c.scope[0]?.file ?? c.test) +
      "，" +
      (c.scope.length ? "按第 7 节定位或补充入口" : "复用既有测试夹具布置初始状态") +
      "。先在 " +
      code(c.test) +
      " 写出能反映本卡风险的失败断言。",
    ...todo.map((sentence, i) => i + 2 + ". " + sentence + "。"),
    ...(c.id === "C01"
      ? [
          "   - 范围补遗　检查 " +
            rootLink(repo, c.regression + "#L265", "触发器穷举表") +
            " 与 " +
            rootLink(repo, "packages/adapters/src/runs/turn/tool-step-calls.ts#L136", "回放规则") +
            "。只增加 goal 的拒绝预期，保留未知触发器默认拒绝。不得给 goal 开放历史工具调用或删除穷举断言。",
        ]
      : []),
    todo.length +
      2 +
      ". " +
      (migration ? "重新生成 Prisma 客户端，检查新关系和 RLS 注册。" : "") +
      env +
      "按第 10 节运行故障对照并恢复。",
    "",
    "## 6. 数据结构",
    "",
    extra
      ? code(extra[1]) +
        "　" +
        extra[2] +
        " 对照 " +
        project("lab/schema.sql#L" + extra[0], "隔离原型 DDL") +
        "，实现时使用正式 Prisma 映射。"
      : "本卡使用 " +
        code(c.contract) +
        "。下列为合成场景，含布置环境和调用所需的字段。仅将已声明的输入传给接口，身份和数据库状态由夹具提供。",
    "",
    "```json",
    JSON.stringify(c.input, null, 2),
    "```",
    "",
    "## 7. 接口契约",
    "",
    "- " + (migration ? "数据库约束" : "调用或测试边界") + "　" + code(c.contract),
    "- 成功与回读　" + c.expected,
    ...(c.id === "C09"
      ? [
          "- 同事务组合　调用方从数据库包根调用 `lockGoalForWork` → `receiveIn` → `openBatchIn`。先取工作锁和成员、私聊共享锁，再接收并开批。用并发回归覆盖另一事务先锁私聊行再取目标行的交错。",
        ]
      : []),
    "- 事件与事务　" +
      (migration
        ? "新增结构沿用现有迁移路径。建表与回归不发布业务事件。"
        : c.pg
          ? "仅在对应事务提交后观察结果。回滚时不能发出成功信号，等待外部响应时不持有数据库锁。"
          : c.module === "frontend" || c.module === "sync"
            ? "只按显式意图或合法信号推动本次操作。无变化不发新工作，客户端不轮询。"
            : "内部结果交给调用方处理，本卡不新增独立 HTTP 路由或轮询器。"),
    "- 错误与拒绝　" + c.bad,
    "",
    "## 8. UI 要求",
    "",
    surface(c),
    "",
    "## 9. 边界情况",
    "",
    "- 本卡限制　" + limit,
    "- 授权边界　" + relocate(m.access),
    "- 恢复约束　" + relocate(m.recovery),
    "",
    "这些是所属机制的联调边界。超出第 4 节的改动交给对应任务，不扩大本卡范围。",
    "",
    "## 10. 测试方法",
    "",
    "- 测试文件　" + code(c.test),
    "- 输入和预期　" + c.good,
    "- 反例和预期　" + c.bad,
    "- 手动复核与故障对照　" + c.mutation,
    "- 测试条件　" + env + "故障仅在隔离副本注入，保留失败断言和修复后输出，禁止提交故障改动。",
    "",
    "从仓库根执行。现在可运行任务预检。",
    "",
    "```sh",
    ...(c.pg
      ? [
          "shared=$(git rev-parse --path-format=absolute --git-common-dir)",
          'plan="$(dirname "$shared")/docs/super-agent/always-on/plan"',
          'RAKAZO_BOARD_WORKTREE=1 node "$plan/board.mjs" check ' + c.id,
        ]
      : [command + " check " + c.id]),
    "```",
    "",
    "实现后再运行以下命令。预检不能代替这些行为测试。",
    "",
    "```sh",
    ...(migration || (c.regression && c.id !== "E15")
      ? ["(cd packages/db && node node_modules/prisma/build/index.js generate)"]
      : []),
    ...(c.pg
      ? [
          "# me 使用领取人代号，复核时使用简报的 pgOwner。沿用上方 plan。",
          "# verify 在共享容器的临时库中执行下列命令",
          "# " + c.command,
          ...(c.companionSuites?.map(({ command }) => "# " + command) ?? []),
          ...(c.regression ? ["# " + c.regressionSuite.command] : []),
          'RAKAZO_BOARD_WORKTREE=1 node "$plan/agents/pg.mjs" "$me" run node "$plan/board.mjs" verify ' +
            c.id,
        ]
      : [
          c.command,
          ...(c.regression ? [c.regressionSuite.command] : []),
          ...(c.companionSuites?.map(({ command }) => command) ?? []),
          command + " verify " + c.id,
        ]),
    "```",
    "",
    "## 11. 验收标准",
    "",
    "- [ ] " + c.good,
    "- [ ] " + c.bad,
    "- [ ] " + c.expected,
    ...(c.companionSuites
      ? [
          // Keep the frozen X0208 book reproducible. Live briefs use the actual suite count.
          c.id === "X0194" || (published && c.id === "X0208")
            ? "- [ ] 主套件与三套配套旧测试全部通过，无跳过。旧测试仅补齐新增字段的精确断言。"
            : c.id === "A34"
              ? "- [ ] 主套件及第 4 节列出的两套客户端测试通过，无跳过。"
              : `- [ ] 主套件与 ${c.companionSuites.length} 套配套回归全部通过，无跳过。`,
        ]
      : []),
    ...(c.regression
      ? [
          c.id === "E15"
            ? "- [ ] 通知钩子与回读测试均通过，保留桌面提醒并显式请求目标信号。"
            : c.id === "A03"
              ? "- [ ] 本卡和 A02 两套数据库测试分别通过。对独立目标核实本人读一行、同空间其他成员与空身份读零行，请求角色不能写入。不得依赖其他测试留下的行数。"
              : c.id === "C32"
                ? "- [ ] 主套件与 C14 配套套件分别通过。缺试用配置、异空间、过期或旧版本均零认领，普通 Run 仍可认领。保留原栅栏、续租、失败与其余断言。"
                : c.regression === authorizationRegression
                  ? "- [ ] 主套件与授权矩阵分别在 PostgreSQL 通过。匿名请求返回 401，已登录无权限请求被拒。保留既有授权断言，允许后续卡合法新增路径。"
                  : "- [ ] 删除 goal 的穷举项会失败。补回 false 后两套测试分别通过，工具历史仍不可回放。",
        ]
      : []),
    "- [ ] 故障对照能复现错误，恢复后指定文件至少两条行为用例通过，无跳过，无范围外变更。",
    "- [ ] " +
      (migration
        ? "新迁移向后兼容，普通角色隔离和唯一性断言通过。"
        : c.stage === "G7"
          ? "附本次旅程的原始计数、适用端和版本证据。"
          : "本人提交，独立复核者在同一版本重跑，文件摘要相符。"),
    "- [ ] " +
      code("pnpm checks") +
      "、" +
      code("pnpm lint") +
      "、" +
      code("pnpm check") +
      " 和适用 CI 通过。缺证据或行为不符时按" +
      guide("acceptance.md", "退回规则") +
      "处理。",
    "",
    "**联合验收关联**　" +
      c.journey +
      " " +
      scenario +
      "。" +
      criterion +
      "。该旅程由相关卡共同证明。",
    "",
    "## 12. 时间预算",
    "",
    "| 工作内容 | 分钟 |",
    "| --- | --- |",
    ...["阅读现有代码", "编码", "编写并执行测试", "调试及负对照", "整理证据与交接"].map(
      (label, i) => "| " + label + " | " + c.costs[i] + " |",
    ),
    "| 合计 | " + c.minutes + " |",
    "",
    "距两小时还有 " +
      (120 - c.minutes) +
      " 分钟。独立审核和 CI 排队另计。记录实际用时，预计无法完成时先标记阻塞并拆出剩余工作。",
    "",
    "## 13. 交接说明",
    "",
    "提交 " +
      code(c.id) +
      " 的正例、反例、故障对照和五段实际用时。复核人对照 " +
      code(c.test) +
      " 的结果与提交范围。通过记录落盘后，满足全部前置的后继才可领取。",
    "",
    ...(children.length
      ? children.map(
          (id) =>
            "- " +
            waveLabel(pos(id)) +
            " · " +
            plan.map.get(id).lane +
            " 组接 " +
            link(id, true) +
            "。",
        )
      : [
          "- 本卡没有预排的直接后继。增补依赖可用 " +
            code("board.mjs show " + c.id) +
            " 查看。完成不代表已获上线许可。",
        ]),
    "",
    rootLink(prefix, "index.md", "全部任务") +
      " · " +
      guide("schedule.md", "五人排期") +
      " · " +
      guide("README.md", "领取与增补") +
      " · " +
      guide("acceptance.md", "验收与退回"),
    "",
  ];
  return out.join("\n");
}
// Biome pads table columns and wraps embedded JSON. Preserve cell content and field order.
export function comparable(text) {
  return text
    .replaceAll(/^\|.*\|$/gm, (line) =>
      line
        .split("|")
        .map((cell) => cell.trim().replace(/^-{3,}$/, "---"))
        .join("|"),
    )
    .replaceAll(
      /```json\n([\s\S]*?)\n```/g,
      (_, data) => "```json\n" + JSON.stringify(JSON.parse(data)) + "\n```",
    );
}
export function writeBook(plan, c, check = false) {
  const file = join(bookRoot, bookPath(c)),
    text = renderCard(plan, c, { published: true });
  if (check)
    assert(
      existsSync(file) && comparable(readFileSync(file, "utf8")) === comparable(text),
      taskName(c) + " 任务书缺失或过期，请按计划源重建",
    );
  else {
    if (existsSync(file) && comparable(readFileSync(file, "utf8")) === comparable(text)) return;
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
  }
}

export function indexPage(plan) {
  const row = (c) =>
    "| [" +
    taskName(c) +
    " " +
    c.title +
    "](" +
    bookPath(c) +
    ") | " +
    c.id +
    " | " +
    c.stage +
    " | " +
    c.minutes +
    " | " +
    (c.deps.join("、") || "无") +
    " |";
  const table = (cards) => [
    "| 任务书 | 组内编号 | 阶段 | 分钟 | 前置 |",
    "| --- | --- | --- | --- | --- |",
    ...cards.map(row),
    "",
  ];
  const lines = [
    "# Always-on 开发任务清单",
    "",
    "首版 " +
      plan.cards.length +
      " 张独立任务书。按模块查改动，按编号查细节，按验收记录领取。五个工作组可以随时加入新人，增补卡不改变以下编号、排期或已领工作。",
    "",
    "[开始领卡或扩编](../plan/README.md) · [批次及文件交接](../plan/schedule.md) · [验收与退回](../plan/acceptance.md) · [实验记录](../plan/experiments.md) · [架构总览](../README.md)",
    "",
    "## 首批可独立开工",
    "",
    ...table(plan.waves[0].map((id) => plan.map.get(id))),
    "在仓库根执行单卡预检。将示例编号换成任意卡号，命令也接受组内编号。",
    "",
    "```sh",
    command + " check TASK-0008",
    command + " show A02",
    command + " status",
    "```",
    "",
    "每卡有一份合成场景、一个限定写入清单和一条实施测试命令。P0 先保障数据、执行与验收安全，P1 补足交互。两者均需通过。两小时是含读码、调试和交接的估算，真人用时另记。",
    "",
    "## 按模块查找",
    "",
  ];
  const groups = Object.entries(modules).map(([key, title]) => ({
    key,
    title,
    cards: plan.cards.filter((c) => c.module === key).toSorted((a, b) => a.number - b.number),
  }));
  for (const { key, title, cards } of groups)
    lines.push(
      "- [" +
        title +
        "](" +
        key +
        "/) · " +
        cards.length +
        " 张 · " +
        cards.reduce((n, c) => n + c.minutes, 0) +
        " 人分钟",
    );
  lines.push(
    "",
    "增补任务从 [extensions](extensions/) 查看，使用 " +
      code("board.mjs list") +
      " 查询本地台账中的完整范围与后继。",
    "",
    "## 接口交接",
    "",
    "| 共享操作 | 输入与投影 | 接入与验证 |",
    "| --- | --- | --- |",
  );
  for (const [op, definition, handler] of [
    ["create", "E02", "E10"],
    ["get", "E05", "E11"],
    ["list", "E05", "E11"],
    ["history", "E05", "E11"],
    ["command", "E03", "E12"],
    ["revise", "E03", "E12"],
    ["answer", "E04", "E17"],
    ["review", "E04", "E18"],
    ["markRead", "E04", "E20"],
  ]) {
    const link = (id) => "[" + id + "](" + bookPath(plan.map.get(id)) + ")";
    lines.push(
      "| " +
        code("goals." + op) +
        " | " +
        link(definition) +
        " | " +
        link(handler) +
        (Number(handler.slice(1)) <= 12 ? " → " + link("E13") : "") +
        " |",
    );
  }
  lines.push("");
  for (const group of groups) lines.push("## " + group.title, "", ...table(group.cards));
  return lines.join("\n");
}
export function books(plan, check = false) {
  for (const c of plan.cards) writeBook(plan, c, check);
  const path = join(bookRoot, "index.md"),
    out = indexPage(plan);
  if (check) assert(comparable(readFileSync(path, "utf8")) === comparable(out), "请重建任务索引");
  else if (!existsSync(path) || comparable(readFileSync(path, "utf8")) !== comparable(out))
    writeFileSync(path, out);
}
