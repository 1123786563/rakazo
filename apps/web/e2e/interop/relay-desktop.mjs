import assert from "node:assert/strict";
import { appendFile, mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import path from "node:path";
import { createInterface } from "node:readline";
import { expect } from "@playwright/test";
import {
  activeBotId,
  expectStoredSend,
  openBotSettings,
  openUserSettings,
  signInWithPassword,
} from "../helpers/helpers.ts";
import { attachRelayFile } from "./lifecycle.ts";
import { appWindow, launchBackgroundDesktop, selectBot } from "./real-desktop.mjs";
import { readThread } from "./receipts.ts";
import { relayAccess } from "./relay-access.mjs";

const root = await realpath(process.argv[2]);
assert.equal(path.dirname(root), await realpath(".tmp"));
assert.match(path.basename(root), /^relay-qa[.][a-zA-Z0-9]+$/);
const read = async (file) => JSON.parse(await readFile(path.join(root, `${file}.json`), "utf8"));
const { code, bot, renamed, markers } = await read("plan");
const { email, password } = await read("private/account");
const origin = "http://127.0.0.1:5195";
const out = path.join(root, "desktop");
const profile = path.join(root, "private/profile");
await mkdir(out, { recursive: true });
await mkdir(profile, { recursive: true });
const cli = createInterface({ input: process.stdin });
let app, close, page;
let selected = bot;
let quit = false;
async function open(fresh) {
  ({ app, close } = await launchBackgroundDesktop(out, profile, fresh));
  const child = app.process();
  console.log("Desktop started", child.pid, Date.now());
  child.once("exit", (code, signal) => console.log("Desktop exited", code, signal, Date.now()));
  page = await appWindow(app);
  page.once("crash", () => console.log("Renderer crashed", Date.now()));
  page.once("close", () => console.log("Window closed", Date.now()));
  if (fresh) {
    await signInWithPassword(page, origin, email, password);
  }
  await selectBot(page, selected);
}
async function capture(label) {
  if (label === "retained" && (await page.getByTestId("user-settings").isVisible())) {
    await expect(page.getByTestId("audit-log")).toHaveCount(0);
    await page.getByRole("button", { name: "Close user settings" }).click();
  }
  if (label === "retained") await selectBot(page, selected);
  const win = await app.browserWindow(page);
  assert.equal(await win.evaluate((w) => w.isFocused()), false);
  const history = await read("history");
  assert.equal(history.name, selected);
  assert.equal(history.botId, activeBotId(page));
  const transcript = page.getByTestId("transcript");
  const rows = transcript.locator("[data-message-id]");
  const ids = () => rows.evaluateAll((items) => items.map((row) => row.dataset.messageId));
  await expect.poll(ids, { timeout: 30000 }).toEqual(history.ids);
  await expect(transcript.getByTestId("message-user-bubble")).toHaveText(history.users);
  await expect(page.getByPlaceholder(`Message ${selected}`, { exact: true })).toBeVisible();
  const { status, snapshot } = await readThread(page, history.botId);
  assert.equal(status, 200);
  assert.equal(snapshot.threadId, history.threadId);
  const apiIds = snapshot.messages.map((row) => row.id);
  assert.deepEqual(apiIds, history.ids);
  const doc = await page.evaluate(() => performance.timeOrigin);
  const pid = app.process().pid;
  await appendFile(
    path.join(out, "documents.jsonl"),
    `${JSON.stringify({
      label,
      doc,
      pid,
      apiIds,
      navigation: await page.evaluate(() => performance.getEntriesByType("navigation")[0]?.type),
    })}\n`,
  );
  const shot = path.join(out, label);
  await page.screenshot({ path: `${shot}.png`, animations: "disabled" });
  await writeFile(
    `${shot}.json`,
    `${JSON.stringify({ botId: activeBotId(page), ids: await ids(), focused: false })}\n`,
  );
  console.log("Verified", label, history.ids.length);
}
async function retryAfterReload() {
  const composer = page.locator('textarea[name="chat-message"]');
  const text = markers.web;
  await expect(composer).toHaveValue("");
  await composer.fill(text);
  await writeFile(path.join(out, "retry-attempt"), "", { flag: "wx" });
  const accepted = page.waitForResponse((r) => r.url().endsWith("/rpc/threads/send") && r.ok(), {
    timeout: 60_000,
  });
  const error = page.getByTestId("composer-error");
  const outcome = Promise.race([
    accepted.then(() => "automatic"),
    error.waitFor({ state: "visible", timeout: 60_000 }).then(() => "draft"),
  ]);
  await composer.press("Enter");
  const mode = await outcome;
  if (mode === "draft") {
    await expect(composer).toHaveValue(text);
    await page.screenshot({ path: path.join(out, "lost.png") });
    await page.reload();
    await expect(composer).toHaveValue(text, { timeout: 30000 });
    await page.screenshot({ path: path.join(out, "draft.png") });
    await composer.press("Enter");
  }
  await accepted;
  await expect(composer).toHaveValue("");
  await expect(error).toHaveCount(0);
  await writeFile(path.join(out, "delivery.json"), JSON.stringify({ mode, text }));
  console.log("Retry completed", mode);
}
async function verifyMembership() {
  const shared = await read("shared");
  const personal = await read("history");
  const row = page.locator(`[data-roster-bot-id="${shared.botId}"]`);
  await row.click();
  const message = page.getByTestId("transcript").getByText(shared.text, { exact: true });
  await expect(message).toBeVisible();
  const first = await readThread(page, shared.botId, shared.spaceId);
  assert.equal(first.status, 200);
  assert.equal(first.snapshot.threadId, shared.threadId);
  const preview = page.getByRole("dialog").getByText(`Sample${code}`, { exact: true });
  if (shared.file) {
    await page.getByRole("button", { name: `Preview ${shared.file.name}`, exact: true }).click();
    await expect(preview).toBeVisible({ timeout: 30_000 });
  }
  await page.screenshot({ path: path.join(out, "authorized.png"), animations: "disabled" });
  console.log("Shared chat visible. Removing the test membership.");
  await relayAccess(root, "remove");
  if (shared.file) {
    await expect(preview).toHaveCount(0, { timeout: 45_000 });
    await expect(page.getByText(`Sample${code}`, { exact: true })).toHaveCount(0);
  }
  await expect(row).toHaveCount(0);
  await expect(message).toHaveCount(0);
  await expect(page.getByPlaceholder(`Message ${shared.name}`, { exact: true })).toHaveCount(0);
  await expect(page.locator(`[data-roster-bot-id="${personal.botId}"]`)).toBeVisible();
  const denied = await readThread(page, shared.botId, shared.spaceId);
  assert.equal(denied.status, 401);
  assert.equal(denied.snapshot?.messages, undefined);
  const own = await readThread(page, personal.botId);
  assert.equal(own.status, 200);
  assert.deepEqual(
    own.snapshot.messages.map((row) => row.id),
    personal.ids,
  );
  await page.screenshot({ path: path.join(out, "revoked.png"), animations: "disabled" });
  await writeFile(
    path.join(out, "access.json"),
    `${JSON.stringify({
      allowed: first.status,
      denied: denied.status,
      personal: own.status,
    })}\n`,
  );
  console.log("Verified removal and retained personal thread");
}
try {
  assert.ok(process.argv[3] === undefined || process.argv[3] === "--resume");
  if (process.argv[3] === "--resume") {
    selected = (await read("history")).name;
    assert.ok([bot, renamed].includes(selected));
  }
  await open(process.argv[3] !== "--resume");
  console.log(
    "Reading",
    selected,
    "Use read <label> | rejoin | send | retry | rename | access | file | deletion | removed | logout | reopen | quit",
  );
  for await (const line of cli) {
    const [cmd, arg] = line.trim().split(/\s+/);
    if (cmd === "quit") {
      quit = true;
      break;
    }
    try {
      if (cmd === "read" && /^[a-z0-9-]+$/.test(arg ?? "")) {
        await capture(arg);
      } else if (cmd === "role") {
        const { name, marker } = await read("role-invite");
        assert.equal(name, "Studio" + code);
        assert.equal(marker, "Review" + code);
        const log = page.getByTestId("audit-log");
        if (arg === "activity") {
          await page.getByTestId("user-menu-trigger").click();
          await page.getByTestId("organization-menu-trigger").click();
          const submenu = page.locator('[data-slot="popover-content"]').last();
          await expect(submenu.getByRole("button", { name: "New organization" })).toBeVisible();
          await submenu.getByRole("button", { name, exact: true }).click();
          await expect(submenu).toHaveCount(0);
          // The invited member has no bots here. The route change closes any open popover.
          await expect(page.getByRole("button", { name: "New bot", exact: true })).toBeVisible({
            timeout: 30000,
          });
          console.log("Opened the invited organization");
          const settings = await openUserSettings(page, "organization");
          await expect(settings.getByTestId("organization-settings")).toContainText(name);
          await settings.getByRole("button", { name: "Organization options" }).click();
          await page.getByRole("menuitem", { name: "Activity log" }).click();
        }
        if (arg === "activity" || arg === "admin") {
          if (arg === "admin") await read("role-admin");
          await expect(
            log.getByRole("listitem").filter({ hasText: "space.created" }),
          ).toContainText(marker, { timeout: 45_000 });
        } else if (arg === "limited" || arg === "demote") {
          await read(arg === "limited" ? "role-member" : "role-demote");
          await expect(log).not.toContainText(marker, { timeout: 45_000 });
          await expect(log.getByRole("button", { name: "Export" })).toBeEnabled();
          await expect(log.getByRole("alert")).toHaveCount(0);
          await expect(log).toContainText(/organization[.]member[.]joined|No matching events/);
        } else throw Error("Unknown role check");
        await page.screenshot({ path: path.join(out, "role-" + arg + ".png") });
        await writeFile(
          path.join(out, "role-" + arg + ".json"),
          JSON.stringify({
            pid: app.process().pid,
            doc: await page.evaluate(() => performance.timeOrigin),
            ownerEvent: (await log.textContent())?.includes(marker),
          }),
          { flag: "wx" },
        );
        console.log("Activity checked", arg);
      } else if (cmd === "rejoin") {
        const { history } = await read("account-changed");
        const next = await read("private/account");
        assert.equal(next.email, email);
        assert.ok(next.password !== password);
        // A session redirect can supersede the reload. Drive the shell and observe the final UI.
        const window = await app.browserWindow(page);
        await window.evaluate((w) => w.webContents.reload());
        await expect(page.getByRole("heading", { name: "Sign in to Rakazo" })).toBeVisible({
          timeout: 30_000,
        });
        assert.equal(new URL(page.url()).origin, origin);
        await expect(page.getByTestId("transcript")).toHaveCount(0);
        const { status } = await readThread(page, history.botId);
        assert.equal(status, 401);
        await page.screenshot({ path: path.join(out, "expired.png") });
        await writeFile(path.join(out, "expired.json"), JSON.stringify({ status }), { flag: "wx" });
        await signInWithPassword(page, origin, email, next.password);
        await selectBot(page, selected);
        await capture("after");
      } else if (cmd === "retry") {
        await retryAfterReload();
      } else if (cmd === "removed") {
        const original = await read("history");
        await expect(page.locator(`[data-roster-bot-id="${original.botId}"]`)).toHaveCount(0);
        await expect(page.getByPlaceholder("Message Chief", { exact: true })).toBeVisible();
        assert.equal(activeBotId(page), (await read("retained")).botId);
        assert.equal((await readThread(page, original.botId)).status, 404);
        await expect(
          page.getByTestId("transcript").getByText(`Retained${code}`, { exact: true }),
        ).toBeVisible();
        await page.screenshot({ path: path.join(out, "retained.png") });
        console.log("Chief retained and the deleted chat returned 404");
      } else if (cmd === "access") {
        await verifyMembership();
      } else if (cmd === "deletion") {
        const target = await read("remove");
        await selectBot(page, `Clean${code}`);
        assert.equal(activeBotId(page), target.botId);
        await expect(
          page.getByTestId("transcript").getByText(`Transient${code}`, { exact: true }),
        ).toBeVisible();
        await page.screenshot({
          path: path.join(out, "before-remove.png"),
          animations: "disabled",
        });
        console.log("Ready for Web deletion");
        await expect(page.locator(`[data-roster-bot-id="${target.botId}"]`)).toHaveCount(0, {
          timeout: 45000,
        });
        await expect(
          page.getByTestId("transcript").getByText(`Transient${code}`, { exact: true }),
        ).toHaveCount(0);
        await expect(page.getByPlaceholder("Message Chief", { exact: true })).toBeVisible();
        await expect(
          page.locator(`[data-roster-bot-id="${(await read("history")).botId}"]`),
        ).toBeVisible();
        const missing = await readThread(page, target.botId);
        assert.equal(missing.status, 404);
        assert.equal(missing.snapshot?.messages, undefined);
        await page.screenshot({ path: path.join(out, "removed.png"), animations: "disabled" });
        await writeFile(
          path.join(out, "removed.json"),
          JSON.stringify({
            botId: target.botId,
            status: missing.status,
            selected: activeBotId(page),
          }),
        );
        console.log("Deleted chat gone. Chief and the first bot remain.");
      } else if (cmd === "logout") {
        const id = activeBotId(page);
        assert.equal((await readThread(page, id)).status, 200);
        await page.getByTestId("user-menu-trigger").click();
        await page.getByRole("button", { name: "Log out", exact: true }).click();
        await expect(page.getByRole("heading", { name: "Sign in to Rakazo" })).toBeVisible();
        await expect(page.getByTestId("transcript")).toHaveCount(0);
        assert.equal((await readThread(page, id)).status, 401);
        await page.screenshot({ path: path.join(out, "signed-out.png") });
        await writeFile(
          path.join(out, "signed-out.json"),
          JSON.stringify({ before: 200, after: 401 }),
        );
        console.log("Signed out and protected thread refused");
      } else if (cmd === "send" || cmd === "file") {
        const file = cmd === "file" ? await attachRelayFile(page, code) : undefined;
        const value = file?.text ?? markers.web;
        const composer = page.locator('textarea[name="chat-message"]');
        await expect(composer).toHaveValue("");
        await composer.fill(value);
        await expect(composer).toHaveValue(value);
        await writeFile(path.join(out, `${cmd}-attempt`), "", { flag: "wx" });
        await composer.press("Enter");
        const message = page
          .getByTestId("transcript")
          .locator("[data-message-id]")
          .filter({ has: page.getByText(value, { exact: true }) });
        await expect(message).toBeVisible();
        await expectStoredSend(message);
        if (file) {
          await expect(
            message.getByRole("button", { name: `Preview ${file.name}`, exact: true }),
          ).toBeVisible();
          await page.screenshot({ path: path.join(out, "attachment.png") });
          const { snapshot } = await readThread(page, activeBotId(page));
          const files = snapshot.messages
            .filter((m) => m.role === "user")
            .flatMap((m) => m.blocks.filter((b) => b.kind === "file"));
          assert.equal(files.length, 1);
          assert.equal(files[0].name, file.name);
          assert.equal(files[0].size, file.bytes.length);
          assert.equal(files[0].mimeType, "text/plain");
          await writeFile(path.join(out, "file.json"), JSON.stringify(files[0]));
        }
        console.log("Sent once");
      } else if (cmd === "rename") {
        await openBotSettings(page);
        await page.getByRole("button", { name: "Edit name", exact: true }).click();
        const field = page.getByRole("textbox", { name: "Name", exact: true });
        await field.fill(renamed);
        await field.press("Enter");
        await expect(page.getByPlaceholder(`Message ${renamed}`, { exact: true })).toBeVisible();
        await page.getByRole("button", { name: "Close panel", exact: true }).click();
        selected = renamed;
        console.log("Renamed", renamed);
      } else if (cmd === "reopen") {
        await close();
        await open(false);
        await capture("reopened");
      } else console.log("Unknown command");
    } catch (error) {
      process.exitCode = 1;
      if (cmd === "role")
        await page.screenshot({ path: path.join(out, "role-failed-" + Date.now() + ".png") });
      if (cmd === "role")
        console.log(
          "Role step",
          error.stack
            ?.split("\n")
            .find((line) => line.includes("relay-desktop.mjs:"))
            ?.split("relay-desktop.mjs:")
            .pop(),
        );
      console.log("Step failed", cmd, error.name, error.message.split("\n")[0].slice(0, 142));
    }
  }
} finally {
  cli.close();
  await close?.();
}
// Electron can exit normally even when an earlier assertion failed in this driver.
await appendFile(
  path.join(out, "driver-exits.jsonl"),
  `${JSON.stringify({ quit, code: process.exitCode ?? 0 })}\n`,
);
