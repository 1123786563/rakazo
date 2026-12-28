import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { root } from "../plan.mjs";
import { expansion, initialMembers } from "../team.mjs";
import {
  defaultPgJobs,
  isBulkRun,
  releaseRunSlots,
  releaseTestSlot,
  reserveRunSlots,
  reserveTestSlot,
  validateDatabase,
} from "./pg.mjs";

const { Client } = createRequire(join(root, "packages/db/package.json"))("pg");
const actors = [...initialMembers().keys(), ...expansion.keys(), "F", "J", "dev-next", "Dev-next"];
const wrapper = join(import.meta.dirname, "pg.mjs");
const instance = () =>
  execFileSync("docker", ["inspect", "--format", "{{.Id}}", "rakazo-always-on-pg"], {
    encoding: "utf8",
  }).trim();

async function checkCapacity(url, next) {
  const holders = [new Client({ connectionString: url }), new Client({ connectionString: url })];
  try {
    for (const [index, client] of holders.entries()) {
      await client.connect();
      assert.equal(await reserveTestSlot(client, 2), index + 1);
    }
    const pending = reserveTestSlot(next, 2);
    // The waiter must not borrow a third slot, or get stuck behind the long first job.
    const [first, second] = holders;
    const queued = () =>
      first.query(
        "SELECT objid FROM pg_locks WHERE pid = $1 AND locktype = 'advisory' AND granted",
        [next.processID],
      );
    let locks = await queued();
    for (let attempt = 0; !locks.rowCount && attempt < 100; attempt++) {
      await delay(20);
      locks = await queued();
    }
    assert.deepEqual(locks.rows, [{ objid: 0 }]);
    await releaseTestSlot(second, 2);
    assert.equal(await Promise.race([pending, delay(3000, null, { ref: false })]), 2);
    await releaseTestSlot(next, 2);
    assert.equal(await reserveTestSlot(second, 2), 2);
  } finally {
    await Promise.all(holders.map((client) => client.end()));
  }
  assert.equal(await reserveTestSlot(next, 2), 1);
  await releaseTestSlot(next, 1);
}

