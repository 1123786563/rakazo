import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { verifyScreenshots } from "@rakazo/testkit/maestro";
import { checkRealHistory, checkWebHistory } from "./real-history.mjs";

// Point to the successful attempts explicitly. Failed attempts remain available for diagnosis.
const [, , dir, model, desktopSend, desktopRead, iosSend, iosRead] = process.argv;
for (const name of [desktopSend, iosSend]) assert.match(name, /^send-[A-Za-z0-9]+$/);
for (const name of [desktopRead, iosRead]) assert.match(name, /^verify-[A-Za-z0-9]+$/);
const hashes = {};
const read = (file) => {
  const data = readFileSync(join(dir, file));
  hashes[file] = createHash("sha256").update(data).digest("hex");
  return data;
};
const json = (file) => JSON.parse(read(file).toString("utf8"));
function screenshot(file) {
  const data = read(file);
  assert.equal(data.subarray(0, 8).toString("hex"), "89504e470d0a1a0a", file);
  assert.ok(data.readUInt32BE(16) > 0 && data.readUInt32BE(20) > 0, file);
}

const history = json("private/history.json");
const turns = checkRealHistory(json("rounds.json"), history, model, json("sends.json"));
for (const file of ["before-restart.json", "after-restart.json"])
  assert.deepEqual(json(file), turns);
assert.deepEqual(json("verified.json"), { modelId: model, anonymousRead: 401, turns });
assert.ok(!existsSync(join(dir, "private/account.json")), "Finish the stack before archiving");

const ids = history.db.map((row) => row.id);
const initialCount = ids.length - 6;
const web = json("web/result.json");
const after = json("web/verify.json");
assert.equal(web.sendAttempts, 1);
assert.equal(after.restoredWithoutSignIn, true);
for (const [report, stages, count] of [
  [web, ["live", "refresh", "reopen"], initialCount],
  [after, ["reopen", "refresh"], ids.length],
]) {
  assert.equal(report.status, "passed");
  for (const stage of stages) checkWebHistory(report.checks[stage], history, count);
}
for (const file of ["live", "reopened", "after-api"]) screenshot(`web/${file}.png`);

const sent = json(`desktop/${desktopSend}/desktop.json`);
const readback = json(`desktop/${desktopRead}/desktop.json`);
for (const [attempt, state] of [
  [desktopSend, sent.live],
  [desktopSend, sent.restored],
  [desktopRead, readback.restored],
]) {
  assert.ok(state.electron && state.app);
  assert.equal(state.storedSendId, turns[1].userMessageId);
  assert.deepEqual(state.displayOrder, attempt === desktopSend ? ids.slice(0, -4) : ids);
  assert.equal(state.screenshots.length, 1);
  screenshot(`desktop/${attempt}/${state.screenshots[0]}`);
}

for (const [attempt, expected] of [
  [iosSend, ["01-server", "real-model-live", "real-model-previous-client", "real-model-restarted"]],
  [iosRead, ["real-verify-final"]],
]) {
  const base = `ios/${attempt}`;
  const xml = read(`${base}/result.xml`).toString("utf8");
  assert.match(xml, /<testsuite [^>]*tests="1"[^>]*failures="0"/);
  assert.match(xml, /<testcase [^>]*status="SUCCESS"/);
  const files = await verifyScreenshots(join(dir, base, "debug"), join(dir, base));
  assert.deepEqual(
    files.sort(),
    expected.map((name) => `${name}.png`),
  );
  for (const file of files) screenshot(`${base}/${file}`);
}

const login = json("android/login.json");
assert.equal(login.customServerVerifiedBeforeCredentials, true);
assert.equal(login.server, "http://127.0.0.1:3195");
if (login.recoveredAfterLogin) {
  screenshot("android/server-before-login.png");
  screenshot("android/recovered-login.png");
}
const actions = read("android/actions.jsonl")
  .toString()
  .trim()
  .split("\n")
  .map((s) => JSON.parse(s));
for (const action of actions) {
  assert.equal(action.instance, login.instance);
  assert.equal(action.apkSha256, login.apkSha256);
  assert.equal(action.server, login.server);
}
const steps = actions.map((item) => item.action);
assert.equal(steps.filter((step) => step === "send").length, 1);
const restart = steps.indexOf("restart", steps.indexOf("send") + 1);
assert.ok(restart >= 0);
assert.ok(steps.slice(restart + 1).filter((step) => step === "verify").length >= 2);
assert.deepEqual(json("android/inspect.json"), {
  chatTitleVisible: true,
  composerVisible: true,
  composerEmpty: true,
  previousReplyVisibleCount: 1,
  androidPromptVisibleCount: 1,
  androidReplyVisibleCount: 1,
});
const captures = readdirSync(join(dir, "android")).filter((name) =>
  /^verified-\d+\.png$/.test(name),
);
assert.ok(captures.length >= 2);
for (const file of ["previous-client.png", "live.png", ...captures]) screenshot(`android/${file}`);
console.log(
  JSON.stringify({ clients: turns.map((turn) => turn.client), rows: ids.length, hashes }, null, 2),
);
