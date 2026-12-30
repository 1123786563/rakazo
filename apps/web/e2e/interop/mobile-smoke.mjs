// Run through run-mobile-smoke.sh, which supplies only the disposable Compose settings.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { chromium } from "@playwright/test";
import { removeManagedComputers } from "@rakazo/testkit/topology";
import { completeOnboarding, rpc, signupThroughForm } from "../helpers/helpers.ts";

import {
  assertSimulator,
  provisionNativeAccount,
  runApksim,
  runNativeFlow,
} from "./native-flow.mjs";

const [platform, device, out, option, ...extra] = process.argv.slice(2);
assert.ok(!extra.length && (option === undefined || option === "--native-only"));
assert.equal(process.env.COMPOSE_DISABLE_ENV_FILE, "1");
assert.equal(process.env.TOPOLOGY_API_PORT, "3110");
const apk = process.env.INTEROP_APKSIM_APK;
if (apk) {
  assert.equal(platform, "android");
  assert.equal(device, "apksim");
} else {
  assertSimulator(platform, device);
}
const project = "rakazo-smoke-" + randomBytes(5).toString("hex");
const email = project + "@example.test";
const password = randomBytes(16).toString("hex");
const message = "Mobile" + randomBytes(4).toString("hex");
const override = path.join(out, "ports.yml");
const baseURL = "http://127.0.0.1:3110";
// The app must reach both the API and /novnc/ through the same local origin.
await writeFile(
  override,
  [
    "services:",
    "  api:",
    "    ports: !reset []",
    "  web:",
    '    ports: ["127.0.0.1:3110:5173"]',
    "",
  ].join("\n"),
);
function compose(args, capture = false) {
  return (
    execFileSync(
      "docker",
      [
        "compose",
        "-p",
        project,
        "-f",
        "infra/compose/docker-compose.topology.yml",
        "-f",
        override,
        ...args,
      ],
      { encoding: "utf8", stdio: capture ? "pipe" : "inherit" },
    ) ?? ""
  );
}

function query(sql) {
  return compose(
    ["exec", "-T", "postgres", "psql", "-U", "rakazo", "-d", "rakazo", "-Atc", sql],
    true,
  ).trim();
}

const started = Date.now();
let browser;
try {
  compose([
    "up",
    "--no-build",
    "--pull",
    "never",
    "--wait",
    "--wait-timeout",
    "240",
    "postgres",
    "computer-image",
    "supervisor",
    "api",
    "web",
    "worker",
  ]);
  // A port conflict must never send signup data to another development server.
  assert.equal(compose(["port", "web", "5173"], true).trim(), "127.0.0.1:3110");
  let page;
  let call;
  if (option === "--native-only") {
    ({ call } = await provisionNativeAccount({ api: baseURL, origin: baseURL, email, password }));
  } else {
    browser = await chromium.launch({ channel: "chrome", headless: false });
    page = await browser.newPage({ baseURL, locale: "en-US" });
    await signupThroughForm(page, email, password, "Mobile QA");
    await completeOnboarding(page);
    await page.getByPlaceholder("Message Chief").waitFor();
    await page.screenshot({ path: path.join(out, "web-01-account.png") });
    call = (procedure, input) => rpc(page, procedure, input);
  }

  if (apk) {
    await runApksim({
      out,
      apk,
      api: baseURL,
      flow: "smoke",
      account: { email, password, message },
    });
  } else {
    await runNativeFlow({
      platform,
      device,
      out,
      flow: "smoke",
      email,
      password,
      port: 3110,
      message,
      expected: [
        "01-signed-in.png",
        "02-sent.png",
        "03-holding.png",
        "04-closed.png",
        "05-holding-again.png",
        "06-released.png",
      ],
    });
  }
  if (page) {
    const row = page
      .locator("aside")
      .first()
      .getByRole("button", { name: /^Smoke/ });
    await row.click({ timeout: 45000 });
    await page.getByPlaceholder("Message Smoke").waitFor();
    const stored = page.getByTestId("transcript").getByText(message, { exact: true });
    await stored.waitFor();
    assert.equal(await stored.count(), 1);
    await page.screenshot({ path: path.join(out, "web-02-received.png") });
  }
  const bots = await call("bots/list", {});
  const matches = bots.filter((bot) => bot.name === "Smoke");
  assert.equal(matches.length, 1);
  const botId = matches[0].id;
  assert.match(botId, /^[a-zA-Z0-9_-]+$/);
  const { messages } = await call("threads/get", { botId });
  // A first-focus prompt can commit before the first user send.
  const intro = messages[0]?.role === "bot";
  if (intro)
    assert.deepEqual(
      messages[0].blocks.map((block) => block.kind),
      ["choice"],
    );
  assert.deepEqual(
    messages.slice(Number(intro)).map((row) => row.role),
    ["user", "bot"],
  );
  const sent = messages.filter((m) => m.role === "user");
  assert.equal(sent.length, 1);
  assert.ok(sent[0].blocks.some((b) => b.kind === "text" && b.text === message));
  const reply = messages.at(-1);
  assert.equal(reply.role, "bot");
  assert.ok(reply.blocks.some((b) => b.kind === "text" && b.text.includes(message)));
  const computer = await call("computer/status", { botId });
  assert.equal(computer.state, "running");
  assert.equal(computer.screenAvailable, true);
  assert.ok(["bot", "none"].includes(computer.controlHolder));
  assert.match(computer.computerId, /^[a-zA-Z0-9_-]+$/);
  const control = query(`SELECT "controlFence","controlUserId" IS NULL
    FROM computers WHERE id='${computer.computerId}'`).split("|");
  assert.equal(control[1], "t");
  assert.equal(Number(control[0]), 2, "Expected one grant per takeover");
  const ids = query(`SELECT m.id FROM messages m JOIN threads t ON t.id=m."threadId"
    WHERE t."botId"='${botId}' ORDER BY m.seq`).split("\n");
  assert.deepEqual(
    ids,
    messages.map((m) => m.id),
  );
  assert.equal(new Set(ids).size, ids.length);
  await call("bots/remove", { botId });
  assert.equal(query(`SELECT count(*) FROM threads WHERE "botId"='${botId}'`), "0");
  const proof = {
    platform,
    driver: apk ? "apksim" : "maestro",
    sent: sent.length,
    persisted: ids.length,
    introductoryChoice: intro,
    reply: true,
    receivedOnWeb: page ? true : null,
    controlFence: Number(control[0]),
    released: true,
    screenAvailable: computer.screenAvailable,
    removed: true,
    elapsedMs: Date.now() - started,
  };
  await writeFile(path.join(out, "result.json"), JSON.stringify(proof, null, 2) + "\n");
  console.log(JSON.stringify(proof));
} finally {
  try {
    await browser?.close();
    removeManagedComputers(compose, project);
  } finally {
    compose(["down", "--volumes", "--remove-orphans"]);
  }
}
