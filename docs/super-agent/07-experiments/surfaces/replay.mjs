import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { _electron, chromium } from "playwright";
import { fixture } from "./fixture.mjs";

const out = resolve(process.argv[2] ?? "results");
mkdirSync(out, { recursive: true });
const browser = await chromium.launch(
  existsSync(chromium.executablePath())
    ? { executablePath: chromium.executablePath() }
    : { channel: "chrome" },
);
const rows = [];
const errors = [];
const btn = (page, name) => page.getByRole("button", { name, exact: true });
const shown = (page, text) => page.getByText(text, { exact: true }).waitFor();
const saved = "已保存到个人资料库，仅自己可见。";
const rejected = "已拒绝保存。报告仍可在会话中查看。";
const changes = ["新增离线阅读", "支持批量导出", "增加共享审批"];
async function capture(page, label) {
  await page.evaluate(() => document.fonts.ready);
  const observed = await page.evaluate(() => {
    const main = document.querySelector("main");
    return {
      width: innerWidth,
      height: innerHeight,
      dark: matchMedia("(prefers-color-scheme: dark)").matches,
      ink: getComputedStyle(main.querySelector("h1,h2") ?? main).color,
      overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      text: main.innerText.split("\n").filter(Boolean),
      buttons: [...main.querySelectorAll("button")].map((b) => b.textContent.trim()),
    };
  });
  assert.equal(observed.overflow, 0);
  assert.doesNotMatch(observed.text.join(" "), /goalId|actionId|token|undefined|\[object Object\]/);
  rows.push({ label, ...observed });
  await page.screenshot({ path: resolve(out, label + ".png"), fullPage: true });
  console.log(label, observed.width, observed.ink);
  return observed;
}
async function read(page, lab) {
  page.setDefaultTimeout(15000);
  page.on("pageerror", (e) => errors.push(e.name));
  page.on("request", (r) => {
    if (new URL(r.url()).origin !== lab.origin) errors.push("external");
  });
  await page.goto(lab.origin);
  await btn(page, "允许保存").waitFor();
  await shown(page, "比较三份产品更新，把结果整理成报告。");
  await shown(page, "三份资料都已核对。甲改进了离线访问，乙增加了导出功能，丙调整了共享权限。");
}
async function scenario(name, run, viewport = { width: 1280, height: 840 }) {
  const network = [];
  const lab = await fixture(0, (e) => network.push(e));
  const page = await browser.newPage({ viewport, colorScheme: "light" });
  try {
    await read(page, lab);
    await run(page, lab);
    rows.push({ name, network, received: lab.receipts });
    console.log("OK", name, "writes", lab.receipts.length);
  } finally {
    await page.close();
    lab.close();
  }
}

function post(lab, decision, expectedRevision) {
  return fetch(lab.origin + "/answer", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ decision, expectedRevision }),
  });
}

