import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { group, integrationDatabase } from "./pg.mjs";

const cwd = resolve(import.meta.dirname, "../../../..");
const [owner, role, spec] = process.argv.slice(2);
assert(
  process.argv.length === 5 &&
    /^(apps|packages)\/[\w()./[\]-]+\.postgres\.test\.ts$/.test(spec) &&
    !spec.includes("..") &&
    existsSync(resolve(cwd, spec)),
  "one existing PostgreSQL test required",
);
const address = (o) => `postgres://${o.user}:${o.password}@127.0.0.1:${o.port}/${o.database}`;
const token = () => randomBytes(24).toString("hex");
const dir = mkdtempSync(join(tmpdir(), "sa-suite-"));
try {
  await integrationDatabase(owner, role, async (migration, app, secure) => {
    const env = {
      ...Object.fromEntries(
        ["HOME", "PATH", "TMPDIR", "LANG", "LC_ALL", "TZ", "PNPM_HOME", "XDG_CACHE_HOME"]
          .filter((k) => process.env[k])
          .map((k) => [k, process.env[k]]),
      ),
      DATABASE_URL: address(app),
      REALTIME_DATABASE_URL: address(app),
      DATABASE_MIGRATION_URL: address(migration),
      CI_POSTGRES_URL: address(migration),
      RAKAZO_ENV_FILE: "none",
      CI: "1",
      NO_COLOR: "1",
      VERIFY_DATABASE: "1",
      SANDBOX_PROVIDER: "fake",
      AGENT_RUNTIME: "scripted",
      WAKEUP_DRIVER: "memory",
      NODE_ENV: "test",
      RAKAZO_LIVE_MODEL_CATALOG: "off",
      SIGNUPS_ENABLED: "true",
      SIGNUP_ALLOWLIST: "",
      MCP_ALLOW_PRIVATE_ENDPOINT: "true",
      CLOUD_AGENT_PROVIDER: "emulator",
      BETTER_AUTH_SECRET: token(),
      ENCRYPTION_KEY: token(),
      SANDBOX_SUPERVISOR_TOKEN: token(),
      SCREEN_PROXY_SECRET: token(),
      BETTER_AUTH_URL: "http://127.0.0.1:5173",
      WEB_ORIGIN: "http://127.0.0.1:5173",
      API_PORT: "3110",
      WEB_PORT: "5173",
      API_URL: "http://127.0.0.1:3110",
      API_PROXY_TARGET: "http://127.0.0.1:3110",
      DATA_DIR: dir,
    };
    const run = (args) => {
      const r = spawnSync("pnpm", args, {
        cwd,
        env,
        timeout: 510000,
        encoding: "utf8",
        maxBuffer: 32000000,
      });
      if (r.error) throw r.error;
      const log = stripVTControlCharacters(`${r.stdout}\n${r.stderr}`)
        .replace(/postgres(?:ql)?:\/\/\S+/gi, "[redacted]")
        .replaceAll(cwd, ".")
        .replaceAll(dir, "[tmp]")
        .replace(/sa_d\d\d_[cr]_[0-9a-f]{16}(_app)?/g, "[database]")
        .replace(/\b[0-9a-f]{48,52}\b/g, "[secret]");
      return { log, code: r.status };
    };
    const migrationResult = run(["db:migrate"]);
    if (migrationResult.code !== 0 || !migrationResult.log.includes("Runtime login is ready")) {
      console.error(migrationResult.log.slice(-1800));
      throw Error("isolated schema initialization failed");
    }
    await secure();
    console.log(
      JSON.stringify({ owner, role, pool: group(owner).key, restricted: true, fixture: spec }),
    );
    const test = run(["exec", "vitest", "run", "--maxWorkers=1", spec]);
    process.stdout.write(test.log);
    process.exitCode = test.code === 0 ? 0 : 1;
  });
} catch (error) {
  console.error(
    error.message
      .replace(/postgres(?:ql)?:\/\/\S+/gi, "[redacted]")
      .replace(/[a-f0-9]{52}/g, "[redacted]")
      .slice(0, 240),
  );
  process.exitCode = 2;
} finally {
  rmSync(dir, { recursive: true, force: true });
}
