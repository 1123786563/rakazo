import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { promisify } from "node:util";
import { dataDir, lab as source, trace } from "./boot.mjs";
import { gateway } from "./gateway.mjs";
import { goal } from "./team.prompt.ts";

const modules = resolve(".tmp/sa-audit/ui");
const { _electron, chromium } = createRequire(resolve(modules, "probe/package.json"))("playwright");
const binary = createRequire(resolve("apps/desktop/package.json"))("electron");
const digest = (v) => createHash("sha256").update(v).digest("hex");
const target = resolve(
  ".tmp/sa-audit/phase2",
  process.argv.includes("--ios-web") ? "ios" : process.argv.includes("--deny") ? "deny" : "approve",
);

async function press(url, action) {
  if (process.argv.includes("--ios-web")) {
    writeFileSync(resolve(target, "mobile-url"), url, { mode: 0o600 });
    return;
  }
  const cwd = resolve(dataDir, "mobile");
  mkdirSync(cwd);
  symlinkSync(resolve(modules, "mobile/node_modules"), resolve(cwd, "node_modules"), "dir");
  for (const name of ["jest.config.cjs", "node-fetch.cjs", "package.json"])
    copyFileSync(resolve(source, "surfaces/native", name), resolve(cwd, name));
  copyFileSync(resolve(import.meta.dirname, "mobile.probe.js"), resolve(cwd, "host.probe.js"));
  const { stdout, stderr } = await promisify(execFile)(
    process.execPath,
    ["node_modules/jest/bin/jest.js", "--runInBand", "--config=jest.config.cjs", "host.probe.js"],
    {
      cwd,
      timeout: 95000,
      env: {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        LANG: "en_US.UTF-8",
        CI: "1",
        EXPO_OFFLINE: "1",
        EXPO_NO_TELEMETRY: "1",
        EXPO_NO_DOTENV: "1",
        LAB_ORIGIN: url,
        LAB_ACTION: action,
      },
    },
  ).catch((e) => {
    trace("RN", e.stderr?.slice(0, 630).replaceAll("\n", " "));
    throw e;
  });
  assert((stdout + stderr).includes("MOBILE_APPROVAL_OBSERVED"));
}
export async function journey(lab, log, result) {
  mkdirSync(target, { recursive: true });
  const { botId, db, handles } = lab;
  const gate = await gateway(lab, log);
  const browser = await chromium.launch(
    existsSync(chromium.executablePath())
      ? { executablePath: chromium.executablePath() }
      : { channel: "chrome" },
  );
  const page = await browser.newPage({ viewport: { width: 1050, height: 740 } });
  const pid = await _electron.launch({
    executablePath: binary,
    args: [resolve(source, "surfaces/shell.cjs")],
    timeout: 90000,
    env: {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      LANG: "en_US.UTF-8",
      LAB_PROFILE: resolve(dataDir, "profile"),
      LAB_ORIGIN: gate.url.desktop,
    },
  });
  let exited = false;
  try {
    const desktop = await pid.firstWindow();
    const errors = [];
    for (const tab of [page, desktop])
      tab.on("pageerror", (e) => {
        errors.push(e.name);
        trace("page", e.message.slice(0, 90));
      });
    log.chrome = browser.version();
    log.electron = await pid.evaluate(() => process.versions.electron);
    await desktop.getByLabel("任务要求").fill(goal);
    await desktop.screenshot({ path: resolve(target, "desktop.png"), scale: "css" });
    await desktop.getByRole("button", { name: "开始调研" }).click();
    await desktop.getByText("正在核对资料…", { exact: true }).waitFor();
    await page.goto(gate.url.web);
    await page.getByText("正在核对资料…", { exact: true }).waitFor();
    log.webJoinedMs = Date.now() - log.start;
    assert((await gate.read("web")).question === goal);
    await pid.close();
    exited = true;
    log.desktopExitMs = Date.now() - log.start;
    log.activeAtExit = (
      await db.run.findMany({ where: { botId, status: { in: ["running", "queued"] } } })
    ).map((r) => r.trigger);
    assert(log.activeAtExit.length > 0, "no active work at exit");
    trace("exit", log.activeAtExit);
    await handles.awaitIdle();
    await gate.waiting();
    await page.getByText("两组资料已核对，等待你确认备注。", { exact: true }).waitFor();
    const turns = lab.requests.length;
    const action = process.argv.includes("--deny") ? "deny" : "allow";
    await press(gate.url.mobile, action);
    const timeout = AbortSignal.timeout(300000);
    const decision = await Promise.race([
      gate.effect,
      new Promise((_, reject) =>
        timeout.addEventListener("abort", () => reject(Error("approval timed out")), {
          once: true,
        }),
      ),
    ]);
    assert.equal(decision, action);
    assert(log.mobileRead);
    log.resumedTurns = lab.requests.length - turns;
    assert.equal(log.resumedTurns, 1);
    const status = action === "allow" ? "报告已交付，已添加备注。" : "报告已交付，未添加备注。";
    await page.getByText(status, { exact: true }).waitFor();
    await page.reload();
    await page.getByText(status, { exact: true }).waitFor();
    await page.getByRole("button", { name: "打开对比报告" }).click();
    await page.locator("table").waitFor();
    const seen = await gate.viewed;
    assert.equal(seen.who, "web");
    assert.equal(seen.file, result().attachment);
    assert.equal(seen.bytes.toString(), result().report);
    assert(seen.etag);
    assert.equal(await page.getByRole("row").count(), 4);
    assert(!(await page.locator("#result").textContent()).includes("| ---"));
    assert((await page.locator("#result").textContent()).includes("7 天和 8 天"));
    const cached = await gate.download("desktop", seen.file, { "if-none-match": seen.etag });
    const denied = await gate.download("foreign", seen.file, { "if-none-match": seen.etag });
    const guest = await gate.download(null, seen.file);
    assert.deepEqual([cached.status, denied.status, guest.status], [304, 404, 401]);
    assert(!(await denied.text()).includes("新增离线阅读"));
    for (const colorScheme of ["light", "dark"]) {
      await page.emulateMedia({ colorScheme });
      await page.screenshot({ path: resolve(target, "web-" + colorScheme + ".png") });
    }
    log.download = {
      bytes: seen.bytes.length,
      sha256: digest(seen.bytes),
      status: 200,
      cache: cached.status,
      other: denied.status,
      guest: guest.status,
      displayedRows: 3,
    };
    if (process.argv.includes("--ios-web")) {
      const phone = await Promise.race([
        gate.phoneViewed,
        new Promise((_, reject) =>
          timeout.addEventListener("abort", () => reject(Error("phone download timed out")), {
            once: true,
          }),
        ),
      ]);
      assert.equal(phone.file, seen.file);
      assert.deepEqual(phone.bytes, seen.bytes);
      log.phoneDownload = {
        sameArtifact: true,
        bytes: phone.bytes.length,
        digest: digest(phone.bytes),
      };
    }
    log.finishedMs = Date.now() - log.start;
    const runs = await db.run.findMany({
      where: { botId, trigger: { in: ["user", "helper", "helper_result"] } },
      orderBy: { createdAt: "asc" },
      include: { attempts: true },
    });
    const helpers = runs.filter((r) => r.trigger === "helper");
    assert.equal(helpers.length, 2);
    assert.equal(runs.length, 5);
    assert(runs.every((r) => r.status === "completed"));
    assert(helpers.every((r) => r.delegatedFromRunId === gate.first() && r.botOutcomeReturnedAt));
    assert.equal(new Set(helpers.map((r) => r.threadId)).size, 2);
    assert.equal(new Set(helpers.map((r) => r.taskId)).size, 2);
    assert.equal(
      new Set(
        runs
          .filter((r) => r.trigger === "helper_result")
          .map((r) => r.delegatedFromRunId)
          .filter((id) => helpers.some((h) => h.id === id)),
      ).size,
      2,
    );
    log.overlapMs =
      Math.min(...helpers.map((h) => +h.completedAt)) -
      Math.max(...helpers.map((h) => +h.startedAt));
    assert(log.overlapMs > 0);
    log.runs = runs.map((r) => ({
      trigger: r.trigger,
      status: r.status,
      started: +r.startedAt - log.start,
      finished: +r.completedAt - log.start,
      response: r.firstResponseAt ? +r.firstResponseAt - log.start : null,
      attempts: r.attempts.map((a) => a.status),
      tools: lab.calls.filter((c) => c.runId === r.id).map((c) => c.name),
    }));
    assert(
      log.runs.filter((r) => r.trigger === "helper").every((h) => h.tools.includes("read_file")),
    );
    const allTools = lab.calls.map((c) => c.name);
    for (const name of ["write_file", "attach_file"])
      assert.equal(allTools.filter((t) => t === name).length, 1);
    assert.equal(await db.artifact.count({ where: { botId, name: "comparison.md" } }), 1);
    log.reads = lab.reads;
    assert.deepEqual(
      log.reads
        .filter((r) => !r.fault)
        .map((r) => r.name)
        .sort(),
      ["A.json", "B.json", "C.json"],
    );
    assert.equal(log.reads.filter((r) => r.fault).length, process.argv.includes("--fault") ? 1 : 0);
    log.tools = allTools;
    log.requests = lab.requests;
    log.report = result().report;
    log.inputTokens = log.generations.reduce((s, v) => s + v.input, 0);
    log.outputTokens = log.generations.reduce((s, v) => s + v.output, 0);
    assert.deepEqual(errors, []);
    lab.check();
    writeFileSync(resolve(target, "report.md"), seen.bytes);
  } finally {
    rmSync(resolve(target, "mobile-url"), { force: true });
    if (!exited) await pid.close();
    await browser.close();
    gate.close();
  }
}
