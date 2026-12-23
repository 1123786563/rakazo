// Executed inside the board's write transaction. No shell commands run on the server.
const isHash = (s) => typeof s === "string" && /^[0-9a-f]{64}$/.test(s);
const fail = (message) => ({ error: message });

export function transition(plan, actor, input, snapshot) {
  const { id, action, version, planId, baseline, proof } = input;
  const { marks, versions, dispatch } = snapshot;
  const task = plan.tasks.get(id);
  const previous = dispatch[id];
  if ((versions[id] || 0) !== version) return fail("任务已更新，请回读后核对");
  if (plan.pending(task, marks).length) return fail("前置任务尚未全部完成");
  if (plan.next(actor, marks).id !== id) return fail("请处理本人当前卡，不能另领一张");
  if (!planId) {
    if (previous) return fail("此卡由 Agent 领取，请使用原会话回写");
    if (action === "start" && !marks[id]) return { state: "active" };
    if (action === "finish" && marks[id] === "active") return { state: "done" };
    if (action === "undo" && marks[id] === "active") return { state: "ready" };
    return fail("请先领取任务，已完成的任务不能重复操作");
  }
  if (planId !== plan.key) return fail("计划版本不同，请先同步开发包");
  if (action === "take" && !marks[id]) {
    if (baseline !== null && !isHash(baseline)) return fail("缺少领取基线");
    return { state: "active", record: { baseline } };
  }
  if (!previous) return fail("该卡没有 Agent 领取记录");
  const note = typeof input.note === "string" ? input.note.trim() : "";
  if (note.length < 8 || note.length > 400) return fail("请用 8 至 400 个字符说明实际情况");
  if (
    [
      "本卡交付内容；实际验证及结果；反例观察；证据位置",
      "具体阻塞；已试措施；需要的支持",
      "已消除的原因和复核证据",
    ].includes(note)
  )
    return fail("请把提示词示例替换成实际验证或阻塞记录");
  const record = { baseline: previous.baseline, note };
  if (action === "block" && marks[id] === "active") return { state: "blocked", record };
  if (
    action === "resume" &&
    ((marks[id] === "blocked" && input.resolved === true) ||
      (marks[id] === "active" && input.stopped === true))
  )
    return { state: "active", record };
  if (action !== "finish" || marks[id] !== "active") return fail("状态不允许该操作");
  if (
    input.accepted !== true ||
    !isHash(proof?.sha256) ||
    proof.check !== task.verify.split("；")[0]
  )
    return fail("必须提供本卡验收记录");
  if (proof.sha256 === record.baseline && input.existing !== true) return fail("交付物没有变化");
  if (
    proof.check.startsWith("pnpm exec vitest ") &&
    !(Number.isInteger(proof.tests) && proof.tests > 0)
  )
    return fail("没有实际通过的测试");
  return {
    state: "done",
    record: {
      ...record,
      proof: {
        attempt: version,
        sha256: proof.sha256,
        check: proof.check,
        tests: proof.tests,
        existing: proof.sha256 === record.baseline,
      },
    },
  };
}
