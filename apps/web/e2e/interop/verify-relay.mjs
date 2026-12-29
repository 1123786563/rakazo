import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, realpathSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { evidence } from "./evidence.mjs";
import { relaySteps } from "./relay-phone.mjs";

const dir = realpathSync(process.argv[2]);
assert.equal(dirname(dir), realpathSync(".tmp"));
assert.match(basename(dir), /^relay-qa[.][a-zA-Z0-9]+$/);
assert.ok(!existsSync(join(dir, "private")), "Finish the run before verifying it");
const { hashes, json, read, screenshot, maestro } = evidence(dir);
const { code, bot, renamed, markers } = json("plan.json");
assert.match(code, /^[0-9a-f]{6}$/);
const clients = ["web", "desktop", "ios", "android"];
const { checked, final } = json("network.json");
const { botId, threadId, ids, users } = final;
const checks = {};
async function check(name, verify) {
  try {
    await verify();
    checks[name] = "passed";
  } catch (error) {
    checks[name] = "failed";
    console.error(
      name,
      error.code || error.name,
      error.path?.startsWith(`${dir}/`)
        ? error.path.slice(dir.length + 1)
        : error.stack
            ?.split("\n")
            .find((line) => line.includes("verify-relay.mjs:"))
            ?.trim(),
    );
    process.exitCode = 1;
  }
}
function gallery(surface, names) {
  for (const name of names) screenshot(`${surface}/${name}.png`);
}
await check("history", () => {
  assert.deepEqual(checked, clients);
  assert.equal(bot, `Relay${code}`);
  assert.equal(renamed, `Sync${code}`);
  assert.deepEqual(final, json("history.json"));
  assert.equal(final.name, renamed);
  assert.ok(botId && threadId && ids.every(Boolean));
  assert.deepEqual(
    users,
    ["Browser", "Iphone", "Android", ...clients.map((c) => `Gap${c}`), "File"].map((s) => s + code),
  );
  // The initial prompt, if present, is a single onboarding message.
  assert.ok([0, 1].includes(ids.length - 2 * users.length));
  assert.equal(new Set(ids).size, ids.length);
  assert.ok(final.lastReply.includes(`File${code}`));
});
const start = ids.length - 10;
for (const [index, client] of clients.entries())
  await check(`reconnect-${client}`, () => {
    const { restored, checked: observed, after, ...commit } = json(`${client}-online.json`);
    assert.deepEqual(commit, json(`${client}-committed.json`));
    const { current, during, ...cut } = commit;
    assert.deepEqual(cut, json(`${client}-offline.json`));
    const { before, receiver, sender, counters, marker } = cut;
    assert.equal(client, receiver);
    assert.equal(sender, client === "web" ? "desktop" : "web");
    assert.equal(marker, markers[client]);
    assert.equal(marker, `Gap${client}${code}`);
    const previous = counters[client],
      offline = during[client];
    assert.ok(previous.live > 0 && !previous.offline);
    assert.ok(offline.offline && offline.live === 0 && offline.rejected > previous.rejected);
    assert.equal(offline.reads, previous.reads);
    assert.equal(offline.sends, previous.sends);
    assert.equal(during[sender].sends, counters[sender].sends + 1);
    assert.ok(restored > cut.cut && observed >= restored);
    assert.ok(!after.offline && after.live > 0 && after.opens > previous.opens);
    assert.equal(after.documents, previous.documents);
    for (const [step, history] of [before, current].entries()) {
      assert.equal(history.botId, botId);
      assert.equal(history.threadId, threadId);
      assert.equal(history.name, bot);
      assert.deepEqual(history.ids, ids.slice(0, start + 2 * (index + step)));
      assert.deepEqual(history.users, users.slice(0, 3 + index + step));
    }
    assert.ok(current.lastReply.includes(marker));
  });
