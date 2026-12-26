import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { promisify } from "node:util";
import { _electron, chromium } from "playwright";
import { cascade } from "./cascade.mjs";
import { fixture } from "./fixture.mjs";
import notes from "./sources.json" with { type: "json" };

const out = resolve(process.argv[2] ?? "../records");
mkdirSync(out, { recursive: true });
const browser = await chromium.launch(
  existsSync(chromium.executablePath())
    ? { executablePath: chromium.executablePath() }
    : { channel: "chrome" },
);
const observations = {
  browser: browser.version(),
  node: process.version,
  scenarios: [],
  errors: [],
  warnings: [],
};
const button = (page, name) => page.getByRole("button", { name, exact: true });
const text = (page, value) => page.getByText(value, { exact: true });
const hidden = (locator) => locator.waitFor({ state: "hidden" });
const focus = (locator) => locator.evaluate((node) => node === document.activeElement);
const dialog = (page) => page.getByRole("dialog", { name: "保存到个人资料库？" });
const saved = "已保存到个人资料库，仅自己可见。";
const rejected = "已拒绝保存。报告仍可在会话中查看。";
const unknown = "保存结果待核对。请先查看记录，避免重复保存。";
const confirm = "核对并答复";
const ready = async (page) => {
  await button(page, confirm).waitFor();
  const summary = page.locator('[data-origin="assistant-ui"]');
  assert.equal(await summary.count(), 1);
  assert.match(await summary.textContent(), /三份资料都已核对。甲改进了离线访问/);
  assert.match(await page.getByRole("log").textContent(), /7 天，8 日到 16 日相隔 8 天/);
};
function observe(page, origin) {
  page.setDefaultTimeout(12000);
  page.on("pageerror", (error) => observations.errors.push(error.message.slice(0, 180)));
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.origin !== origin && !["data:", "blob:"].includes(url.protocol))
      observations.errors.push("external request");
  });
  page.on("response", (response) => {
    if (response.status() >= 400 && ![403, 409].includes(response.status()))
      observations.errors.push(`HTTP ${response.status()}`);
  });
  page.on("console", (message) => {
    const title = message
      .text()
      .split("\n")[0]
      .replace(/https?:\/\/\S+/g, "<url>");
    if (message.type() === "warning" && !observations.warnings.includes(title))
      observations.warnings.push(title);
    if (message.type() === "error" && !/\b(403|409)\b/.test(title)) observations.errors.push(title);
  });
}

async function settled(page) {
  await page.evaluate(async () => {
    await document.fonts.ready;
    await Promise.allSettled(
      document
        .getAnimations()
        .filter((a) => a.effect?.getTiming().iterations !== Infinity)
        .map((a) => a.finished),
    );
    await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
  });
}

async function capture(page, run, label, save = true) {
  await settled(page);
  await page.mouse.move(1, 1);
  const record = await page.evaluate(() => {
    function geometry(selector) {
      const el = document.querySelector(selector);
      if (!el?.getClientRects().length) return null;
      const box = el.getBoundingClientRect();
      return {
        x: Math.round(box.x),
        y: Math.round(box.y),
        w: Math.round(box.width),
        h: Math.round(box.height),
        overflow: el.scrollWidth - el.clientWidth,
      };
    }
    const heading = document.querySelector("h1");
    const style = (el) => getComputedStyle(el);
    const layout = {
      navigation: geometry("nav"),
      chat: geometry('section[aria-label="会话"]'),
      inspector: geometry("aside"),
      composer: geometry('[aria-label="添加本地批注"]'),
      dialog: geometry("dialog[open]"),
      menu: geometry('[role="menu"]'),
    };
    return {
      width: innerWidth,
      height: innerHeight,
      scale: devicePixelRatio,
      theme: document.documentElement.dataset.theme,
      scheme: style(document.documentElement).colorScheme,
      systemDark: matchMedia("(prefers-color-scheme: dark)").matches,
      ink: heading ? style(heading).color : null,
      background: style(document.body).backgroundColor,
      layout,
      overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      controls: [...document.querySelectorAll("button")]
        .filter((el) => el.getClientRects().length)
        .map((el) => el.getAttribute("aria-label") ?? el.textContent.trim()),
      // biome-ignore lint/performance/useDomNodeTextContent: this record must exclude text hidden by a closed panel.
      text: document.body.innerText.split("\n").filter(Boolean),
    };
  });
  run.frames.push({ label, ...record });
  assert.equal(record.overflow, 0, label);
  assert.equal(record.theme, record.scheme, label);
  assert.doesNotMatch(
    [...record.text, ...record.controls].join(" "),
    /undefined|\[object Object\]|goalId|revision|actionId|sandboxRef|expectedRevision|accessToken/,
  );
  for (const [piece, box] of Object.entries(record.layout)) {
    if (!box) continue;
    assert(
      box.x >= -1 && box.x + box.w <= record.width + 1 && box.overflow <= 1,
      `${label} ${piece} ${JSON.stringify(box)}`,
    );
  }
  const { composer } = record.layout;
  if (composer) {
    assert(
      composer.y > record.height - 175 && composer.y + composer.h <= record.height,
      `${label} input outside bottom dock`,
    );
  }
  if (save)
    await page.screenshot({
      path: resolve(out, `${label}.png`),
      animations: "disabled",
      caret: "hide",
    });
  return record;
}

