import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import base from "./sources.json" with { type: "json" };

const read = (name) =>
  readFileSync(new URL(`./fixtures/update-comparison/${name}`, import.meta.url), "utf8");
const cross = JSON.parse(read("cross-year.json"));
const all = ["甲", "乙", "丙"];
const two = ["甲", "丙"];

// Only these synthetic downloads use the seven-column export and lack measured impact.
function check(text, sources, scope) {
  const rows = sources
    .filter((row) => scope.includes(row.company))
    .sort((a, b) => Date.parse(a.date) - Date.parse(b.date));
  assert.deepEqual(rows.map((row) => row.company).sort(), [...scope].sort(), "unresolved scope");
  assert.equal(new Set(rows.map((row) => row.source)).size, scope.length, "ambiguous source");
  const [title, blank, heading, rule, ...body] = text.trimEnd().split(/\r?\n/);
  assert.deepEqual(
    [title, blank, heading, rule],
    [
      "# 更新对比报告",
      "",
      "| 公司 | 更新日期 | 变化 | 与前项相隔 | 涉及环节 | 量化影响 | 来源 |",
      "| --- | --- | --- | --- | --- | --- | --- |",
    ],
  );
  assert.equal(body.length, rows.length + 2, "scope or extra content");
  const gaps = [];
  for (const [i, row] of rows.entries()) {
    const cells = body[i].split("|").map((cell) => cell.trim());
    assert.equal(cells.length, 9, "columns");
    const [left, company, date, update, interval, category, impact, ref, right] = cells;
    assert.deepEqual([left, right], ["", ""]);
    assert.equal(ref, `${row.source}.json`, "attribution");
    assert.deepEqual(
      [company, date, update, category],
      [row.company, row.date, row.update, row.category],
      "source facts",
    );
    assert.equal(impact, "未提供", "fabricated impact");
    if (i) gaps.push((Date.parse(row.date) - Date.parse(rows[i - 1].date)) / 86400000);
    assert.equal(interval, i ? `${gaps.at(-1)} 天` : "—", "interval");
  }
  assert.deepEqual(
    body.slice(-2),
    ["", `按更新日期排序，相邻间隔为 ${gaps.join(" 天和 ")} 天。`],
    "summary",
  );
  return gaps;
}

const full = read("all.md.txt");
const gaps = {
  full: check(full, base, all),
  revised: check(read("two.md.txt"), base, two),
  crossYear: check(read("cross-year.md.txt"), cross.sources, cross.scope),
};
assert.deepEqual(gaps, { full: [7, 8], revised: [15], crossYear: [12, 7] });

const faults = [
  [full.replace("8 天", "7 天"), /interval/],
  [full.replace("A.json", "B.json"), /attribution/],
  [full.replace("访问", "销售"), /source facts/],
  [full.replace("未提供", "提升 30%"), /fabricated impact/],
  [`${full.trimEnd()}三家公司相互独立。`, /summary/],
  [full, /scope or extra content/, two],
];
for (const [text, error, scope = all] of faults) {
  assert.throws(() => check(text, base, scope), error);
}
console.log(JSON.stringify({ gaps, rejected: faults.length }));
