import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";

const out = realpathSync(process.argv[2]);
assert(out.startsWith(`${realpathSync(".tmp")}/`));
const run = mkdtempSync(join(out, "units-"));
const paths = [
  "packages/adapters/src/runtime/pi/pi-runtime-checkpoint.test.ts",
  "packages/adapters/src/runs/turn/turn-checkpoint.test.ts",
  "packages/adapters/src/runtime/pi/tools/code-mode/code-mode.test.ts",
];
const deno = realpathSync(process.argv[3]);
const env = {
  PATH: process.env.PATH,
  HOME: join(run, "home"),
  TZ: "UTC",
  RAKAZO_ENV_FILE: "none",
  PI_OFFLINE: "1",
  TEST_CODE_MODE_DENO: deno,
};
mkdirSync(env.HOME);
const runtime = execFileSync(deno, ["--version"], { env, encoding: "utf8" }).split("\n")[0];
assert(runtime.startsWith("deno 2.9.9 "));
const report = join(run, "raw.json");
execFileSync(
  "node_modules/.bin/vitest",
  [
    "run",
    "--maxWorkers=1",
    "--no-file-parallelism",
    "--no-cache",
    "--reporter=json",
    "--outputFile",
    report,
    ...paths,
  ],
  { env, stdio: "inherit", timeout: 120000 },
);
const group = JSON.parse(readFileSync(report, "utf8"));
assert.equal(group.numPassedTests, 40);
assert.equal(group.numFailedTests + group.numPendingTests, 0);
const files = group.testResults
  .map((file) => ({
    path: relative(process.cwd(), file.name),
    sha256: createHash("sha256").update(readFileSync(file.name)).digest("hex"),
    tests: file.assertionResults.map((t) => ({ name: t.fullName, status: t.status })),
  }))
  .sort((a, b) => a.path.localeCompare(b.path, "en"));
assert.deepEqual(files.map((f) => f.path).sort(), paths.sort());
writeFileSync(
  join(out, "units.json"),
  `${JSON.stringify({ commit: execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim(), node: process.version, runtime, files }, null, 2)}\n`,
  { flag: "wx" },
);
console.log("Rakazo", group.numPassedTests);