async function scenario(name, fn, width = 1440, height = 900) {
  const run = { name, frames: [], network: [] };
  const lab = await fixture(0, (event) => run.network.push(event));
  const page = await browser.newPage({
    viewport: { width, height },
    colorScheme: "light",
    deviceScaleFactor: 2,
    reducedMotion: "reduce",
    locale: "zh-CN",
  });
  observe(page, lab.origin);
  try {
    if (name !== "cascade") {
      await page.goto(lab.origin);
      await ready(page);
    }
    await fn(page, lab, run);
    run.receipts = lab.receipts;
    assert.equal(
      run.receipts.length,
      name.endsWith("save") || ["uncertain", "stale"].includes(name) ? 1 : 0,
    );
    for (const receipt of run.receipts) assert.deepEqual(receipt.rows, notes);
    run.pass = true;
    console.log("PASS", name, run.frames.length, run.receipts.length);
  } catch (error) {
    console.error("FAIL", name, error.message);
    await page.screenshot({ path: resolve(out, "failed.png") }).catch(() => {});
    console.error((await page.locator("body").ariaSnapshot()).split("\n").slice(-20).join("\n"));
    throw error;
  } finally {
    await page.close();
    lab.close();
    observations.scenarios.push(run);
  }
}

async function showComputer(page, run, label) {
  await button(page, "查看电脑").click();
  const table = page.getByRole("table", { name: "更新对照表" });
  await table.waitFor();
  assert.deepEqual(await table.getByRole("cell").allTextContents(), [
    "甲",
    "12/01",
    "新增离线阅读",
    "乙",
    "12/08",
    "支持批量导出",
    "丙",
    "12/16",
    "增加共享审批",
  ]);
  await text(page, "合成资料 · 未连接远程电脑").waitFor();
  assert.equal(await page.getByRole("button", { name: /接管|控制电脑/ }).count(), 0);
  await capture(page, run, label);
  await button(page, "放大预览").click();
  const zoom = page.getByRole("dialog", { name: "只读快照" });
  await zoom.getByRole("table").waitFor();
  await page.keyboard.press("Escape");
  await hidden(zoom);
  await button(page, "返回任务详情").click();
  await button(page, "查看电脑").waitFor();
}
async function openDecision(page, version = 1) {
  await button(page, confirm).click();
  await dialog(page).waitFor();
  assert.match(await dialog(page).textContent(), new RegExp(`第 ${version} 版`));
  assert.match(await dialog(page).textContent(), /仅自己可见。免费，可移除/);
  await page.keyboard.press("Tab");
  assert(await dialog(page).evaluate((node) => node.contains(document.activeElement)));
}
async function answer(page, choice, version) {
  await openDecision(page, version);
  await button(page, choice).click();
  await hidden(dialog(page));
}

