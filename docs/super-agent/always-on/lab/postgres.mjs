import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

export const repo = fileURLToPath(new URL("../../../../", import.meta.url));
const adapters = createRequire(
  new URL("../../../../packages/adapters/package.json", import.meta.url),
);
export const { Client, Pool } = adapters("pg");
const graphile = adapters("graphile-worker");
export const { runMigrations } = graphile;
// Match the production wakeup host. Shutdown must await completion writes before readback.
const preset = { worker: { completeJobBatchDelay: 0, failJobBatchDelay: 0 } };
export const run = (options) => graphile.run({ ...options, preset });
export const runOnce = (options) => graphile.runOnce({ ...options, preset });

const docker = (...args) =>
  execFileSync("docker", args, { encoding: "utf8", timeout: 120000, stdio: "pipe" }).trim();

export async function isolated(work) {
  const password = randomBytes(18).toString("hex");
  const image = "postgres:18";
  const id = execFileSync(
    "docker",
    [
      "run",
      "-d",
      "--rm",
      "--label",
      "rakazo-lab=always-on",
      "-p",
      "127.0.0.1::5432",
      "-e",
      "POSTGRES_DB=ao_lab",
      "-e",
      "POSTGRES_PASSWORD",
      image,
    ],
    { env: { ...process.env, POSTGRES_PASSWORD: password }, encoding: "utf8", timeout: 120000 },
  ).trim();
  try {
    let pool;
    let url;
    async function open() {
      const address = docker("port", id, "5432/tcp");
      if (!/^127\.0\.0\.1:\d+$/.test(address)) throw Error("Unexpected database binding");
      url = `postgresql://postgres:${password}@${address}/ao_lab`;
      pool = new Pool({
        connectionString: url,
        max: 16,
        connectionTimeoutMillis: 4000,
        statement_timeout: 12000,
      });
      pool.on("error", (error) => {
        throw error;
      });
      for (let i = 0; ; i++) {
        try {
          await pool.query("select 1");
          break;
        } catch (error) {
          if (i >= 120) throw error;
          await delay(250);
        }
      }
    }
    async function restart() {
      await pool.end();
      pool = undefined;
      docker("restart", "--signal", "SIGKILL", id);
      await open();
      return { pool, url };
    }
    try {
      await open();
      const env = {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        CI: "1",
        TZ: "UTC",
        RAKAZO_ENV_FILE: "none",
        DATABASE_URL: url,
        DATABASE_MIGRATION_URL: url,
        REALTIME_DATABASE_URL: url,
      };
      const db = createRequire(join(repo, "packages/db/package.json"));
      const cli = (name, args, options = {}) => {
        const pkg = `${name}/package.json`;
        const bin = join(dirname(db.resolve(pkg)), db(pkg).bin[name]);
        try {
          return execFileSync(process.execPath, [bin, ...args], {
            cwd: name === "prisma" ? join(repo, "packages/db") : repo,
            encoding: "utf8",
            stdio: "pipe",
            timeout: 480000,
            maxBuffer: 16 * 1024 * 1024,
            env: { ...env, ...options },
          });
        } catch (err) {
          const report = `${String(err.stdout || "")}\n${String(err.stderr || "")}`;
          const reason = err.code ?? err.signal ?? err.status;
          throw Error(
            `${name} failed (${reason})\n` +
              report
                .replace(/postgres(?:ql)?:\/\/[^\s]+/gi, "[isolated]")
                .replaceAll(password, "[ephemeral]")
                .slice(-2200),
          );
        }
      };
      console.error("Migrating isolated PostgreSQL");
      cli("prisma", ["migrate", "deploy"]);
      await runMigrations({ connectionString: url });
      const settings = (
        await pool.query(`select current_setting('server_version') as postgres,
        current_setting('fsync') as fsync, current_setting('synchronous_commit') as synchronous_commit,
        current_setting('transaction_isolation') as isolation, count(*)::int as migrations
        from _prisma_migrations where finished_at is not null`)
      ).rows[0];
      const environment = {
        node: process.version,
        platform: process.platform,
        arch: process.arch,
        pg: adapters("pg/package.json").version,
        graphile: adapters("./package.json").dependencies["graphile-worker"],
        image,
        imageId: docker("inspect", "--format", "{{.Image}}", id),
        ...settings,
      };
      return await work({ pool, url, environment, cli, restart });
    } finally {
      await pool?.end();
    }
  } finally {
    docker("stop", "-t", "3", id);
  }
}

export async function tx(pool, fn) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const value = await fn(client);
    await client.query("COMMIT");
    return value;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