await check("web-readback", () => {
  const docs = [];
  for (const [label, count] of [
    ["web-offline", 3],
    ["web-online", 4],
    ["phones-synced", 7],
    ["after-reload", 7],
    ["renamed", 7],
  ]) {
    const result = json(`web/${label}.json`);
    assert.equal(result.bot, botId);
    assert.equal(result.origin, "http://127.0.0.1:5195");
    assert.equal(result.composer, `Message ${label === "renamed" ? renamed : bot}`);
    assert.equal(result.empty, true);
    assert.deepEqual(result.order, ids.slice(0, start + 2 * (count - 3)));
    assert.deepEqual(result.users, users.slice(0, count));
    assert.ok(Number.isFinite(result.doc));
    docs.push(result.doc);
    gallery("web", [label]);
  }
  assert.equal(docs[0], docs[1]);
  assert.notEqual(docs[2], docs[3]);
  gallery("web", ["created", "initial"]);
});
await check("electron-readback", () => {
  for (const [label, count] of [
    ["created", 0],
    ["both-phones", 3],
    ["desktop-offline", 4],
    ["desktop-online", 5],
    ["all-messages", 7],
    ["reopened", 7],
    ["renamed", 7],
  ]) {
    assert.deepEqual(json(`desktop/${label}.json`), {
      botId,
      focused: false,
      ids: ids.slice(0, start + 2 * (count - 3)),
    });
    gallery("desktop", [label]);
  }
});
await check("permissions", () => {
  const shared = json("shared.json");
  assert.notEqual(shared.botId, botId);
  assert.equal(shared.name, `Access${code}`);
  assert.equal(shared.text, `Shared${code}`);
  assert.equal(shared.members, 2);
  assert.deepEqual(json("permissions.json"), {
    members: 1,
    memberRead: 401,
    ownerRead: 200,
    retained: ids.length - 2,
  });
  assert.deepEqual(json("desktop/access.json"), { allowed: 200, denied: 401, personal: 200 });
  for (const stage of ["authorized", "revoked"]) {
    const allowed = stage === "authorized",
      web = json(`web/${stage}.json`);
    assert.equal(web.status, allowed ? 200 : 401);
    assert.equal(web.personal, true);
    assert.equal(web.noMessages, !allowed);
    for (const key of ["roster", "marker", "composer", "shown", "original"])
      assert.equal(web[key], allowed, key);
    for (const surface of ["web", "desktop", "android"]) gallery(surface, [stage]);
  }
  gallery("android", ["personal"]);
});
await check("attachment", () => {
  const file = json("desktop/file.json"),
    received = json("web/file.json");
  const body = Buffer.from(`Sample${code}`);
  assert.ok(file.artifactId);
  assert.equal(file.kind, "file");
  assert.equal(file.name, `Proof${code}.txt`);
  assert.equal(file.mimeType, "text/plain");
  assert.equal(file.size, body.length);
  for (const key of ["artifactId", "name", "size", "mimeType"])
    assert.equal(received[key], file[key]);
  assert.equal(received.status, 200);
  assert.equal(received.bytes, body.length);
  assert.ok(received.exact && received.dialog);
  assert.equal(received.sha256, createHash("sha256").update(body).digest("hex"));
  assert.deepEqual(read(`web/${file.name}`),body, "Saved Web download differs from desktop upload");
  gallery("desktop", ["attachment"]);
  for (const surface of ["web", "android"]) gallery(surface, ["preview"]);
});
await check("deletion-storage", () => {
  const target = json("remove.json");
  assert.ok(target.botId && target.threadId && target.spaceId);
  assert.notEqual(target.botId, botId);
  assert.notEqual(target.threadId, threadId);
  const requests = json("web/deleted-requests.json");
  for (const method of ["bots/get", "threads/get"])
    assert.deepEqual(requests[method], { absent: true, status: 404, code: "NOT_FOUND" });
  assert.deepEqual(requests["bots/list"], { absent: true, status: 200 });
  gallery("web", ["to-remove", "removed"]);
  for (const stage of ["created", "removed", "ios", "android", "desktop", "web"]) {
    const count = Number(stage === "created");
    const clients = { created: 4, removed: 4, ios: 3, android: 2, desktop: 1, web: 0 }[stage];
    assert.deepEqual(json(`db-${stage}.json`), {
      stage,
      bots: count,
      threads: count,
      sharedMembership: 0,
      retained: ids.length,
      attachments: 1,
      activeSessions: clients + 1,
      clientSessions: clients,
    });
  }
});
for (const surface of ["desktop", "android"])
  await check(`${surface}-live-removal`, () => {
    gallery(surface, ["before-remove", "removed"]);
    assert.notEqual(hashes[`${surface}/before-remove.png`], hashes[`${surface}/removed.png`]);
    if (surface === "desktop") {
      const removed = json("desktop/removed.json");
      assert.equal(removed.botId, json("remove.json").botId);
      assert.equal(removed.status, 404);
      assert.ok(removed.selected && removed.selected !== removed.botId);
    }
  });
await check("sign-out", () => {
  for (const surface of ["web", "desktop"]) {
    assert.deepEqual(json(`${surface}/signed-out.json`), { before: 200, after: 401 });
    gallery(surface, ["signed-out"]);
  }
  gallery("android", ["removed-after-restart", "retained", "signed-out"]);
});
await check("android-readback", () => {
  const binding = json("android/instance.json");
  assert.equal(binding.instance, `rakazo-qa-relay-${code}`);
  assert.equal(binding.server, "http://127.0.0.1:3197");
  assert.match(binding.apkSha256, /^[a-f0-9]{64}$/);
  const actions = read("android/actions.jsonl")
    .toString()
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  for (const { action, elapsedMs, endedAtMs, ...identity } of actions) {
    assert.ok(action && elapsedMs > 0 && endedAtMs > 0);
    assert.deepEqual(identity, binding);
  }
  assert.deepEqual(
    actions.map((entry) => entry.action),
    [
      "login",
      "send",
      "offline",
      "read",
      "reopen",
      "rename",
      "authorized",
      "revoked",
      "file",
      "before-remove",
      "removed",
      "restored",
      "sign-out",
      "quit",
    ].map((step) => `relay-${step}`),
  );
  gallery("android", [
    "web-message",
    "sent",
    "offline",
    "live-catch-up",
    "restored-catch-up",
    "renamed",
  ]);
});
const attempts = {};
for (const [step, expected] of Object.entries(relaySteps))
  await check(`ios-${step}`, async () => {
    const dirs = readdirSync(join(dir, "ios")).filter((name) =>
      new RegExp(`^${step}-[a-zA-Z0-9]+$`).test(name),
    );
    const passed = dirs.filter(
      (name) =>
        existsSync(join(dir, "ios", name, "result.xml")) &&
        /<testcase [^>]*status="SUCCESS"/.test(read(`ios/${name}/result.xml`).toString()),
    );
    attempts[step] = { total: dirs.length, passed: passed.length };
    assert.equal(passed.length, 1, step);
    await maestro(`ios/${passed[0]}`, expected);
  });
console.log(JSON.stringify({ checks, attempts, hashes }, null, 2));