async function wide(page, lab, run) {
  const light = await capture(page, run, "web-light");
  assert.equal(light.theme, "light");
  const search = page.getByRole("searchbox");
  await search.fill("导出");
  await button(page, "乙 · 数据携带").press("Enter");
  await text(page, "支持批量导出").waitFor();
  assert.equal(await button(page, "甲 · 访问").count(), 0);
  await search.fill("不存在");
  await text(page, "没有匹配的资料").waitFor();
  await search.fill("");
  await button(page, "收起导航").click();
  await hidden(page.getByRole("navigation"));
  await button(page, "打开导航").click();
  await page.getByRole("navigation").waitFor();
  await button(page, "关闭详情").click();
  await hidden(page.getByRole("complementary"));
  assert(await focus(button(page, "打开详情")));
  await button(page, "打开详情").press("Enter");
  await showComputer(page, run, "web-computer");
  const theme = button(page, "外观");
  await theme.press("Enter");
  await page.getByRole("menuitemradio", { name: "跟随系统" }).waitFor();
  await capture(page, run, "web-menu");
  await page.keyboard.press("Escape");
  await hidden(page.getByRole("menu"));
  assert(await focus(theme));
  await theme.click();
  await page.getByRole("menuitemradio", { name: "深色" }).click();
  await page.locator('html[data-theme="dark"]').waitFor();
  const dark = await capture(page, run, "web-dark");
  assert.notEqual(light.ink, dark.ink);
  assert.notEqual(light.background, dark.background);
  await page.reload();
  await ready(page);
  assert.equal(await page.locator("html").getAttribute("data-theme"), "dark");
  await openDecision(page);
  await capture(page, run, "web-dialog");
  await page.keyboard.press("Escape");
  await hidden(dialog(page));
  await settled(page);
  assert(await focus(button(page, confirm)));
  assert.equal(lab.receipts.length, 0);
  await openDecision(page);
  await button(page, "取消").click();
  await hidden(dialog(page));
  assert.equal(run.network.filter((event) => event.path === "/answer").length, 0);
  await answer(page, "拒绝");
  await text(page, rejected).waitFor();
  await page.reload();
  await text(page, rejected).waitFor();
  assert.equal(await button(page, confirm).count(), 0);
}

async function widths(page, _lab, run) {
  const composer = page.getByRole("textbox", { name: "添加本地批注" });
  await button(page, "查看日期核算").press("Enter");
  await composer.fill("复核第二个间隔");
  for (const width of [1160, 1159, 760, 759, 390, 320, 1440]) {
    await page.setViewportSize({ width, height: width === 320 ? 640 : 844 });
    const frame = await capture(page, run, `width-${width}`, width === 390);
    assert.equal(!!frame.layout.navigation, width >= 760);
    assert.equal(!!frame.layout.inspector, width >= 1160);
    assert.equal(frame.layout.chat.w, width - (width >= 760 ? 248 : 0) - (width >= 1160 ? 360 : 0));
    assert.equal(await composer.textContent(), "复核第二个间隔");
    if (width === 760 || width === 390) {
      await button(page, "打开详情").click();
      await button(page, "查看电脑").waitFor();
      await capture(page, run, width === 760 ? "tablet-drawer" : "narrow-task");
      await showComputer(page, run, `computer-${width}`);
      await button(page, "返回会话").click();
      await hidden(page.getByRole("complementary"));
      await button(page, "收起核算").waitFor();
      assert.equal(await composer.textContent(), "复核第二个间隔");
    }
    if (width === 390) {
      await button(page, "打开导航").click();
      await button(page, "产品更新对照").click();
      await button(page, "返回会话").click();
      await hidden(page.getByRole("dialog"));
      await page.emulateMedia({ colorScheme: "dark" });
      await page.locator('html[data-theme="dark"]').waitFor();
      await capture(page, run, "narrow-dark");
    }
  }
  await composer.press("Enter");
  await text(page, "复核第二个间隔").waitFor();
  assert.equal(await composer.textContent(), "");
  assert.equal(run.network.filter((event) => event.path === "/answer").length, 0);
}

async function failureCases() {
  await scenario("stale", async (page, lab, run) => {
    await openDecision(page);
    lab.refreshVersion();
    await button(page, "允许保存").click();
    await hidden(dialog(page));
    await text(page, "操作已变更，请核对最新状态。").waitFor();
    assert.equal(lab.receipts.length, 0);
    await capture(page, run, "stale", false);
    await answer(page, "允许保存", 2);
    await text(page, saved).waitFor();
    assert.deepEqual(
      lab.receipts.map((r) => r.version),
      [2],
    );
    assert.deepEqual(
      run.network.filter((event) => event.path === "/answer").map((event) => event.status),
      [409, 200],
    );
  });
  await scenario("uncertain", async (page, lab, run) => {
    lab.dropReceipt();
    await answer(page, "允许保存");
    await text(page, unknown).waitFor();
    assert.equal(await button(page, confirm).count(), 0);
    assert.equal(await text(page, saved).count(), 0);
    await capture(page, run, "uncertain", false);
  });
  await scenario("revoked", async (page, lab, run) => {
    await button(page, "查看电脑").click();
    await page.getByRole("table").waitFor();
    await openDecision(page);
    lab.revoke();
    await text(page, "无权查看此委托。").waitFor();
    assert.equal((await page.locator("body").textContent()).trim(), "无权查看此委托。");
    assert.equal(await page.locator("dialog,table,button,[data-origin],input").count(), 0);
    await capture(page, run, "revoked", false);
  });
}

async function web() {
  await scenario("wide-reject", wide);
  await scenario("responsive", widths);
  await failureCases();
  await scenario("cascade", (page, lab) => cascade(page, lab.origin, out), 840, 800);
}

