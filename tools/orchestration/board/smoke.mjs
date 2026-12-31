// Run against a generated file. No product app, login or network connection.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const { chromium } = createRequire(new URL("../../../apps/web/package.json", import.meta.url))(
  "@playwright/test",
);
const [file] = process.argv.slice(2);
assert(file && existsSync(file), "Pass a generated index.html");
const browser = await chromium.launch({
  headless: true,
  ...(existsSync(chromium.executablePath()) ? {} : { channel: "chrome" }),
});
try {
  for (const [width, colorScheme] of [
    [1270, "light"],
    [1040, "dark"],
    [390, "light"],
  ]) {
    const page = await browser.newPage({
      viewport: { width, height: 840 },
      colorScheme,
      offline: true,
    });
    page.setDefaultTimeout(4000);
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("request", (r) => {
      if (!r.url().startsWith("file:")) errors.push("unexpected network request");
    });
    await page.goto(pathToFileURL(resolve(file)).href);
    const live = (await page.locator("#stamp").textContent()).includes("本机快照");
    const button = (name) => page.getByRole("button", { name, exact: true });
    const assertFits = async () =>
      assert(
        await page.evaluate(() => document.body.scrollWidth <= window.innerWidth),
        "horizontal page overflow",
      );
    const theme = () => page.locator("html").getAttribute("data-theme");
    assert.equal(await theme(), colorScheme);
    await button("切换主题").click();
    assert.notEqual(await theme(), colorScheme);
    await assertFits();
    await button("查找任务").click();
    await button("下一页").click();
    await button("上一页").click();
    await page.getByLabel("搜索任务").fill("super-agent/TASK-1804");
    assert.equal(await page.locator("#list .row").count(), 2);
    await page.locator("#list .row").first().click();
    const panel = page.getByRole("dialog");
    assert(await panel.isVisible());
    await panel.getByText("反例", { exact: true }).click();
    assert(await panel.locator("details[open] .copy").first().isVisible());
    assert(
      await panel.evaluate((d) => d.scrollWidth <= d.clientWidth + 1),
      "horizontal task overflow",
    );
    await button("在图中查看").click();
    await assertFits();
    await button("查看任务详情").click();
    await page.keyboard.press("Escape");
    await button("任务库").click();
    await page.locator("select[aria-label='项目']").selectOption("billing-cny");
    await page.locator("#main details summary").first().click();
    await page.locator("select[aria-label='优先级']").selectOption("关键路径");
    await assertFits();
    await button("清除筛选").click();
    await page.getByLabel("搜索任务").fill("candidate/X0249");
    assert.equal(await page.locator("#list .row").count(), 1);
    await page.locator("#list .row").first().click();
    await panel.getByText("来源与版本", { exact: true }).click();
    assert.match(await panel.textContent(), /ao\/X0248/);
    await page.keyboard.press("Escape");
    await page.getByLabel("搜索任务").fill("no such task in this project");
    assert.equal(await page.locator("#list .row").count(), 0);
    for (const name of ["执行席位", "审核与集成", "变更记录", "交付总览"]) {
      await button(name).click();
      assert.equal(await page.locator("main h1").textContent(), name);
      await assertFits();
      if (name === "执行席位") {
        const teams = page.locator("main summary").filter({ hasText: "原生分工" });
        if (live) {
          await teams.click();
          await page.getByText("原生组 J", { exact: false }).last().waitFor();
          await assertFits();
        }
      }
      if (name === "审核与集成") {
        await page.getByRole("heading", { name: "联合验收", exact: true }).waitFor();
        if (live) await page.getByRole("heading", { name: "两线交接", exact: true }).waitFor();
        const first = page
          .locator("section")
          .filter({ hasText: "联合验收" })
          .locator("summary")
          .first();
        await first.click();
        await assertFits();
      }
    }
    assert.deepEqual(errors, []);
    console.log(width, colorScheme, "ok");
    await page.close();
  }
} finally {
  await browser.close();
}
