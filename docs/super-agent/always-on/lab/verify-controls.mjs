import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const source = fileURLToPath(new URL("../", import.meta.url));
const repo = resolve(source, "../../..");
mkdirSync(join(repo, ".tmp"), { recursive: true });
const temp = mkdtempSync(join(repo, ".tmp", "always-on-controls-"));
const copy = join(temp, "docs/super-agent/always-on");
const controls = [
  ["budget", "trials.0.rows.1.idle.requests.tick", 1],
  ["recovery", "0.rows.1.after.accepted", 0],
  ["approval", "rounds.0.runs.1.unsafe", 1],
  ["delivery", "trials.1.observations.outbox/none/after.state", "accepted"],
  ["wall-clock", "trials.1.invocations.0.fired", 0],
  ["journey", "trials.1.rows.1.network.effects", 1],
  ["bridge", "policies.internal.peer.visible.0", 1],
  ["retrieval", "trials.0.rows.1.summary.cross.top5", 4],
  ["compare", "variants.1.failures.0.file", "other.test.ts"],
];
function check() {
  const result = spawnSync(process.execPath, ["lab/verify.mjs"], {
    cwd: copy,
    encoding: "utf8",
    timeout: 60000,
  });
  assert(!result.error && !result.signal);
  return result;
}
try {
  cpSync(source, copy, { recursive: true });
  for (const name of [
    "packages",
    "apps",
    "AGENTS.md",
    ".github",
    ".depot",
    "package.json",
    "vitest.config.ts",
    "vitest.processes.json",
    "scripts",
    "node_modules",
    "docs/super-agent/architecture",
  ])
    symlinkSync(join(repo, name), join(temp, name));
  const baseline = check();
  assert.equal(baseline.status, 0, baseline.stderr.slice(0, 500));
  const outcomes = [];
  for (const [name, path, value] of controls) {
    const file = join(copy, "results", `${name}.json`);
    const bytes = readFileSync(file);
    const data = JSON.parse(bytes);
    const keys = path.split(".");
    const prop = keys.pop();
    const target = keys.reduce((x, k) => x[k.replaceAll("/", ".")], data);
    assert(Object.hasOwn(target, prop));
    const original = target[prop];
    assert.notDeepEqual(original, value);
    target[prop] = value;
    writeFileSync(file, JSON.stringify(data));
    const output = check();
    assert.equal(output.status, 1, name);
    assert.match(output.stderr, /ERR_ASSERTION/);
    outcomes.push({ name, path, original, mutated: value, rejected: true });
    writeFileSync(file, bytes);
  }
  assert.equal(check().status, 0);
  console.log(JSON.stringify({ baseline: "pass", outcomes, restored: "pass" }, null, 2));
} finally {
  rmSync(temp, { recursive: true, force: true });
}
