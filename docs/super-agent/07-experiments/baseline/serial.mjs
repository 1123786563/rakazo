import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { runRegression } from "../../always-on/lab/regression.mjs";
import { validateDatabase } from "../../always-on/plan/agents/pg.mjs";

const owner = validateDatabase(process.env.CI_POSTGRES_URL, "A");
const runtime = new URL(owner);
runtime.username = "rakazo_app";
runtime.password = "rakazo-test-runtime";
const env = {
  PATH: process.env.PATH,
  HOME: process.env.HOME,
  CI: "1",
  TZ: "UTC",
  NODE_ENV: "test",
  DATABASE_MIGRATION_URL: owner,
  DATABASE_URL: runtime.href,
  REALTIME_DATABASE_URL: runtime.href,
};
const invoke = (program, args, extra = {}) => {
  try {
    return execFileSync(program, args, {
      encoding: "utf8",
      timeout: 480000,
      stdio: "pipe",
      maxBuffer: 24 * 1024 * 1024,
      env: { ...env, ...extra },
    });
  } catch (err) {
    const text = (String(err.stdout) + "\n" + String(err.stderr))
      .replace(/postgres(ql)?:\/\/\S+/gi, "[connection]")
      .replaceAll(process.cwd(), ".");
    throw Error(text.slice(-1600));
  }
};
invoke("pnpm", ["db:migrate"]);
const { results, failures } = runRegression({
  apiUrl: runtime.href,
  cli(name, args, extra) {
    assert.equal(name, "vitest");
    return invoke(process.execPath, [resolve("node_modules/vitest/vitest.mjs"), ...args], extra);
  },
});
console.log(JSON.stringify(results, null, 2));
assert.deepEqual(failures, []);
assert.equal(results.total, 150);
assert.equal(results.passed, 150);
