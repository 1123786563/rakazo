import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { FileBlob, SpreadsheetFile, Workbook } from "@oai/artifact-tool";

const [, , source, folder] = process.argv;
assert(source && folder, "请指定 book_source.py 生成的文件和输出目录");
const pages = JSON.parse(await fs.readFile(source, "utf8"));
const font = "PingFang SC";
const theme = {
  ink: "#13334B",
  text: "#203F51",
  primary: "#105F64",
  pale: "#DCF1ED",
  line: "#ACC8CD",
  faint: "#B5C7C9",
  paper: "#F1F6F8",
};
await fs.mkdir(folder, { recursive: true });
const book = Workbook.create({ defaultFont: font });
const letter = (n) => String.fromCharCode(65 + n);
const sheets = new Map(pages.map((p) => [p.name, book.worksheets.add(p.name)]));
const mark = (sheet, row) => {
  const cell = sheet.getRange("A" + row);
  cell.values = [["x"]];
  cell.format.font = { name: font, size: 10, color: theme.faint };
};
function banner(sheet, address, value, style, height) {
  const r = sheet.getRange(address);
  if (address.includes(":")) r.merge();
  r.values = [[value]];
  r.format = { verticalAlignment: "center", horizontalAlignment: "left", ...style };
  r.format.rowHeight = height;
}
for (const p of pages) {
  const sheet = sheets.get(p.name);
  const right = letter(p.columns.length),
    end = p.rows.length + 7;
  const region = (addr) => sheet.getRange(addr);
  sheet.showGridLines = false;
  region("A1").format.columnWidth = 2;
  region("A1").format.rowHeight = 9;
  region("A4").format.rowHeight = 7;
  region("A6").format.rowHeight = 7;
  p.widths.forEach((n, i) => {
    region(letter(i + 1) + "1").format.columnWidth = n;
  });
  mark(sheet, 2);
  banner(
    sheet,
    "B2:" + letter(p.viewport) + "2",
    p.title,
    { font: { name: font, size: 14, bold: true, color: theme.ink } },
    31,
  );
  region("B2:" + right + "2").format.borders = { bottom: { style: "thin", color: theme.line } };
  banner(
    sheet,
    "B3:" + letter(p.viewport) + "3",
    p.name,
    { font: { name: font, size: 10, color: theme.primary } },
    18,
  );
  banner(
    sheet,
    "B5:" + letter(p.viewport) + "5",
    p.note,
    { fill: theme.paper, font: { name: font, size: 10, color: theme.text }, wrapText: true },
    40,
  );
  mark(sheet, 7);
  const scope = "B7:" + right + end;
  region("B7:" + right + "7").values = [p.columns];
  const body = region("B8:" + right + end);
  body.values = p.rows;
  body.format = { font: { name: font, size: 10, color: theme.text }, verticalAlignment: "center" };
  body.format.rowHeight = p.height;
  for (const col of p.wrap) region(col + "8:" + col + end).format.wrapText = true;
  for (const [group, pattern] of [
    [p.dates, "yyyy-mm-dd"],
    [p.times, "hh:mm"],
    [p.amounts, "#,##0.00"],
  ]) {
    for (const col of group) region(col + "8:" + col + end).format.numberFormat = pattern;
  }
  for (const col of [...p.dates, ...p.times])
    region(col + "8:" + col + end).format.horizontalAlignment = "center";
  if (p.key !== "Forecast") {
    const table = sheet.tables.add(scope, true, p.key + "Rows");
    table.style = "TableStyleLight9";
    table.showFilterButton = true;
  } else {
    for (const n of [9, 12]) {
      region("B" + n + ":N" + n).format.fill = theme.pale;
      region("B" + n + ":N" + n).format.font = {
        name: font,
        size: 10,
        bold: true,
        color: theme.primary,
      };
    }
    region("B11:N11").format.borders = { top: { color: theme.line, style: "thin" } };
    mark(sheet, 15);
    banner(
      sheet,
      "B15:I15",
      "派发与签收",
      { fill: theme.ink, font: { name: font, size: 10, bold: true, color: "#FFFFFF" } },
      22,
    );
    for (const [i, [k, v]] of p.notes.entries()) {
      const row = 16 + i;
      banner(
        sheet,
        "B" + row,
        k,
        { fill: theme.paper, font: { name: font, size: 10, bold: true, color: theme.ink } },
        38,
      );
      banner(
        sheet,
        "C" + row + ":I" + row,
        v,
        { font: { name: font, size: 10, color: theme.text }, wrapText: true },
        38,
      );
    }
  }
  region("B7:" + right + "7").format = {
    font: { name: font, color: "#FFFFFF", bold: true, size: 10 },
    fill: theme.primary,
    verticalAlignment: "center",
    rowHeight: 28,
  };
  sheet.freezePanes.freezeRows(7);
  sheet.freezePanes.freezeColumns(p.frozen);
  console.log(p.key, p.rows.length);
}
for (const p of [...pages].reverse())
  for (const [cell, f] of Object.entries(p.formulas))
    sheets.get(p.name).getRange(cell).formulas = [[f]];
book.recalculate();
const summary = await book.inspect({
  kind: "region",
  sheetId: pages[0].name,
  range: "B7:N13",
  maxChars: 1300,
  tableMaxRows: 7,
  tableMaxCols: 13,
});
console.log(summary.ndjson);
for (const p of pages) {
  const sheet = sheets.get(p.name);
  for (const key of Object.keys(p.formulas)) {
    const actual = sheet.getRange(key).values[0][0];
    const expected = p.rows[Number(key.slice(1)) - 8][key.charCodeAt(0) - 66];
    assert(
      typeof actual === "number" && Math.abs(expected - actual) < 0.0001,
      JSON.stringify({ key, expected, actual }),
    );
  }
}
const filename = path.join(folder, "project-plan.xlsx");
const output = await SpreadsheetFile.exportXlsx(book);
await output.save(filename);
const saved = await SpreadsheetFile.importXlsx(await FileBlob.load(filename));
for (const p of pages) {
  const sheet = saved.worksheets.getItem(p.name);
  assert.equal(sheet.getRange("B2").values[0][0], p.title);
  assert.equal(sheet.getRange("B" + (7 + p.rows.length)).values[0][0], p.rows.at(-1)[0]);
  const range =
    "A1:" +
    letter(p.key === "Forecast" ? p.columns.length : p.viewport) +
    (p.key === "Forecast" ? 20 : p.key === "Days" ? 12 : 13);
  const preview = await saved.render({ sheetName: p.name, range, scale: 0.72, format: "png" });
  await fs.writeFile(
    path.join(folder, p.key + ".png"),
    new Uint8Array(await preview.arrayBuffer()),
  );
  console.log("reopened", p.key, range, sheet.getRange("A1").format.columnWidth);
}
console.log("Export verified");
