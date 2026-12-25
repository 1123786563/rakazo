import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { build } from "esbuild";
import { chromium } from "playwright";
import { serve } from "./server.mjs";

const text = "请提供三个日期。";
const report = "相隔 7 天和 8 天。";
const csv = "2026-12-01\n2026-12-08\n2026-12-16\n";
const negative = {
  duplicate: ["duplicate", "请提供请提供三个日期。"],
  reorder: ["gap", "三个日期。请提供"],
  conflict: ["conflict", "请提供冲突三个日期。"],
  scope: ["scope", "异域三个日期。"],
  truncated: ["incomplete", text],
};
const scenarios = ["dialog", "rejoin", "error", ...Object.keys(negative)];
const variants = ["official", "guarded", "external"];
const read = (name) => readFileSync(name, "utf8");
const digest = (value) => createHash("sha256").update(value).digest("hex");

async function bundleFor(candidate) {
  const entry = `${candidate}.jsx`;
  const result = await build({
    entryPoints: ["client.jsx"],
    alias: { "#candidate": `./${entry}` },
    bundle: true,
    write: false,
    minify: true,
    jsx: "automatic",
    target: "es2022",
    metafile: true,
    define: { "process.env.NODE_ENV": '"production"' },
  });
  const bundle = result.outputFiles[0].contents;
  const inputs = Object.keys(result.metafile.inputs);
  const official = inputs.some((path) => path.includes("@assistant-ui/react-ag-ui/"));
  assert.equal(official, candidate === "official");
  const size = {
    entry,
    official,
    nonblankLines: read(entry)
      .split("\n")
      .filter((line) => line.trim()).length,
    minifiedBytes: bundle.length,
    gzipBytes: gzipSync(bundle, { level: 9 }).length,
  };
  return { bundle, size };
}

async function observe(page) {
  return page.evaluate(() => {
    const all = (query) => Array.from(document.querySelectorAll(query));
    const strings = (query) =>
      all(query)
        .map((el) => el.textContent)
        .filter(Boolean);
    return {
      busy: document.querySelector("[data-busy]").dataset.busy === "true",
      users: strings('[data-role="user"] [data-text]'),
      answers: strings('[data-role="assistant"] [data-text]'),
      status: all('[data-role="assistant"]').map((el) => el.dataset.status),
      files: strings("[data-file]"),
      tools: all("[data-tool]").map((el) => [
        el.dataset.tool,
        el.textContent,
        el.dataset.receipt ?? null,
      ]),
      custom: strings("[data-evidence]"),
      checked: document.querySelector("output").dataset.checked,
      pending: strings("button"),
      alerts: strings("[role=alert]"),
    };
  });
}

async function ready(page) {
  await page.waitForFunction(() => window.send && document.querySelector('[data-busy="false"]'));
}

async function download(page) {
  const [file] = await Promise.all([
    page.waitForEvent("download"),
    page.locator("[data-evidence]").click(),
  ]);
  const bytes = readFileSync(await file.path());
  assert.equal(file.suggestedFilename(), "intervals.txt");
  assert.equal(bytes.toString(), report);
  return { name: file.suggestedFilename(), bytes: bytes.length, sha256: digest(bytes) };
}

