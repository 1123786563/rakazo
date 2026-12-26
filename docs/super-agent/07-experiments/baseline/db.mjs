import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { stripVTControlCharacters } from "node:util";

const expected = JSON.parse(
  readFileSync(new URL("../../always-on/results/regression.json", import.meta.url)),
);
assert.equal(expected.files.length, 13);
const specs = expected.files.map((f) => {
  assert(/^packages\/[\w./-]+\.postgres\.test\.ts$/.test(f.path) && !f.path.includes(".."));
  return "--spec=" + f.path;
});
const test = spawnSync(
  process.execPath,
  [
    "docs/super-agent/07-experiments/postgres/shared.mjs",
    "A",
    "pnpm",
    "test:integration",
    ...specs,
  ],
  {
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
    env: {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      TZ: "UTC",
      CI: "1",
      RAKAZO_ENV_FILE: "none",
      NO_COLOR: "1",
      VITEST_MAX_WORKERS: "2",
    },
  },
);
if (test.error) throw test.error;
const text = stripVTControlCharacters(test.stdout + "\n" + test.stderr)
  .replace(/postgres(ql)?:\/\/\S+/gi, "[connection]")
  .replaceAll(process.cwd(), ".");
if (test.status !== 0) console.error(text.slice(-9000));
assert.equal(test.status, 0);
const counts = text.match(/^\s*Tests\s+(\d+) passed \((\d+)\)\s*$/m);
assert(
  counts && Number(counts[1]) === expected.total && counts[1] === counts[2],
  "unexpected tests or skipped cases",
);
assert(/^\s*Test Files\s+13 passed \(13\)\s*$/m.test(text));
console.log(
  JSON.stringify(
    {
      runner: "pnpm test:integration",
      files: specs.length,
      passed: Number(counts[1]),
      total: Number(counts[2]),
      paths: expected.files.map((f) => f.path),
    },
    null,
    2,
  ),
);
