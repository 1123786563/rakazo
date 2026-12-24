import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { accept } from "./inbox.mjs";
import { tx } from "./postgres.mjs";
import { goal, lockGoal, one, seed } from "./seed.mjs";

const input = {
  hours: 7 * 24,
  events: ["metadata", "recovery", "active", "duplicate", "metadata", "recovery"],
  cap: 100,
  concurrent: [60, 60],
  duplicate: [40, 40],
  pending: 60,
  probe: 60,
  estimate: 40,
  receiptsMicros: { work: 35, unknown: null, late: 50, probe: 60, overEstimate: 70, overCap: 120 },
};

async function withModel(run) {
  const requests = [];
  const server = createServer((req, res) => {
    const label = req.url.slice(1);
    requests.push(label);
    if (label === "lost") return res.destroy();
    res.end(JSON.stringify({ micros: input.receiptsMicros[label] ?? null }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const url = `http://127.0.0.1:${server.address().port}`;
    async function model(label, signal = AbortSignal.timeout(5000)) {
      const response = await fetch(`${url}/${label}`, {
        method: "POST",
        signal,
      });
      assert.equal(response.status, 200);
      return (await response.json()).micros;
    }
    return await run({ model, requests });
  } finally {
    await new Promise((resolve) => {
      server.close(resolve);
      server.closeAllConnections();
    });
  }
}

async function idle({ pool, actor, guarded, model, requests }) {
  const id = await goal(pool, actor);
  const start = requests.length;
  const wakes = [...Array(input.hours).fill("tick"), ...input.events];
  const arrivals = [];
  for (const [i, label] of wakes.entries()) {
    if (label !== "tick" && label !== "recovery") {
      const metadata = label === "metadata";
      arrivals.push(
        await tx(pool, async (c) =>
          accept(c, await lockGoal(c, id), {
            source: "a",
            key: metadata ? `sync-${i}` : "ask",
            kind: metadata ? "sync" : "question",
          }),
        ),
      );
    }
    const ready = await one(
      pool,
      "SELECT seq,kind FROM ao.inbox WHERE goal_id=$1 AND state='ready' ORDER BY seq LIMIT 1",
      [id],
    );
    if (!guarded || ready?.kind === "question") await model(label);
    if (ready)
      await pool.query("UPDATE ao.inbox SET state='applied' WHERE goal_id=$1 AND seq=$2", [
        id,
        ready.seq,
      ]);
  }
  assert.deepEqual(arrivals, ["ready", "ready", "duplicate", "ready"]);
  const { applied } = await one(
    pool,
    "SELECT count(*)::int AS applied FROM ao.inbox WHERE goal_id=$1 AND state='applied'",
    [id],
  );
  assert.equal(applied, 3);
  const received = requests.slice(start);
  assert.deepEqual(received, guarded ? ["active"] : wakes);
  const counts = Object.fromEntries(
    [...new Set(wakes)].map((k) => [k, received.filter((x) => x === k).length]),
  );
  return { applied, requests: counts };
}

async function windowFor(test) {
  const id = await goal(test.pool, test.actor);
  await test.pool.query(
    `INSERT INTO ao.budget_windows(goal_id,starts_at,ends_at,cap_micros)
    VALUES ($1,now(),now()+interval '1 day',$2)`,
    [id, input.cap],
  );
  return { ...test, id };
}

async function reserve({ pool, id, guarded }, key, upper, barrier) {
  if (!Number.isSafeInteger(upper) || upper <= 0) return false;
  return tx(pool, async (c) => {
    const read = () =>
      one(
        c,
        `SELECT pg_backend_pid() AS pid, starts_at::text,
       phase NOT IN ('budget','paused','stopped') AND (g.ends_at IS NULL OR clock_timestamp()<g.ends_at) AND cap_micros-spent_micros-held_micros >= $2 AS available
       FROM ao.budget_windows w JOIN ao.goals g ON g.id=w.goal_id
       WHERE w.goal_id=$1 AND starts_at <= clock_timestamp() AND clock_timestamp() < w.ends_at`,
        [id, upper],
      );
    const initial = await read();
    if (barrier) await barrier(initial.pid);
    if (guarded) await lockGoal(c, id);
    const current = guarded ? await read() : initial;
    if (!current?.available) return false;
    const inserted = await one(
      c,
      `INSERT INTO ao.reservations(goal_id,starts_at,call_id,upper_micros,state)
      VALUES ($1,$2,$3,$4,'held') ON CONFLICT (call_id) DO NOTHING RETURNING call_id`,
      [id, current.starts_at, `${id}:${key}`, upper],
    );
    if (!inserted) return false;
    const updated = await c.query(
      `UPDATE ao.budget_windows SET held_micros=held_micros+$3
      WHERE goal_id=$1 AND starts_at=$2`,
      [id, current.starts_at, upper],
    );
    assert.equal(updated.rowCount, 1);
    return true;
  });
}

async function dispatch({ model }, label, signal) {
  const cancelledBeforeSend = signal?.aborted;
  try {
    const actual = await model(label, signal);
    return { state: actual === null ? "unknown" : "settled", actual, outcome: "reply" };
  } catch (error) {
    if (cancelledBeforeSend && error.name === "AbortError")
      return { state: "released", outcome: "aborted" };
    if (error.cause?.code === "UND_ERR_SOCKET")
      return { state: "unknown", outcome: "disconnected" };
    throw error;
  }
}

async function record({ pool, id, guarded }, key, { state, actual = null }) {
  return tx(pool, async (c) => {
    const g = await lockGoal(c, id);
    const call = `${id}:${key}`;
    const prior = await one(
      c,
      `SELECT state,upper_micros,starts_at::text FROM ao.reservations WHERE goal_id=$1 AND call_id=$2 FOR UPDATE`,
      [id, call],
    );
    if (prior.state !== "held" && !(prior.state === "unknown" && state === "settled")) return false;
    const heldBefore = prior.state === "held" || guarded;
    const heldAfter = state === "unknown" && guarded;
    const release = heldBefore && !heldAfter ? prior.upper_micros : 0;
    await c.query("UPDATE ao.reservations SET state=$2,actual_micros=$3 WHERE call_id=$1", [
      call,
      state,
      actual,
    ]);
    const updated = await c.query(
      `UPDATE ao.budget_windows
      SET held_micros=held_micros-$3,spent_micros=spent_micros+$4 WHERE goal_id=$1 AND starts_at=$2`,
      [id, prior.starts_at, release, actual ?? 0],
    );
    assert.equal(updated.rowCount, 1);
    if (state !== "released") {
      const usage = await c.query(
        `INSERT INTO usage_records
        (id,"callId","spaceId","userId","botId","operationId",provider,model,"costUsd")
        VALUES ($1,$1,$2,$3,$4,$5,'fixture','local',$6::double precision/1000000)
        ON CONFLICT ("callId") DO UPDATE SET "costUsd"=excluded."costUsd"
        WHERE usage_records."costUsd" IS NULL AND usage_records."operationId"=excluded."operationId"`,
        [call, g.space_id, g.owner_id, g.bot_id, id, actual],
      );
      assert.equal(usage.rowCount, 1);
    }
    if (guarded && actual > Number(prior.upper_micros)) {
      await c.query("UPDATE ao.goals SET phase='budget' WHERE id=$1", [id]);
    }
    return true;
  });
}

async function inspect({ pool, id }) {
  const row = await one(
    pool,
    `SELECT held_micros::int held, spent_micros::int spent, phase='budget' paused,
      (SELECT array_agg(state ORDER BY call_id) FROM ao.reservations WHERE goal_id=$1) states,
      (SELECT count(*)::int FROM usage_records WHERE "operationId"=$1) receipts,
      (SELECT count(*)::int FROM usage_records WHERE "operationId"=$1 AND "costUsd" IS NULL) unknown,
      (SELECT round(coalesce(sum("costUsd"),0)*1000000)::int FROM usage_records WHERE "operationId"=$1) billed
    FROM ao.budget_windows JOIN ao.goals ON goal_id=id WHERE goal_id=$1`,
    [id],
  );
  assert.equal(row.billed, row.spent);
  delete row.billed;
  return row;
}

async function race(test, duplicate) {
  const w = await windowFor(test);
  const sessions = new Set();
  const gate = Promise.withResolvers();
  function barrier(pid) {
    sessions.add(pid);
    if (sessions.size === 2) gate.resolve();
    return gate.promise;
  }
  const amounts = duplicate ? input.duplicate : input.concurrent;
  let winners;
  try {
    winners = (
      await Promise.all(
        amounts.map(async (upper, i) => {
          const key = duplicate ? "same" : `job${i}`;
          return (await reserve(w, key, upper, barrier)) ? key : null;
        }),
      )
    ).filter(Boolean);
  } finally {
    gate.resolve();
  }
  assert.equal(sessions.size, 2);
  assert.equal(winners.length, duplicate || test.guarded ? 1 : 2);
  const peak = await inspect(w);
  assert.equal(peak.held, duplicate ? 40 : test.guarded ? 60 : 120);
  assert.deepEqual(
    peak.states,
    winners.map(() => "held"),
  );
  const start = test.requests.length;
  let settlements = 0;
  for (const key of winners) {
    const receipt = await dispatch(w, "work");
    const replay = await Promise.all([record(w, key, receipt), record(w, key, receipt)]);
    assert.deepEqual(replay.sort(), [false, true]);
    settlements += replay.filter(Boolean).length;
  }
  const posts = test.requests.length - start;
  assert.equal(posts, winners.length);
  const final = await inspect(w);
  assert.deepEqual(final, {
    held: 0,
    spent: posts * 35,
    paused: false,
    states: winners.map(() => "settled"),
    receipts: posts,
    unknown: 0,
  });
  return {
    sessions: sessions.size,
    peakHeld: peak.held,
    posts,
    settlements,
    repeatedSettlementsIgnored: posts * 2 - settlements,
    spent: final.spent,
    receipts: final.receipts,
  };
}

async function interrupted(test, fault) {
  const w = await windowFor(test);
  const start = test.requests.length;
  assert(await reserve(w, "call", input.pending));
  const receipt = await dispatch(w, fault, fault === "before" ? AbortSignal.abort() : undefined);
  assert.equal(
    receipt.outcome,
    { before: "aborted", lost: "disconnected", unknown: "reply" }[fault],
  );
  assert(await record(w, "call", receipt));
  if (fault === "before") {
    const final = await inspect(w);
    assert.deepEqual(final, {
      held: 0,
      spent: 0,
      paused: false,
      states: ["released"],
      receipts: 0,
      unknown: 0,
    });
    assert.equal(test.requests.length, start);
    return { posts: test.requests.length - start, ...final };
  }
  const pending = await inspect(w);
  assert.deepEqual(pending, {
    held: test.guarded ? 60 : 0,
    spent: 0,
    paused: false,
    states: ["unknown"],
    receipts: 1,
    unknown: 1,
  });
  assert.equal(await reserve(w, "call", input.pending), false);
  const admitted = await reserve(w, "probe", input.probe);
  assert.equal(admitted, !test.guarded);
  if (admitted) assert(await record(w, "probe", await dispatch(w, "probe")));
  const late = { state: "settled", actual: input.receiptsMicros.late };
  assert(await record(w, "call", late));
  assert.equal(await record(w, "call", late), false);
  const final = await inspect(w);
  assert.deepEqual(final, {
    held: 0,
    spent: test.guarded ? 50 : 110,
    paused: false,
    states: test.guarded ? ["settled"] : ["settled", "settled"],
    receipts: test.guarded ? 1 : 2,
    unknown: 0,
  });
  const posts = test.requests.slice(start);
  assert.deepEqual(posts, test.guarded ? [fault] : [fault, "probe"]);
  const afterLate = await reserve(w, "afterLate", input.cap - late.actual);
  assert.equal(afterLate, test.guarded);
  if (afterLate) assert(await record(w, "afterLate", { state: "released" }));
  return {
    posts: posts.length,
    pendingHeld: pending.held,
    nullCosts: pending.unknown,
    admitted,
    afterLate,
    finalHeld: final.held,
    spent: final.spent,
    receipts: final.receipts,
  };
}

async function overrun(test, label) {
  const w = await windowFor(test);
  assert.equal(await reserve(w, "unbounded", null), false);
  assert(await reserve(w, "call", input.estimate));
  assert(await record(w, "call", await dispatch(w, label)));
  const final = await inspect(w);
  assert.deepEqual(final, {
    held: 0,
    spent: input.receiptsMicros[label],
    paused: test.guarded,
    states: ["settled"],
    receipts: 1,
    unknown: 0,
  });
  const next = await reserve(w, "next", 1);
  assert.equal(next, !test.guarded && label === "overEstimate");
  if (next) assert(await record(w, "next", { state: "released" }));
  return { spent: final.spent, receipts: final.receipts, paused: final.paused, next };
}

export async function budget(h) {
  return withModel(async (fixture) => {
    const trials = [];
    for (let round = 1; round <= 5; round++) {
      const rows = [];
      for (const arm of round % 2 ? ["A", "B"] : ["B", "A"]) {
        const test = { ...fixture, pool: h.pool, actor: await seed(h.pool), guarded: arm === "B" };
        rows.push({
          arm,
          idle: await idle(test),
          concurrent: await race(test, false),
          duplicate: await race(test, true),
          before: await interrupted(test, "before"),
          lost: await interrupted(test, "lost"),
          unknown: await interrupted(test, "unknown"),
          overEstimate: await overrun(test, "overEstimate"),
          overCap: await overrun(test, "overCap"),
        });
      }
      trials.push({ round, rows });
    }
    return { input, trials };
  });
}