async function exercise(page, lab, variant, scenario, path) {
  const { trace, gates, log } = lab;
  const dom = {};
  const subscriptions = [];
  const record = async (key) => {
    dom[key] = await observe(page);
    return dom[key];
  };
  const saveEvents = async () => subscriptions.push(await page.evaluate(() => window.probe));
  const reload = async () => {
    await saveEvents();
    await page.reload();
    await ready(page);
  };
  async function checkpoint(name, stage, part) {
    if (name === "partial") {
      await page.waitForFunction(
        (token) =>
          Array.from(document.querySelectorAll("[data-text]")).some(
            (el) => el.textContent === token,
          ),
        part,
      );
    } else {
      await page.getByText("dates.csv 读取中", { exact: true }).waitFor();
    }
    const current = await record(stage);
    const gate = gates.shift();
    assert.equal(gate?.name, name);
    assert(current.busy);
    assert.equal(current.status.at(-1), "running");
    if (name === "partial") assert.equal(current.answers.at(-1), part);
    else
      assert.deepEqual(
        current.tools.map((t) => t.slice(1)),
        [["dates.csv 读取中", null]],
      );
    gate.resolve();
  }
  await page.goto(`${lab.url}/?${variant}`);
  await ready(page);
  if (scenario !== "rejoin") {
    await page.evaluate(() => window.send("需要什么材料？"));
    if (scenario === "dialog" || scenario === "error")
      await checkpoint("partial", "first", "请提供");
    if (scenario in negative && variant !== "official" && scenario !== "duplicate") {
      await page.waitForFunction(() => window.probe.reads.some((r) => r.reason === "damaged"));
    }
    await page.waitForFunction(() => document.querySelector('[data-busy="false"] [data-status]'));
    const response = await record("firstEnd");
    assert.deepEqual(response.users, ["需要什么材料？"]);
    const raw = variant === "official" && scenario in negative;
    assert.deepEqual(response.answers, [
      scenario === "error" ? "请提供" : raw ? negative[scenario][1] : text,
    ]);
    const incomplete = scenario === "error" || (raw && scenario === "truncated");
    assert.deepEqual(response.status, [incomplete ? "incomplete" : "complete"]);
    assert.deepEqual(response.alerts, incomplete ? ["未完成"] : []);
  }
  if (scenario === "dialog" || scenario === "rejoin") {
    const before = await page.request.get(`${lab.url}/report`);
    assert.equal(before.status(), 404);
    await page.evaluate((data) => window.send("核对相邻日期", data), csv);
    await page.getByRole("button", { name: "允许读取 dates.csv" }).waitFor();
    await ready(page);
    const wait = await record("paused");
    assert.deepEqual(wait.files, ["dates.csv"]);
    assert.deepEqual(wait.pending, ["允许读取 dates.csv"]);
    assert.equal(wait.status.at(-1), "requires-action");
    assert.equal(trace.executions.length, 0);
    if (scenario === "rejoin") {
      await reload();
      assert.deepEqual(await record("pausedReload"), wait);
    }
    const decision = {
      threadId: "thread",
      runId: "retry",
      messages: [],
      context: [],
      tools: [],
      state: {},
      forwardedProps: {},
      resume: [
        { interruptId: "read-dates", status: "resolved", payload: { approved: true, version: 0 } },
      ],
    };
    const retry = async () => {
      const res = await page.request.post(`${lab.url}/run`, { data: decision });
      assert.equal(res.status(), 409);
    };
    await retry();
    assert.equal(trace.executions.length, 0);
    await page.getByRole("button").click();
    await checkpoint("tool", "beforeReceipt");
    await checkpoint("partial", "afterReceipt", "相隔 ");
    assert.equal(dom.beforeReceipt.checked, "0");
    assert.equal(dom.afterReceipt.checked, "3");
    assert.deepEqual(dom.afterReceipt.custom, ["intervals.txt"]);
    if (scenario === "rejoin") {
      await page.locator('[data-busy="false"] [role=alert]').waitFor();
      const partial = await record("cut");
      assert.equal(partial.status.at(-1), "incomplete");
      assert.deepEqual(partial.answers, ["相隔 "]);
      assert.equal(log.snapshot().turns.at(-1).text, report);
      await page.context().setOffline(true);
      await page.context().setOffline(false);
      await page.waitForFunction(() => window.probe.reads.some((r) => r.reason === "online"));
    }
    await page.getByText(report, { exact: true }).waitFor();
    await ready(page);
    const final = await record("result");
    const call = scenario === "rejoin" ? "r2/c1" : "r3/c1";
    assert.deepEqual(
      final.users,
      scenario === "rejoin" ? ["核对相邻日期"] : ["需要什么材料？", "核对相邻日期"],
    );
    assert.deepEqual(final.answers, scenario === "rejoin" ? [report] : [text, report]);
    assert.deepEqual(final.tools, [[call, "dates.csv 已读取", "ack-1"]]);
    assert.deepEqual(final.pending, []);
    assert.deepEqual(final.alerts, []);
    assert.equal(final.checked, "3");
    assert(final.status.every((s) => s === "complete"));
    decision.resume[0].payload.version = 1;
    await retry();
    assert.deepEqual(trace.executions, [{ title: "dates.csv", gaps: [7, 8], receipt: "ack-1" }]);
    assert.deepEqual(
      trace.workflow.map((w) => w.status),
      ["suspended", "success"],
    );
    assert.equal(trace.http.find((r) => r.post === "files").text, csv);
    const resumed = trace.http.find((h) => h.resume && h.status === 200);
    assert.deepEqual(resumed.resume, decision.resume);
    assert.deepEqual(resumed.roles, []);
    trace.download = await download(page);
    await reload();
    const restored = await record("restored");
    for (const key of [
      "users",
      "answers",
      "tools",
      "files",
      "custom",
      "checked",
      "pending",
      "alerts",
    ]) {
      assert.deepEqual(restored[key], final[key]);
    }
    assert.deepEqual(await download(page), trace.download);
    assert.equal(trace.executions.length, 1);
    if (scenario === "dialog") {
      assert.deepEqual(trace.prompts, [
        ["user"],
        ["user", "assistant", "user"],
        ["user", "assistant", "user", "assistant", "tool"],
      ]);
      for (const colorScheme of ["light", "dark"]) {
        await page.emulateMedia({ colorScheme });
        await page.screenshot({ path: `${path}-${colorScheme}.png` });
      }
    }
  } else {
    await reload();
    const restored = await record("restored");
    assert.deepEqual(restored.answers, [scenario === "error" ? "请提供" : text]);
    assert.deepEqual(restored.status, [scenario === "error" ? "incomplete" : "complete"]);
  }
  await saveEvents();
  return { dom, subscriptions };
}

