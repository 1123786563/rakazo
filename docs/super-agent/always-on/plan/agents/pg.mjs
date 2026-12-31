#!/usr/bin/env node
import assert from "node:assert/strict";
import { execFile, execFileSync, spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
} from "node:fs";
import { createRequire } from "node:module";
import { constants, getPriority, setPriority } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { dir, hash, isDeveloper, root } from "../plan.mjs";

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

const inspection =
  '[{{json .State.Running}},{{json .Config.Labels}},{{json (index .HostConfig.PortBindings "5432/tcp")}},{{json .Id}}]';

function checkedRunning(output) {
  const [running, labels, bindings] = JSON.parse(output);
  assert(Object.hasOwn(labels ?? {}, label), "拒绝使用缺少共享标记的容器");
  assert.deepEqual(bindings, [{ HostIp: "127.0.0.1", HostPort: port }], "共享端口与约定不符");
  return running;
}

function start({ readiness = true } = {}) {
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
  if (!checkedRunning(docker("container", "inspect", "--format", inspection, name)))
    docker("start", name);
  if (!readiness) return;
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

function create(db, template) {
  const from = template ? ' TEMPLATE "' + template + '"' : "";
  sql('CREATE DATABASE "' + db + '" OWNER "' + user + '"' + from);
}

// A sealed copy of the pre-goal migrations is optional. The normal migration
// command still runs in each new database, including every local goal migration.
export const prefixFile = join(dir, "../../../../.tmp/always-on-pg-prefix.json");

export function migrationPrefix(directory, last) {
  const files = readdirSync(directory)
    .sort()
    .filter((n) => n !== "migration_lock.toml");
  const prefix = last ? files.filter((n) => n <= last) : files;
  if (!prefix.length || (last && prefix.at(-1) !== last)) return;
  const digest = createHash("sha256").update(readFileSync(join(directory, "migration_lock.toml")));
  for (const name of prefix) {
    digest.update(name).update(readFileSync(join(directory, name, "migration.sql")));
  }
  // A deferred migration runs differently on an already populated database.
  for (const name of files.slice(prefix.length)) {
    if (readFileSync(join(directory, name, "migration.sql"), "utf8").startsWith("-- deferred"))
      return;
  }
  return { last: prefix.at(-1), count: prefix.length, fingerprint: digest.digest("hex") };
}

// The board runs its suites from its root, not from the caller's directory.
// Every other command is matched exactly; anything else starts from an empty database.
function templateTarget(command, args, env, cwd = process.cwd(), boardRoot = root) {
  if (
    env.RAKAZO_BOARD_PG_FRESH === "1" ||
    env.RAKAZO_DB_PACKAGE_DIR ||
    env.RAKAZO_DEPLOYED_MIGRATIONS
  )
    return { reason: "fresh" };
  const executable = basename(command);
  const board =
    executable === "node" &&
    basename(args[0] ?? "") === "board.mjs" &&
    ["verify", "submit", "review-local", "accept"].includes(args[1]);
  const integration =
    executable === "pnpm" && args[args[0] === "run" ? 1 : 0] === "test:integration";
  if (board) {
    try {
      // Another plan can resolve a different root even when invoked from the same directory.
      if (realpathSync(resolve(cwd, args[0])) === join(dir, "board.mjs"))
        return { tree: boardRoot };
    } catch {
      // A missing script cannot establish its migration source.
    }
    return { reason: "ineligible" };
  }
  if (integration || env.RAKAZO_BOARD_PG_PREFIX === "1") return { tree: cwd };
  return { reason: "ineligible" };
}

// The template holds this checkout's history only while every historical file still matches.
function hasHistory(tree, record) {
  try {
    if (typeof record.last !== "string") return false;
    const current = migrationPrefix(join(tree, "packages/db/prisma/migrations"), record.last);
    return current?.count === record.count && current.fingerprint === record.fingerprint;
  } catch {
    return false;
  }
}

// Resolves to `hit` with the template id, or to the reason an empty database is used.
export async function testTemplate(
  client,
  command,
  args,
  env,
  { file = prefixFile, cwd, boardRoot, now = Date.now() } = {},
) {
  const target = templateTarget(command, args, env, cwd, boardRoot);
  if (target.reason) return target;
  if (!existsSync(file)) return { reason: "missing" };
  let record;
  try {
    record = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    record = undefined;
  }
  if (record && typeof record === "object") {
    const { expires } = record;
    if (!Number.isFinite(expires) || expires <= now) return { reason: "expired" };
  }
  const { id, fingerprint } = record ?? {};
  if (
    typeof id !== "string" ||
    !/^\w+$/.test(id) ||
    !/^[a-f0-9]{64}$/.test(fingerprint) ||
    !hasHistory(target.tree, record)
  )
    return { reason: "incompatible" };
  try {
    validateDatabase(url(id), "PlanTemplate");
  } catch {
    return { reason: "incompatible" };
  }
  try {
    const sealed = await client.query(
      "SELECT 1 FROM pg_database WHERE datname = $1 AND NOT datallowconn " +
        "AND shobj_description(oid, 'pg_database') = $2",
      [id, "always-on-clean-prefix-" + fingerprint],
    );
    return sealed.rowCount ? { reason: "hit", id } : { reason: "unverified" };
  } catch {
    // Missing, incompatible, or replaced templates always fall back to an empty database.
    return { reason: "unverified" };
  }
}

export const defaultPgJobs = "15";
const testQueue = {
  pool: "rakazo always-on pg run",
  topic: "rakazo_board_pg_free",
  activity: "验证",
};
const bulkQueue = {
  pool: "rakazo always-on pg bulk",
  topic: "rakazo_board_pg_bulk_free",
  activity: "批量验证",
};

// These suites keep separate API, worker, and observation pools open across process restarts.
// Share the existing bulk permits to reduce pressure on ordinary Postgres connections.
const multiPoolSuites = [
  ["packages/adapters/src/goals/takeover.postgres.test.ts", "C33", "TASK-0155"],
  ["packages/testkit/src/goals/takeover.postgres.test.ts"], // Before X0229.
  ["packages/testkit/src/goals/stopped.postgres.test.ts", "C34", "TASK-0167"],
  ["packages/testkit/src/goals/timed-recovery.postgres.test.ts", "C35", "TASK-0159"],
  ["packages/testkit/src/goals/answer-crash.postgres.test.ts", "E33", "TASK-0165"],
  [
    "packages/testkit/src/goals/rollback.postgres.test.ts",
    "E35",
    "TASK-0175",
    "X0198",
    "TASK-0198",
  ],
];

function usesMultiplePools(executable, args) {
  const script = args[0] === "run" ? 1 : 0;
  if (executable === "pnpm" && args[script] === "test:integration") {
    // The integration harness treats each --spec as a substring and no filters as the full suite.
    const filters = args
      .slice(script + 1)
      .filter((arg) => arg.startsWith("--spec="))
      .map((arg) => arg.slice(7));
    return (
      !filters.length || multiPoolSuites.some(([file]) => filters.some((s) => file.includes(s)))
    );
  }
  if (executable !== "node" || basename(args[0] ?? "") !== "board.mjs") return false;
  const op = args[1];
  const card =
    op === "verify" ? args[2] : ["submit", "review-local", "accept"].includes(op) ? args[3] : null;
  return Boolean(card && multiPoolSuites.some(([, ...ids]) => ids.includes(card)));
}

export function isBulkRun(command, args, env, jobs) {
  if (jobs !== defaultPgJobs) return false;
  if (env.RAKAZO_BOARD_PG_BULK === "1") return true;
  const executable = basename(command);
  if (usesMultiplePools(executable, args)) return true;
  const script = args[0];
  const scriptRunner = /^(?:node|bun|python[23]?|bash|sh|zsh)$/.test(executable);
  const name = scriptRunner && script && !script.startsWith("-") ? basename(script) : executable;
  return /(?:^|[._-])(?:faults?|mutants?|mutations?|sweep)(?:[._-]|$)/i.test(name);
}

export async function reserveTestSlot(client, jobs, signal, queue = testQueue) {
  const { pool, topic, activity } = queue;
  const channelName = client.escapeIdentifier(topic);
  signal?.throwIfAborted();
  // Slot zero orders arrivals. Only the first waiter listens for the next free slot.
  await client.query("SELECT pg_advisory_lock(hashtext($1), 0)", [pool]);
  let wake;
  const interrupted = () => wake?.();
  const released = ({ channel }) => {
    if (channel === topic) wake?.();
  };
  try {
    client.on("notification", released);
    signal?.addEventListener("abort", interrupted);
    await client.query(`LISTEN ${channelName}`);
    let waiting = false;
    for (;;) {
      // Arm before checking so a release racing the query cannot be lost.
      signal?.throwIfAborted();
      const available = new Promise((resolve) => {
        wake = resolve;
      });
      const free = await client.query(
        "SELECT n FROM generate_series(1, $2::int) AS n WHERE pg_try_advisory_lock(hashtext($1), n) LIMIT 1",
        [pool, jobs],
      );
      if (free.rowCount) return free.rows[0].n;
      if (!waiting) console.error(`共享 PostgreSQL 已有 ${jobs} 项${activity}在运行，等待空位`);
      waiting = true;
      // A crashed or older wrapper releases its lock without notifying.
      const fallback = setTimeout(wake, 10000);
      if (!signal?.aborted) await available;
      clearTimeout(fallback);
    }
  } finally {
    signal?.removeEventListener("abort", interrupted);
    client.off("notification", released);
    if (!signal?.aborted) {
      await client.query(`UNLISTEN ${channelName}`);
      await client.query("SELECT pg_advisory_unlock(hashtext($1), 0)", [pool]);
    }
  }
}

export async function releaseTestSlot(client, slot, { pool, topic } = testQueue) {
  await client.query("SELECT pg_advisory_unlock(hashtext($1), $2), pg_notify($3, '')", [
    pool,
    slot,
    topic,
  ]);
}

export async function reserveRunSlots(client, jobs, bulk, signal, measure, queues = {}) {
  const bulkSlot = bulk
    ? await measure("bulkQueueMs", () =>
        reserveTestSlot(client, 3, signal, queues.bulk ?? bulkQueue),
      )
    : undefined;
  const slot = await measure("queueMs", () =>
    jobs === 0 ? undefined : reserveTestSlot(client, jobs, signal, queues.test),
  );
  return { slot, bulkSlot };
}

export async function releaseRunSlots(client, { slot, bulkSlot }, queues = {}) {
  try {
    if (slot) await releaseTestSlot(client, slot, queues.test);
  } finally {
    if (bulkSlot) await releaseTestSlot(client, bulkSlot, queues.bulk ?? bulkQueue);
  }
}

async function inspectContainer(signal) {
  const { stdout } = await promisify(execFile)(
    "docker",
    ["container", "inspect", "--format", inspection, name],
    { signal, timeout: 5000 },
  );
  const running = checkedRunning(stdout);
  const id = JSON.parse(stdout)[3];
  assert(/^[a-f0-9]{64}$/.test(id), "无法确认共享容器身份");
  return { running, id };
}

function isConnectionFailure(error) {
  return (
    ["ECONNRESET", "ECONNABORTED", "EPIPE", "ETIMEDOUT", "08003", "08006", "57P01"].includes(
      error.code,
    ) ||
    (!error.code && /^Connection terminated(?: unexpectedly)?$/i.test(error.message))
  );
}

function isUncertainDdl(error) {
  return (
    isConnectionFailure(error) ||
    !/^[0-9A-Z]{5}$/.test(error.code ?? "") ||
    error.code.startsWith("08") ||
    ["FATAL", "PANIC"].includes(error.severity)
  );
}

function foregroundTargets(pid) {
  // Keep the controlling terminal. The foreground group can include unrelated
  // processes, so only signal descendants rooted at this invocation's child.
  const snapshot = execFileSync("ps", ["-ax", "-o", "pid=", "-o", "ppid="], {
    encoding: "utf8",
    timeout: 1000,
  });
  const children = new Map();
  for (const line of snapshot.trim().split("\n")) {
    const [child, parent] = line.trim().split(/\s+/).map(Number);
    if (!children.has(parent)) children.set(parent, []);
    children.get(parent).push(child);
  }
  const targets = [pid];
  for (const parent of targets) targets.push(...(children.get(parent) ?? []));
  return targets.reverse();
}

async function stopTestProcess(child, detached, signal) {
  if (!detached && (child.exitCode !== null || child.signalCode !== null)) return;
  const targets = detached ? [-child.pid] : foregroundTargets(child.pid);
  const send = (value) => {
    let alive = false;
    for (const target of targets) {
      try {
        process.kill(target, value);
        alive = true;
      } catch (error) {
        if (error.code !== "ESRCH") throw error;
      }
    }
    return alive;
  };
  const wait = async (ms) => {
    const deadline = performance.now() + ms;
    while (send(0)) {
      if (performance.now() >= deadline) return false;
      await delay(25);
    }
    return true;
  };
  if (send(signal) && !(await wait(1000))) {
    send("SIGKILL");
    await wait(250);
  }
}

async function clusterIdentity(client) {
  const { rows } = await client.query({
    text: "SELECT system_identifier::text AS id FROM pg_catalog.pg_control_system()",
    query_timeout: 2000,
  });
  const id = rows[0]?.id;
  assert(typeof id === "string" && /^-?\d+$/.test(id), "无法确认共享 PostgreSQL 集群身份");
  return id;
}

async function createSession(client) {
  const {
    rows: [session],
  } = await client.query(
    `SELECT pid, backend_start::text AS started, pg_postmaster_start_time()::text AS epoch
     FROM pg_catalog.pg_stat_activity WHERE pid = pg_backend_pid()`,
  );
  assert(
    Number.isInteger(session?.pid) && session.started && session.epoch,
    "无法确认建库会话身份",
  );
  return session;
}

async function waitForCreateSession(client, session) {
  const deadline = performance.now() + 2000;
  // A vanished backend cannot still commit CREATE. An absent database alone proves nothing.
  while (performance.now() < deadline) {
    const {
      rows: [state],
    } = await client.query({
      text: `SELECT pg_postmaster_start_time()::text = $3 AS same_epoch,
             EXISTS (SELECT FROM pg_catalog.pg_stat_activity WHERE pid = $1
                     AND backend_start::text = $2) AS present`,
      values: [session.pid, session.started, session.epoch],
      query_timeout: Math.max(1, Math.ceil(deadline - performance.now())),
    });
    assert(state?.same_epoch === true, "无法确认建库会话所属的服务器启动周期");
    if (state.present === false) return;
    await delay(50);
  }
  throw Error("建库会话尚未结束，无法确认清理结果");
}

async function connectAdmin(signal, onLost) {
  let container;
  try {
    container = await inspectContainer(signal);
  } catch (error) {
    if (!/No such (container|object):/.test(error.stderr ?? "")) throw error;
  }
  signal.throwIfAborted();
  if (!container?.running) {
    start({ readiness: false });
    container = await inspectContainer(signal);
    assert(container.running, "共享容器未运行");
  }

  const { Client } = createRequire(join(root, "packages/db/package.json"))("pg");
  const deadline = Date.now() + 60000;
  for (;;) {
    signal.throwIfAborted();
    const client = new Client({
      connectionString: url("postgres"),
      application_name: "rakazo-board-pg",
      connectionTimeoutMillis: 2000,
    });
    const ignoreConnectError = () => {};
    client.on("error", ignoreConnectError);
    try {
      await client.connect();
      client.on("error", onLost);
      client.on("end", onLost);
      client.off("error", ignoreConnectError);
      return { client, containerId: container.id };
    } catch (error) {
      await client.end();
      if (Date.now() >= deadline || !["ECONNREFUSED", "ECONNRESET", "57P03"].includes(error.code))
        throw error;
      await delay(1000, undefined, { signal });
    }
  }
}

async function run(actor, command, args, env) {
  assert(command, "用法 pg.mjs 人员 run 命令 参数...");
  const jobs = env.RAKAZO_BOARD_PG_JOBS || defaultPgJobs;
  assert(/^(0|[1-9]\d?)$/.test(jobs), "RAKAZO_BOARD_PG_JOBS 应为 0 到 99 的整数");
  if (getPriority() < 10) setPriority(0, 10);

  const timing = {
    startedAt: new Date().toISOString(),
    version: "pg-retain-1717",
    cleanupResult: "not-needed",
    connectMs: null,
    bulk: isBulkRun(command, args, env, jobs),
    bulkQueueMs: null,
    queueMs: null,
    createMs: null,
    testMs: null,
    cleanupMs: null,
    templateHit: false,
    // fresh | ineligible | missing | expired | incompatible | unverified | hit | replaced
    template: null,
    retained: false,
    interrupted: null,
  };
  const measure = async (key, action) => {
    const started = performance.now();
    try {
      return await action();
    } finally {
      timing[key] = Math.round(performance.now() - started);
    }
  };
  const controller = new AbortController();
  let client;
  let containerId;
  let clusterId;
  let slots;
  let child;
  let stopping;
  let queued = false;
  let closing;
  let ending = false;
  let connectionLost = false;
  const detached = ![process.stdin, process.stdout, process.stderr].some((stream) => stream.isTTY);
  const stop = (signal) => {
    controller.abort();
    if (child?.pid && !stopping) {
      stopping = stopTestProcess(child, detached, signal).catch((error) => {
        console.error("无法向本次测试进程发送中断:", error.message);
        process.exitCode ||= 1;
      });
    }
    if (queued && !ending) {
      ending = true;
      closing = client.end();
    }
  };
  const onLost = () => {
    if (connectionLost || ending) return;
    connectionLost = true;
    console.error("共享 PostgreSQL 管理连接已断开");
    stop("SIGTERM");
  };
  const forward = (signal) => {
    if (timing.interrupted) return;
    timing.interrupted = signal;
    stop(signal);
  };
  const interrupt = () => forward("SIGINT");
  const terminate = () => forward("SIGTERM");
  process.on("SIGINT", interrupt);
  process.on("SIGTERM", terminate);
  try {
    ({ client, containerId } = await measure("connectMs", () =>
      connectAdmin(controller.signal, onLost),
    ));
    controller.signal.throwIfAborted();
    queued = true;
    try {
      slots = await reserveRunSlots(client, Number(jobs), timing.bulk, controller.signal, measure);
    } finally {
      queued = false;
    }

    controller.signal.throwIfAborted();
    const db = temporaryDatabase(actor);
    let created = false;
    let createUnknown = false;
    let session;
    try {
      await measure("createMs", async () => {
        const template = await testTemplate(client, command, args, env);
        timing.template = template.reason;
        controller.signal.throwIfAborted();
        clusterId = await clusterIdentity(client);
        const existing = await client.query("SELECT 1 FROM pg_database WHERE datname = $1", [db]);
        assert(!existing.rowCount, "本次独立测试库名称已存在");
        session = await createSession(client);
        controller.signal.throwIfAborted();
        const createDatabase = async (source) => {
          const from = source ? ` TEMPLATE "${source}"` : "";
          try {
            await client.query(`CREATE DATABASE "${db}" OWNER "${user}"${from}`);
          } catch (error) {
            createUnknown = connectionLost || isUncertainDdl(error);
            throw error;
          }
        };
        try {
          await createDatabase(template.id);
        } catch (error) {
          // The sealed template can disappear after verification.
          if (!template.id || error.code !== "3D000") throw error;
          controller.signal.throwIfAborted();
          timing.template = "replaced";
          await createDatabase();
        }
        created = true;
        timing.templateHit = timing.template === "hit";
      });
      controller.signal.throwIfAborted();
      if (timing.templateHit)
        console.error("共享 PostgreSQL 已复制历史迁移，当前改动仍在独立库执行");
      await measure("testMs", async () => {
        child = spawn(command, args, {
          detached,
          stdio: "inherit",
          env: testEnvironment(db, env),
        });
        try {
          process.exitCode = await new Promise((resolve, reject) => {
            child.once("error", reject);
            child.once("close", (code, signal) =>
              resolve(code ?? (signal ? 128 + constants.signals[signal] : 1)),
            );
          });
        } finally {
          await stopping;
          child = undefined;
        }
      });
    } finally {
      if (created || createUnknown) {
        timing.retained = null;
        timing.cleanupResult = "unknown";
        try {
          await measure("cleanupMs", async () => {
            const current = await inspectContainer();
            assert(current.running && current.id === containerId, "共享容器身份已改变，跳过清理");
            validateDatabase(url(db), actor);
            timing.retained = await removeTestDatabases(
              db,
              clusterId,
              createUnknown ? session : null,
            );
            timing.cleanupResult =
              timing.retained === null ? "unknown" : timing.retained ? "retained" : "cleared";
          });
        } catch {
          timing.retained = null;
          timing.cleanupResult = "unknown";
        }
        if (timing.retained !== false) {
          console.error(
            timing.retained ? "本次独立测试库清理后仍有残留" : "无法确认本次独立测试库的清理结果",
          );
          process.exitCode ||= 1;
        }
      }
    }
  } catch (error) {
    if (!closing && error.name !== "AbortError") throw error;
  } finally {
    try {
      if (slots && !closing && !connectionLost) await releaseRunSlots(client, slots);
    } finally {
      try {
        if (client) {
          ending = true;
          closing ??= client.end();
          await closing;
        }
      } finally {
        if (timing.interrupted && !process.exitCode)
          process.exitCode = 128 + constants.signals[timing.interrupted];
        if (connectionLost) process.exitCode ||= 1;
        process.off("SIGINT", interrupt);
        process.off("SIGTERM", terminate);
        try {
          const directory = dirname(prefixFile);
          mkdirSync(directory, { recursive: true });
          appendFileSync(
            join(directory, "always-on-pg-timing.jsonl"),
            `${JSON.stringify(timing)}\n`,
          );
        } catch {
          console.error("无法写入本地 PostgreSQL 计时");
        }
      }
    }
  }
}

async function removeTestDatabases(db, clusterId, uncertainCreate) {
  // A drop requests a checkpoint. Let sibling copies share that work, keeping
  // the test slot until all the drops have finished, even if one is refused.
  const { Pool } = createRequire(join(root, "packages/db/package.json"))("pg");
  const admin = new Pool({
    connectionString: url("postgres"),
    application_name: "rakazo-board-cleanup",
    max: 3,
    connectionTimeoutMillis: 2000,
  });
  admin.on("error", () => {});
  const withVerifiedConnection = async (action) => {
    const client = await admin.connect();
    const onError = () => {};
    client.on("error", onError);
    try {
      if ((await clusterIdentity(client)) !== clusterId)
        throw Error("共享 PostgreSQL 集群身份已改变，跳过清理");
      return await action(client);
    } finally {
      client.release(true);
      client.off("error", onError);
    }
  };
  try {
    const pattern = "^" + db + "_[a-f0-9]{21}$";
    const names = uncertainCreate
      ? [db]
      : await withVerifiedConnection(async (client) => {
          const { rows } = await client.query(
            "SELECT datname FROM pg_database WHERE datname ~ $1",
            [pattern],
          );
          return [...rows.map(({ datname }) => datname), db];
        });
    assert(names.every((name) => name === db || new RegExp(pattern).test(name)));
    const workers = Array.from({ length: Math.min(3, names.length) }, (_, index) =>
      names.filter((_, position) => position % 3 === index),
    );
    const ownedDatabase = (client, name, retryOid) =>
      client.query({
        text:
          "SELECT oid FROM pg_database WHERE datname = $1 AND pg_get_userbyid(datdba) = $2" +
          (retryOid === undefined
            ? ""
            : " AND oid = $3 AND NOT EXISTS (SELECT FROM pg_catalog.pg_stat_activity WHERE datid = $3)"),
        values: retryOid === undefined ? [name, user] : [name, user, retryOid],
        query_timeout: 2000,
      });
    const uncertainDrops = new Set();
    const retry = new Map();
    const attemptDrop = async (client, name, retryOid) => {
      const {
        rows: [owned],
      } = await ownedDatabase(client, name, retryOid);
      if (!owned) return;
      try {
        await client.query('DROP DATABASE IF EXISTS "' + name + '"');
      } catch (error) {
        if (isUncertainDdl(error)) uncertainDrops.add(name);
        if (!uncertainCreate && retryOid === undefined && error.code === "55006")
          retry.set(name, owned.oid);
      }
    };
    const dropBatches = (batches, retrying = false) =>
      Promise.allSettled(
        batches.map((batch) =>
          withVerifiedConnection(async (client) => {
            for (const name of batch) {
              await attemptDrop(client, name, retrying ? retry.get(name) : undefined).catch(
                () => {},
              );
            }
          }),
        ),
      );
    if (uncertainCreate) {
      await withVerifiedConnection(async (client) => {
        await waitForCreateSession(client, uncertainCreate);
        await attemptDrop(client, db).catch(() => {});
      });
    } else {
      await dropBatches(workers);
    }
    if (retry.size) {
      await delay(150);
      await dropBatches(
        workers
          .map((batch) => batch.filter((name) => retry.has(name)))
          .filter((batch) => batch.length),
        true,
      );
    }
    // Reconcile every DROP against a new connection, including when its reply was lost.
    const { rows: remaining } = await withVerifiedConnection((client) =>
      client.query({
        text: uncertainCreate
          ? "SELECT datname FROM pg_database WHERE datname = $1"
          : "SELECT datname FROM pg_database WHERE datname = $1 OR datname ~ $2",
        values: uncertainCreate ? [db] : [db, pattern],
        query_timeout: 2000,
      }),
    );
    if (remaining.some(({ datname }) => !uncertainDrops.has(datname))) return true;
    return remaining.length ? null : false;
  } finally {
    await admin.end();
  }
}

function testEnvironment(db, env) {
  const value = url(db);
  return {
    VITEST_MAX_WORKERS: "2",
    GOMAXPROCS: "2",
    RAYON_NUM_THREADS: "2",
    ...env,
    // Bound a lost barrier in a concurrency probe, including connections to testkit copies.
    PGOPTIONS: [env.PGOPTIONS, "-c lock_timeout=45s -c idle_in_transaction_session_timeout=90s"]
      .filter(Boolean)
      .join(" "),
    CI_POSTGRES_URL: value,
    RAKAZO_BOARD_POSTGRES_URL: value,
    DATABASE_URL: value,
    DATABASE_MIGRATION_URL: value,
    REALTIME_DATABASE_URL: value,
  };
}

function main([actor, op = "env", command, ...args]) {
  assert(
    isDeveloper(actor) && ["start", "env", "reset", "status", "run"].includes(op),
    "用法 pg.mjs 领取人代号 [start|env|reset|status|run 命令 参数...]",
  );
  if (op === "run") return run(actor, command, args, process.env);
  start();
  if (op === "status") {
    console.log(
      docker("inspect", "--format", "{{.Name}} {{.State.Status}} {{.Config.Image}}", name),
    );
    return;
  }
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
    await main(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode ||= 1;
  }
}
