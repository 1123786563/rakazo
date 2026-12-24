#!/usr/bin/env node
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";

const actors = new Set(["A", "B", "C", "D", "E"]);
const actor = process.argv[2];
const op = process.argv[3] ?? "env";
assert(actors.has(actor), "用法 pg.mjs 人员(A-E) [start|env|reset|status]");
const name = "rakazo-always-on-pg";
const volume = name + "-data";
const port = 5541;
const database = "rakazo_" + actor.toLowerCase();
const user = "rakazo";
const password = "rakazo";
const docker = (...args) => execFileSync("docker", args, { encoding: "utf8" }).trim();
const exists = () => {
  try { docker("inspect", name); return true; } catch { return false; }
};
function start() {
  if (!exists()) {
    docker("run", "-d", "--name", name, "--label", "com.rakazo.always-on.shared-postgres", "-p",
      "127.0.0.1:" + port + ":5432", "-e", "POSTGRES_USER=" + user,
      "-e", "POSTGRES_PASSWORD=" + password, "-e", "POSTGRES_DB=" + database,
      "-v", volume + ":/var/lib/postgresql", "postgres:18");
  } else {
    const state = JSON.parse(docker("inspect", "--format", "{{json .State}}", name));
    if (!state.Running) docker("start", name);
  }
  let ready = false;
  for (let attempt = 0; attempt < 60; attempt += 1) {
    try { docker("exec", name, "pg_isready", "-U", user, "-d", "postgres"); ready = true; break; }
    catch { execFileSync("sleep", ["1"]); }
  }
  if (!ready) throw new Error(name + " 未在 60 秒内就绪");
  const found = docker("exec", name, "psql", "-U", user, "-d", "postgres", "-tAc", "SELECT 1 FROM pg_database WHERE datname = '" + database + "'");
  if (found !== "1") docker("exec", name, "psql", "-v", "ON_ERROR_STOP=1", "-U", user, "-d", "postgres", "-c", "CREATE DATABASE \"" + database + "\" OWNER \"" + user + "\"");
}
function sql(statement) {
  start();
  docker("exec", name, "psql", "-v", "ON_ERROR_STOP=1", "-U", user, "-d", "postgres", "-c", statement);
}
if (["start", "env", "reset", "status"].includes(op)) start();
if (op === "reset") {
  sql("SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '" + database + "' AND pid <> pg_backend_pid();");
  sql("DROP DATABASE IF EXISTS \"" + database + "\";");
  sql("CREATE DATABASE \"" + database + "\" OWNER \"" + user + "\";");
}
if (op === "status") console.log(docker("inspect", "--format", "{{.Name}} {{.State.Status}} {{.Config.Image}}", name));
if (["env", "start", "reset"].includes(op)) console.log("DATABASE_URL=postgres://" + user + ":" + password + "@127.0.0.1:" + port + "/" + database);
