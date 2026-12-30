import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const [id, only, ...extra] = process.argv.slice(2);
assert.match(id ?? "", /^[a-z0-9]{6}$/, "Expected a six-character interop run ID");
assert.ok(!extra.length && [undefined, "ios", "android"].includes(only));
const directory = join(".tmp/interop-qa/artifacts", id);
const files = readdirSync(directory);
const read = (file) => readFileSync(join(directory, file));
const json = (file) => JSON.parse(read(file).toString("utf8"));
const { code, platforms, events } = json("journey.json");
assert.equal(code, id);
assert.deepEqual(
  [...platforms].sort(),
  only ? [only] : ["android", "ios"],
  "Native client list must match the requested run",
);
assert.ok(
  events.every(
    (event, index) =>
      event.elapsedMs > 0 && (!index || event.elapsedMs >= events[index - 1].elapsedMs),
  ),
);
assert.ok(events.at(-1).step.includes("zero sessions"));
const clients = json("clients.json");
assert.deepEqual(clients.native, platforms);
assert.ok(clients.chrome && clients.desktop.electron);
for (const platform of platforms) {
  const allowed =
    platform === "ios" ? ["com.rakazo.app", "com.rakazo.app.interop"] : ["com.rakazo.app"];
  assert.ok(allowed.includes(clients.appIds[platform]), platform);
}
const { stats, suites, errors } = json("playwright.json");
assert.deepEqual([stats.expected, stats.unexpected, stats.skipped, stats.flaky], [1, 0, 0, 0]);
assert.deepEqual(errors, []);
const tests = suites.flatMap((suite) => suite.specs.flatMap((spec) => spec.tests));
assert.equal(tests.length, 1);
assert.equal(tests[0].expectedStatus, "passed");
assert.deepEqual(
  tests[0].results.map((attempt) => attempt.status),
  ["passed"],
);
assert.equal(read("testkit-exit.txt").toString().trim(), "0");
assert.ok(stats.duration >= events.at(-1).elapsedMs);
const history = json("before.json");
assert.deepEqual(json("after.json"), history);
const count = 2 + platforms.length;
assert.equal(history.sessions, count);
assert.equal(history.authors, 1);
assert.equal(history.desktopConnections, 1);
assert.ok(history.threadId && history.botId);
assert.equal(history.name, `Sync${id}`);
assert.deepEqual(
  history.userMessages.map((m) => m.text),
  ["Browser", ...platforms.map((p) => (p === "ios" ? "Iphone" : "Android")), "Desktop"].map(
    (prefix) => prefix + id,
  ),
);
assert.equal(new Set(history.entries.map((m) => m.id)).size, history.entries.length);
const ids = history.entries.map((m) => m.id);
assert.deepEqual(history.displayOrder, { web: ids, desktop: ids });
assert.deepEqual(history.goalsEnabled, { web: false, desktop: false });
const roles = history.entries.map((m) => m.role);
const pairs = history.userMessages.flatMap(() => ["user", "bot"]);
assert.deepEqual(roles, roles[0] === "bot" ? ["bot", ...pairs] : pairs);
assert.deepEqual(
  history.userMessages.map(({ id, seq }) => ({ id, seq })),
  history.entries.filter((m) => m.role === "user").map(({ id, seq }) => ({ id, seq })),
);
assert.deepEqual(
  history.entries.map((m) => m.seq),
  history.entries.map((_, i) => i),
);
assert.deepEqual(json("closure.json"), {
  remainingBots: 0,
  remainingThreads: 0,
  sessions: Array.from({ length: count + 1 }, (_, i) => count - i),
});
const permissions = json("permissions.json");
assert.deepEqual(permissions.native, platforms);
assert.equal(permissions.member, 0);
assert.equal(permissions.owner, 200);
assert.equal(permissions.ownerMessage, `Shared${id}`);
const file = json("file.json");
assert.equal(file.name, `Proof${id}.txt`);
assert.equal(file.mimeType, "text/plain");
assert.equal(file.size, Buffer.byteLength(`Sample${id}`));
assert.equal(file.downloadSha256, createHash("sha256").update(`Sample${id}`).digest("hex"));
const shots = files.filter((f) => f.endsWith(".png"));
assert.equal(shots.length, 17 + 15 * platforms.length);
for (const key of ["web", "desktop"]) {
  assert.deepEqual(
    [permissions.allowed[key], permissions.denied[key], permissions.personal[key]],
    [200, 401, 200],
  );
  for (const n of ["01", "03", "05", "06", "07", "08", "09", "10"])
    assert.ok(
      shots.some((file) => file.startsWith(`${key}-${n}-`)),
      `Missing ${key} screenshot ${n}`,
    );
  for (const platform of platforms) assert.ok(shots.includes(`${key}-02-${platform}.png`));
}
assert.ok(shots.includes("web-04-reconnected.png"));
const nativeSeconds = {};
for (const platform of platforms) {
  nativeSeconds[platform] = 0;
  for (const flow of ["exchange", "restore", "authorized", "revoked", "file", "sign-out"]) {
    const name = `${platform}-${flow}.xml`;
    const xml = read(name).toString("utf8");
    assert.match(xml, /<testsuite [^>]*tests="1"[^>]*failures="0"/, name);
    assert.match(xml, /<testcase [^>]*status="SUCCESS"/, name);
    const time = Number(xml.match(/<testsuite [^>]*time="([0-9.]+)"/)?.[1]);
    assert.ok(time > 0, name);
    nativeSeconds[platform] += time;
  }
  for (let n = 1; n <= 13; n++) {
    const prefix = `${platform}-${String(n).padStart(2, "0")}-`;
    assert.equal(shots.filter((file) => file.startsWith(prefix)).length, 1, prefix);
  }
}
for (const file of shots) {
  const png = read(file);
  assert.equal(png.subarray(0, 8).toString("hex"), "89504e470d0a1a0a", file);
  assert.ok(png.readUInt32BE(16) > 0 && png.readUInt32BE(20) > 0, file);
}
const evidence = files.filter((f) => /\.(png|xml|json|txt)$/.test(f)).sort();
const digest = evidence
  .map((f) => `${createHash("sha256").update(read(f)).digest("hex")}  ${f}`)
  .join("\n");
if (files.includes("SHA256SUMS")) {
  assert.equal(read("SHA256SUMS").toString("utf8"), `${digest}\n`, "Existing evidence changed");
} else {
  writeFileSync(join(directory, "SHA256SUMS"), `${digest}\n`, { flag: "wx" });
}
console.log(
  JSON.stringify({
    id,
    platforms,
    fourClients: !only,
    sessions: count,
    entries: history.entries.length,
    shots: shots.length,
    nativeSeconds,
    playwrightMs: stats.duration,
  }),
);
