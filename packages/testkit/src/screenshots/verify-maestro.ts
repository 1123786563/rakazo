import assert from "node:assert/strict";
import { globSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";

/** Check the images against Maestro's own completed steps, including those in subflows. */
export async function verifyScreenshots(debug: string, gallery?: string) {
  const logs = globSync("*/commands.json", { cwd: debug });
  assert.equal(logs.length, 1, debug);
  const commands = JSON.parse(await readFile(join(debug, logs[0]!), "utf8"));
  const directory = join(debug, dirname(logs[0]!), "takeScreenshot");
  const expected: string[] = [];
  for (const { metadata, command } of commands) {
    assert.notEqual(metadata.status, "FAILED", debug);
    if (!command.takeScreenshotCommand || metadata.status !== "COMPLETED") continue;
    const name = command.takeScreenshotCommand.path + ".png";
    assert.match(name, /^[a-zA-Z0-9_-]+\.png$/);
    expected.push(name);
  }
  assert.ok(expected.length > 0, debug);
  const actual = globSync("*.png", { cwd: directory });
  assert.deepEqual(actual.sort(), expected.sort(), debug);
  for (const name of actual) {
    const png = await readFile(join(directory, name));
    assert.equal(png.subarray(0, 8).toString("hex"), "89504e470d0a1a0a", name);
    assert.ok(png.readUInt32BE(16) > 0 && png.readUInt32BE(20) > 0, name);
    if (gallery) assert.ok(png.equals(await readFile(join(gallery, name))), name);
  }
  return actual;
}
