import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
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
  return { hashes, read, json, screenshot, maestro };
}