function verify(trace, variant, scenario, subscriptions) {
  const active = trace.wire.at(-1).events;
  const seen = subscriptions.flatMap((s) => s.accepted);
  const failures = subscriptions.flatMap((s) => s.violations);
  const issue = scenario === "rejoin" ? "disconnected" : negative[scenario]?.[0];
  assert.deepEqual(failures, issue && variant !== "official" ? [issue] : []);
  const ids = trace.wire.map((m) => m.runId);
  assert.equal(new Set(ids).size, ids.length);
  for (const { runId, events } of trace.wire) {
    assert(events.every((e) => e.metadata.runId === runId));
    assert.equal(events[0].type, "RUN_STARTED");
    assert.equal(events[0].runId, runId);
    assert(!JSON.stringify(events).includes("fixture-file"));
    assert(!JSON.stringify(events).includes("fixture-model-error"));
  }
  if (variant === "official" || !issue || scenario === "rejoin") {
    assert.deepEqual(
      seen,
      trace.wire.flatMap((m) => m.events.map((e) => [e.type, e.metadata.seq])),
    );
  } else {
    const accepted = {
      duplicate: [1, 2, 3, 4, 5, 6, 7],
      reorder: [1, 2, 3],
      conflict: [1, 2, 3, 4],
      scope: [1, 2, 3],
      truncated: [1, 2, 3, 4, 5, 6],
    };
    assert.deepEqual(
      seen.map(([, seq]) => Number(seq)),
      accepted[scenario],
    );
  }
  if (scenario === "dialog" || scenario === "rejoin") {
    const fileEvents = [
      "RUN_STARTED",
      "STATE_SNAPSHOT",
      "TOOL_CALL_START",
      "TOOL_CALL_ARGS",
      "TOOL_CALL_END",
      "TOOL_CALL_RESULT",
      "CUSTOM",
      "STATE_DELTA",
      "TEXT_MESSAGE_START",
      "TEXT_MESSAGE_CONTENT",
    ];
    if (scenario === "dialog")
      fileEvents.push("TEXT_MESSAGE_CONTENT", "TEXT_MESSAGE_END", "RUN_FINISHED");
    assert.deepEqual(
      active.map((e) => e.type),
      fileEvents,
    );
    assert.deepEqual(
      active.map((e) => e.metadata.seq),
      active.map((_, i) => String(i + 1)),
    );
    assert.equal(active[2].toolCallId, active[5].toolCallId);
    assert.equal(active[5].metadata.revision, active[7].metadata.revision);
    assert.equal(new Set(active.map((e) => e.metadata.eventId)).size, active.length);
    assert.equal(trace.mastra.at(-1).find((p) => p.type === "tool-result").result.summary, report);
    assert.equal(trace.http.filter((h) => h.post === "run" && h.status === 409).length, 2);
    assert.equal(trace.http.filter((h) => h.post === "files").length, 1);
  }
  if (scenario === "error") {
    assert.deepEqual(
      trace.mastra[0].slice(-3).map((p) => p.type),
      ["error", "step-finish", "finish"],
    );
    assert.equal(trace.mastra[0].at(-1).reason, "error");
    assert.deepEqual(
      active.map((e) => e.type),
      ["RUN_STARTED", "STATE_SNAPSHOT", "TEXT_MESSAGE_START", "TEXT_MESSAGE_CONTENT", "RUN_ERROR"],
    );
    assert.equal(active.at(-1).code, "MODEL_FAILED");
    assert.equal(trace.journal.at(-1).kind, "failed");
  } else assert.equal(trace.journal.at(-1).kind, "answered");
  assert(!trace.journal.some((e) => e.kind === "fragment"));
  assert.equal(
    trace.journal.filter((e) => e.kind === "asked").length,
    scenario === "dialog" ? 2 : 1,
  );
  return ids;
}

