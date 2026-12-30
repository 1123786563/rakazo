import assert from "node:assert/strict";
import { appendFileSync } from "node:fs";
import { mkdir, realpath, stat, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { _electron, expect } from "@playwright/test";
import { activeBotId, expectStoredSend, signInWithPassword } from "../helpers/helpers.ts";

const originAllowed = "http://127.0.0.1:5195";
const desktop = path.resolve(import.meta.dirname, "../../../desktop");
const desktopRequire = createRequire(path.join(desktop, "package.json"));

async function qaDirectory(directory) {
  const resolved = await realpath(directory);
  const tmp = await realpath(path.resolve(desktop, "../../.tmp"));
  const [run] = path.relative(tmp, resolved).split(path.sep);
  assert.match(run, /^(?:real-agent|relay-qa)\.[A-Za-z0-9]+$/);
  assert.ok((await stat(resolved)).isDirectory());
  return { resolved, run };
}

// Install the test-only window policy before the real desktop entrypoint loads.
async function backgroundEntry(output) {
  const directory = path.join(output, "electron-entry");
  await mkdir(directory, { recursive: true });
  const { name, productName, version, main } = desktopRequire("./package.json");
  await writeFile(
    path.join(directory, "package.json"),
    JSON.stringify({ name, productName, version, type: "module", main: "launch.mjs" }),
  );
  await writeFile(
    path.join(directory, "launch.mjs"),
    `import { app } from "electron";
import { pathToFileURL } from "node:url";

if (process.platform === "darwin") app.setActivationPolicy("accessory");
app.setAppPath(${JSON.stringify(desktop)});
app.on("browser-window-created", (_event, window) => {
  window.setFocusable(false);
  window.setIgnoreMouseEvents(true);
  window.show = window.showInactive.bind(window);
  window.focus = () => {};
});
await import(pathToFileURL(${JSON.stringify(path.join(desktop, main))}).href);
`,
  );
  return directory;
}

export async function appWindow(app) {
  let page;
  await expect
    .poll(
      async () => {
        for (const candidate of app.windows()) {
          if (!candidate.url().startsWith(`${originAllowed}/`)) continue;
          const window = await app.browserWindow(candidate);
          const state = await window.evaluate((win) => ({
            visible: win.isVisible(),
            focused: win.isFocused(),
          }));
          assert.equal(state.focused, false);
          if (state.visible) {
            page = candidate;
            return true;
          }
        }
        return false;
      },
      { timeout: 30_000, message: "Electron opened the loopback app window" },
    )
    .toBe(true);
  page.setDefaultTimeout(30_000);
  await expect.poll(() => page.evaluate(() => "rakazoDesktop" in globalThis)).toBe(true);
  const timezone = page.getByTestId("timezone-prompt");
  await page.addLocatorHandler(timezone, async () => {
    await timezone.getByRole("button", { name: "Keep", exact: true }).click();
  });
  return page;
}

export async function selectBot(page, bot) {
  const roster = page.locator("[data-roster-bot-id]");
  const entry = roster.filter({ has: page.getByText(bot, { exact: true }) });
  await expect(entry).toBeVisible({ timeout: 30_000 });
  const id = await entry.getAttribute("data-roster-bot-id");
  assert.ok(id);
  if ((await entry.getAttribute("aria-current")) !== "page") await entry.click();
  await expect(entry).toHaveAttribute("aria-current", "page");
  await expect(page.getByPlaceholder(`Message ${bot}`, { exact: true })).toBeVisible();
  assert.equal(activeBotId(page), id);
  assert.equal(new URL(page.url()).origin, originAllowed);
}

function message(transcript, role, text) {
  assert.ok(text?.trim());
  const exact = new RegExp(
    `^\\s*${text.trim().split(/\s+/).map(RegExp.escape).join("\\s+")}\\s*$`,
    "u",
  );
  return transcript.getByTestId(`message-${role}-bubble`).filter({ hasText: exact });
}

async function expectOne(locator, timeout = 30_000) {
  await expect(locator).toHaveCount(1, { timeout });
  await expect(locator).toBeVisible();
}

export async function launchBackgroundDesktop(out, profile, initialize) {
  const output = await qaDirectory(out);
  const userData = await qaDirectory(profile);
  assert.equal(userData.run, output.run);
  assert.notEqual(userData.resolved, output.resolved);

  if (initialize) await writeFile(path.join(userData.resolved, "ui-locale.txt"), "en");

  const app = await _electron.launch({
    args: ["--disable-renderer-backgrounding", await backgroundEntry(output.resolved)],
    executablePath: desktopRequire("electron"),
    cwd: desktop,
    env: {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      ...(process.platform === "linux" && {
        DISPLAY: process.env.DISPLAY,
        XAUTHORITY: process.env.XAUTHORITY,
      }),
      RAKAZO_ENV_FILE: "none",
      RAKAZO_PERFORMANCE_USER_DATA: userData.resolved,
      RAKAZO_WEB_URL: originAllowed,
    },
  });
  // Playwright can finish close() successfully after the process was killed.
  const child = app.process();
  let requested = false;
  child.once("exit", (code, signal) => {
    const event = { pid: child.pid, code, signal, requested };
    appendFileSync(
      path.join(output.resolved, "electron-exits.jsonl"),
      `${JSON.stringify(event)}\n`,
    );
    if (!requested || code !== 0 || signal !== null) {
      console.error("Electron did not exit normally", event);
      process.exitCode = 1;
    }
  });
  return {
    app,
    async close() {
      requested = true;
      await app.close();
    },
  };
}

export async function runRealDesktop({
  origin,
  email,
  password,
  bot,
  priorReply,
  prompt,
  expectedReply,
  storedPrompt = prompt,
  out,
  profile,
}) {
  assert.equal(origin, originAllowed);
  const sending = Boolean(prompt);
  const { app, close } = await launchBackgroundDesktop(out, profile, sending);
  try {
    const page = await appWindow(app);
    if (sending) {
      await signInWithPassword(page, originAllowed, email, password);
    }
    await selectBot(page, bot);
    const transcript = page.getByTestId("transcript");
    const prior = message(transcript, "bot", priorReply);
    const reply = message(transcript, "bot", expectedReply);
    const sent = storedPrompt ? message(transcript, "user", storedPrompt) : null;
    await expectOne(prior);

    let replyDeadline;
    if (sending) {
      await expect(reply).toHaveCount(0);
      await expect(sent).toHaveCount(0);
      const composer = page.locator('textarea[name="chat-message"]');
      await composer.fill(prompt);
      await expect(composer).toHaveValue(prompt);
      replyDeadline = Date.now() + 180_000;
      await composer.press("Enter");
      await expect(composer).toHaveValue("");
    }

    let storedSendId;
    await expectOne(prior);
    if (sent) {
      await expectOne(sent);
      const row = sent.locator("xpath=ancestor::*[@data-message-id][1]");
      await expect(row).toHaveAttribute("data-message-id", /^(?!pending:).+$/);
      await expectStoredSend(row);
      storedSendId = await row.getAttribute("data-message-id");
    }
    await expectOne(reply, replyDeadline ? Math.max(1, replyDeadline - Date.now()) : 30_000);
    await expectOne(prior);
    assert.equal(new URL(page.url()).origin, originAllowed);
    const screenshot = sending ? "desktop-real-reply.png" : "desktop-restored-session.png";
    await reply.scrollIntoViewIfNeeded();
    const rows = transcript.locator("[data-message-id]");
    const displayOrder = await rows.evaluateAll((elements) =>
      elements.map((element) => element.getAttribute("data-message-id")),
    );
    await transcript.screenshot({
      path: path.join(out, screenshot),
      animations: "disabled",
      scale: "css",
    });
    const versions = await app.evaluate(({ app }) => ({
      app: app.getVersion(),
      electron: process.versions.electron,
    }));
    return {
      ...versions,
      pid: app.process().pid,
      storedSendId,
      displayOrder,
      screenshots: [screenshot],
    };
  } finally {
    await close();
  }
}
