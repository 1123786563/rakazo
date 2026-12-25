import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { validateDatabase } from "../../always-on/plan/agents/pg.mjs";

const name = process.argv.includes("--cancel") ? "interrupt" : "start";

const migration = validateDatabase(process.env.CI_POSTGRES_URL, "A");
const runtime = new URL(migration);
runtime.username = "rakazo_app";
runtime.password = "rakazo-test-runtime";
const dir = mkdtempSync(join(tmpdir(), "sa-rpc-"));
const file = join(dir, "result.json");
const env = {
  PATH: process.env.PATH,
  TMPDIR: process.env.TMPDIR,
  LANG: "en_US.UTF-8",
  HOME: process.env.HOME,
  CI: "1",
  TZ: "UTC",
  NODE_ENV: "test",
  RAKAZO_ENV_FILE: "none",
  DATABASE_URL: runtime.href,
  REALTIME_DATABASE_URL: runtime.href,
  DATABASE_MIGRATION_URL: migration,
  MCP_ALLOW_PRIVATE_ENDPOINT: "true",
  RAKAZO_LIVE_MODEL_CATALOG: "off",
  VERIFY_DATABASE: "1",
  RAKAZO_TEST_RESULT: file,
};
try {
  for (const [cmd, args] of [
    [process.execPath, ["--import", "tsx", "apps/api/src/cli/migrate-database.ts"]],
    [
      process.execPath,
      ["--import", "tsx", resolve(import.meta.dirname, name + ".mjs"), ...process.argv.slice(2)],
    ],
  ]) {
    const r = spawnSync(cmd, args, { env, timeout: 600000, encoding: "utf8", maxBuffer: 16000000 });
    if (r.error) throw r.error;
    if (r.status !== 0) {
      const safe = (r.stderr + "\n" + r.stdout)
        .split("\n")
        .filter(
          (v) =>
            /^(?:\w*Error|\s+at |SA_DIAG|node:|\w+ !==|\s*code:)/.test(v) && !v.includes("Cookie"),
        )
        .slice(0, 60);
      console.error(
        safe
          .join("\n")
          .replace(/postgres(ql)?:\/\/\S+/gi, "[connection]")
          .replaceAll(process.cwd(), ".")
          .replaceAll(dir, "[scratch]"),
      );
    }
    assert.equal(r.status, 0);
  }
  console.log(JSON.stringify(JSON.parse(readFileSync(file)), null, 2));
} finally {
  rmSync(dir, { force: true, recursive: true });
}
