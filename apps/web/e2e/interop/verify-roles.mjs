import assert from "node:assert/strict";
import { existsSync, realpathSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { evidence } from "./evidence.mjs";
import { accountSteps, roleSteps } from "./relay-phone.mjs";

const root = realpathSync(process.argv[2]);
assert.equal(dirname(root), realpathSync(".tmp"));
assert.match(basename(root), /^relay-qa[.][a-zA-Z0-9]+$/);
assert.ok(!existsSync(join(root, "private")), "Finish the disposable stack first");
const { json, rows, hashes, cleanExit, screenshot, apkActions, iosStep } = evidence(root);
const { code } = json("plan.json");
assert.match(code, /^[a-f0-9]{6}$/);
const { activeSessions, introduction } = json("closure.json");
assert.equal(activeSessions, 0);
const personal = json("history.json");
assert.equal(personal.name, "Relay" + code);
assert.deepEqual(personal.users, ["Browser" + code]);
assert.equal(new Set(personal.ids).size, personal.ids.length);
if (introduction !== null) assert.equal(introduction, personal.ids[0]);
assert.equal(personal.ids.length, introduction === null ? 2 : 3);
assert.ok(personal.lastReply.includes("Browser" + code));

const stages = ["invite", "member", "admin", "demote", "remove"];
const reads = json("role-reads.json");
const changes = stages.map((stage, i) => {
  const { started, ...actual } = json("role-" + stage + ".json");
  const removed = stage === "remove",
    admin = i === 0 || i === 2;
  assert.ok(Number.isSafeInteger(started));
  assert.deepEqual(actual, {
    name: "Studio" + code,
    marker: "Review" + code,
    role: removed ? null : admin ? "admin" : "member",
    log: removed ? 401 : 200,
    inventory: removed ? 401 : admin ? 200 : 403,
    ownerEvent: true,
    ownerApp: true,
    personal: true,
  });
  return started;
});
const documents = rows("desktop/documents.jsonl");
const { pid } = documents[0];
assert.deepEqual(
  documents.map((item) => item.label),
  ["role-before", "retained"],
);
for (const document of documents) {
  assert.equal(document.pid, pid);
  assert.deepEqual(document.apiIds, personal.ids);
  assert.deepEqual(json("desktop/" + document.label + ".json"), {
    botId: personal.botId,
    ids: personal.ids,
    focused: false,
  });
  screenshot("desktop/" + document.label + ".png");
}
for (const client of ["web", "desktop", "android", "ios"]) {
  let original;
  for (const [i, step] of ["activity", "limited", "admin", "demote"].entries()) {
    assert.ok(changes[i] < changes[i + 1]);
    const mobile = client === "android" || client === "ios";
    const route = mobile && i === 2 ? "/rpc/organizations/integrations" : "/rpc/audit/events";
    if (mobile && i === 3) continue; // The permission notice replaces the inventory without a fresh inventory request.
    assert.ok(
      reads.some(
        (r) =>
          r.client === client &&
          r.route === route &&
          r.requested >= changes[i] &&
          r.requested < changes[i + 1],
      ),
      client + " did not refresh " + route + " after " + stages[i],
    );
    if (mobile) continue;
    const record = json(client + "/role-" + step + ".json");
    if (i === 0) original = record.doc;
    assert.ok(Number.isFinite(original));
    assert.equal(record.doc, original, "Do not reload the open activity log");
    const admin = i === 0 || i === 2;
    assert.equal(record.ownerEvent, admin, client + " showed the wrong activity");
    if (client === "web") {
      assert.equal(record.visibility, "visible");
      assert.equal(record.loaded, true);
      assert.equal(record.own, true);
      assert.equal(record.marker, admin);
    } else assert.equal(record.pid, pid);
    screenshot(client + "/role-" + step + ".png");
  }
}
const retained = json("web/role-personal.json");
assert.deepEqual(retained.order, personal.ids);
assert.deepEqual(retained.apiIds, personal.ids, "Personal API history changed");
assert.equal(retained.visibility, "visible");
assert.equal(retained.bot, personal.botId);
screenshot("web/role-personal.png");
for (const client of ["web", "desktop"]) {
  assert.deepEqual(json(client + "/signed-out.json"), { before: 200, after: 401 });
  screenshot(client + "/signed-out.png");
}
const attempts = {};
for (const step of ["account-start", ...Object.keys(roleSteps), "account-end"])
  await iosStep(step, roleSteps[step] ?? accountSteps[step], attempts);
const actions = apkActions(code);
assert.deepEqual(
  actions.map((a) => a.action),
  [
    "relay-login",
    ...Object.keys(roleSteps).map((s) => "relay-" + s),
    "relay-sign-out",
    "relay-quit",
  ],
);
for (const file of ["web-message", ...Object.keys(roleSteps), "signed-out"])
  screenshot("android/" + file + ".png");
cleanExit(actions, attempts, [pid]);
console.log(JSON.stringify({ attempts, hashes }, null, 2));
