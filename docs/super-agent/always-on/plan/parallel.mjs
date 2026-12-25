// Explicit offline slices. Original deps and card hashes still govern integration and acceptance.
const slices = new Map([
  ["D27", [["D03"], "在 D03 的真实检索入口跑固定样本和过滤顺序反例。D04 接入后复验授权上下文。"]],
  [
    "B35",
    [["B29"], "同包调用通知决策和评分函数，按普通与紧急样本对照。B34 负责真实回执，禁止外发。"],
  ],
  [
    "C29",
    [["C05"], "只做结构化故障分类与备份意图的离线测试。C17 接入后复验接管，不启动作业。"],
  ],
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
  if (!entry || c.pg || c.existingTest || c.regression || c.extension) return;
  const [needs, scope] = entry;
  if (!needs.every((key) => plan.ancestors.get(c.id).has(key))) return;
  if (
    !c.scope.every((s) => s.add) ||
    !c.files.every(
      (file) =>
        file.startsWith("packages/") &&
        plan.writes.get(file).every((key) => key === c.id || plan.ancestors.get(key).has(c.id)),
    )
  )
    return;
  return { needs, scope };
}

export function preparationInputs(plan, card) {
  const slice = preparation(plan, card);
  if (!slice) throw Error(card.id + " 未开放独立预做");
  return slice.needs;
}

export function preparationAncestors(plan, card) {
  return new Set(preparationInputs(plan, card).flatMap((key) => [key, ...plan.ancestors.get(key)]));
}
