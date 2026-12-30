import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile, realpath, writeFile } from "node:fs/promises";
import path from "node:path";
import { createInterface } from "node:readline";
import { promisify } from "node:util";
import { _electron, expect } from "@playwright/test";
import { openUserSettings, signInWithPassword } from "../helpers/helpers.ts";

// Only the isolated test desktop owns the browser relay and protocol registration.
const root = await realpath(process.argv[2]);
assert.equal(process.platform, "linux");
assert.equal(await realpath(".tmp"), path.dirname(root));
assert.match(path.basename(root), /^checkout-qa[.][a-zA-Z0-9]+$/);
assert.ok(existsSync("/.dockerenv") && process.env.HOME === "/tmp/home");
const origin = "http://127.0.0.1:5195";
assert.equal(process.env.RAKAZO_WEB_URL, origin);
assert.equal(process.env.RAKAZO_PERFORMANCE_USER_DATA, path.join(root, "private/profile"));
const out = path.join(root, "desktop");
const cli = createInterface({ input: process.stdin });
const read = async (file) => JSON.parse(await readFile(path.join(root, file + ".json"), "utf8"));
const account = await read("private/account");
assert.match(account.email, /^qa[a-f0-9]{16}@example\.test$/);
const profile = process.env.RAKAZO_PERFORMANCE_USER_DATA;
await writeFile(path.join(profile, "ui-locale.txt"), "en");
let app, page, win;
const facts = [];
const shot = async (name) =>
  page.screenshot({ path: path.join(out, name + ".png"), animations: "disabled" });
async function launch() {
  app = await _electron.launch({
    executablePath: "/opt/qa-package/rakazo",
    args: ["--disable-renderer-backgrounding"],
    env: process.env,
    timeout: 45000,
  });
  const packaged = await app.evaluate(({ app }) => app.isPackaged);
  assert.equal(packaged, true);
  page = await app.firstWindow();
  page.setDefaultTimeout(30_000);
  page.on("response", (res) => {
    const pathname = new URL(res.url()).pathname;
    if (
      ["/rpc/billing/refresh", "/rpc/billing/status", "/rpc/billing/purchaseCredits"].includes(
        pathname,
      )
    )
      console.log(pathname, res.status());
  });
  await page.waitForURL((u) => u.origin === origin);
  win = await app.browserWindow(page);
  assert.ok(await page.evaluate(() => "rakazoDesktop" in globalThis));
  facts.push({ pid: app.process().pid, packaged });
}
async function stop() {
  const process = app.process();
  await app.close();
  assert.equal(process.exitCode, 0);
  app = undefined;
}
async function paid(name) {
  const state = await page.evaluate(async () => {
    const res = await fetch("/rpc/billing/status", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ json: {} }),
    });
    const { json } = await res.json();
    return {
      status: res.status,
      amount: json?.balanceUsd,
      access: json?.access,
      funding: json?.funding,
    };
  });
  assert.deepEqual(state, { status: 200, amount: 20, access: true, funding: "credits" });
  await expect(page.getByTestId("billing-paywall")).toHaveCount(0);
  await expect(page.getByText("Finish checkout in your browser")).toHaveCount(0);
  await expect(
    page
      .getByTestId("user-menu-trigger")
      .or(page.getByText("Chief", { exact: true }))
      .first(),
  ).toBeVisible({ timeout: 30000 });
  await shot(name);
  const settings = await openUserSettings(page, "billing");
  await expect(
    settings.getByText("0% of this month's usage used", { exact: true }).first(),
  ).toBeVisible();
  await expect(settings.getByText("Computer hours left", { exact: true })).toBeVisible();
  await shot(name + "-plan");
  await writeFile(path.join(out, name + ".json"), JSON.stringify(state), { flag: "wx" });
}
try {
  await launch();
  await signInWithPassword(page, origin, account.email, account.password);
  const subscribe = page.getByRole("button", { name: "Subscribe to AI included", exact: true });
  await expect(subscribe).toBeVisible({ timeout: 30000 });
  await expect(subscribe).toBeEnabled();
  await expect(page.getByRole("combobox", { name: "Monthly plan" })).toContainText("$20");
  await shot("paywall");
  await subscribe.click();
  await expect(page.getByText("Finish checkout in your browser")).toBeVisible({ timeout: 30000 });
  await expect
    .poll(() => existsSync(path.join(root, "private/external")), { timeout: 15000 })
    .toBe(true);
  await shot("pending");
  // Playwright keeps background renderers focused by default. Let X11 deliver real focus changes.
  const session = await page.context().newCDPSession(page);
  await session.send("Emulation.setFocusEmulationEnabled", { enabled: false });
  await expect.poll(() => page.evaluate(() => document.hasFocus())).toBe(true);
  await win.evaluate((w) => w.hide());
  assert.equal(await win.evaluate((w) => w.isVisible()), false);
  await expect.poll(() => page.evaluate(() => document.hasFocus())).toBe(false);
  console.log("System browser handoff captured. Use return | restart | quit");
  for await (const command of cli) {
    if (command === "quit") break;
    if (command === "return") {
      const { href, status, visible, heading } = await read("web/callback");
      assert.equal(status, 401);
      assert.equal(visible, "visible");
      assert.ok(heading?.trim());
      assert.equal(href, "rakazo://billing");
      const [activated] = await Promise.all([
        app.evaluate(
          ({ app }) =>
            new Promise((resolve) => {
              const timer = setTimeout(() => resolve(false), 25_000);
              app.once("second-instance", (_event, argv) => {
                clearTimeout(timer);
                resolve(
                  argv.some((arg) => arg === "rakazo://billing" || arg === "rakazo://billing/"),
                );
              });
            }),
        ),
        page.waitForResponse(
          (r) =>
            new URL(r.url()).origin === origin &&
            new URL(r.url()).pathname === "/rpc/billing/refresh" &&
            r.ok(),
        ),
        promisify(execFile)("xdg-open", [href]),
        expect.poll(() => win.evaluate((w) => w.isVisible()), { timeout: 25000 }).toBe(true),
        expect.poll(() => page.evaluate(() => document.hasFocus()), { timeout: 25000 }).toBe(true),
      ]);
      assert.equal(activated, true);
      console.log("System protocol delivered and the billing refresh succeeded");
      await paid("returned");
      console.log("Packaged app resumed and read the purchased credits");
    } else if (command === "restart") {
      await stop();
      await launch();
      await paid("reopened");
      assert.notEqual(facts[0].pid, facts[1].pid);
      console.log("Independent process read back the same credits");
    } else throw Error("Unexpected command");
  }
  assert.equal(facts.length, 2);
  await stop();
  await writeFile(path.join(out, "processes.json"), JSON.stringify(facts), { flag: "wx" });
} catch (error) {
  if (page && !page.isClosed() && (await win?.evaluate((w) => w.isVisible())))
    await shot("failed").catch(() => {});
  throw error;
} finally {
  cli.close();
  if (app) await app.close();
}