async function native(lab, choice) {
  const { stdout, stderr } = await promisify(execFile)(
    process.execPath,
    ["node_modules/jest/bin/jest.js", "--runInBand", "--config=jest.config.cjs", "host.probe.js"],
    {
      cwd: resolve("../mobile"),
      env: {
        ...process.env,
        LAB_ORIGIN: lab.origin,
        LAB_CHOICE: choice,
        EXPO_NO_DOTENV: "1",
        EXPO_OFFLINE: "1",
        EXPO_NO_TELEMETRY: "1",
      },
    },
  );
  const record = (stdout + stderr)
    .split("\n")
    .map((x) => x.trim())
    .find((x) => x.startsWith('{"title":'));
  return JSON.parse(record);
}

async function crossSurface(actor, choice) {
  const saving = choice === "允许保存";
  const expected = saving ? saved : rejected;
  await scenario(actor + (saving ? "-save" : "-reject"), async (page, lab, run) => {
    const app = await _electron.launch({
      executablePath: process.argv[3],
      args: [resolve("shell.cjs")],
      timeout: 90000,
      env: {
        ...process.env,
        LAB_ORIGIN: lab.origin,
        LAB_PROFILE: mkdtempSync(resolve("../tmp/profile-")),
      },
    });
    try {
      const desktop = await app.firstWindow();
      observe(desktop, lab.origin);
      await desktop.emulateMedia({ colorScheme: null, reducedMotion: "reduce" });
      await ready(desktop);
      run.host = await app.evaluate(({ BrowserWindow, nativeTheme }) => {
        const windows = BrowserWindow.getAllWindows();
        const { sandbox, contextIsolation, nodeIntegration } =
          windows[0].webContents.getLastWebPreferences();
        return {
          version: process.versions.electron,
          chromium: process.versions.chrome,
          windows: windows.length,
          sandbox,
          contextIsolation,
          nodeIntegration,
          dark: nativeTheme.shouldUseDarkColors,
        };
      });
      assert(
        run.host.windows === 1 &&
          run.host.sandbox &&
          run.host.contextIsolation &&
          !run.host.nodeIntegration &&
          run.host.dark,
      );
      run.globals = await desktop.evaluate(() => [typeof window.require, typeof window.process]);
      assert.deepEqual(run.globals, ["undefined", "undefined"]);
      if (actor === "electron") {
        if (saving) {
          await desktop.locator('html[data-theme="dark"]').waitFor();
          const dark = await capture(desktop, run, "electron-dark");
          await showComputer(desktop, run, "electron-computer");
          await app.evaluate(({ nativeTheme }) => {
            nativeTheme.themeSource = "light";
          });
          await desktop.locator('html[data-theme="light"]').waitFor();
          const light = await capture(desktop, run, "electron-light");
          assert(dark.systemDark && !light.systemDark && dark.ink !== light.ink);
          await button(desktop, "外观").press("Enter");
          await desktop.getByRole("menuitemradio", { name: "深色" }).click();
          await desktop.locator('html[data-theme="dark"]').waitFor();
          await button(desktop, "查看日期核算").press("Enter");
          await button(desktop, "收起核算").waitFor();
        }
        await openDecision(desktop);
        if (saving) await capture(desktop, run, "electron-dialog");
        await button(desktop, choice).click();
      } else {
        await openDecision(page);
        run.native = await native(lab, choice);
        assert.equal(run.native.final, expected);
        await hidden(dialog(page));
      }
      for (const observer of [desktop, page]) {
        await text(observer, expected).waitFor();
        assert.equal(await button(observer, confirm).count(), 0);
        assert.equal(await text(observer, expected).count(), 1);
      }
      await desktop.reload();
      await text(desktop, expected).waitFor();
      assert.equal(await text(desktop, expected).count(), 1);
      run.observers = {
        web: await text(page, expected).textContent(),
        electron: await text(desktop, expected).textContent(),
      };
      assert.equal(run.network.filter((event) => event.path === "/answer").length, 1);
      assert(run.network.some((event) => event.event === "goal.changed" && event.listeners === 2));
    } finally {
      await app.close();
    }
  });
}
try {
  await web();
  for (const actor of ["electron", "native"]) {
    for (const choice of ["允许保存", "拒绝"]) await crossSurface(actor, choice);
  }
  assert.deepEqual(observations.errors, []);
  observations.pass = true;
} finally {
  await browser.close();
  writeFileSync(resolve(out, "interactions.json"), `${JSON.stringify(observations, null, 2)}\n`);
}
