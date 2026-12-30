import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import type { ElectronApplication, Page } from "@playwright/test";
import { _electron, expect, test } from "@playwright/test";
import { shownWindow } from "@rakazo/testkit/electron";
import {
  activeBotId,
  completeOnboarding,
  createBotFromPicker,
  expectReply,
  openBotSettings,
  signInWithPassword,
  signupThroughForm,
} from "../helpers/helpers";
import { checkRevocation } from "./access";
import { finishJourney } from "./lifecycle";
import { runFlow, simulators } from "./mobile";
import { checkHistory, send } from "./receipts";

const desktop = path.resolve(import.meta.dirname, "../../../desktop");
const desktopRequire = createRequire(path.join(desktop, "package.json"));

function transcript(page: Page, text: string) {
  return page.getByTestId("transcript").getByText(text, { exact: true });
}

async function rename(page: Page, next: string) {
  await openBotSettings(page);
  await page.getByRole("button", { name: "Edit name", exact: true }).click();
  const input = page.getByRole("textbox", { name: "Name", exact: true });
  await input.fill(next);
  await input.press("Enter");
  await expect(page.getByPlaceholder(`Message ${next}`)).toBeVisible();
  await page.getByRole("button", { name: "Close panel", exact: true }).click();
}

test.use({ channel: "chrome", headless: false, trace: "off", video: "off", actionTimeout: 30000 });