try {
  rows.push({ node: process.version, browser: browser.version() });
  await scenario("wide-reject", async (page, lab) => {
    const light = await capture(page, "wide-light");
    for (const change of changes) await shown(page, change);
    await btn(page, "收起报告").click();
    await page.getByText(changes[0]).waitFor({ state: "hidden" });
    await btn(page, "查看报告").click();
    await btn(page, "查看进度").press("Enter");
    await shown(page, "已读取三份资料，逐项核对了更新日期和出处。");
    await page.emulateMedia({ colorScheme: "dark" });
    const dark = await capture(page, "wide-dark");
    assert.ok(!light.dark && dark.dark && dark.ink !== light.ink);
    await btn(page, "拒绝").click();
    await shown(page, rejected);
    await capture(page, "rejected");
    await page.reload();
    await shown(page, rejected);
    assert.equal(await btn(page, "允许保存").count(), 0);
    assert.equal(lab.receipts.length, 0);
  });
  await scenario(
    "narrow-approve",
    async (page, lab) => {
      await capture(page, "narrow-light");
      await btn(page, "查看进度").click();
      await page.emulateMedia({ colorScheme: "dark" });
      await btn(page, "查看报告").click();
      for (const change of changes) await shown(page, change);
      await capture(page, "narrow-report");
      await btn(page, "返回会话").click();
      await shown(page, "已读取三份资料，逐项核对了更新日期和出处。");
      await btn(page, "允许保存").click();
      await shown(page, saved);
      await capture(page, "narrow-saved");
      await page.reload();
      await shown(page, saved);
      assert.equal(lab.receipts.length, 1);
      assert.deepEqual(
        lab.receipts[0].rows.map((r) => r.update),
        changes,
      );
      assert.equal((await post(lab, "approve", "1")).status, 409);
      assert.equal(lab.receipts.length, 1);
    },
    { width: 390, height: 844 },
  );
  await scenario("stale", async (page, lab) => {
    lab.refreshVersion();
    await btn(page, "允许保存").click();
    await shown(page, "操作已变更，请核对最新状态。");
    await shown(page, "报告 · 第 2 版");
    await capture(page, "stale");
    assert.equal(lab.receipts.length, 0);
    await btn(page, "允许保存").click();
    await shown(page, saved);
    assert.deepEqual(
      lab.receipts.map((r) => r.version),
      [2],
    );
  });
  await scenario("uncertain", async (page, lab) => {
    lab.dropReceipt();
    await btn(page, "允许保存").click();
    await shown(page, "保存结果待核对。请先查看记录，避免重复保存。");
    assert.equal(await btn(page, "允许保存").count(), 0);
    assert.equal(await page.getByText(saved).count(), 0);
    await capture(page, "uncertain");
    assert.equal(lab.receipts.length, 1);
  });
  await scenario("revoked", async (page, lab) => {
    lab.revoke();
    await shown(page, "无权查看此委托。");
    assert.equal((await page.locator("main").innerText()).trim(), "无权查看此委托。");
    assert.equal((await post(lab, "approve", "1")).status, 403);
    assert.equal(lab.receipts.length, 0);
  });
  for (const choice of ["允许保存", "拒绝"]) {
    await scenario("electron-" + (choice === "拒绝" ? "reject" : "approve"), async (page, lab) => {
      const app = await _electron.launch({
        executablePath: process.env.ELECTRON_BIN,
        args: [resolve("shell.cjs")],
        timeout: 60000,
        env: {
          ...process.env,
          LAB_PROFILE: mkdtempSync(resolve("profile-")),
          LAB_ORIGIN: lab.origin,
        },
      });
      try {
        const desktop = await app.firstWindow();
        // Clear Playwright's light override so the renderer observes the host theme.
        await desktop.emulateMedia({ colorScheme: null });
        desktop.setDefaultTimeout(20000);
        desktop.on("pageerror", (e) => errors.push(e.name));
        await btn(desktop, "允许保存").waitFor();
        const prefs = await app.evaluate(({ BrowserWindow }) => {
          const p = BrowserWindow.getAllWindows()[0].webContents.getLastWebPreferences();
          return {
            version: process.versions.electron,
            sandbox: p.sandbox,
            contextIsolation: p.contextIsolation,
            nodeIntegration: p.nodeIntegration,
          };
        });
        rows.push({
          prefs,
          renderer: await desktop.evaluate(() => [typeof window.require, typeof window.process]),
        });
        assert.ok(prefs.sandbox && prefs.contextIsolation && !prefs.nodeIntegration);
        assert.deepEqual(rows.at(-1).renderer, ["undefined", "undefined"]);
        await btn(desktop, "查看进度").click();
        await shown(desktop, "已读取三份资料，逐项核对了更新日期和出处。");
        for (const change of changes) await shown(desktop, change);
        if (choice === "允许保存") {
          const dark = await capture(desktop, "electron-dark");
          await app.evaluate(({ nativeTheme }) => {
            nativeTheme.themeSource = "light";
          });
          await desktop.waitForFunction(
            () =>
              !matchMedia("(prefers-color-scheme: dark)").matches &&
              getComputedStyle(document.querySelector("h1")).color === "rgb(0, 0, 0)",
          );
          const light = await capture(desktop, "electron-light");
          assert.ok(dark.dark && dark.ink !== light.ink);
        }
        await btn(desktop, choice).click();
        const expected = choice === "拒绝" ? rejected : saved;
        await shown(desktop, expected);
        await shown(page, expected);
        assert.equal(await btn(page, "允许保存").count(), 0);
        await capture(page, choice === "拒绝" ? "web-after-reject" : "web-after-save");
        lab.signal();
        await desktop.reload();
        await shown(desktop, expected);
        assert.equal(await desktop.getByText(expected, { exact: true }).count(), 1);
        assert.equal(lab.receipts.length, choice === "拒绝" ? 0 : 1);
      } finally {
        await app.close();
      }
    });
  }
  assert.deepEqual(errors, []);
  rows.push({ errors, result: "PASS" });
} finally {
  await browser.close();
  writeFileSync(resolve(out, "interactions.json"), JSON.stringify(rows, null, 2) + "\n");
}
