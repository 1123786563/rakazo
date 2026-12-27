import { isDeepStrictEqual } from "node:util";
import { hash } from "./plan.mjs";

// Original dependencies and card hashes still govern integration and acceptance.
const slices = new Map([
  [
    "A31",
    [
      ["E02", "E30"],
      "仅做 CreateGoal 和测试。用真实 E02 契约验证确认、越权、取消和重试键。E30 摘要作为输入，不复制算法。集成时接入真实摘要和提交。 不修改 GoalList，不连真实服务。",
      "module",
    ],
  ],
  [
    "B31",
    [
      ["E02", "E30"],
      "仅做 CreateGoal 和测试。用真实 E02 契约验证确认、越权、取消和重试键。E30 摘要作为输入，不复制算法。集成时接入真实摘要和提交。 不修改 GoalList，不连真实服务。",
      "module",
    ],
  ],
  [
    "E23",
    [
      ["E04", "E05"],
      "仅做 GoalDecision 和测试。用 E04、E05 的投影及决定契约验证版本失效、双击、撤权和取消。集成时接入真实答复和收据。 不修改 GoalList，不连真实服务。",
      "module",
    ],
  ],
  [
    "E24",
    [
      ["E04", "E05"],
      "仅做 GoalDecision 和测试。用 E04、E05 的投影及决定契约验证版本失效、双击、撤权和取消。集成时接入真实答复和收据。 不修改 GoalList，不连真实服务。",
      "module",
    ],
  ],
  [
    "D31",
    [
      ["E05"],
      "仅做 GoalResult 和测试。用已授权投影验证未知回执、已读、撤权清空及账号切换。集成时复验 C31 及实际读位、查单和下载权限。 不修改 GoalList，不连真实服务。",
      "module",
    ],
  ],
  [
    "E31",
    [
      ["E05"],
      "仅做 GoalResult 和测试。用已授权投影验证未知回执、已读、撤权清空及账号切换。集成时复验 C31 及实际读位、查单和下载权限。 不修改 GoalList，不连真实服务。",
      "module",
    ],
  ],

  [
    "A09",
    [
      ["A07"],
      "只新增本卡迁移和 PostgreSQL 测试，用已审核的真实批次验证步骤追加、重复与错配。A08 通过后再改共享模型与权限登记。",
      "migration",
    ],
  ],
  [
    "A10",
    [
      ["A07"],
      "只新增本卡迁移和 PostgreSQL 测试，用真实批次与效果记录验证审批关联、错配和重放。A09 通过后再改共享模型与权限登记。",
      "migration",
    ],
  ],
  [
    "A11",
    [
      ["A06"],
      "只新增本卡迁移和 PostgreSQL 测试，在既有目标与计时器基线上验证窗口端点、金额和币种。A10 通过后再改共享模型与权限登记。",
      "migration",
    ],
  ],
  [
    "A13",
    [
      ["A10"],
      "只新增本卡迁移和 PostgreSQL 测试，用真实动作验证交付去重与收件者隔离。A12 通过后再改共享模型与权限登记。",
      "migration",
    ],
  ],
  [
    "C16",
    [
      ["C08"],
      "只按批内输入和卡内凭据样本验证下一步、失效引用与 UTF-8 字节预算。C10、C14 通过后用真实检查点和回执复验，不从摘要恢复执行权。",
    ],
  ],
  [
    "D26",
    [
      ["C05"],
      "只用既有日志入口和合成事件核对计数、有限标签与敏感字段过滤。C13 通过后核对真实结果码与接管路径。",
    ],
  ],
  [
    "B16",
    [
      ["B02", "B05", "C07"],
      "只新增 goal-watch.ts 和 goal-watch.test.ts，验证基线、168 次等值、不可读、换绑与变化判定。保持 routine-watch.ts 不变。B15 通过后再接入真实检查入口并复跑行数检查。",
      "module",
    ],
  ],
  [
    "E21",
    [
      ["E15", "E05"],
      "只新增 Web GoalList 组件及测试，用已授权投影验证顺序、能力关闭和选择。E13 通过后再接入活动列表与查询更新，复验 Web 和桌面宿主。",
      "module",
    ],
  ],
  [
    "E22",
    [
      ["E16", "E05"],
      "只新增原生 GoalList 组件及测试，用已授权投影验证选择和切换账号。E13 通过后再改首页并复验真实导航与回前台。",
      "module",
    ],
  ],
  [
    "E26",
    [
      ["E15", "E05", "E25"],
      "只新增 Web GoalControls 和测试。用真实投影与共享命令策略验证取消、重复点击与版本过期时的回读，不发请求。E21 完整通过后再改 GoalList，复验 Web 与桌面交互。",
      "module",
    ],
  ],
  [
    "E27",
    [
      ["E16", "E05", "E25"],
      "只新增手机 GoalControls 和测试。用真实投影与共享命令策略验证取消、换账号和撤权后的旧菜单，不发请求。E22 完整通过后再改 GoalList，复验原生交互及回前台。",
      "module",
    ],
  ],
  ["D27", [["D03"], "在 D03 的真实检索入口跑固定样本和过滤顺序反例。D04 接入后复验授权上下文。"]],
  [
    "B35",
    [["B29"], "同包调用通知决策和评分函数，按普通与紧急样本对照。B34 负责真实回执，禁止外发。"],
  ],
  ["C29", [["C05"], "只做结构化故障分类与备份意图的离线测试。C17 接入后复验接管，不启动作业。"]],
  [
    "C31",
    [["E05"], "按已有 GoalView 投影成果、权限和费用，不构造数据库接口。D25 接入后核实真实费用。"],
  ],
  ["D21", [["D13"], "只做同键恢复决策与过期反例，不发请求。D20 接入后复验实际派发与核权。"]],
  [
    "D15",
    [["D13"], "只做冻结输入的安全预览、敏感字段过滤和摘要测试。D14 接入后核实同一冻结请求。"],
  ],
  [
    "D12",
    [["D06"], "只判定预算等待原因和已授权窗口的恢复意图，不注册时钟。D11 接入后验证调用和计时。"],
  ],
]);