async function checkBulkCapacity() {
  const namespace = randomUUID().replaceAll("-", "");
  const test = `probe_${namespace}_test`;
  const bulk = `probe_${namespace}_bulk`;
  const queues = {
    test: { pool: test, topic: test, activity: "验证" },
    bulk: { pool: bulk, topic: bulk, activity: "批量验证" },
  };
  const jobs = defaultPgJobs;
  assert.equal(jobs, "15");
  for (const [command, args, env, limit, expected] of [
    ["/tmp/load-faults.sh", [], {}, jobs, true],
    ["node", ["/tmp/sweep.mjs"], {}, jobs, true],
    ["/bin/bash", ["/tmp/mutation.sh", "--normal"], {}, jobs, true],
    ["bash", ["-c", "/tmp/fault.sh"], {}, jobs, false],
    ["node", ["board.mjs", "review-local", "faults"], {}, jobs, false],
    ["pnpm", ["test:integration", "--spec=faults"], {}, jobs, false],
    ["pnpm", ["test:integration"], {}, jobs, true],
    ["pnpm", ["test:integration", "--spec=goals/answer-crash.postgres"], {}, jobs, true],
    ["pnpm", ["test:integration", "--spec=goals/answer.postgres.test.ts"], {}, jobs, false],
    [
      "/opt/pnpm",
      ["test:integration", "--spec=goals/grants.postgres", "--spec=rollback.postgres"],
      {},
      jobs,
      true,
    ],
    ["pnpm", ["test:integration", "--spec=packages/adapters/src/goals/takeover"], {}, jobs, true],
    [
      "pnpm",
      ["test:integration", "--spec=packages/testkit/src/goals/takeover.postgres.test.ts"],
      {},
      jobs,
      true,
    ],
    ["pnpm", ["run", "test:integration", "--spec=goals/answer-crash.postgres"], {}, jobs, true],
    ["pnpm", ["run", "test:integration", "--spec=goals/answer.postgres"], {}, jobs, false],
    [
      "pnpm",
      ["run", "test:integration", "--spec=goals/rollback.postgres"],
      { RAKAZO_BOARD_PG_BULK: "1" },
      "9",
      false,
    ],
    ["pnpm", ["run", "test:integration", "--spec="], {}, jobs, true],
    ["pnpm", ["run", "test:unit", "--spec=rollback"], {}, jobs, false],
    ["node", ["board.mjs", "accept", "B", "TASK-0198"], {}, jobs, true],
    ["pnpm", ["test:integration", "--spec=goals/stopped.postgres.test.ts"], {}, "12", false],
    ["pnpm", ["test:unit", "--spec=answer-crash"], {}, jobs, false],
    ["node", ["/p/board.mjs", "verify", "C35"], {}, jobs, true],
    ["node", ["board.mjs", "verify", "TASK-0165"], {}, jobs, true],
    ["node", ["board.mjs", "submit", "E", "E35", "3"], {}, jobs, true],
    ["node", ["board.mjs", "review-local", "review-X0198-r2", "X0198"], {}, jobs, true],
    ["node", ["board.mjs", "review-local", "C35", "D35"], {}, jobs, false],
    ["node", ["board.mjs", "history", "C35"], {}, jobs, false],
    ["node", ["board.mjs", "verify", "C35"], {}, "0", false],
    ["node", ["custom.mjs"], { RAKAZO_BOARD_PG_BULK: "1" }, jobs, true],
    ["node", ["fault.mjs"], { RAKAZO_BOARD_PG_BULK: "1" }, "0", false],
    ["node", ["fault.mjs"], {}, "2", false],
  ]) {
    assert.equal(isBulkRun(command, args, env, limit), expected);
  }

  const clients = Array.from(
    { length: Number(jobs) + 4 },
    () =>
      new Client({
        host: "127.0.0.1",
        port: 5541,
        database: "postgres",
        user: "rakazo",
        password: "rakazo",
        connectionTimeoutMillis: 2000,
      }),
  );
  const [observer, ...workers] = clients;
  const pending = new Set();
  const within = async (promise) => {
    const timer = new AbortController();
    try {
      return await Promise.race([
        promise,
        delay(5000, undefined, { signal: timer.signal }).then(() => {
          assert.fail("排队探针超时");
        }),
      ]);
    } finally {
      timer.abort();
    }
  };
  const start = (index, bulk, signal) => {
    const client = workers[index];
    const run = reserveRunSlots(
      client,
      Number(jobs),
      bulk,
      signal,
      (_, action) => action(),
      queues,
    );
    pending.add(run);
    run.then(
      () => pending.delete(run),
      () => pending.delete(run),
    );
    return run;
  };
  const release = (index, slots) => releaseRunSlots(workers[index], slots, queues);
  const locks = (index) =>
    observer.query(
      "SELECT classid, objid, granted FROM pg_locks WHERE pid = $1 AND locktype = 'advisory' ORDER BY classid, objid",
      [workers[index].processID],
    );
  const gate = async (index, queue, permit) => {
    const {
      rows: [key],
    } = await observer.query("SELECT hashtext($1)::oid AS classid", [queue.pool]);
    const expected = [{ classid: key.classid, objid: 0, granted: true }];
    if (permit) {
      const {
        rows: [bulkKey],
      } = await observer.query("SELECT hashtext($1)::oid AS classid", [queues.bulk.pool]);
      expected.push({ classid: bulkKey.classid, objid: permit, granted: true });
      expected.sort((left, right) => left.classid - right.classid);
    }
    for (let attempt = 0; attempt < 100; attempt++) {
      const { rows } = await locks(index);
      if (rows.length === expected.length) {
        assert.deepEqual(rows, expected);
        return;
      }
      await delay(20);
    }
    assert.fail("未进入预期队列");
  };

  try {
    await Promise.all(clients.map((client) => client.connect()));
    const running = [];
    for (let index = 0; index < 3; index++) {
      running.push(await within(start(index, true)));
    }
    assert.deepEqual(
      running,
      [1, 2, 3].map((slot) => ({ slot, bulkSlot: slot })),
    );

    const interrupt = new AbortController();
    const interrupted = start(3, true, interrupt.signal);
    await gate(3, queues.bulk);
    const normal1 = await within(start(4, false));
    const normal2 = await within(start(5, false));
    assert.equal(normal1.slot, 4);
    assert.equal(normal2.slot, 5);
    const extra = [];
    for (let index = 8; index < workers.length; index++) {
      const slots = await within(start(index, false));
      assert.equal(slots.slot, index - 2);
      extra.push([index, slots]);
    }
    const nextNormal = start(6, false);
    await gate(6, queues.test);

    const rejected = assert.rejects(interrupted, { name: "AbortError" });
    interrupt.abort();
    await within(rejected);
    const interruptedPid = workers[3].processID;
    await workers[3].end();
    const nextBulk = start(7, true);
    await gate(7, queues.bulk);
    await release(0, running[0]);
    const resumedNormal = await within(nextNormal);
    assert.equal(resumedNormal.slot, 1);
    await gate(7, queues.test, 1);
    await release(6, resumedNormal);
    const resumedBulk = await within(nextBulk);
    assert.deepEqual(resumedBulk, { slot: 1, bulkSlot: 1 });
    await release(7, resumedBulk);
    const { rows } = await observer.query(
      "SELECT 1 FROM pg_locks WHERE pid = $1 AND locktype = 'advisory'",
      [interruptedPid],
    );
    assert.deepEqual(rows, []);
    for (const [index, slots] of extra) await release(index, slots);
    await release(4, normal1);
    await release(5, normal2);
    await release(1, running[1]);
    await release(2, running[2]);
  } finally {
    await Promise.all(clients.map((client) => client.end()));
    await Promise.allSettled(pending);
  }
  console.log("PostgreSQL bulk and global capacity, notification and interruption passed");
}

