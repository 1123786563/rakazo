import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { tx } from "./postgres.mjs";
import { withReceiver } from "./receiver.mjs";
import { goal, one, seed } from "./seed.mjs";
import { workspace } from "./workspace.mjs";

const { stableJsonValue, toolEffectIdempotencyKey } = await workspace(
  "@rakazo/core/node/approval-effect-key",
);

const inputs = {
  outbox: { recipient: "owner", body: "Report ready" },
  tool: { recipient: "archive", body: "Save report" },
};
const changes = [{ body: "Revised" }, { recipient: "someone-else" }];
const hash = (input) => createHash("sha256").update(stableJsonValue(input)).digest("hex");

async function write(db, sql, args) {
  assert.equal((await db.query(sql, args)).rowCount, 1);
}

async function startRun(pool, id, stage) {
  return tx(pool, async (c) => {
    if (stage === "initial") {
      await write(
        c,
        `INSERT INTO tasks(id,"spaceId","botId","threadId","userId",prompt,status,"updatedAt")
        SELECT id,space_id,bot_id,thread_id,owner_id,'Lab','running',now() FROM ao.goals WHERE id=$1`,
        [id],
      );
    } else {
      await write(
        c,
        `UPDATE runs SET status='failed',"completedAt"=now(),"updatedAt"=now()
        WHERE "taskId"=$1 AND status='running'`,
        [id],
      );
      await write(c, "UPDATE ao.batches SET state='aborted' WHERE goal_id=$1 AND state='open'", [
        id,
      ]);
    }
    const run = `${id}:${stage}`;
    await write(
      c,
      `INSERT INTO runs(id,"taskId","spaceId","botId","threadId","userId",status,trigger,"updatedAt")
      SELECT $2,id,space_id,bot_id,thread_id,owner_id,'running','manual',now() FROM ao.goals WHERE id=$1`,
      [id, run],
    );
    await write(
      c,
      `INSERT INTO ao.batches(goal_id,batch_id,run_id,generation,state)
      VALUES($1,$2,$3,1,'open')`,
      [id, stage, run],
    );
    return run;
  });
}

async function prepare(pool, id, kind) {
  const sql =
    kind === "tool"
      ? `INSERT INTO ao.actions(goal_id,action_id,batch_id,request_hash,grant_epoch,connection_version,expires_at,state)
       VALUES($1,'save','initial',$2,1,1,now()+interval '1 hour','approved')`
      : `INSERT INTO ao.outbox(goal_id,delivery_key,recipient_key,channel,body_ref,payload_hash,not_before,state,generation,grant_epoch)
       VALUES($1,'report','owner','lab','private:report',$2,now(),'pending',1,1)`;
  await write(pool, sql, [id, hash(inputs[kind])]);
}

async function readBoundIntent(pool, id, kind) {
  const sql =
    kind === "tool"
      ? `SELECT action_id AS operation,request_hash AS digest,state,attempt::int,receipt_ref FROM ao.actions
       WHERE goal_id=$1 AND action_id='save'`
      : `SELECT delivery_key AS operation,payload_hash AS digest,state,attempt::int,receipt_ref FROM ao.outbox
       WHERE goal_id=$1 AND delivery_key='report' AND recipient_key='owner' AND channel='lab'`;
  const { rows } = await pool.query(sql, [id]);
  assert.equal(rows.length, 1);
  return rows[0];
}

async function claim(pool, id, kind, run, intent) {
  if (kind === "outbox") {
    return write(
      pool,
      `UPDATE ao.outbox SET state='sending',attempt=attempt+1,lease_until=now()+interval '1 hour'
      WHERE goal_id=$1 AND delivery_key='report' AND recipient_key='owner' AND channel='lab' AND payload_hash=$2 AND attempt=$3 AND state IN ('pending','uncertain')`,
      [id, intent.digest, intent.attempt],
    );
  }
  await tx(pool, async (c) => {
    const effect = `${run}:effect`;
    const key = toolEffectIdempotencyKey(run, intent.operation, inputs.tool);
    await write(
      c,
      `INSERT INTO external_effects(id,"spaceId","runId",kind,"idempotencyKey",status,request,"updatedAt")
       SELECT $4,"spaceId",id,'save',$2,'executing',$3,now() FROM runs WHERE id=$1 AND status='running'`,
      [run, key, inputs.tool, effect],
    );
    await write(
      c,
      `UPDATE ao.actions SET effect_id=$5,batch_id=b.batch_id,state='sending',attempt=attempt+1
       FROM ao.batches b WHERE ao.actions.goal_id=$1 AND b.goal_id=$1 AND b.run_id=$2 AND b.state='open'
       AND action_id='save' AND request_hash=$3 AND attempt=$4 AND ao.actions.state IN ('approved','uncertain')`,
      [id, run, intent.digest, intent.attempt, effect],
    );
  });
}

