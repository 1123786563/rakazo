// Corrupt only a disposable copy of a completed run. Keep device input logs in place.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";

const source = realpathSync(process.argv[2]);
function verify(dir, status) {
  const child = spawnSync(
    process.execPath,
    ["--import", "tsx", join(import.meta.dirname, "verify-relay.mjs"), dir],
    { encoding: "utf8" },
  );
  assert.equal(child.status, status, child.stderr);
  return JSON.parse(child.stdout);
}
const original = verify(source, 0);
const copy = mkdtempSync(join(dirname(source), "relay-qa."));
try {
  for (const name of Object.keys(original.hashes)) {
    const file = join(copy, name);
    assert.ok(file.startsWith(copy + "/"));
    mkdirSync(dirname(file), { recursive: true });
    copyFileSync(join(source, name), file);
    if (name.startsWith("ios/") && name.endsWith("/result.xml")) {
      symlinkSync(join(source, dirname(name), "debug"), join(dirname(file), "debug"), "dir");
    }
  }
  assert.deepEqual(verify(copy, 0), original);
  const change = (file, edit) => {
    const record = JSON.parse(readFileSync(join(copy, file), "utf8"));
    edit(record);
    writeFileSync(join(copy, file), JSON.stringify(record));
  };
  for (const state of ["committed", "online"]) {
    change(`web-${state}.json`, (r) => {
      r.during.web.rejected = r.counters.web.rejected;
    });
  }
  change("desktop/renamed.json", (r) => {
    r.ids.reverse();
  });
  change("web/revoked.json", (r) => {
    r.shown = true;
  });
  change("db-ios.json", (r) => {
    r.clientSessions++;
  });
  change("desktop/signed-out.json", (r) => {
    r.after = 200;
  });
  const { name } = JSON.parse(readFileSync(join(copy, "desktop/file.json"), "utf8"));
  const file = join(copy, "web", name);
  const bytes = readFileSync(file);
  bytes[0] ^= 1;
  writeFileSync(file, bytes);
  copyFileSync(join(copy, "android/before-remove.png"), join(copy, "android/removed.png"));
  const failed = Object.entries(verify(copy, 1).checks)
    .filter(([, value]) => value === "failed")
    .map(([key]) => key);
  assert.deepEqual(
    failed.sort(),
    [
      "reconnect-web",
      "electron-readback",
      "permissions",
      "deletion-storage",
      "sign-out",
      "attachment",
      "android-live-removal",
    ].sort(),
  );
  assert.deepEqual(verify(source, 0), original);
  console.log(
    JSON.stringify({
      detected: failed,
      restored: Object.keys(original.checks).length,
      unchanged: Object.keys(original.hashes).length,
    }),
  );
} finally {
  rmSync(copy, { recursive: true, force: true });
}
