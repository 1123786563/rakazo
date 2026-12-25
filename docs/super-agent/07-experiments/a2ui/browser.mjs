import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { pending } from "./decision.mjs";
import { activity } from "./profile.mjs";
import { load, stream } from "./wire.mjs";

const dir = resolve(process.argv[2]),
  out = resolve(process.argv[3]);
mkdirSync(out, { recursive: true });
const req = createRequire(join(dir, "package.json"));
const { build } = req("esbuild");
const { chromium, _electron } = req("playwright");
const { outputFiles } = await build({
  entryPoints: [join(import.meta.dirname, "client.jsx")],
  write: false,
  bundle: true,
  minify: true,
  charset: "utf8",
  jsx: "automatic",
  nodePaths: [join(dir, "node_modules")],
  define: { "process.env.NODE_ENV": '"production"' },
});
const css = readFileSync(new URL("theme.css", import.meta.url), "utf8");
const { start, next, sections } = load();
const wire = await stream(dir, start, next, sections);
const desktop = process.argv.includes("--electron");
const profile = mkdtempSync(join(out, "isolated-"));
const browser = desktop
  ? await _electron.launch({
      args: [join(import.meta.dirname, "shell.cjs")],
      executablePath: createRequire(resolve("apps/desktop/package.json"))("electron"),
      env: {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        TMPDIR: process.env.TMPDIR,
        LAB_PROFILE: profile,
      },
    })
  : await chromium.launch({ channel: "chrome", headless: true });
const results = [];
try {
  for (const [theme, width] of desktop
    ? [["dark", 536]]
    : [
        ["light", 536],
        ["dark", 375],
      ]) {
    const page = desktop
      ? await browser.firstWindow()
      : await browser.newPage({ viewport: { width, height: 610 }, colorScheme: theme });
    await page.emulateMedia({ colorScheme: theme });
    if (desktop) {
      const isolation = await browser.evaluate(({ BrowserWindow }) => {
        const { sandbox, contextIsolation, nodeIntegration } =
          BrowserWindow.getAllWindows()[0].webContents.getLastWebPreferences();
        return { sandbox, contextIsolation, nodeIntegration };
      });
      assert.deepEqual(isolation, {
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
      });
      assert.equal(await page.evaluate(() => typeof window.require), "undefined");
    }
    const failure = [],
      actions = [],
      calls = [];
    page.on("pageerror", (e) => failure.push(e.message));
    page.on("console", (m) => {
      if (m.type() === "error") failure.push(m.text().slice(0, 200));
    });
    await page.route("**/*", (r) => {
      calls.push(r.request().resourceType());
      return r.abort();
    });
    page.setDefaultTimeout(6000);
    const db = pending(next);
    let acknowledge;
    const sent = new Promise((r) => {
      acknowledge = r;
    });
    await page.exposeFunction("choose", (msg) => {
      actions.push(msg);
      acknowledge();
    });
    async function mount() {
      await page.goto("about:blank");
      await page.setContent(
        '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><style>' +
          css +
          "</style></head><body><main></main></body></html>",
      );
      await page.addScriptTag({ content: outputFiles[0].text });
      await page.waitForFunction(() => typeof window.deliver === "function");
    }
    const deliver = (e, f) =>
      page.evaluate(
        ([event, facts, parts]) => window.deliver(event, facts, parts),
        [e, f, sections],
      );
    await mount();
    try {
      assert.equal(await deliver(wire.activities[1], next), "reload");
      await page.getByText("正在核对资料", { exact: true }).waitFor();
      assert.equal(await page.getByRole("button").count(), 0);
      assert.equal(await deliver(wire.activities[0], start), "accepted");
      await page.getByText("已核对 1 / 3 份资料", { exact: true }).waitFor();
      assert.equal(await deliver(wire.activities[1], next), "accepted");
      assert.equal(await deliver(wire.activities[1], next), "duplicate");
      await page.getByText("已核对 2 / 3 份资料", { exact: true }).waitFor();
      const cards = await page.locator("article").count();
      assert.equal(cards, 1);
      assert.equal(await page.getByRole("button").count(), 2);
      assert.equal(
        await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
        false,
      );
      await page
        .locator("main")
        .screenshot({ path: join(out, `${desktop ? "electron" : theme}.png`) });
      const select = page.getByRole("button", { name: "对比表" });
      if (theme === "dark") {
        await select.focus();
        await page.keyboard.press("Enter");
      } else await select.click();
      await Promise.race([
        sent,
        new Promise((_, reject) => setTimeout(() => reject(Error("no action")), 2500).unref()),
      ]);
      assert.equal(actions.length, 1);
      const packet = { ...actions[0], target: next.target, nonce: "choice1" };
      const answer = db.answer("owner", packet);
      assert.equal(answer.status, 200);
      assert.equal(db.answer("owner", packet).replayed, true);
      assert.equal(db.commands.length, 1);
      const saved = db.read();
      await mount();
      const visible = activity(saved, sections);
      assert.equal(await deliver(visible, saved), "accepted");
      await page.getByText("报告格式已选为对比表", { exact: true }).waitFor();
      assert.equal(await page.getByRole("button").count(), 0);
      assert.equal(await deliver(visible, { ...saved, visible: false }), "reload");
      await page.locator("article").waitFor({ state: "detached" });
      await page.getByText("正在核对资料", { exact: true }).waitFor({ state: "detached" });
      assert.deepEqual(failure, []);
      assert.deepEqual(calls, []);
      results.push({
        theme,
        width,
        cards,
        interaction: theme === "dark" ? "keyboard" : "pointer",
        selected: answer.selected,
        commands: db.commands.length,
        restored: true,
        cleared: true,
        missingSnapshotText: true,
        network: calls.length,
      });
    } catch (e) {
      console.error(failure, actions, await page.locator("main").textContent());
      throw e;
    } finally {
      if (!desktop) await page.close();
    }
  }
  console.log(
    JSON.stringify(
      {
        ...(desktop
          ? { electron: await browser.evaluate(() => process.versions.electron), isolated: true }
          : { chrome: browser.version() }),
        results,
      },
      null,
      2,
    ),
  );
} finally {
  await browser.close();
  rmSync(profile, { recursive: true, force: true });
}
