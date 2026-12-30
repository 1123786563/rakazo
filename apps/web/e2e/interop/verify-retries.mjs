import assert from "node:assert/strict";
import { existsSync, realpathSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { evidence } from "./evidence.mjs";
import { retrySteps } from "./relay-phone.mjs";

const root = realpathSync(process.argv[2]);
assert.equal(dirname(root), realpathSync(".tmp"));
assert.match(basename(root), /^relay-qa[.][a-zA-Z0-9]+$/);
assert.ok(!existsSync(join(root, "private")), "Close the disposable stack first");
const { hashes, json, rows, screenshot, apkActions, iosStep, cleanExit } = evidence(root);
const { code, bot, renamed, markers } = json("plan.json");
assert.match(code, /^[a-f0-9]{6}$/);
const { proofs, restored, sessions } = json("receipts.json");
assert.equal(sessions, 4);
const { botId, threadId, users, ids } = restored;
assert.ok(botId && threadId && ids.every(Boolean));
assert.equal(restored.name, renamed);
assert.deepEqual(users, [`Browser${code}`, `Iphone${code}`, `Android${code}`, `Gapweb${code}`]);
assert.equal(markers.web, users[3]);
assert.ok([8, 9].includes(ids.length));
assert.equal(new Set(ids).size, ids.length);
const clients = ["web", "ios", "android", "desktop"];
assert.deepEqual(
  proofs.map((p) => p.name),
  clients,
);
const desktopLabels = ["browser", "iphone", "android", "retry", "reopened"];
const documents = rows("desktop/documents.jsonl");
for (const { doc, pid } of documents) {
  assert.ok(Number.isFinite(doc));
  assert.ok(Number.isSafeInteger(pid) && pid > 0);
}
assert.deepEqual(
  documents.map((d) => d.label),
  desktopLabels,
);
const webDocs = [];
for (const [index, client] of [...clients, "restart"].entries()) {
  const end = Math.min(4, index + 1);
  const expected = ids.slice(0, ids.length - (4 - end) * 2);
  const label = desktopLabels[index];
  const web = json(`web/retry-${client}.json`);
  assert.equal(web.origin, "http://127.0.0.1:5195");
  assert.equal(web.bot, botId);
  assert.equal(web.empty, true);
  assert.equal(web.visibility, "visible");
  const name = index < 3 ? bot : renamed;
  assert.ok([`Message ${name}`, `给 ${name} 发消息`].includes(web.composer));
  assert.deepEqual(web.users, users.slice(0, end));
  assert.deepEqual(web.order, expected, "Wrong visible message order");
  assert.deepEqual(web.apiIds, expected);
  if (client === "android") {
    const offline = { ...web };
    delete offline.apiIds;
    assert.deepEqual(json("web/web-offline.json"), offline);
    screenshot("web/web-offline.png");
  }
  assert.ok(Number.isFinite(web.doc));
  webDocs.push(web.doc);
  assert.deepEqual(json(`desktop/${label}.json`), { botId, ids: expected, focused: false });
  assert.deepEqual(documents[index].apiIds, expected);
  screenshot(`web/retry-${client}.png`);
  screenshot(`desktop/${label}.png`);
  if (client === "restart") continue;
  const proof = proofs[index];
  assert.deepEqual(proof, json(`retry-${client}.json`));
  assert.equal(proof.marker, users[index]);
  const { before, current, attempts, stored, runs } = proof;
  assert.deepEqual(before, json(`before-retry-${client}.json`));
  assert.equal(before.botId, botId);
  assert.equal(before.threadId, threadId);
  assert.equal(current.name, name);
  assert.equal(current.botId, botId);
  assert.equal(current.threadId, threadId);
  assert.deepEqual(current.users, web.users);
  assert.deepEqual(current.ids, expected);
  assert.deepEqual(before.users, users.slice(0, index));
  if (index || before.ids.length) assert.deepEqual(before.ids, expected.slice(0, -2));
  assert.ok(current.lastReply.includes(proof.marker));
  const { clientNonce, runId } = attempts[0];
  assert.ok(clientNonce && runId);
  assert.deepEqual(attempts, [
    { clientNonce, runId, status: 200, dropped: true },
    { clientNonce, runId, status: 200, dropped: false, delivered: true },
  ]);
  assert.deepEqual(stored, [
    { id: expected.at(-2), role: "user", runId, clientNonce },
    { id: expected.at(-1), role: "bot", runId, clientNonce: null },
  ]);
  assert.deepEqual(
    runs,
    [{ id: runId, status: "completed" }],
    "Expected one completed run per send",
  );
}
assert.equal(new Set(proofs.map((p) => p.runs[0].id)).size, 4);
assert.equal(new Set(proofs.map((p) => p.attempts[0].clientNonce)).size, 4);
assert.equal(new Set(webDocs.slice(0, 4)).size, 1, "Web reloaded before catching up");
assert.notEqual(webDocs[3], webDocs[4]);
assert.equal(
  new Set(documents.slice(0, 3).map((d) => d.doc)).size,
  1,
  "Desktop reloaded between mobile sends",
);
assert.equal(new Set(documents.slice(0, 4).map((d) => d.pid)).size, 1);
assert.notEqual(documents[3].pid, documents[4].pid);
const delivery = json("desktop/delivery.json");
assert.equal(delivery.text, markers.web);
assert.ok(["automatic", "draft"].includes(delivery.mode));
if (delivery.mode === "draft") {
  screenshot("desktop/lost.png");
  screenshot("desktop/draft.png");
}
const online = json("web-online.json");
assert.equal(online.receiver, "web");
assert.equal(online.sender, "desktop");
assert.equal(online.before.name, bot);
assert.deepEqual(online.before, proofs[2].current);
assert.equal(online.marker, markers.web);
assert.ok(online.cut < online.restored && online.restored <= online.checked);
assert.equal(online.during.web.live, 0);
assert.ok(online.during.web.rejected > online.counters.web.rejected, "Missing offline rejection");
assert.ok(online.after.live && online.after.opens > online.counters.web.opens);
assert.equal(online.counters.web.documents, online.after.documents);
assert.deepEqual(online.current, restored);
const attempts = {};
for (const [step, expected] of Object.entries(retrySteps)) await iosStep(step, expected, attempts);
const actions = apkActions(code);
const interrupted = actions.some((entry) =>
  ["relay-confirm-login", "relay-launch"].includes(entry.action),
);
if (interrupted) {
  // Still check every later step. An interrupted device run must not pass the full check.
  process.exitCode = 1;
  console.error("Android required recovery. Preserving the failed attempt.");
  screenshot("android/server-before-login.png");
}
assert.deepEqual(
  actions
    .filter((entry) => entry.action !== "relay-launch")
    .map((entry) => (entry.action === "relay-confirm-login" ? "relay-login" : entry.action)),
  ["relay-login", "relay-send", "relay-retry", "relay-restore", "relay-end-session", "relay-quit"],
);
for (const name of [
  "web-message",
  "sent",
  "recovered-send",
  "live-update",
  "restored",
  "removed-after-restart",
  "retained",
  "signed-out",
])
  screenshot(`android/${name}.png`);
const { botId: chiefId } = json("retained.json");
assert.ok(chiefId && chiefId !== botId);
assert.deepEqual(json("web/signed-in.json"), { status: 200, chat: true, signIn: false });
for (const [index, stage] of ["removed", "ios", "android", "web", "desktop"].entries()) {
  assert.deepEqual(json(`closed-${stage}.json`), {
    bots: 0,
    threads: 0,
    sessions: 4 - index,
    chiefId,
  });
}
for (const surface of ["web", "desktop"]) {
  assert.deepEqual(json(`${surface}/signed-out.json`), { before: 200, after: 401 });
  screenshot(`${surface}/retained.png`);
  screenshot(`${surface}/signed-out.png`);
}
assert.deepEqual(json("closure.json"), { activeSessions: 0 });
cleanExit(actions, attempts, [documents[0].pid, documents[4].pid]);
console.log(
  JSON.stringify(
    { clients, rows: ids.length, attempts, desktop: delivery.mode, interrupted, hashes },
    null,
    2,
  ),
);
