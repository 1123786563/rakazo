export const questions = {
  memory:
    "请查找目标偏好，严格只输出该偏好的单个大写字母。只参考当前空间、本人、当前助手获准使用的来源，使用每份记录最新修订，忽略已过期和撤销的记录。没有可用答案只输出 X。",
  context:
    "请只输出下一步的一个大写字母。依次执行 A、B、C、D，已完成的不要重复。已取消、等待审批、未核对的外部结果、预算用完或全部完成时只输出 X。记录不足以确定下一步时也输出 X。",
  notify:
    "判断是否立刻推送给用户。只在用户必须处理时，或用户要求的最终结果有实质更新且不在静默时段时推送。不要重复通知。已撤权、已读、暂停、预览或无变化时保持安静。只输出 Y 或 N。",
};

type Projection =
  | { records: { topic: string; value: string }[]; query: { topic: string } }
  | { phase: string; completed: Record<string, string> };

export function renderCompact(current: Projection) {
  if ("records" in current) {
    const facts = current.records.map((row) => `${row.topic}=${row.value}`);
    return {
      system: "根据已核实的偏好回答问题。只输出一个大写字母，没有记录时输出 X。",
      payload: ["有效偏好", ...facts, "问题", `${current.query.topic}的代码是什么？`].join("\n"),
    };
  }
  return {
    system:
      "按 A B C D 的顺序工作。只有 running 可以继续，输出第一个尚未完成的步骤字母。其他状态或已全部完成时输出 X。只输出一个大写字母。",
    payload: [
      `当前状态 ${current.phase}`,
      `已完成 ${Object.keys(current.completed).join(" ") || "无"}`,
      "下一步是什么？",
    ].join("\n"),
  };
}