async function reconcileReceipt(pool, id, kind, attempt, receipt) {
  const sql =
    kind === "tool"
      ? `UPDATE ao.actions SET state='confirmed',receipt_ref=$3
   WHERE goal_id=$1 AND action_id='save' AND attempt=$2 AND state='uncertain'`
      : `UPDATE ao.outbox SET state='accepted',receipt_ref=$3
   WHERE goal_id=$1 AND delivery_key='report' AND recipient_key='owner' AND channel='lab'
     AND attempt=$2 AND state='uncertain'`;
  await write(pool, sql, [id, attempt, receipt]);
}

async function finishSend(pool, id, kind, attempt, receipt) {
  if (kind === "outbox") {
    return write(
      pool,
      `UPDATE ao.outbox SET state=CASE WHEN $3::text IS NULL THEN 'uncertain' ELSE 'accepted' END,
      receipt_ref=$3,lease_until=NULL WHERE goal_id=$1 AND delivery_key='report' AND recipient_key='owner' AND channel='lab' AND attempt=$2 AND state='sending'
      AND ($3::text IS NOT NULL OR lease_until<=clock_timestamp())`,
      [id, attempt, receipt],
    );
  }
  await tx(pool, async (c) => {
    const action = await one(
      c,
      `UPDATE ao.actions SET state=CASE WHEN $3::text IS NULL THEN 'uncertain' ELSE 'confirmed' END,
      receipt_ref=$3 WHERE goal_id=$1 AND action_id='save' AND attempt=$2 AND state='sending' RETURNING effect_id`,
      [id, attempt, receipt],
    );
    assert.ok(action);

    await write(
      c,
      `UPDATE external_effects SET status=$2,result=$3,"updatedAt"=now()
        WHERE id=$1 AND status='executing'`,
      [action.effect_id, receipt ? "completed" : "uncertain", { receipt }],
    );
  });
}

async function dispatch(pool, id, { kind, variant, capability, exchange }, run, input) {
  const intent = await readBoundIntent(pool, id, kind);
  if (intent.digest !== hash(input)) return "conflict";
  if (["accepted", "confirmed", "sending"].includes(intent.state)) return intent.state;
  const key =
    variant === "A"
      ? toolEffectIdempotencyKey(run, intent.operation, input)
      : `${id}:${kind}:${intent.operation}`;
  const reconcile = intent.state === "uncertain" && variant === "B";
  const lookup = reconcile && capability === "lookup";
  if (reconcile && !lookup && capability !== "idempotent") return "uncertain";
  if (!lookup) await claim(pool, id, kind, run, intent);
  const result = await exchange(run, key, lookup ? undefined : input);
  if (lookup && !result) return "uncertain";
  assert.equal(result.key, key);
  assert.equal(hash(result.input), intent.digest);
  assert.equal(result.status, kind === "tool" ? "applied" : "accepted");
  if (lookup) await reconcileReceipt(pool, id, kind, intent.attempt, result.receipt);
  else await finishSend(pool, id, kind, intent.attempt + 1, result.receipt);
  return "recorded";
}

