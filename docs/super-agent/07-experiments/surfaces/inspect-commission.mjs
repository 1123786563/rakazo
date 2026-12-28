// Inspect a self-contained design sample in an offline document. No product or server is started.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import sources from "../assistant/sources.json" with { type: "json" };
import native from "../handoff/evidence/ios-native.json" with { type: "json" };

const { chromium } = createRequire(new URL("../../../../apps/web/package.json", import.meta.url))(
  "@playwright/test",
);
const html = readFileSync(new URL("./commission.html", import.meta.url), "utf8");
const errors = [];
const browser = await chromium.launch(
  existsSync(chromium.executablePath()) ? {} : { channel: "chrome" },
);

async function inspect(mode, width, colorScheme) {
  const page = await browser.newPage({
    viewport: { width, height: 900 },
    colorScheme,
    offline: true,
  });
  page.setDefaultTimeout(10_000);
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("request", () => errors.push("unexpected network request"));
  await page.setContent(html);
  const button = (key) => page.locator(`button[data-act="${key}"]:visible`).first();
  const click = (key) => button(key).click();
  const visible = (key) => button(key).isVisible();
  const choose = (value) => page.selectOption("#scene", value);
  const text = () => page.locator("#window").textContent();
  const preview = () => page.locator(".ask p").textContent();

  await click(mode);
  const states = await page
    .locator("#scene option")
    .evaluateAll((items) => items.map((item) => item.value));
  for (const state of states) {
    await choose(state);
    const overflow = await page
      .locator("body, #window, .shell, header, footer, .timeline, .ask, button, aside, p")
      .evaluateAll((elements) =>
        elements.some((e) => e.clientWidth && e.scrollWidth > e.clientWidth + 2),
      );
    assert(!overflow, [mode, width, state, colorScheme].join(" "));
  }
  await choose("approval");
  await click("inbox");
  assert((await button("resume").textContent()).includes("三份更新对比"));
  await click("resume");
  assert.equal(await preview(), native.notePreview);
  const open = (await visible("source0")) ? 0 : 1;
  if (open) await click("report");
  for (const [i, row] of sources.entries()) {
    await click(`source${i}`);
    const quote = await page.locator(".quote").textContent();
    const [, month, day] = row.date.split("-").map(Number);
    for (const field of [row.company, row.update, row.category, `${month} 月 ${day} 日`])
      assert(quote.includes(field), field);
  }
  for (const [choice, days, omitted] of [
    ["01", 7, "丙"],
    ["02", 15, "乙"],
    ["12", 8, "甲"],
  ]) {
    await choose("progress");
    await click("clarify");
    await click(`pair${choice}`);
    assert((await preview()).includes(`${days} 天`));
    assert(!(await text()).includes(omitted));
    if (!(await visible("source0"))) await click("report");
    const report = await page.locator(".sidebody").textContent();
    assert(report.includes(`${days} 天`) && !report.includes(omitted));
  }
  async function openFiles() {
    if (!(await visible("files"))) await click("menu");
    await click("files");
  }
  async function checkMissing() {
    await openFiles();
    assert(!(await visible("raw2")), "missing source is still accessible");
    assert(!(await text()).includes(sources[2].update));
    for (const i of [0, 1]) {
      await click(`raw${i}`);
      assert((await text()).includes(sources[i].update));
    }
    await click("return");
  }
  await choose("missing");
  assert(!(await visible("report")) && !(await visible("approve")));
  await checkMissing();
  if (!(await visible("other"))) await click("menu");
  await click("other");
  await click("previous");
  await checkMissing();
  await click("stop");
  await checkMissing();
  await choose("missing");
  await click("retry");
  assert(await visible("approve"));
  await openFiles();
  await click("raw2");
  assert((await text()).includes(sources[2].update));
  await choose("uncertain");
  assert(!(await visible("approve")));
  await click("query");
  assert(!(await visible("query")) && !(await visible("approve")) && (await visible("report")));
  await choose("expired");
  assert(!(await visible("approve")));
  await click("renew");
  assert.equal(await preview(), native.notePreview);
  await choose("progress");
  await click("stop");
  assert(!(await visible("approve")) && !(await visible("retry")));
  await choose("approval");
  await button("approve").focus();
  await page.keyboard.press("Shift+Tab");
  assert(
    await button("deny").evaluate(
      (b) => b === document.activeElement && getComputedStyle(b).outlineStyle !== "none",
    ),
  );
  await page.keyboard.press("Enter");
  assert(await button("report").evaluate((b) => b === document.activeElement));
  assert(!(await visible("approve")));
  await choose("approval");
  if (!(await visible("other"))) await click("menu");
  await click("other");
  assert(!(await visible("report")) && !(await visible("approve")));
  const switched = await text();
  assert(!sources.some((row) => switched.includes(row.update)) && !switched.includes("测试客户"));
  await click("previous");
  await click("approve");
  assert(!(await visible("approve")) && (await visible("report")));
  await page.close();
  return { mode, width, colorScheme, states: states.length, open };
}

try {
  const runs = [];
  for (const [mode, width] of [
    ["web", 1180],
    ["desktop", 1060],
    ["phone", 360],
    ["phone", 320],
  ]) {
    for (const theme of ["light", "dark"]) runs.push(await inspect(mode, width, theme));
  }
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ engine: browser.version(), runs }, null, 2));
} finally {
  await browser.close();
}
