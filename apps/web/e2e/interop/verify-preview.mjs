import assert from "node:assert/strict";
import { existsSync, realpathSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { evidence } from "./evidence.mjs";
import { accountSteps, previewSteps } from "./relay-phone.mjs";

const root = realpathSync(process.argv[2]);
assert.equal(dirname(root), realpathSync(".tmp"));
assert.match(basename(root), /^relay-qa[.][a-zA-Z0-9]+$/);
assert.ok(!existsSync(join(root, "private")), "Finish the disposable stack first");
const { json, rows, hashes, access, cleanExit, screenshot, apkActions, iosStep } = evidence(root);
const { code } = json("plan.json");
assert.match(code, /^[a-f0-9]{6}$/);
const { personal, file, activeSessions, membership } = json("preview.json");
assert.equal(activeSessions, 0);
assert.equal(membership, 0);
assert.deepEqual(personal, json("history.json"));
assert.equal(personal.name, `Sync${code}`);
assert.deepEqual(personal.users, [`Browser${code}`]);
const { ids, botId } = personal;
const shared = access(code, botId, ids.length);
assert.ok(file.id && shared.spaceId);
assert.equal(file.name, `Proof${code}.txt`);
assert.deepEqual(file, shared.file);
const { removalStarted, ...accessResult } = json("attachment-access.json");
assert.deepEqual(
  accessResult,
  { artifactId: file.id, member: 401, owner: 200 },
  "Wrong attachment permissions",
);
assert.ok(Number.isSafeInteger(removalStarted));
// leaveUnavailableSpace clears the stale selection and reloads into the personal space.
function verifyReturn(before, after) {
  assert.ok(Number.isFinite(before.doc) && before.doc < removalStarted);
  assert.equal(after.navigation, "reload", "Expected automatic return to personal space");
  assert.ok(after.doc >= removalStarted && after.doc - removalStarted <= 45_000);
}
const documents = rows("desktop/documents.jsonl");
assert.deepEqual(
  documents.map((d) => d.label),
  ["renamed", "retained"],
);
const [before, after] = documents;
assert.equal(before.pid, after.pid);
verifyReturn(before, after);
for (const { label, apiIds } of documents) {
  assert.deepEqual(apiIds, ids);
  assert.deepEqual(json(`desktop/${label}.json`), { botId, ids, focused: false });
  screenshot(`desktop/${label}.png`);
}
const authorized = json("web/authorized.json");
const revoked = json("web/revoked.json");
assert.equal(authorized.visibility, "visible");
assert.equal(revoked.visibility, "visible");
verifyReturn(authorized, revoked);
const retained = json("web/renamed.json");
assert.equal(retained.doc, revoked.doc);
assert.equal(retained.bot, botId);
assert.equal(retained.visibility, "visible");
assert.deepEqual(retained.users, personal.users);
assert.deepEqual(retained.order, ids);
assert.equal(retained.empty, true);
screenshot("web/renamed.png");
for (const surface of ["web", "desktop"]) {
  assert.deepEqual(json(`${surface}/signed-out.json`), { before: 200, after: 401 });
  screenshot(`${surface}/signed-out.png`);
}
const attempts = {};
for (const step of ["account-start", "shared-preview", "shared-closed", "account-end"]) {
  await iosStep(step, previewSteps[step] ?? accountSteps[step], attempts);
}
const actions = apkActions(code);
assert.deepEqual(
  actions.map((a) => a.action),
  ["relay-login", "relay-authorized", "relay-revoked", "relay-sign-out", "relay-quit"],
);
for (const shot of ["web-message", "preview", "shared-closed", "signed-out"]) {
  screenshot(`android/${shot}.png`);
}
cleanExit(actions, attempts, [before.pid]);
console.log(
  JSON.stringify({ membership, activeSessions, retained: ids.length, attempts, hashes }, null, 2),
);
