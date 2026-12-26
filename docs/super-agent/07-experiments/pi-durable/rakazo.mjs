import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { claim, deliver, execute, finish, receive, work } from "../../always-on/lab/engine.mjs";
import { Pool, run } from "../../always-on/lab/postgres.mjs";
import { recover, state } from "../../always-on/lab/recovery.mjs";
import { goal, one, seed } from "../../always-on/lab/seed.mjs";
import { privateUrl, withLab } from "./database.mjs";

const [, , suite, output] = process.argv;
const points = ["receiving", "accepted", "progress", "closing", "closed"];
const rounds = 3;
const event = { source: "a", key: "request" };

async function fault(id, arm, point) {
  const pool = new Pool({ connectionString: privateUrl(), max: 1 });
  const kill = () => process.kill(process.pid, "SIGKILL");
  const ok = arm === "guard";
  const { job } = await receive(pool, id, event, {
    protect: ok || point !== "accepted",
    precommit: point === "receiving" ? kill : undefined,
  });
  if (point === "accepted") kill();
  const progress = await work(pool, await claim(pool, job), ok || point !== "progress");
  if (point === "progress") kill();
  await finish(pool, progress, {
    split: !ok && point === "closing",
    protect: ok || point !== "closed",
    precommit: ok && point === "closing" ? kill : undefined,
  });
  if (point === "closing" || point === "closed") kill();
  throw Error("missed fault");
}

async function interrupt(h, id, arm, point) {
  const child = spawnSync(
    process.execPath,
    [fileURLToPath(import.meta.url), "fault", id, arm, point],
    {
      timeout: 20000,
      encoding: "utf8",
      env: { PATH: process.env.PATH, TZ: "UTC", DATABASE_URL: h.url },
    },
  );
  assert.equal(
    child.signal,
    "SIGKILL",
    String(child.stderr).replaceAll(h.url, "[lab]").slice(0, 400),
  );
  assert(!child.error);
  return { arm, point, signal: child.signal, before: await state(h.pool, id) };
}

function check(t) {
  const { arm, point, before, after } = t;
  if (point === "receiving") assert.equal(before.received + before.backups, 0);
  if (arm === "guard" || point === "receiving") {
    for (const key of ["received", "applied", "observations", "messages", "accepted", "terminal"])
      assert.equal(after[key], 1);
    assert.equal(after.phase, "idle");
    assert.equal(after.checkpoint, 2);
    if (point !== "receiving") assert.equal(before.backups, 1);
    if (["progress", "closing"].includes(point)) assert.equal(after.fence, 2);
  } else if (point === "progress") {
    assert.equal(after.observations, 2);
    assert.equal(after.accepted, 1);
  } else assert.equal(after.accepted, 0);
  assert.equal(after.backups, 0);
}

async function wall(h) {
  const actor = await seed(h.pool);
  const start = (await one(h.pool, "SELECT clock_timestamp()::text AS t")).t;
  const now = async () =>
    (
      await one(
        h.pool,
        "SELECT floor(1000*extract(epoch FROM clock_timestamp()-$1::timestamptz))::int AS ms",
        [start],
      )
    ).ms;
  const trials = new Map();
  for (let round = 1; round <= rounds; round++) {
    for (const point of points.slice(1)) {
      const id = await goal(h.pool, actor);
      const startMs = await now();
      const record = await interrupt(h, id, "guard", point);
      const { task, due, expiry } = await one(
        h.pool,
        `SELECT j.task_identifier AS task,
        floor(1000*extract(epoch FROM j.run_at-$2::timestamptz))::int AS due,
        floor(1000*extract(epoch FROM r."leaseExpiresAt"-$2::timestamptz))::int AS expiry
        FROM graphile_worker.jobs j JOIN ao.batches b ON j.key LIKE 'goal.%:'||b.batch_id||':%'
        JOIN runs r ON r.id=b.run_id WHERE b.goal_id=$1`,
        [id, start],
      );
      assert(due - startMs >= 330000);
      if (["progress", "closing"].includes(point))
        assert(expiry - startMs >= 300000 && expiry < due);
      trials.set(id, { round, ...record, startMs, task, due, expiry });
    }
  }
  const ready = Promise.withResolvers();
  let remaining = trials.size;
  function on(task, fn) {
    return async (job) => {
      try {
        const t = trials.get(job.id);
        assert(t && t.task === task && t.fired === undefined);
        t.fired = await now();
        assert(t.fired >= t.due);
        assert(await fn(h.pool, job));
        t.finished = await now();
        if (--remaining === 0) ready.resolve();
      } catch (e) {
        ready.reject(e);
        throw e;
      }
    };
  }
  const worker = await run({
    connectionString: h.url,
    concurrency: 1,
    noHandleSignals: true,
    taskList: {
      "goal.recover": on("goal.recover", execute),
      "goal.deliver": on("goal.deliver", deliver),
    },
  });
  const timer = setTimeout(() => ready.reject(Error("backup timeout")), 430000);
  try {
    await ready.promise;
  } finally {
    clearTimeout(timer);
    await worker.stop();
  }
  for (const [id, t] of trials) {
    t.after = await state(h.pool, id);
    check(t);
  }
  return { mode: "unaltered_clock", trials: [...trials.values()] };
}

async function quick(h) {
  const actor = await seed(h.pool);
  const trials = [];
  for (let round = 1; round <= rounds; round++)
    for (const point of points)
      for (const arm of round % 2 ? ["guard", "split"] : ["split", "guard"]) {
        const id = await goal(h.pool, actor);
        const t = { round, ...(await interrupt(h, id, arm, point)) };
        if (point === "receiving") {
          const { job } = await receive(h.pool, id, event);
          assert(await execute(h.pool, job));
        }
        t.recovery = await recover(h, id);
        t.after = await state(h.pool, id);
        check(t);
        trials.push(t);
      }
  const { product } = await import("../../always-on/lab/product.mjs");
  const { delivery } = await import("../../always-on/lab/delivery.mjs");
  const { approval } = await import("../../always-on/lab/approval.mjs");
  return {
    mode: "expired_in_test",
    trials,
    product: await product(h),
    delivery: await delivery(h),
    approval: await approval(h),
  };
}

if (suite === "fault") await fault(output, process.argv[4], process.argv[5]);
else {
  assert(["wall", "quick", "paired", "twice"].includes(suite));
  try {
    const experiment =
      suite === "quick"
        ? quick
        : suite === "wall"
          ? wall
          : suite === "twice"
            ? (await import("./twice.mjs")).twice
            : (await import("./paired.mjs")).paired;
    const data = await withLab(experiment);
    writeFileSync(join(output, `${suite}.json`), `${JSON.stringify(data, null, 2)}\n`, {
      flag: "wx",
    });
    console.log(suite, data.environment, "cases", data.trials.length);
  } catch (e) {
    console.error(
      String(e.stack)
        .replace(/postgres(?:ql)?:\/\/\S+/gi, "[private]")
        .slice(0, 1300),
    );
    process.exitCode = 1;
  }
}
