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
const option = process.argv[3];
assert.ok(process.argv.length <= 4);
assert.ok([undefined, "--sessions", "--roles", "--preview", "--retries"].includes(option));
const verifier = option ? `verify-${option.slice(2)}.mjs` : "verify-relay.mjs";
function verify(dir, status, assertion) {
  const child = spawnSync(
    process.execPath,
    ["--import", "tsx", join(import.meta.dirname, verifier), dir],
    { encoding: "utf8" },
  );
  assert.equal(child.status, status, child.stderr);
  if (assertion) {
    assert.ok(child.stderr.includes(`AssertionError [ERR_ASSERTION]: ${assertion}`), child.stderr);
    return;
  }
  return JSON.parse(child.stdout);
}
const original = verify(source, 0);
const copy = mkdtempSync(join(dirname(source), "relay-qa."));
try {
  for (const name of Object.keys(original.hashes)) {
    const file = join(copy, name);
    assert.ok(file.startsWith(`${copy}/`));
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
  const failed = option ? checkIndividual(copy, change) : checkRelay(copy, change);
  assert.deepEqual(verify(source, 0), original);
  console.log(
    JSON.stringify({
      detected: failed,
      restored: option ? failed.length : Object.keys(original.checks).length,
      unchanged: Object.keys(original.hashes).length,
    }),
  );
} finally {
  rmSync(copy, { recursive: true, force: true });
}

function checkIndividual(copy, change) {
  const detected = [];
  const fault = (name, file, edit, assertion) => {
    change(file, edit);
    verify(copy, 1, assertion);
    copyFileSync(join(source, file), join(copy, file));
    detected.push(name);
  };
  if (option === "--preview") {
    fault(
      "stale-preview",
      "web/revoked.json",
      (r) => {
        r.preview = true;
      },
      "Stale or missing shared preview",
    );
    fault(
      "file-still-readable",
      "attachment-access.json",
      (r) => {
        r.member = 200;
      },
      "Wrong attachment permissions",
    );
    fault(
      "no-reload",
      "web/revoked.json",
      (r) => {
        r.navigation = "navigate";
      },
      "Expected automatic return to personal space",
    );
    assert.deepEqual(verify(copy, 0), original);
    return detected;
  }
  if (option === "--retries") {
    // Agree in both receipts so only the business invariant detects the extra run.
    const duplicate = (proof) => proof.runs.push(proof.runs[0]);
    change("retry-ios.json", duplicate);
    fault(
      "extra-run",
      "receipts.json",
      (r) => duplicate(r.proofs[1]),
      "Expected one completed run per send",
    );
    copyFileSync(join(source, "retry-ios.json"), join(copy, "retry-ios.json"));
    fault(
      "stale-mobile-order",
      "web/retry-ios.json",
      (r) => r.order.reverse(),
      "Wrong visible message order",
    );
    fault(
      "reload-instead-of-sync",
      "web/retry-ios.json",
      (r) => r.doc++,
      "Web reloaded before catching up",
    );
    fault(
      "no-disconnect",
      "web-online.json",
      (r) => {
        r.during.web.rejected = r.counters.web.rejected;
      },
      "Missing offline rejection",
    );
    assert.deepEqual(verify(copy, 0), original);
    return detected;
  }
  if (option === "--roles") {
    fault(
      "web-stale",
      "web/role-limited.json",
      (r) => {
        r.ownerEvent = true;
      },
      "web showed the wrong activity",
    );
    fault(
      "desktop-stale",
      "desktop/role-demote.json",
      (r) => {
        r.ownerEvent = true;
      },
      "desktop showed the wrong activity",
    );
    fault(
      "hidden-reload",
      "web/role-admin.json",
      (r) => r.doc++,
      "Do not reload the open activity log",
    );
    fault(
      "lost-personal-history",
      "web/role-personal.json",
      (r) => r.apiIds.pop(),
      "Personal API history changed",
    );
    for (const client of ["ios", "android"]) {
      const before = JSON.parse(readFileSync(join(copy, "role-member.json"), "utf8")).started;
      const after = JSON.parse(readFileSync(join(copy, "role-admin.json"), "utf8")).started;
      fault(
        client + "-missed-refresh",
        "role-reads.json",
        (reads) => {
          for (const row of reads)
            if (row.client === client && row.requested >= before && row.requested < after)
              row.requested = 0;
        },
        client + " did not refresh /rpc/audit/events after member",
      );
    }
    assert.deepEqual(verify(copy, 0), original);
    return detected;
  }
  fault(
    "extra-login",
    "account-active.json",
    (r) => r.count++,
    "Wrong sessions or history at active",
  );
  fault(
    "session-retained",
    "account-resumed.json",
    (r) => r.oldSessions++,
    "Wrong sessions or history at resumed",
  );
  fault(
    "login-survived-logout",
    "account-signedOut.json",
    (r) => r.count++,
    "Wrong sessions or history at signedOut",
  );
  fault(
    "web-reordered",
    "web/account-after.json",
    (r) => r.order.reverse(),
    "Web history order changed",
  );
  fault("web-reloaded", "web/account-after.json", (r) => r.doc++, "Web was reloaded");
  fault(
    "stale-read",
    "desktop/expired.json",
    (r) => {
      r.status = 200;
    },
    "Old session was accepted",
  );
  fault(
    "failed-driver",
    "desktop/driver-exits.jsonl",
    (r) => {
      r.code = 1;
    },
    "Desktop driver did not finish cleanly",
  );
  assert.deepEqual(verify(copy, 0), original);
  return detected;
}

function checkRelay(copy, change) {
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
  return failed;
}
