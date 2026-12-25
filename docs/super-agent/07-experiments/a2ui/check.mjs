import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { probe } from "./negative.mjs";

const base = process.argv[2] ? resolve(process.argv[2]) : join(import.meta.dirname, "evidence");
const read = (f) => readFileSync(join(base, f));
const json = (f) => JSON.parse(read(f));
const raw = json("results.json");
assert.equal(raw.production, "NOT_VERIFIED");
assert.deepEqual(raw.guarded, probe());
assert.equal(raw.guarded.rejected.length, 46);
assert.equal(new Set(raw.guarded.rejected).size, 46);
assert.deepEqual(raw.interleaved, {
  defaultOwner: "other",
  guardedOwner: "owner1",
  missingOrAmbiguousHidden: true,
});
assert.equal(raw.alone, null);
assert(raw.official.showsProgress && raw.official.hasButtons);
assert.equal(raw.command, "chooseFormat");
assert.equal(raw.activityCount, 1);
const model = JSON.parse(readFileSync(new URL("model.json", import.meta.url)));
assert.equal(model.enterpriseLoads, 0);
assert.deepEqual(
  model.samples.filter((m) => !m.matched).map((m) => m.id),
  ["status"],
);
const chrome = json("screens.json"),
  electron = json("electron.json");
assert(electron.isolated);
const screens = [...chrome.results, ...electron.results];
assert.deepEqual(
  screens.map((s) => s.interaction),
  ["pointer", "keyboard", "keyboard"],
);
for (const result of screens) {
  assert(result.restored && result.cleared && result.missingSnapshotText);
  assert.equal(result.cards, 1);
  assert.equal(result.commands, 1);
  assert.equal(result.network, 0);
}
assert.match(read("native.txt").toString(), /Tests:\s+1 passed, 1 total/);
for (const image of ["light", "dark", "electron"]) {
  assert.equal(read(`screen/${image}.png`).subarray(1, 4).toString(), "PNG");
}
if (!process.argv[2]) {
  const sums = json("checksums.json");
  assert(Object.keys(sums).length >= 20);
  for (const [path, hash] of Object.entries(sums)) {
    const digest = createHash("sha256")
      .update(readFileSync(join(import.meta.dirname, path)))
      .digest("hex");
    assert.equal(digest, hash, path);
  }
}
console.log(
  JSON.stringify(
    {
      wire: raw.frames.length,
      guards: raw.guarded.rejected.length,
      interleaved: raw.interleaved,
      screens: screens.length,
      native: "component",
      modelMatches: model.samples.filter((m) => m.matched).length,
      production: raw.production,
    },
    null,
    2,
  ),
);
