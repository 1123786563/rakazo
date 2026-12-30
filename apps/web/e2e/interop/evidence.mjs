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
    const actions = read("android/actions.jsonl")
      .toString()
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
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
  return { hashes, read, json, screenshot, maestro, apkActions, iosStep };
}
