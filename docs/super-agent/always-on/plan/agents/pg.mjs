#!/usr/bin/env node
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { hash, isDeveloper } from "../plan.mjs";

const name = "rakazo-always-on-pg";
const port = "5541";
const user = "rakazo";
const label = "com.rakazo.always-on.shared-postgres";
const url = (db) => "postgres://" + user + ":" + user + "@127.0.0.1:" + port + "/" + db;
const docker = (...args) =>
  execFileSync("docker", args, { encoding: "utf8", stdio: "pipe" }).trim();
const sql = (statement) =>
  docker(
    "exec",
    name,
    "psql",
    "-X",
    "-v",
    "ON_ERROR_STOP=1",
    "-U",
    user,
    "-d",
    "postgres",
    "-tAc",
    statement,
  );
const exists = (db) => sql("SELECT 1 FROM pg_database WHERE datname = '" + db + "'") === "1";

function ownerKey(actor) {
  assert(isDeveloper(actor), "请使用领取人代号");
  return /^[A-J]$/.test(actor) ? actor.toLowerCase() : "x" + hash(actor).slice(0, 12);
}

export function temporaryDatabase(actor) {
  const key = ownerKey(actor);
  // Keep 41 ASCII bytes for both formats. The test harness needs the remaining 22 for copies.
  return "rakazo_" + key + "_" + randomBytes(key.length === 1 ? 16 : 10).toString("hex");
}

export function validateDatabase(value, actor) {
  assert(value, "数据库卡请用 pg.mjs <开发代号> run 执行，禁止另起 PostgreSQL 容器");
  const parsed = URL.parse(value);
  const match =
    parsed &&
    /^\/rakazo_(?:([a-j])_[a-f0-9]{32}|(x[a-f0-9]{12})_[a-f0-9]{20})$/.exec(parsed.pathname);
  assert(
    match &&
      parsed.protocol === "postgres:" &&
      parsed.hostname === "127.0.0.1" &&
      parsed.port === port &&
      !parsed.search &&
      !parsed.hash &&
      (actor === undefined || ownerKey(actor) === (match[1] ?? match[2])),
    "使用共享 PostgreSQL 的本人独立测试库，请检查 pgOwner",
  );
  return value;
}

function start() {
  const present = () =>
    docker(
      "container",
      "ls",
      "-a",
      "--filter",
      "name=^/" + name + "$",
      "--format",
      "{{.Names}}",
    ) === name;
  if (!present()) {
    try {
      docker(
        "run",
        "-d",
        "--name",
        name,
        "--label",
        label,
        "-p",
        "127.0.0.1:" + port + ":5432",
        "-e",
        "POSTGRES_USER=" + user,
        "-e",
        "POSTGRES_PASSWORD=" + user,
        "-e",
        "POSTGRES_DB=postgres",
        "-v",
        name + "-data:/var/lib/postgresql",
        "postgres:18",
      );
    } catch (error) {
      if (!present()) throw error;
    }
  }
  const info = JSON.parse(
    docker(
      "inspect",
      "--format",
      '[{{json .State.Running}},{{json .Config.Labels}},{{json (index .HostConfig.PortBindings "5432/tcp")}}]',
      name,
    ),
  );
  const [running, labels, bindings] = info;
  assert(Object.hasOwn(labels ?? {}, label), "拒绝使用缺少共享标记的容器");
  assert.deepEqual(bindings, [{ HostIp: "127.0.0.1", HostPort: port }], "共享端口与约定不符");
  if (!running) docker("start", name);
  for (let attempt = 0; attempt < 60; attempt++) {
    try {
      docker("exec", name, "pg_isready", "-h", "127.0.0.1", "-U", user, "-d", "postgres");
      return;
    } catch {
      execFileSync("sleep", ["1"]);
    }
  }
  throw Error(name + " 未在 60 秒内就绪");
}

function create(db) {
  sql('CREATE DATABASE "' + db + '" OWNER "' + user + '"');
}

function run(actor, command, args) {
  assert(command, "用法 pg.mjs 人员 run 命令 参数...");
  const db = temporaryDatabase(actor);
  create(db);
  try {
    const value = url(db);
    const result = spawnSync(command, args, {
      stdio: "inherit",
      env: {
        ...process.env,
        // Bound a lost barrier in a concurrency probe, including connections to testkit copies.
        PGOPTIONS: [
          process.env.PGOPTIONS,
          "-c lock_timeout=45s -c idle_in_transaction_session_timeout=90s",
        ]
          .filter(Boolean)
          .join(" "),
        CI_POSTGRES_URL: value,
        RAKAZO_BOARD_POSTGRES_URL: value,
        DATABASE_URL: value,
        DATABASE_MIGRATION_URL: value,
        REALTIME_DATABASE_URL: value,
      },
    });
    if (result.error) throw result.error;
    process.exitCode = result.status ?? 1;
  } finally {
    // The integration harness appends a UUID. Postgres truncates identifiers to 63 bytes.
    const copies = sql(
      "SELECT datname FROM pg_database WHERE datname ~ '^" + db + "_[a-f0-9]{21}$'",
    );
    for (const copy of copies.split("\n").filter(Boolean)) {
      assert(new RegExp("^" + db + "_[a-f0-9]{21}$").test(copy));
      sql('DROP DATABASE IF EXISTS "' + copy + '"');
    }
    sql('DROP DATABASE IF EXISTS "' + db + '"');
  }
}

function main([actor, op = "env", command, ...args]) {
  assert(
    isDeveloper(actor) && ["start", "env", "reset", "status", "run"].includes(op),
    "用法 pg.mjs 领取人代号 [start|env|reset|status|run 命令 参数...]",
  );
  start();
  if (op === "status") {
    console.log(
      docker("inspect", "--format", "{{.Name}} {{.State.Status}} {{.Config.Image}}", name),
    );
    return;
  }
  if (op === "run") return run(actor, command, args);
  const database = "rakazo_" + ownerKey(actor);
  if (op === "reset") sql('DROP DATABASE IF EXISTS "' + database + '"');
  if (!exists(database)) {
    try {
      create(database);
    } catch (error) {
      if (!exists(database)) throw error;
    }
  }
  console.log("DATABASE_URL=" + url(database));
}

if (import.meta.main) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