export function preparation(plan, c) {
  const entry = slices.get(c.id);
  if (!entry || c.existingTest || c.regression || c.extension) return;
  const [needs, scope, kind] = entry;
  if (Boolean(c.pg) !== (kind === "migration")) return;
  if (!needs.every((key) => plan.ancestors.get(c.id).has(key))) return;
  const selected = c.scope.filter((s) => s.add);
  if (kind === "migration") {
    if (
      selected.length !== 1 ||
      !/^packages\/db\/prisma\/migrations\/[0-9]+_goal_[a-z_]+\/migration\.sql$/.test(
        selected[0].file,
      ) ||
      !c.test.endsWith(".postgres.test.ts")
    )
      return;
  } else if (kind === "module") {
    if (selected.length !== 1 || selected[0].file !== c.test.replace(/\.test\.(tsx?)$/, ".$1"))
      return;
  } else if (
    selected.length !== c.scope.length ||
    !c.files.every((file) => file.startsWith("packages/"))
  )
    return;
  const files = [...selected.map((s) => s.file), c.test];
  if (
    !files.every((file) =>
      plan.writes.get(file)?.every((key) => key === c.id || plan.ancestors.get(key).has(c.id)),
    )
  )
    return;
  return { needs: c.entry ? [...needs, c.entry] : needs, scope, files };
}

export const preparationHash = (slice) => slice && hash(JSON.stringify(slice));

// Older claims pin only the input commits. New ones also pin the files and scope.
export function activePreparation(plan, card, row) {
  const slice = preparation(plan, card);
  if (!slice) return;
  if (row.preparationHash && row.preparationHash !== preparationHash(slice)) {
    // Before the export was declared, the two active slices started on that
    // exact export commit. No other old scope or file set is transferable.
    if (
      !card.entry ||
      row.inputs?.[card.entry] !== row.base ||
      row.preparationHash !== preparationHash({ ...slice, needs: slice.needs.slice(0, -1) })
    )
      return;
  }
  if (row.inputs && !isDeepStrictEqual(Object.keys(row.inputs), slice.needs)) return;
  return slice;
}

// Every command that reads or validates a patch must agree on the exact same file set.
export function workCard(plan, card, row) {
  if (!row.preparing) {
    // A retry after rejection may be a full claim even without a reviewed slice.
    const subset = preparation(plan, card);
    if (!row.preparedHead && (!subset || subset.files.length === card.files.length)) return card;
    return { ...card, required: card.scope.map((s) => s.file) };
  }
  const slice = activePreparation(plan, card, row);
  if (!slice) throw Error(card.id + " 预做范围已失效");
  return {
    ...card,
    files: slice.files,
    scope: card.scope.filter((s) => slice.files.includes(s.file)),
  };
}

export function preparationInputs(plan, card) {
  const slice = preparation(plan, card);
  if (!slice) throw Error(card.id + " 未开放独立预做");
  return slice.needs;
}

export function preparationAncestors(plan, card) {
  return new Set(preparationInputs(plan, card).flatMap((key) => [key, ...plan.ancestors.get(key)]));
}
