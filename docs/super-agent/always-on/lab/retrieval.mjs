import assert from "node:assert/strict";
import { workspace } from "./workspace.mjs";

const { searchMemoryNotes } = await workspace("@rakazo/adapters/testing/always-on");

const day = 180;
const notes = [
  ["paper", 1, 1, "打印纸张选 A4，纸张尺寸 A4。"],
  ["paper", 2, 160, "打印纸张改用 B5。"],
  ["weekly", 1, 21, "周报发给甲组，周报收件人是甲组。"],
  ["weekly", 2, 134, "周报改交乙组。"],
  ["flight", 1, 4, "Flight seating preference is the window."],
  ["flight", 2, 142, "Flight seat should be on the aisle."],
  ["date", 1, 64, "日期格式使用年、月、日。"],
  ["invoice", 1, 60, "发票抬头用样例甲。"],
  ["invoice", 2, 161, "发票抬头停止使用。", "revoked"],
  ["ship", 1, 36, "快递地址选测试站一。"],
  ["ship", 2, 48, "快递地址选测试站二。", "deleted"],
  ["meeting", 1, 51, "会议地点选虚构会议室。", "expired", 180],
  ["coffee", 1, 66, "Coffee order is decaf."],
  ["locale", 1, 66, "Report language is Mandarin."],
  ["night", 1, 76, "夜间免打扰，八点后再提醒。"],
  ["foreign", 1, 142, "发票抬头，周报收件人，会议地点，快递地址。", "other-member"],
  ["future", 1, 190, "打印纸张改回 A4。"],
].map(([doc, rev, written, content, status = "active", expires = 365]) => ({
  doc,
  rev,
  written,
  content,
  status,
  expires,
  path: `${doc}-${rev}`,
}));
const questions = [
  ["direct", "打印纸张", "paper-2"],
  ["direct", "周报收件人", "weekly-2"],
  ["direct", "flight seating preference", "flight-2"],
  ["direct", "日期格式", "date-1"],
  ["direct", "coffee order", "coffee-1"],
  ["direct", "report language", "locale-1"],
  ["direct", "夜间免打扰", "night-1"],
  ["paraphrase", "打印时该选多大的纸", "paper-2"],
  ["paraphrase", "每星期的进展交给谁", "weekly-2"],
  ["paraphrase", "preferred spot on flights", "flight-2"],
  ["paraphrase", "caffeine choice", "coffee-1"],
  ["cross", "咖啡要怎样点", "coffee-1"],
  ["cross", "报告用哪种语言", "locale-1"],
  ["cross", "When should reminders be silent", "night-1"],
  ["cross", "What size of paper for printing", "paper-2"],
  ["absent", "发票抬头", null],
  ["absent", "快递地址", null],
  ["absent", "会议地点", null],
  ["absent", "鞋码", null],
  ["absent", "打印机维修地址", null],
];
const eligible = notes
  .filter((n) => n.status !== "other-member" && n.written <= day)
  .sort((a, b) => a.written - b.written);
const current = eligible.filter(
  (n) =>
    !eligible.some((other) => other.doc === n.doc && other.rev > n.rev) &&
    n.status === "active" &&
    n.expires > day,
);
const visible = new Set(current.map((n) => n.path));
let outbound = 0;
const rejectTransport = () => {
  outbound++;
  throw Error("offline only");
};
const context = {
  spaceId: "fixture",
  userId: "member",
  botId: "assistant",
  signal: new AbortController().signal,
};
const trials = [];
for (let round = 1; round <= 5; round++) {
  const rows = [];
  for (const arm of round % 2 ? ["A", "B"] : ["B", "A"]) {
    const inputs = eligible
      .filter((n) => arm === "A" || visible.has(n.path))
      .map(({ content, path, rev }) => ({ scope: "member", content, path, revision: rev }));
    const answers = [];
    for (const [group, query, target] of questions) {
      const hits = await searchMemoryNotes(inputs, query, (text) => text, context, rejectTransport);
      const paths = hits.map((hit) => hit.path);
      assert(!paths.includes("foreign-1") && !paths.includes("future-1"));
      answers.push({
        group,
        query,
        target,
        paths,
        stale: paths.filter((key) => !visible.has(key)),
        top1: (paths[0] ?? null) === target,
        top5: target === null ? !paths.length : paths.includes(target),
      });
    }
    const summary = {};
    for (const group of new Set(answers.map((x) => x.group))) {
      const sample = answers.filter((x) => x.group === group);
      summary[group] = {
        n: sample.length,
        top1: sample.filter((x) => x.top1).length,
        top5: sample.filter((x) => x.top5).length,
        stale: sample.flatMap((x) => x.stale).length,
      };
    }
    rows.push({ arm, summary, answers });
  }
  trials.push({ round, rows });
}
assert.equal(outbound, 0);
for (const { rows } of trials) {
  const [a, b] = ["A", "B"].map((arm) => rows.find((x) => x.arm === arm));
  assert(a.answers.some((x) => x.stale.length));
  assert(b.answers.every((x) => !x.stale.length));
  for (const row of rows)
    assert.deepEqual(
      row,
      trials[0].rows.find((x) => x.arm === row.arm),
    );
}
console.log(JSON.stringify({ day, notes, outbound, trials }, null, 2));
