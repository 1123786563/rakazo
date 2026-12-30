import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { _electron, chromium, expect } from "@playwright/test";
import { CATALOG_API_PORT } from "@rakazo/testkit/client-api";
import { shownWindow } from "@rakazo/testkit/electron";
import { withGoalTrial } from "@rakazo/testkit/goal-trial";
import { createWebServer } from "../../server/standalone-server.ts";
import {
  completeOnboarding,
  rpc,
  signInWithPassword,
  signupThroughForm,
} from "../helpers/helpers.ts";
import {
  assertSimulator,
  provisionNativeAccount,
  runApksim,
  runNativeFlow,
} from "./native-flow.mjs";

const [out, option] = process.argv.slice(2);
assert.ok(option === undefined || option === "--native-only");
assert.equal(path.dirname(out), path.resolve(".tmp"));
assert.match(path.basename(out), /^goals-ui\.[\da-zA-Z]+$/);
const devices = [
  ["android", process.env.INTEROP_ANDROID],
  ["ios", process.env.INTEROP_IOS],
].filter(([, device]) => device);
for (const [platform, device] of devices) assertSimulator(platform, device);
const apk = process.env.INTEROP_APKSIM_APK;
const phoneCount = devices.length + Number(Boolean(apk));
const api = `http://127.0.0.1:${CATALOG_API_PORT}`;
const webPort = CATALOG_API_PORT + 2000;
const origin = `http://127.0.0.1:${webPort}`;
const email = "pilot" + randomBytes(6).toString("hex") + "@example.test";
const password = randomBytes(16).toString("hex");
const facts = [];
const started = Date.now();

async function signIn(page) {
  await page.goto(origin + "/sign-in");
  await signInWithPassword(page, origin, email, password);
}

async function activity(page, actor, client, scenario) {
  const current = Date.now();
  const enabled = scenario === "pilot" || scenario === "shared";
  const eligible = scenario === "pilot";
  const entry = page.getByRole("button", { name: "New goal", exact: true });
  const read = (proc) =>
    page
      .waitForResponse((res) => res.url() === origin + "/rpc/" + proc && res.ok())
      .then((res) => res.json())
      .then((body) => body.json);
  try {
    await page.getByPlaceholder("Message Chief").waitFor();
    const [snapshot, list] = await Promise.all([
      read("bootstrap"),
      enabled ? read("goals/list") : undefined,
      page.getByRole("button", { name: "Activity", exact: true }).click(),
    ]);
    assert.equal(snapshot.me.userId, actor.userId);
    assert.equal(snapshot.me.spaceId, actor.spaceId);
    assert.equal(snapshot.goalsEnabled, enabled);
    assert.equal(snapshot.bots.length, 1);
    assert.equal(snapshot.bots[0].conversationMode, scenario === "shared" ? "shared" : "private");
    assert.ok(snapshot.bots[0].threadId);
    if (enabled) assert.equal(list.canCreateDraft, true);
    await page.getByText("No runs yet", { exact: true }).waitFor();
    await expect(entry).toHaveCount(Number(eligible), { timeout: 20000 });
    const entryCount = await entry.count();
    if (eligible) {
      const [receipt] = await Promise.all([read("goals/draftPermit"), entry.click()]);
      assert.equal(receipt, null);
      const dialog = page.getByRole("dialog", { name: "New goal" });
      await dialog.getByText("No sources are authorized for this chat.", { exact: true }).waitFor();
      await expect(dialog.getByRole("textbox")).toHaveCount(0);
    }
    const shot = client + "-" + scenario + ".png";
    await page.screenshot({ path: path.join(out, shot), animations: "disabled", scale: "css" });
    facts.push({ client, scenario, entryCount, enabled, shot, ms: Date.now() - current });
    console.log("Verified", client, scenario);
  } catch (error) {
    await page
      .screenshot({ path: path.join(out, client + "-" + scenario + "-failure.png") })
      .catch(() => {});
    throw error;
  }
}

async function desktop(actor, profile) {
  const dir = path.resolve("apps/desktop");
  await writeFile(path.join(profile, "ui-locale.txt"), "en");
  const app = await _electron.launch({
    args: ["."],
    executablePath: createRequire(path.join(dir, "package.json"))("electron"),
    cwd: dir,
    env: {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      ...(process.env.DISPLAY && {
        DISPLAY: process.env.DISPLAY,
        XAUTHORITY: process.env.XAUTHORITY,
      }),
      RAKAZO_ENV_FILE: "none",
      RAKAZO_PERFORMANCE_USER_DATA: profile,
      RAKAZO_WEB_URL: origin,
    },
  });
  try {
    const window = await shownWindow(app);
    window.setDefaultTimeout(30000);
    await window.waitForURL((url) => url.origin === origin);
    await expect.poll(() => window.evaluate(() => "rakazoDesktop" in globalThis)).toBe(true);
    await signInWithPassword(window, origin, email, password);
    await activity(window, actor, "desktop", "pilot");
    return await app.evaluate(({ app }) => ({
      app: app.getVersion(),
      electron: process.versions.electron,
    }));
  } finally {
    await app.close();
  }
}

