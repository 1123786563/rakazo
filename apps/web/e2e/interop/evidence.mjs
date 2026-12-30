import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { verifyScreenshots } from "@rakazo/testkit/maestro";

export function evidence(dir) {
  const hashes = {};
  const read = (file) => {
    const data = readFileSync(join(dir, file));
    hashes[file] = createHash("sha256").update(data).digest("hex");
    return data;
  };
  const json = (file) => JSON.parse(read(file).toString("utf8"));
  const rows = (file) =>
    read(file)
      .toString()
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
  function screenshot(file) {
    const data = read(file);
    assert.equal(data.subarray(0, 8).toString("hex"), "89504e470d0a1a0a", file);
    assert.ok(data.readUInt32BE(16) > 0 && data.readUInt32BE(20) > 0, file);
  }

  async function maestro(base, expected) {
    const xml = read(`${base}/result.xml`).toString("utf8");
    assert.match(xml, /<testsuite [^>]*tests="1"[^>]*failures="0"/);
    assert.match(xml, /<testcase [^>]*status="SUCCESS"/);
    const files = await verifyScreenshots(join(dir, base, "debug"), join(dir, base));
    assert.deepEqual(files.sort(), expected);
    for (const file of files) screenshot(`${base}/${file}`);
  }
  function apkActions(code) {
    const binding = json("android/instance.json");
    assert.equal(binding.instance, `rakazo-qa-relay-${code}`);
    assert.equal(binding.server, "http://127.0.0.1:3197");
    assert.match(binding.apkSha256, /^[a-f0-9]{64}$/);
    const actions = rows("android/actions.jsonl");
    for (const { action, elapsedMs, endedAtMs, ...identity } of actions) {
      assert.ok(action && elapsedMs > 0 && endedAtMs > 0);
      assert.deepEqual(identity, binding);
    }
    return actions;
  }
  async function iosStep(step, expected, record) {
    const dirs = readdirSync(join(dir, "ios")).filter((name) =>
      new RegExp(`^${step}-[a-zA-Z0-9]+$`).test(name),
    );
    const passed = dirs.filter(
      (name) =>
        existsSync(join(dir, "ios", name, "result.xml")) &&
        /<testcase [^>]*status="SUCCESS"/.test(read(`ios/${name}/result.xml`).toString()),
    );
    const result = { total: dirs.length, passed: passed.length };
    record[step] = result;
    assert.equal(passed.length, 1, step);
    await maestro(`ios/${passed[0]}`, expected);
  }
  function access(code, botId, retained) {
    const shared = json("shared.json");
    assert.notEqual(shared.botId, botId);
    assert.equal(shared.name, `Access${code}`);
    assert.equal(shared.text, `Shared${code}`);
    assert.equal(shared.members, 2);
    assert.deepEqual(json("permissions.json"), {
      members: 1,
      memberRead: 401,
      ownerRead: 200,
      retained,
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
      if (shared.file) {
        assert.equal(web.preview, allowed, "Stale or missing shared preview");
        assert.equal(web.file, allowed, "Wrong shared attachment");
      }
      for (const surface of ["web", "desktop", "android"]) screenshot(`${surface}/${stage}.png`);
    }
    screenshot("android/personal.png");
    return shared;
  }
  function desktopExits(directory, pids) {
    assert.ok(pids.every((pid) => Number.isSafeInteger(pid) && pid > 0));
    assert.equal(new Set(pids).size, pids.length);
    assert.deepEqual(
      rows(`${directory}/electron-exits.jsonl`),
      pids.map((pid) => ({ pid, code: 0, signal: null, requested: true })),
    );
  }
  // Check starts against completions. A successful last command cannot erase an earlier failure.
  function cleanExit(actions, attempts, pids) {
    for (const [name, result] of Object.entries(attempts)) {
      assert.deepEqual(result, { total: 1, passed: 1 }, `Interrupted iOS flow: ${name}`);
    }
    assert.deepEqual(
      rows("android/attempts.jsonl"),
      actions.map(({ action }) => action),
      "Incomplete Android action",
    );
    desktopExits("desktop", pids);
    assert.deepEqual(
      rows("desktop/driver-exits.jsonl"),
      [{ quit: true, code: 0 }],
      "Desktop driver did not finish cleanly",
    );
  }
  return {
    hashes,
    read,
    json,
    rows,
    screenshot,
    maestro,
    apkActions,
    iosStep,
    cleanExit,
    desktopExits,
    access,
  };
}