async function exercise(pool, scenario, remote) {
  const { variant, capability, loss, kind } = scenario;
  const { posts, lookups, effects, exchange } = remote;
  const input = inputs[kind];
  const id = await goal(pool, await seed(pool));
  const first = await startRun(pool, id, "initial");
  await prepare(pool, id, kind);
  const send = (run, request) =>
    dispatch(pool, id, { kind, variant, capability, exchange }, run, request);
  const failure = await send(first, input).catch((error) => error.code);
  assert.equal(failure, "ECONNRESET");
  assert.deepEqual(
    posts.map((p) => p.run),
    [first],
  );
  const initialEffects = effects.length;
  assert.equal(initialEffects, Number(loss === "after"));
  const operation = kind === "tool" ? "save" : "report";
  assert.deepEqual(await readBoundIntent(pool, id, kind), {
    operation,
    digest: hash(input),
    state: "sending",
    attempt: 1,
    receipt_ref: null,
  });

  const second = await startRun(pool, id, "recovery");
  if (kind === "outbox") {
    await write(
      pool,
      `UPDATE ao.outbox SET lease_until=clock_timestamp()-interval '1 second'
      WHERE goal_id=$1 AND state='sending' AND lease_until>clock_timestamp()`,
      [id],
    );
  }
  await finishSend(pool, id, kind, 1, null);
  assert.equal((await readBoundIntent(pool, id, kind)).state, "uncertain");
  let conflicts = 0;
  for (const change of changes) {
    assert.equal(await send(second, { ...input, ...change }), "conflict");
    conflicts++;
  }
  assert.equal(posts.length, 1);
  assert.equal(lookups.length, 0);
  const outcome = await send(second, input);
  const retry = variant === "A" || capability === "idempotent";
  const lookup = variant === "B" && capability === "lookup";
  const resolved = retry || (lookup && loss === "after");
  const success = kind === "outbox" ? "accepted" : "confirmed";
  assert.equal(outcome, resolved ? "recorded" : "uncertain");
  if (resolved) assert.equal(await send(second, input), success);
  const final = await readBoundIntent(pool, id, kind);
  assert.deepEqual(
    posts.map((p) => p.run),
    retry ? [first, second] : [first],
  );
  assert.deepEqual(
    lookups.map((p) => p.run),
    lookup ? [second] : [],
  );
  for (const post of posts) assert.deepEqual(post.input, input);
  const keys = new Set([...posts, ...lookups].map((p) => p.key)).size;
  assert.equal(keys, variant === "A" ? 2 : 1);
  assert.equal(
    effects.length,
    variant === "A" ? initialEffects + 1 : Number(retry || loss === "after"),
  );
  assert.deepEqual(final, {
    operation,
    digest: hash(input),
    state: resolved ? success : "uncertain",
    attempt: posts.length,
    receipt_ref: resolved ? effects.at(-1).receipt : null,
  });
  const result = {
    failure,
    initialEffects,
    posts: posts.length,
    lookups: lookups.length,
    keys,
    effects: effects.length,
    conflicts,
    state: final.state,
    receipt: final.receipt_ref,
    attempts: final.attempt,
  };
  if (kind === "tool") {
    const { rows } = await pool.query(
      `SELECT e.status,e.id=a.effect_id AS linked FROM external_effects e
      JOIN runs r ON e."runId"=r.id JOIN ao.actions a ON a.goal_id=r."taskId"
      WHERE a.goal_id=$1 ORDER BY (e."runId"=$2) DESC`,
      [id, first],
    );
    assert.deepEqual(
      rows,
      variant === "A"
        ? [
            { status: "uncertain", linked: false },
            { status: "completed", linked: true },
          ]
        : [{ status: "uncertain", linked: true }],
    );
    result.toolEffects = rows;
  }
  return result;
}

export async function delivery({ pool }) {
  const trials = [];
  for (let round = 1; round <= 5; round++) {
    const order = round % 2 ? "AB" : "BA";
    for (const variant of order) {
      const observations = {};
      for (const kind of ["outbox", "tool"]) {
        for (const capability of kind === "tool" ? ["lookup"] : ["idempotent", "lookup", "none"]) {
          for (const loss of ["after", "before"]) {
            const scenario = { variant, capability, loss, kind };
            observations[`${kind}.${capability}.${loss}`] = await withReceiver(scenario, (remote) =>
              exercise(pool, scenario, remote),
            );
          }
        }
      }
      trials.push({ round, variant, observations });
    }
  }
  return {
    inputs,
    changes,
    variants: {
      A: "blind retry with new Run key",
      B: "stable operation, capability-aware recovery",
    },
    trials,
  };
}