async function probe(dir, index, env) {
  const url = validateDatabase(env.CI_POSTGRES_URL, actors[index]);
  assert.equal(env.RAKAZO_BOARD_POSTGRES_URL, url);
  const db = new URL(url).pathname.slice(1);
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    await client.query("CREATE TABLE sample(value integer)");
    await client.query("INSERT INTO sample VALUES ($1)", [index]);
    writeFileSync(join(dir, String(index)), db);
    for (let i = 0; i < 300 && !existsSync(join(dir, "go")); i++) await delay(100);
    assert(existsSync(join(dir, "go")), "未同时到达屏障");
    const result = await client.query("SELECT value FROM sample");
    assert.deepEqual(result.rows, [{ value: index }]);
    if (index === 0) await checkCapacity(url, client);
  } finally {
    await client.end();
  }
  const admin = new Client({ connectionString: new URL("/postgres", url).href });
  await admin.connect();
  try {
    const copy = db + "_" + randomUUID().replaceAll("-", "");
    await admin.query('CREATE DATABASE "' + copy + '" TEMPLATE "' + db + '"');
  } finally {
    await admin.end();
  }
  if (index === actors.length - 1) process.exitCode = 9;
}

async function main() {
  const dir = mkdtempSync(join(tmpdir(), "ao-pg-"));
  try {
    execFileSync(process.execPath, [wrapper, "A", "status"]);
    const before = instance();
    const runs = actors.map(async (actor, index) => {
      try {
        // This isolation probe needs all actors to reach the same barrier before any can exit.
        await promisify(execFile)(
          process.execPath,
          [wrapper, actor, "run", process.execPath, import.meta.filename, dir, String(index)],
          { env: { ...process.env, RAKAZO_BOARD_PG_JOBS: "0" } },
        );
        return 0;
      } catch (error) {
        if (index === actors.length - 1 && error.code === 9) return 9;
        throw error;
      }
    });
    const all = Promise.allSettled(runs);
    for (let i = 0; i < 250 && readdirSync(dir).length < actors.length; i++) await delay(100);
    const databases = readdirSync(dir).map((f) => readFileSync(join(dir, f), "utf8"));
    writeFileSync(join(dir, "go"), "");
    const outcome = await all;
    for (const result of outcome) if (result.status === "rejected") throw result.reason;
    assert.equal(new Set(databases).size, actors.length);
    assert.equal(before, instance());
    for (const db of databases) {
      assert.equal(db.length, 41);
      assert(/^rakazo_[a-z0-9]+_[a-f0-9]+$/.test(db));
    }
    const query =
      "SELECT count(*) FROM pg_database WHERE left(datname,41) IN (" +
      databases.map((db) => "'" + db + "'").join(",") +
      ")";
    const psql = (sql) =>
      execFileSync(
        "docker",
        ["exec", "rakazo-always-on-pg", "psql", "-U", "rakazo", "-d", "postgres", "-tAc", sql],
        { encoding: "utf8" },
      ).trim();
    const retained = Number(psql(query));
    assert.equal(retained, 0);
    console.log(
      JSON.stringify(
        {
          node: process.version,
          platform: process.platform,
          arch: process.arch,
          postgres: psql("SHOW server_version"),
          sameContainer: true,
          actors,
          distinct: databases.length,
          isolatedRows: outcome.length,
          exit: outcome.map((r) => r.value),
          retained,
        },
        null,
        2,
      ),
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

if (process.argv[2] === "--bulk-capacity") await checkBulkCapacity();
else if (process.argv[2] === "--capacity") {
  const url = validateDatabase(process.env.CI_POSTGRES_URL);
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    await checkCapacity(url, client);
    console.log("PostgreSQL capacity and slot reuse passed");
  } finally {
    await client.end();
  }
} else if (process.argv[2]) await probe(process.argv[2], Number(process.argv[3]), process.env);
else await main();
