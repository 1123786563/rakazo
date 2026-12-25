import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { validateDatabase } from "../../always-on/plan/agents/pg.mjs";

const shared = fileURLToPath(new URL("../postgres/shared.mjs", import.meta.url));
const db = ["organization-members", "organizations", "space-members", "space-policy"].map(
  (name) => `apps/api/src/spaces/${name}.postgres.test.ts`,
);
const offline = [
  "executor-approval-pi",
  "executor-approval-replay",
  "executor-computer-checkpoint",
  "executor-readonly-approval",
  "executor-secret-pi",
].map((name) => `packages/adapters/src/runs/executor/${name}.test.ts`);
offline.push(
  "packages/adapters/src/approvals/approval-effect.test.ts",
  "packages/adapters/src/approvals/approval-expiry.test.ts",
);
const env = {
  PATH: process.env.PATH,
  HOME: process.env.HOME,
  TZ: "UTC",
  RAKAZO_ENV_FILE: "none",
  CI: "1",
  NODE_ENV: "test",
  NO_COLOR: "1",
  RAKAZO_LIVE_MODEL_CATALOG: "off",
  MCP_ALLOW_PRIVATE_ENDPOINT: "true",
};
db.push(
  "apps/api/src/auth/directory-provisioning.postgres.test.ts",
  "packages/db/src/account/audit-events.postgres.test.ts",
  "packages/db/src/database/row-security.postgres.test.ts",
  "packages/adapters/src/tasks/background-helpers.postgres.test.ts",
  "packages/adapters/src/tasks/running-helpers.postgres.test.ts",
);
offline.push(
  "packages/auth/src/oidc.test.ts",
  "apps/api/src/auth/directory-route.test.ts",
  "packages/db/src/account/audit-events.test.ts",
  "packages/adapters/src/tasks/background-helpers.test.ts",
);
function run(files, environment) {
  const dir = mkdtempSync(join(tmpdir(), "sa-check-"));
  const file = join(dir, "tests.json");
  try {
    const result = spawnSync(
      process.execPath,
      [
        "node_modules/vitest/vitest.mjs",
        "run",
        "--no-cache",
        "--maxWorkers=1",
        "--no-file-parallelism",
        "--reporter=json",
        `--outputFile=${file}`,
        ...files,
      ],
      { env: environment, encoding: "utf8", maxBuffer: 16000000, timeout: 900000 },
    );
    if (result.error) throw result.error;
    const raw = JSON.parse(readFileSync(file, "utf8"));
    const results = raw.testResults.map((s) => ({
      path: relative(process.cwd(), s.name),
      passed: s.assertionResults.filter((t) => t.status === "passed").length,
      total: s.assertionResults.length,
      failed: s.assertionResults.filter((t) => t.status !== "passed").map((t) => t.title),
    }));
    console.error(JSON.stringify(results));
    assert.deepEqual(results.map((r) => r.path).sort(), files.toSorted());
    assert(results.every((r) => r.passed > 0 && r.passed === r.total));
    assert.equal(result.status, 0);
    assert.equal(raw.numPassedTests, raw.numTotalTests);
    return { files: results, passed: raw.numPassedTests, total: raw.numTotalTests };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
if (process.argv[2] === "isolated") {
  const owner = validateDatabase(process.env.DATABASE_URL, "A");
  const runtime = new URL(owner);
  runtime.username = "rakazo_app";
  runtime.password = "rakazo-test-runtime";
  const pgEnv = {
    ...env,
    VERIFY_DATABASE: "1",
    DATABASE_MIGRATION_URL: owner,
    DATABASE_URL: runtime.href,
    REALTIME_DATABASE_URL: runtime.href,
  };
  const migration = spawnSync("pnpm", ["db:migrate"], {
    env: pgEnv,
    encoding: "utf8",
    timeout: 300000,
  });
  assert.equal(migration.status, 0);
  console.error("Migrated isolated database");
  console.log(JSON.stringify(run(db, pgEnv)));
} else {
  const unit = run(offline, env);
  const result = spawnSync(
    process.execPath,
    [shared, "A", process.execPath, process.argv[1], "isolated"],
    { env, stdio: ["ignore", "pipe", "inherit"], encoding: "utf8" },
  );
  assert.equal(result.status, 0);
  console.log(JSON.stringify({ unit, integration: JSON.parse(result.stdout) }, null, 2));
}