test("one isolated account exchanges a chat across Chrome, Electron and Expo", async ({
  page,
  browser,
  baseURL,
}, info) => {
  const devices = simulators();
  test.setTimeout(360000 + devices.length * 1500000);
  const { API_PORT, WEB_PORT, DATABASE_URL } = process.env;
  expect(baseURL).toBe(`http://127.0.0.1:${WEB_PORT}`);
  expect(process.env.API_URL).toBe(`http://127.0.0.1:${API_PORT}`);
  expect(process.env.AGENT_RUNTIME).toBe("scripted");
  expect(process.env.SANDBOX_PROVIDER).toBe("fake");
  expect(process.env.CI_POSTGRES_URL).toBeFalsy();
  const db = new URL(DATABASE_URL!);
  expect(["localhost", "127.0.0.1"]).toContain(db.hostname);
  expect(db.pathname).toBe("/test");
  const code = process.env.INTEROP_RUN_ID || Date.now().toString(36).slice(-6);
  const name = `Relay${code}`,
    next = `Sync${code}`;
  const email = `sync${code}@rakazo.test`,
    password = "testmobile91";
  const output = path.resolve(import.meta.dirname, "../../../../.tmp/interop-qa/artifacts", code);
  await mkdir(output, { recursive: true });
  const started = Date.now();
  const events: { step: string; elapsedMs: number }[] = [];
  async function record(step: string) {
    events.push({ step, elapsedMs: Date.now() - started });
    await writeFile(
      path.join(output, "journey.json"),
      JSON.stringify({ code, platforms: devices.map((d) => d.platform), events }, null, 2),
    );
    console.log("interop", code, step, events.at(-1)!.elapsedMs);
  }
  const capture = (p: Page, file: string) =>
    p.screenshot({ path: path.join(output, `${file}.png`), animations: "disabled", scale: "css" });
  const profile = await mkdtemp(path.join(tmpdir(), "rakazo-interop-"));
  let app: ElectronApplication | undefined;
  async function launch() {
    app = await _electron.launch({
      args: ["."],
      executablePath: desktopRequire("electron"),
      cwd: desktop,
      env: {
        PATH: process.env.PATH!,
        HOME: process.env.HOME!,
        RAKAZO_ENV_FILE: "none",
        RAKAZO_PERFORMANCE_USER_DATA: profile,
        RAKAZO_WEB_URL: baseURL!,
      },
    });
    const shell = await shownWindow(app);
    shell.setDefaultTimeout(30000);
    await shell.waitForURL((url) => url.origin === baseURL);
    await expect.poll(() => shell.evaluate(() => "rakazoDesktop" in window)).toBe(true);
    return shell;
  }
  try {
    await writeFile(path.join(profile, "ui-locale.txt"), "en");
    await signupThroughForm(page, email, password, "Relay QA");
    await completeOnboarding(page);
    await expect(page.getByPlaceholder("Message Chief")).toBeVisible();
    let shell = await launch();
    const desktopBuild = await app!.evaluate(({ app }) => ({
      app: app.getVersion(),
      electron: process.versions.electron,
      platform: process.platform,
    }));
    expect(desktopBuild.electron).toBeTruthy();
    await writeFile(
      path.join(output, "clients.json"),
      JSON.stringify(
        {
          chrome: browser.version(),
          desktop: desktopBuild,
          native: devices.map((d) => d.platform),
          appIds: Object.fromEntries(devices.map((d) => [d.platform, d.appId])),
        },
        null,
        2,
      ),
    );
    await shell.goto(`${baseURL}/sign-in`);
    await signInWithPassword(shell, baseURL!, email, password);
    await expect(shell.getByPlaceholder("Message Chief")).toBeVisible();
    await record("Chrome registered and Electron signed in");
    await createBotFromPicker(page, { name });
    await expect(page.getByPlaceholder(`Message ${name}`)).toBeVisible();
    const botId = activeBotId(page);
    const pick = (p: Page, title: string) =>
      p
        .locator("aside")
        .first()
        .getByRole("button", { name: new RegExp(`^${title}`) });
    await capture(page, "web-01-created");
    await expect(pick(shell, name)).toBeVisible({ timeout: 45000 });
    await pick(shell, name).click();
    await expect(shell.getByPlaceholder(`Message ${name}`)).toBeVisible();
    expect(activeBotId(shell)).toBe(botId);
    await capture(shell, "desktop-01-received");
    await record("Electron received the new bot while signed in");

    const webText = `Browser${code}`,
      desktopText = `Desktop${code}`;
    const expected = [webText];
    await send(page, webText);
    await expect(transcript(shell, webText)).toBeVisible();
    await expectReply(page, botId, webText);
    await record("Electron received the browser message");
    const vars = (platform: string) => ({
      API_PORT: API_PORT!,
      QA_EMAIL: email,
      QA_PASSWORD: password,
      BOT: name,
      NEW_BOT: next,
      WEB_MESSAGE: webText,
      PHONE_MESSAGE: (platform === "ios" ? "Iphone" : "Android") + code,
      PEER_MESSAGE: devices.length === 2 ? (platform === "ios" ? "Android" : "Iphone") + code : "",
      DESKTOP_MESSAGE: desktopText,
    });
    for (const device of devices) {
      const data = vars(device.platform);
      await runFlow(device, "exchange", data, output);
      const text = data.PHONE_MESSAGE;
      for (const client of [page, shell])
        await expect(transcript(client, text)).toBeVisible({ timeout: 30000 });
      await expectReply(page, botId, text);
      expected.push(text);
      await capture(page, `web-02-${device.platform}`);
      await capture(shell, `desktop-02-${device.platform}`);
      await record(`${device.platform} sent to Chrome and Electron`);
    }

    await page.context().setOffline(true);
    try {
      await expect.poll(() => page.evaluate(() => navigator.onLine)).toBe(false);
      // Chromium blocks new requests, but the open subscriptions may still deliver frames.
      await page.evaluate(() => window.stop());
      await expect(
        page.evaluate(() =>
          fetch("/api/auth/capabilities", { cache: "no-store" }).then(
            () => "online",
            () => "offline",
          ),
        ),
      ).resolves.toBe("offline");
      await rename(shell, next);
      await send(shell, desktopText);
      expect(await transcript(page, desktopText).count()).toBe(0);
      await expect(page.getByPlaceholder(`Message ${name}`)).toBeVisible();
      await capture(page, "web-03-offline");
      await capture(shell, "desktop-03-updated");
      await record("Desktop renamed and wrote while Chrome was offline");
    } finally {
      await page.context().setOffline(false);
    }
    await page.bringToFront();
    await expect(page.getByPlaceholder(`Message ${next}`)).toBeVisible({ timeout: 45000 });
    await expect(transcript(page, desktopText)).toBeVisible({ timeout: 45000 });
    await expectReply(page, botId, desktopText);
    expected.push(desktopText);
    await capture(page, "web-04-reconnected");
    await record("Chrome caught up on reconnect");
    if (process.env.INTEROP_INJECT_DUPLICATE === "1") {
      // Exercise the normal composer again without changing the expected history.
      const composer = page.locator('textarea[name="chat-message"]');
      await composer.fill(webText);
      await composer.press("Enter");
      for (const role of ["user", "bot"]) {
        await expect(
          page.getByTestId(`message-${role}-bubble`).filter({ hasText: webText }),
        ).toHaveCount(2);
      }
      await capture(page, "web-injected-duplicate");
      await record("Injected one extra submission through Web");
    }
    const verify = async (phase: string) => {
      const receipt = await checkHistory(
        [page, shell],
        email,
        botId,
        next,
        expected,
        devices.length + 2,
      );
      await writeFile(path.join(output, `${phase}.json`), JSON.stringify(receipt, null, 2));
      return receipt;
    };
    const before = await verify("before");
    await record("Both renderers, API and SQL agree before restart");
    await app!.close();
    shell = await launch();
    await expect(pick(shell, next)).toBeVisible({ timeout: 45000 });
    if (!(await shell.getByPlaceholder(`Message ${next}`).isVisible()))
      await pick(shell, next).click();
    await expect(transcript(shell, desktopText)).toBeVisible();
    await page.reload();
    await expect(transcript(page, desktopText)).toBeVisible();
    await capture(page, "web-05-restored");
    await capture(shell, "desktop-05-restored");
    await record("Browser reloaded and Electron restarted");
    for (const device of devices) {
      await runFlow(device, "restore", vars(device.platform), output);
      await record(`${device.platform} restored signed-in history and desktop settings`);
    }
    expect(await verify("after")).toEqual(before);
    await record("Persisted IDs, ordering, authors and counts unchanged");
    await checkRevocation(browser, page, shell, devices, code, output);
    await record("Space owner retained history and removed member lost access on all clients");
    await finishJourney(page, shell, devices, code, botId, output, record);
    await info.attach("Persisted chat", {
      path: path.join(output, "after.json"),
      contentType: "application/json",
    });
  } finally {
    await app?.close();
    await rm(profile, { recursive: true, force: true });
  }
});
