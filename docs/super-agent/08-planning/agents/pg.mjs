import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";

const driver = createRequire(new URL("../../../../packages/db/package.json", import.meta.url));
const { Client } = driver("pg");
const pools = [
  {
    key: "PG1",
    name: "rakazo-always-on-pg",
    label: "com.rakazo.always-on.shared-postgres",
    port: 5541,
  },
  { key: "PG2", name: "rakazo-super-agent-pg2", label: "com.rakazo.super-agent.pool2", port: 5542 },
];
const run = (args, input) =>
  execFileSync("docker", args, { encoding: "utf8", stdio: "pipe", input, timeout: 30000 }).trim();
const psql = (pool) => [
  "exec",
  "-i",
  pool.name,
  "psql",
  "-XqAt",
  "-v",
  "ON_ERROR_STOP=1",
  "-U",
  "rakazo",
  "-d",
  "postgres",
];
const admin = (pool, sql) => run(psql(pool), sql);
const chains = new Map();
function manage(pool, sql) {
  const previous = chains.get(pool) ?? Promise.resolve();
  const next = previous.then(
    () =>
      new Promise((ok, fail) => {
        const command = spawn("docker", psql(pool), {
          stdio: ["pipe", "ignore", "pipe"],
          timeout: 45000,
        });
        let message = "";
        command.stderr.on("data", (b) => {
          message += String(b);
        });
        command.stdin.on("error", () => {});
        command.once("error", fail);
        command.once("close", (code, signal) =>
          code === 0
            ? ok()
            : fail(
                Error(
                  signal ??
                    (message.replace(/[a-f0-9]{52}/g, "[redacted]").slice(0, 250) ||
                      "administrative command failed"),
                ),
              ),
        );
        command.stdin.end(sql);
      }),
  );
  chains.set(
    pool,
    next.catch(() => {}),
  );
  return next;
}
function receipts() {
  const dir = resolve(tmpdir(), `rakazo-sa-lease-${process.getuid()}`);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const st = lstatSync(dir);
  assert(
    st.isDirectory() && st.uid === process.getuid() && (st.mode & 0o077) === 0,
    "private receipt directory required",
  );
  return dir;
}
async function recover(owner) {
  const pool = group(owner);
  inspect(pool);
  const dir = receipts();
  let active = 0,
    removed = 0;
  for (const f of readdirSync(dir)) {
    if (
      !f.startsWith(`sa_${owner.toLowerCase()}_`) ||
      !/^sa_d(0[1-9]|10)_[cr]_[0-9a-f]{16}$/.test(f)
    )
      continue;
    const receipt = resolve(dir, f);
    const data = JSON.parse(readFileSync(receipt, "utf8"));
    assert(
      data.owner === owner &&
        data.tag === f &&
        data.pool === pool.key &&
        Number.isSafeInteger(data.pid) &&
        data.pid > 0,
    );
    try {
      process.kill(data.pid, 0);
      active++;
      continue;
    } catch (e) {
      if (e.code !== "ESRCH") throw e;
    }
    // An orphan child might still be using a database. Never terminate that connection.
    const count = admin(pool, `SELECT count(*) FROM pg_stat_activity WHERE datname='${f}'`);
    if (count !== "0") {
      active++;
      continue;
    }
    await release(pool, f, false);
    rmSync(receipt, { force: true });
    removed++;
  }
  return { owner, pool: pool.key, active, removed };
}
async function release(pool, tag, force = true) {
  assert(/^sa_d(0[1-9]|10)_[cr]_[0-9a-f]{16}$/.test(tag));
  const sql = `DROP DATABASE IF EXISTS ${tag} ${force ? "WITH (FORCE)" : ""};
 DROP ROLE IF EXISTS ${tag}_app, ${tag};`;
  for (let i = 0; ; i++) {
    try {
      return await manage(pool, sql);
    } catch (error) {
      if (i === 2) throw error;
      await sleep(250 * (i + 1));
    }
  }
}
export function group(owner) {
  assert(/^D(0[1-9]|10)$/.test(owner), "expected D01…D10");
  return pools[Number(owner.slice(1)) <= 5 ? 0 : 1];
}
function inspect(pool) {
  const info = JSON.parse(
    run([
      "inspect",
      "--format",
      "[{{json .State.Running}},{{json .Config.Labels}},{{json .HostConfig.PortBindings}},{{json .Image}}]",
      pool.name,
    ]),
  );
  assert.equal(info[0], true, "database offline");
  assert(Object.hasOwn(info[1] ?? {}, pool.label), "unmanaged database");
  assert.deepEqual(info[2], { "5432/tcp": [{ HostIp: "127.0.0.1", HostPort: String(pool.port) }] });
  return info[3];
}
export function status() {
  return pools.map((pool) => {
    const image = inspect(pool).slice(7, 19);
    const [version, databases, roles] = admin(
      pool,
      "SHOW server_version_num;SELECT count(*) FROM pg_database WHERE datname ~ '^sa_d[01][0-9]_[cr]_[0-9a-f]{16}$';SELECT count(*) FROM pg_roles WHERE rolname ~ '^sa_d[01][0-9]_[cr]_[0-9a-f]{16}(_app)?$';",
    )
      .split("\n")
      .map(Number);
    return { key: pool.key, name: pool.name, port: pool.port, image, version, databases, roles };
  });
}
async function prepare() {
  const image = inspect(pools[0]);
  const pool = pools[1];
  if (!run(["ps", "-a", "--filter", `name=^/${pool.name}$`, "--format", "{{.Names}}"])) {
    try {
      run([
        "run",
        "-d",
        "--pull=never",
        "--name",
        pool.name,
        "--label",
        pool.label,
        "--memory",
        "512m",
        "--memory-swap",
        "512m",
        "--cpus",
        "2",
        "-p",
        `127.0.0.1:${pool.port}:5432`,
        "-e",
        "POSTGRES_USER=rakazo",
        "-e",
        "POSTGRES_DB=postgres",
        "-v",
        "rakazo-super-agent-pg2-data:/var/lib/postgresql",
        image,
        "sh",
        "-ec",
        "export POSTGRES_PASSWORD=$(head -c 40 /dev/urandom | base64); exec docker-entrypoint.sh postgres -c shared_buffers=32MB -c work_mem=2MB -c max_connections=48 -c max_parallel_workers=1",
      ]);
    } catch (err) {
      if (!run(["ps", "--filter", `name=^/${pool.name}$`, "--format", "{{.Names}}"])) throw err;
    }
  }
  assert.equal(inspect(pool), image);
  for (let n = 0; n < 60; n++) {
    try {
      run(["exec", pool.name, "pg_isready", "-h", "127.0.0.1", "-U", "rakazo", "-d", "postgres"]);
      return status();
    } catch {
      await sleep(500);
    }
  }
  throw Error("second pool not ready");
}
export async function isolated(owner, role, fn) {
  const pool = group(owner);
  assert(["code", "review"].includes(role));
  inspect(pool);
  const tag = `sa_${owner.toLowerCase()}_${role[0]}_${randomBytes(8).toString("hex")}`;
  const password = randomBytes(26).toString("hex");
  const receipt = resolve(receipts(), tag);
  writeFileSync(receipt, JSON.stringify({ owner, tag, pid: process.pid, pool: pool.key }), {
    mode: 0o600,
    flag: "wx",
  });
  const opts = {
    host: "127.0.0.1",
    port: pool.port,
    user: tag,
    password,
    database: tag,
    connectionTimeoutMillis: 10000,
    statement_timeout: 30000,
    application_name: tag,
  };
  try {
    await manage(
      pool,
      `CREATE ROLE ${tag} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS CONNECTION LIMIT 4 PASSWORD '${password}';
    CREATE DATABASE ${tag} OWNER ${tag} TEMPLATE template0 ALLOW_CONNECTIONS false;
    REVOKE ALL ON DATABASE ${tag} FROM PUBLIC;
    GRANT CONNECT,TEMPORARY ON DATABASE ${tag} TO ${tag};
    ALTER DATABASE ${tag} ALLOW_CONNECTIONS true;`,
    );
    return await fn(opts, pool);
  } finally {
    await release(pool, tag);
    rmSync(receipt, { force: true });
  }
}
export async function integrationDatabase(owner, role, runSuite) {
  return isolated(owner, role, async (opts, pool) => {
    const name = opts.user;
    const login = `${name}_app`;
    const secret = randomBytes(26).toString("hex");
    // The RLS migration needs the shared NOLOGIN group. Never edit another role's password.
    await manage(
      pool,
      `DO $$ BEGIN IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='rakazo_app') THEN
  CREATE ROLE rakazo_app NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION;
  END IF;
  IF EXISTS (SELECT FROM pg_roles WHERE rolname='rakazo_app' AND (rolsuper OR rolbypassrls OR rolcreatedb OR rolcreaterole OR rolreplication)) THEN RAISE EXCEPTION 'unsafe runtime group';END IF;END $$;
  CREATE ROLE ${login} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS CONNECTION LIMIT 8 PASSWORD '${secret}';
  GRANT rakazo_app TO ${login} WITH SET FALSE;
  GRANT CONNECT, TEMPORARY ON DATABASE ${name} TO ${login};`,
    );
    return runSuite(opts, { ...opts, user: login, password: secret }, async () => {
      await manage(pool, `REVOKE CONNECT ON DATABASE ${name} FROM rakazo_app, PUBLIC;`);
      const db = new Client({ ...opts, user: login, password: secret });
      try {
        await db.connect();
        const {
          rows: [r],
        } = await db.query(
          "SELECT current_user=$1 AS own, current_database()=$2 AS isolated, NOT (rolsuper OR rolbypassrls OR rolcreatedb OR rolcreaterole) AS restricted,pg_has_role('rakazo_app','USAGE') AS member,NOT has_database_privilege('rakazo_app', current_database(),'CONNECT') AS locked FROM pg_roles WHERE rolname=current_user",
          [login, name],
        );
        assert(r.own && r.isolated && r.restricted && r.member && r.locked);
      } finally {
        await db.end();
      }
    });
  });
}
async function exercise(owner, role, file, args) {
  const result = await isolated(owner, role, async (opts, pool) => {
    if (file === "exec") {
      assert(args.length);
      const url = `postgres://${opts.user}:${opts.password}@${opts.host}:${opts.port}/${opts.database}`;
      const env = { ...process.env, RAKAZO_ENV_FILE: "none" };
      for (const key of Object.keys(env))
        if (/^(PG|DATABASE_|VERIFY_|RAKAZO_BOARD_|COPY_TEST_DATABASE)/.test(key)) delete env[key];
      Object.assign(env, {
        PGHOST: opts.host,
        PGPORT: String(opts.port),
        PGDATABASE: opts.database,
        PGUSER: opts.user,
        PGPASSWORD: opts.password,
      });
      for (const key of [
        "CI_POSTGRES_URL",
        "DATABASE_URL",
        "DATABASE_MIGRATION_URL",
        "REALTIME_DATABASE_URL",
        "RAKAZO_BOARD_POSTGRES_URL",
      ])
        env[key] = url;
      const exit = await new Promise((yes, no) => {
        const child = spawn(args[0], args.slice(1), { env, stdio: "inherit" });
        child.once("error", no);
        child.once("exit", (code, signal) => yes(signal ? 1 : code));
      });
      assert.equal(exit, 0, "command failed");
      return { owner, role, group: pool.key, port: pool.port, command: true };
    }
    const db = new Client(opts);
    try {
      await db.connect();
      const {
        rows: [scope],
      } = await db.query(
        "SELECT current_database() = current_user AS owned, NOT (rolsuper OR rolcreatedb OR rolcreaterole OR rolbypassrls) AS restricted FROM pg_roles WHERE rolname=current_user",
      );
      assert(scope.owned && scope.restricted);
      const test = await import(pathToFileURL(resolve(file)));
      const evidence = await test.default(db);
      assert(evidence && typeof evidence === "object");
      return { owner, role, group: pool.key, port: pool.port, ...scope, evidence };
    } finally {
      await db.end();
    }
  });
  return { ...result, cleaned: true };
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [who, role, file, ...args] = process.argv.slice(2);
  try {
    const result =
      who === "prepare"
        ? await prepare()
        : who === "recover"
          ? await recover(role)
          : who === "status"
            ? status()
            : await exercise(who, role, file, args);
    console.log(JSON.stringify(result));
  } catch (e) {
    console.error(
      (e.stderr?.toString() || e.message)
        .replaceAll(/[a-f0-9]{52}/g, "[redacted]")
        .replaceAll(/postgres(?:ql)?:\/\/\S+/g, "[redacted]")
        .slice(0, 500),
    );
    process.exitCode = 1;
  }
}
