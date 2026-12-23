import fs from "node:fs";
import { SpreadsheetFile, Workbook } from "@oai/artifact-tool";

const rows = JSON.parse(fs.readFileSync("backlog.json"));
const guides = JSON.parse(fs.readFileSync("walkthroughs.json"));
const groups = JSON.parse(fs.readFileSync("reviews.json"));
const wb = Workbook.create();
function sheet(name, headers, data, widths, tableName, height) {
  const s = wb.worksheets.add(name);
  const end = String.fromCharCode(64 + headers.length);
  const all = s.getRange("A1:" + end + (data.length + 1));
  all.values = [headers, ...data];
  all.format = {
    font: { name: "Arial", size: 10, color: "#193449" },
    rowHeight: 22,
    verticalAlignment: "center",
  };
  headers.forEach((_, i) => {
    s.getRangeByIndexes(0, i, 1, 1).format.columnWidth = widths[i];
  });
  const h = s.getRange("A1:" + end + "1");
  h.format = { fill: "#13344C", font: { bold: true, color: "#FFFFFF" }, rowHeight: 30 };
  s.freezePanes.freezeRows(1);
  if (tableName) {
    const table = s.tables.add("A1:" + end + (data.length + 1), true, tableName);
    table.showFilterButton = true;
    table.style = "TableStyleMedium2";
    const body = s.getRange("A2:" + end + (data.length + 1));
    body.format.wrapText = true;
    body.format.rowHeight = height;
    body.format.verticalAlignment = "top";
  } else {
    for (let i = 1; i < data.length; i += 2)
      s.getRangeByIndexes(i + 1, 0, 1, headers.length).format.fill = "#EFF6F8";
  }
  return s;
}
const people = [...new Set(rows.map((r) => r.owner))],
  dates = [...new Set(rows.map((r) => r.date))].sort();
const overview = sheet(
  "分工",
  ["负责人", "方向", "卡数", "人时", "首日", "末日", "交叉评审"],
  people.map((p) => {
    const a = rows.filter((r) => r.owner === p);
    return [p, a[0].module, null, null, a[0].date, a.at(-1).date, a[0].review];
  }),
  [14, 22, 12, 13, 18, 18, 16],
);
sheet(
  "日历",
  ["工作日", ...people],
  dates.map((d) => [
    d,
    ...people.map((p) =>
      Array.from(
        { length: 5 },
        (_, i) =>
          rows.find((r) => r.date === d && r.owner === p && r.slot === i + 1)?.id.slice(-3) || "—",
      ).join(" "),
    ),
  ]),
  [16, ...people.map(() => 24)],
);
const keys = Object.keys(rows[0]);
sheet(
  "任务",
  [
    "编号",
    "负责人",
    "领域",
    "阶段",
    "类型",
    "任务",
    "分钟",
    "前置",
    "关键前置",
    "起始格",
    "结束格",
    "工作日",
    "时段",
    "先读",
    "修改范围",
    "输入",
    "验收",
    "验证",
    "场景",
    "评审",
    "后续",
    "日期",
    "步骤",
    "耗时拆分",
    "边界",
  ],
  rows.map((r) => keys.map((k) => r[k])),
  [
    16, 14, 20, 12, 15, 54, 12, 44, 16, 13, 13, 13, 12, 60, 66, 70, 66, 70, 12, 12, 42, 18, 106, 40,
    42,
  ],
  "TasksTable",
  218,
);
const steps = [...rows]
  .sort((a, b) => a.start - b.start || a.owner.localeCompare(b.owner))
  .flatMap((r) =>
    guides[r.id].chunks.map((s) => [
      s.id,
      r.id,
      r.owner,
      r.date,
      r.slot,
      s.minutes,
      s.action,
      s.result,
      [r.file, ...(guides[r.id].companions ?? [])].join("、"),
      guides[r.id].group,
    ]),
  );
sheet(
  "步骤",
  ["步骤", "任务", "负责人", "日期", "时段", "分钟", "操作", "核对结果", "写入范围", "交付单元"],
  steps,
  [17, 15, 14, 17, 11, 11, 76, 61, 67, 25],
  "StepsTable",
  60,
);

const samples = rows
  .filter((r) => r.kind === "实现")
  .map((r) => {
    const g = guides[r.id];
    const { input, expect, change, reject } = g.fixture;
    return [
      g.group,
      g.unit,
      r.title,
      groups[g.group].cards.join("、"),
      r.scenario,
      JSON.stringify(input),
      JSON.stringify(expect),
      JSON.stringify(change),
      JSON.stringify(reject),
      g.exercise,
      g.evidence,
      g.budget,
      g.anchor,
    ];
  });
sheet(
  "样例",
  [
    "行为",
    "建议操作名",
    "目标",
    "关联任务",
    "验收场景",
    "正常输入",
    "预期结果",
    "反例替换字段",
    "反例预期结果",
    "联调操作",
    "应留证据",
    "验收门槛",
    "源码入口",
  ],
  samples,
  [25, 41, 40, 24, 15, 66, 50, 60, 53, 56, 52, 52, 50],
  "SamplesTable",
  144,
);
const reviews = Object.entries(groups).map(([id, g]) => [
  "PR-" + id,
  g.wave,
  g.stage,
  g.people.join("、"),
  g.minutes,
  g.cards.join("、"),
  g.deps.map((d) => "PR-" + d).join("、"),
  g.review ? "需要" : "按改动复核",
  g.files.join("\n"),
]);
sheet(
  "评审",
  ["交付单元", "依赖层", "阶段", "成员", "分钟", "任务", "前置单元", "交互走查", "写入范围"],
  reviews,
  [28, 14, 12, 20, 12, 26, 62, 19, 85],
  "ReviewsTable",
  108,
);
people.forEach((p, i) => {
  const n = i + 2,
    t = rows.length + 1;
  overview.getRange("C" + n + ":D" + n).formulas = [
    [
      "=COUNTIF('任务'!B2:B" + t + ",A" + n + ")",
      "=SUMIF('任务'!B2:B" + t + ",A" + n + ",'任务'!G2:G" + t + ")/60",
    ],
  ];
});
overview.getRange("D2:D11").setNumberFormat("0.0");
overview.getRange("A12:D12").values = [["合计", null, null, null]];
overview.getRange("C12:D12").formulas = [["=SUM(C2:C11)", "=SUM(D2:D11)"]];
overview.getRange("A12:G12").format.fill = "#B7E6DA";
const stepPreview = await wb.render({ sheetName: "步骤", range: "A1:H6", scale: 1, format: "png" });
fs.writeFileSync("/tmp/agent-steps.png", new Uint8Array(await stepPreview.arrayBuffer()));
const preview = await wb.render({ sheetName: "分工", range: "A1:G12", scale: 1, format: "png" });
fs.writeFileSync("/tmp/agent-sheet.png", new Uint8Array(await preview.arrayBuffer()));
await (await SpreadsheetFile.exportXlsx(wb)).save("project-plan.xlsx");