async function trial(browser, bundle, variant, scenario) {
  const path = `out/${variant}-${scenario}`;
  const lab = await serve({ bundle, scenario, path: `${path}.jsonl` });
  const context = await browser.newContext({
    serviceWorkers: "block",
    viewport: { width: 500, height: 320 },
  });
  const page = await context.newPage();
  const external = [];
  await context.route("**/*", (route) => {
    if (new URL(route.request().url()).origin === lab.url) return route.continue();
    external.push("blocked");
    return route.abort();
  });
  page.setDefaultTimeout(30000);
  const bodies = [];
  const sse = [];
  const dropped = [];
  page.on("pageerror", (err) => lab.errors.push(err));
  page.on("response", (res) => {
    if (res.url() !== `${lab.url}/run`) return;
    sse.push([res.status(), res.headers()["content-type"]]);
    bodies.push(res.body().catch(() => null));
  });
  page.on("requestfailed", (req) => {
    if (req.url() === `${lab.url}/run`) dropped.push(req.failure().errorText);
  });
  try {
    const result = await exercise(page, lab, variant, scenario, path);
    assert.deepEqual(lab.errors, []);
    assert.deepEqual(external, []);
    assert.deepEqual(
      sse,
      lab.trace.wire.map(() => [200, "text/event-stream; charset=utf-8"]),
    );
    assert.equal(dropped.length, scenario === "rejoin" ? 1 : 0);
    const received = (await Promise.all(bodies)).map((body, i) => {
      if (scenario === "rejoin" && i === bodies.length - 1) return "socket closed";
      assert(body);
      const data = body
        .toString()
        .split("\n")
        .filter((line) => line.startsWith("data:"));
      const frames = data.map((line) => JSON.parse(line.slice(5)));
      assert.deepEqual(frames, lab.trace.wire[i].events);
      return frames.length;
    });
    const trace = {
      ...lab.trace,
      received,
      journal: lab.log.read(),
      sse,
      dropped,
      external,
      ...result,
    };
    const ids = verify(trace, variant, scenario, result.subscriptions);
    // 将随机 runId 一一替换为本例的请求序号，保留跨层等值关系。
    const normalized = JSON.stringify({ variant, scenario, ...trace }, (_, value) =>
      ids.includes(value) ? `r${ids.indexOf(value) + 1}` : value,
    );
    return JSON.parse(normalized);
  } catch (error) {
    console.error(
      variant,
      scenario,
      lab.errors,
      (await page.locator("main").innerHTML()).slice(-800),
    );
    throw error;
  } finally {
    await context.close();
    lab.close();
  }
}

const dependencies = JSON.parse(read("package.json")).dependencies;
const versions = {};
const runtimePackages = ["@assistant-ui/generative-ui", "@assistant-ui/tap", "@assistant-ui/store"];
for (const name of runtimePackages) {
  versions[name] = JSON.parse(read(`node_modules/${name}/package.json`)).version;
}
for (const [name, pin] of Object.entries(dependencies)) {
  versions[name] = JSON.parse(read(`node_modules/${name}/package.json`)).version;
  assert.equal(versions[name], pin);
}
mkdirSync("out");
const official = await bundleFor("official");
const external = await bundleFor("external");
const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  const cases = [];
  for (const scenario of scenarios) {
    for (const variant of variants) {
      const path = variant === "external" ? external : official;
      const result = await trial(browser, path.bundle, variant, scenario);
      cases.push(result);
      console.log("PASS", variant, scenario);
    }
  }
  const lines = cases.map((one) => `${JSON.stringify(one)}\n`).join("");
  writeFileSync("out/trace.jsonl", lines);
  const summary = {
    node: process.version,
    chrome: browser.version(),
    platform: process.platform,
    arch: process.arch,
    versions,
    lockSha256: digest(read("package-lock.json")),
    sizes: [official.size, external.size],
    cases: cases.length,
    traceSha256: digest(lines),
  };
  writeFileSync("out/result.json", `${JSON.stringify(summary, null, 2)}\n`);
  console.log(summary);
} finally {
  await browser.close();
}