async function checkPhones(trial) {
  if (apk) {
    const count = trial.receipts.length;
    const listed = trial.lists.length;
    const before = Date.now();
    await runApksim({ out, apk, api, flow: "goal-trial", account: { email, password } });
    const lists = trial.lists.slice(listed);
    await writeFile(path.join(out, "android-lists.json"), JSON.stringify(lists));
    assert.ok(lists.some((item) => item.status === 200 && item.canCreateDraft));
    assert.equal(trial.receipts.length, count + 1);
    facts.push({ client: "apksim", scenario: "pilot", ms: Date.now() - before });
  }
  for (const [platform, device] of devices) {
    const count = trial.receipts.length;
    const listed = trial.lists.length;
    const before = Date.now();
    await runNativeFlow({
      platform,
      device,
      out: path.join(out, platform),
      flow: "goal-trial",
      email,
      password,
      port: CATALOG_API_PORT,
      expected: ["01-goal-entry.png", "02-no-sources.png"],
    });
    assert.ok(trial.lists.slice(listed).some((item) => item.status === 200 && item.canCreateDraft));
    assert.equal(trial.receipts.length, count + 1);
    facts.push({ client: platform, scenario: "pilot", ms: Date.now() - before });
  }
}

async function record(trial, expectedReceipts, versions) {
  assert.equal(trial.receipts.length, expectedReceipts);
  for (const receipt of trial.receipts)
    assert.deepEqual(receipt, { scenario: "pilot", status: 200, authorized: false });
  const goals = await trial.goalCount();
  assert.equal(goals, 0);
  await writeFile(
    path.join(out, "results.json"),
    JSON.stringify(
      {
        facts,
        versions,
        goals,
        lists: trial.lists,
        receipts: trial.receipts,
        elapsedMs: Date.now() - started,
      },
      null,
      2,
    ) + "\n",
  );
}

// The mobile job can provision the same fixture without launching a browser or Electron.
async function mobileTrial(trial) {
  assert.ok(phoneCount);
  const { call, me, botId } = await provisionNativeAccount({ api, origin, email, password });
  await call("bots/update", { botId, conversationMode: "private" });
  const bootstrap = () => call("bootstrap", { inbox: true });
  assert.equal((await bootstrap()).goalsEnabled, false);
  await trial.start("pilot", me.spaceId);
  const enabled = await bootstrap();
  assert.equal(enabled.goalsEnabled, true);
  assert.equal(enabled.me.userId, me.userId);
  const chief = enabled.bots.find((bot) => bot.id === botId);
  assert.equal(chief?.conversationMode, "private");
  assert.ok(chief.threadId && !chief.archivedAt && chief.name === "Chief");
  await checkPhones(trial);
  await trial.start("missing-worker", me.spaceId);
  assert.equal((await bootstrap()).goalsEnabled, false);
  await record(trial, phoneCount, {});
}

const temp = await mkdtemp(path.join(tmpdir(), "rakazo-trial-"));
try {
  await withGoalTrial(path.join(temp, "data"), async (trial) => {
    await trial.start("ordinary");
    if (option === "--native-only") return mobileTrial(trial);
    const web = createWebServer(out, process.env);
    web.listen(webPort, "127.0.0.1");
    await once(web, "listening");
    let browser;
    try {
      browser = await chromium.launch({ channel: "chrome", headless: false });
      const open = () => browser.newPage({ baseURL: origin, locale: "en-US" });
      const main = await open();
      await signupThroughForm(main, email, password, "Pilot");
      await completeOnboarding(main);
      const { me, bots } = await rpc(main, "bootstrap", { inbox: true });
      assert.equal(bots.length, 1);
      const setMode = (page, conversationMode) =>
        rpc(page, "bots/update", { botId: bots[0].id, conversationMode });
      await setMode(main, "private");
      await main.reload();
      await activity(main, me, "web", "ordinary");
      await main.close();
      await trial.start("pilot", me.spaceId);
      const pilot = await open();
      await signIn(pilot);
      await pilot.getByPlaceholder("Message Chief").waitFor();
      await setMode(pilot, "shared");
      await pilot.reload();
      await activity(pilot, me, "web", "shared");
      await setMode(pilot, "private");
      await pilot.close();
      const active = await open();
      await signIn(active);
      await activity(active, me, "web", "pilot");
      assert.equal(trial.receipts.length, 1);
      await active.close();
      const profile = await mkdtemp(path.join(temp, "profile-"));
      const versions = { chrome: browser.version(), ...(await desktop(me, profile)) };
      assert.equal(trial.receipts.length, 2);
      await checkPhones(trial);
      await trial.start("missing-worker", me.spaceId);
      const refused = await open();
      await signIn(refused);
      await activity(refused, me, "web", "missing-worker");
      await refused.close();
      await record(trial, 2 + phoneCount, versions);
    } finally {
      await browser?.close();
      await new Promise((resolve) => {
        web.close(resolve);
        web.closeAllConnections();
      });
    }
  });
} finally {
  await rm(temp, { recursive: true, force: true });
}
