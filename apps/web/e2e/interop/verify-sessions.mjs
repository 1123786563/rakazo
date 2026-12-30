import assert from "node:assert/strict";
import { existsSync, realpathSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { evidence } from "./evidence.mjs";
import { accountSteps } from "./relay-phone.mjs";
import { sessionCounts } from "./session-journey.mjs";

const root = realpathSync(process.argv[2]);
assert.equal(dirname(root), realpathSync(".tmp"));
assert.match(basename(root), /^relay-qa[.][a-zA-Z0-9]+$/);
assert.ok(!existsSync(join(root, "private")), "Close the account stack first");
const { hashes, json, rows, screenshot, apkActions, iosStep, cleanExit } = evidence(root);
const { code, bot } = json("plan.json");
assert.match(code, /^[a-f0-9]{6}$/);
assert.equal(bot, `Relay${code}`);
const history = json("history.json");
const { botId, ids, users } = history;
assert.ok(botId && history.threadId);
assert.equal(history.name, bot);
assert.deepEqual(users, [`Browser${code}`]);
assert.ok([2, 3].includes(ids.length) && new Set(ids).size === ids.length);
for (const [stage, count] of Object.entries(sessionCounts)) {
  assert.deepEqual(
    json(`account-${stage}.json`),
    { history, count, oldSessions: stage === "active" ? 4 : 0 },
    `Wrong sessions or history at ${stage}`,
  );
}
const documents = rows("desktop/documents.jsonl");
const pid = documents[0].pid;
assert.ok(Number.isSafeInteger(pid) && pid > 0);
assert.deepEqual(
  documents.map((d) => d.label),
  ["before", "after"],
);
for (const entry of documents) {
  assert.equal(entry.pid, pid);
  assert.ok(Number.isFinite(entry.doc));
  assert.deepEqual(entry.apiIds, ids);
  const label = entry.label;
  const web = json(`web/account-${label}.json`);
  assert.equal(web.origin, "http://127.0.0.1:5195");
  assert.equal(web.bot, botId);
  assert.equal(web.visibility, "visible");
  assert.equal(web.empty, true);
  assert.deepEqual(web.users, users);
  assert.deepEqual(web.order, ids, "Web history order changed");
  assert.deepEqual(web.apiIds, ids);
  assert.deepEqual(json(`desktop/${label}.json`), { botId, ids, focused: false });
  screenshot(`desktop/${label}.png`);
  screenshot(`web/account-${label}.png`);
}
const before = json("web/account-before.json").doc;
assert.ok(Number.isFinite(before));
assert.equal(json("web/account-after.json").doc, before, "Web was reloaded");
assert.notEqual(documents[0].doc, documents[1].doc);
assert.deepEqual(json("desktop/expired.json"), { status: 401 }, "Old session was accepted");
screenshot("desktop/expired.png");
for (const client of ["web", "desktop"]) {
  assert.deepEqual(json(`${client}/signed-out.json`), { before: 200, after: 401 });
  screenshot(`${client}/signed-out.png`);
}
const attempts = {};
for (const [step, expected] of Object.entries(accountSteps))
  await iosStep(step, expected, attempts);
const actions = apkActions(code);
assert.deepEqual(
  actions.map(({ action }) => action),
  ["relay-login", "relay-return", "relay-sign-out", "relay-quit"],
);
for (const screen of ["server-before-login", "web-message", "expired", "returned", "signed-out"]) {
  screenshot(`android/${screen}.png`);
}
cleanExit(actions, attempts, [pid]);
console.log(JSON.stringify({ sessionCounts, messages: ids.length, attempts, hashes }, null, 2));
