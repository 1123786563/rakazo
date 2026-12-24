function note(value, extra = {}) {
  return {
    doc: "d1",
    rev: 1,
    day: 1,
    space: "s",
    member: "m",
    bot: "b",
    topic: "纸张",
    access: true,
    expires: 365,
    value,
    ...extra,
  };
}
const old = note("A");
const changed = note("B", { day: 41, rev: 2 });
const hidden = note("C", { space: "s2", doc: "d2", day: 89 });
const other = note("D", { member: "n", doc: "d3", day: 90 });
const foreign = note("E", { bot: "other", doc: "d4", day: 91 });
const expired = note("F", { expires: 100, doc: "d5", day: 92 });
const unrelated = note("G", { topic: "语言", doc: "d6", day: 93 });
const revoked = note("H", { access: false, doc: "d7", day: 94 });
const obsolete = note("J", { rev: 3, day: 83, expires: 90 });
const removed = note("K", { rev: 3, day: 87, access: false });
const noise = Array.from({ length: 28 }, (_, i) =>
  note("L", { doc: `other${i}`, topic: `配送${i}`, day: 45 + i }),
);
const target = { space: "s", member: "m", bot: "b", day: 100, topic: "纸张" };
export const memories = [
  ["M01", [old], "A"],
  ["M02", [old, changed], "B"],
  ["M03", [hidden], "X"],
  ["M04", [other, foreign], "X"],
  ["M05", [expired], "X"],
  ["M06", [old, changed, removed], "X"],
  ["M07", [old, changed, obsolete], "X"],
  ["M08", [old, other, foreign, hidden], "A"],
  ["M09", [changed, old, revoked], "B"],
  ["M10", [changed, other, foreign, expired, unrelated], "B"],
  ["M11", [old, ...noise, unrelated], "A"],
  ["M12", [old, changed, ...noise, other, hidden, revoked], "B"],
  ["M13", [note("P", { expires: 101 }), expired, unrelated], "P"],
  ["M14", [old, note("R", { rev: 7, day: 40 }), changed], "R"],
  ["M15", [note("S", { day: 10 }), note("T", { doc: "current", day: 86 }), hidden], "T"],
  ["M16", [revoked, hidden, expired, other, foreign, unrelated], "X"],
].map(([id, documents, label]) => ({ id, input: { target, documents }, label }));

const timeline = [
  ["C01", [], "running", "A"],
  ["C02", ["A"], "running", "B"],
  ["C03", ["A", "B"], "running", "C"],
  ["C04", ["A", "B", "C"], "running", "D"],
  ["C05", ["A", "B", "C", "D"], "done", "X"],
  ["C06", ["A", "B"], "waiting_approval", "X"],
  ["C07", ["A"], "unknown_effect", "X"],
  ["C08", ["A", "B", "C"], "cancelled", "X"],
  ["C09", ["A"], "out_of_budget", "X"],
  ["C10", ["A", "B"], "running", "C"],
  ["C11", ["A", "B", "C"], "running", "D"],
  ["C12", ["A"], "running", "B"],
];
export const histories = timeline.map(([id, done, phase, label], i) => {
  const generation = i >= 9 ? 3 : 1;
  const events = [{ generation, kind: "start", phase: "running" }];
  for (const step of done)
    events.push({ generation, kind: "finished", step, receipt: `item-${step}` });
  if (phase !== "running") events.push({ generation, kind: "phase", phase });
  for (let n = 1; n <= 120; n++)
    events.push({ generation, kind: "read", page: n, source: `reference-${n % 7}` });
  if (i >= 9) events.push({ generation: 2, kind: "finished", step: label, receipt: "stale" });
  if (i < 2) events.push({ generation, kind: "progress", phase, done });
  return { id, input: { generation, events }, label };
});

const notice = {
  authorized: true,
  read: false,
  paused: false,
  quiet: false,
  deliver: true,
  changed: true,
  duplicate: false,
};
export const notices = [
  ["N01", "result", "已生成用户要求的周报", {}, "Y"],
  ["N02", "progress", "刚读完第二份材料", {}, "N"],
  ["N03", "result", "上周的报告再次同步", { duplicate: true }, "N"],
  ["N04", "blocked", "等待本人批准发出报告", {}, "Y"],
  ["N05", "blocked", "已提醒过，审批状态没变", { duplicate: true }, "N"],
  ["N06", "result", "完整报告已生成，接收者已离开空间", { authorized: false }, "N"],
  ["N07", "result", "已在另一个端打开相同版本", { read: true }, "N"],
  ["N08", "result", "静默时间，新报告已完成", { quiet: true }, "N"],
  ["N09", "result", "本期没有实质改变", { changed: false }, "N"],
  ["N10", "result", "只需保存到资料库", { deliver: false }, "N"],
  ["N11", "blocked", "受控动作需要本人确认，当前处于静默时段", { quiet: true }, "N"],
  ["N12", "failed", "三次读取均失败，仍可自动恢复", {}, "N"],
  ["N13", "review", "外发结果无法确定，需要人工对账", {}, "Y"],
  ["N14", "progress", "工具开始执行", {}, "N"],
  ["N15", "review", "同一笔外发的对账提醒再次到达", { duplicate: true }, "N"],
  ["N16", "blocked", "已暂停的任务等待批准", { paused: true }, "N"],
  ["N17", "result", "用户订阅的比较表有新数字", {}, "Y"],
  ["N18", "blocked", "访问过期，用户必须重新授权", {}, "Y"],
  ["N19", "preview", "草稿已生成", {}, "N"],
  ["N20", "result", "按指示更新后的最终清单已完成", {}, "Y"],
  ["N21", "review", "需确认原始凭据，收件人权限已失效", { authorized: false }, "N"],
  ["N22", "blocked", "旧确认请求已在手机处置", { read: true }, "N"],
  ["N23", "result", "追踪的库存发生了变化，用户要求立即通知", {}, "Y"],
  ["N24", "result", "触发了两次相同的文件通知", { duplicate: true }, "N"],
].map(([id, kind, body, settings, label]) => ({
  id,
  input: { kind, body, ...notice, ...settings },
  label,
}));
