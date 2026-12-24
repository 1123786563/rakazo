import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createDb } from "../../../../packages/db/src/database/client.ts";
import { asSystem } from "../../../../packages/db/src/database/row-security.ts";
import {
  answerRunInput,
  pauseRunForInput,
} from "../../../../packages/db/src/threads/thread-ask.ts";
import { claim, deliver, execute, finish, receive, work } from "./engine.mjs";
import { isolated, repo, runOnce, tx } from "./postgres.mjs";
import { withReceiver } from "./receiver.mjs";
import { install } from "./role.mjs";
import { goal, lockGoal, one, seed, stamp } from "./seed.mjs";

const first = { source: "stock", key: "quote:1", version: 1, value: 100 };
const newer = { source: "stock", key: "quote:2", version: 2, value: 105 };
const request = { recipient: "room-a", version: 1, value: 100 };

function exposeAnswer(temp) {
  const db = join(repo, "packages/db");
  const path = "threads/thread-ask.ts";
  const source = readFileSync(join(db, "src", path), "utf8");
  mkdirSync(join(temp, "threads"));
  symlinkSync(join(db, "node_modules"), join(temp, "node_modules"), "dir");
  for (const folder of ["", "threads"]) {
    const from = join(db, "src", folder);
    for (const entry of readdirSync(from)) {
      const dest = join(folder, entry);
      if (dest !== "threads" && dest !== path) symlinkSync(join(from, entry), join(temp, dest));
    }
  }
  const file = join(temp, path);
  writeFileSync(file, `${source}\nexport { commitAnswerRunInput };\n`);
  return {
    file: pathToFileURL(file).href,
    sourceSha256: createHash("sha256").update(source).digest("hex"),
  };
}

async function pause(prisma, pool, actor, id) {
  const { job } = await receive(pool, id, first);
  const lease = await work(pool, await claim(pool, job));
  assert.equal((await receive(pool, id, first)).state, "duplicate");
  const scope = { spaceId: actor.space, threadId: actor.thread, runId: job.run };
  const effect = `${id}-out`;
  const blocks = [
    {
      kind: "ask",
      text: "Share quote 1?",
      status: "pending",
      approvalEffectId: effect,
      actions: [
        { id: "allow", label: "Allow" },
        { id: "deny", label: "Deny" },
      ],
    },
  ];
  const result = await pauseRunForInput(prisma, {
    ...scope,
    botId: actor.bot,
    attemptId: lease.worker,
    leaseOwner: lease.worker,
    leaseFence: lease.fence,
    blocks,
    onPaused: async (t) => {
      await t.externalEffect.create({
        data: {
          id: effect,
          spaceId: actor.space,
          runId: job.run,
          kind: "lab_send",
          status: "intended",
          idempotencyKey: effect,
          request,
        },
      });
      assert.equal(
        await t.$executeRaw`INSERT INTO ao.actions
          (goal_id,action_id,batch_id,effect_id,request_hash,grant_epoch,source_id,connection_version,expires_at,state)
        SELECT g.id,'send',b.batch_id,e.id,encode(sha256(convert_to(e.request::text,'UTF8')),'hex'),g.grant_epoch,s.source_id,s.epoch,clock_timestamp()+interval '30 minutes','pending'
        FROM ao.goals g JOIN ao.sources s ON s.goal_id=g.id JOIN ao.batches b ON b.goal_id=g.id
        JOIN external_effects e ON e."runId"=b.run_id
        WHERE g.id=${id} AND s.source_id='stock' AND b.state='open' AND e.id=${effect}`,
        1,
      );
      await t.$executeRaw`UPDATE ao.goals SET phase='waiting_input' WHERE id=${id}`;
      await t.$executeRaw`SELECT graphile_worker.remove_job(${`goal.recover:${job.run}:${lease.fence}`})`;
      await t.$executeRaw`SELECT graphile_worker.add_job('goal.expire',json_build_object('id',${id}::text),
         run_at=>expires_at,job_key=>${`goal.expire:${job.run}:${lease.fence}`}) FROM ao.actions WHERE goal_id=${id}`;
    },
  });
  assert(result);
  const card = await prisma.message.findFirstOrThrow({ where: { runId: job.run, role: "bot" } });
  const input = {
    ...scope,
    messageId: card.id,
    approvalEffectId: effect,
    answeredByUserId: actor.owner,
    answer: "allow",
  };
  return { input, job: { ...job, fence: lease.fence } };
}

async function readState(pool, { id, run }) {
  return one(
    pool,
    `SELECT g.phase,r.status AS run,r."leaseFence" AS fence,a.state AS action,
    e.status AS effect,m.blocks->0->>'status' AS card,s.cursor_version::int AS version,g.grant_epoch::int AS grant,
    (SELECT array_agg(status ORDER BY fence) FROM attempts WHERE "runId"=r.id) AS attempts,
    (SELECT count(*)::int FROM ao.journal j WHERE j.goal_id=g.id AND disposition='observed') AS reads,
    (SELECT count(*)::int FROM ao.outbox o WHERE o.goal_id=g.id AND state='accepted') AS private,
    (SELECT jsonb_object_agg(event_key,state) FROM ao.inbox WHERE goal_id=g.id) AS events,
    (SELECT count(*)::int FROM graphile_worker.jobs WHERE key LIKE 'goal.recover:'||r.id||':%') AS resume,
    (SELECT count(*)::int FROM graphile_worker.jobs WHERE key LIKE 'goal.expire:'||r.id||':%') AS expiry
   FROM ao.goals g JOIN ao.actions a ON a.goal_id=g.id JOIN ao.sources s ON s.goal_id=g.id AND s.source_id=a.source_id
   JOIN runs r ON r.id=a.batch_id JOIN external_effects e ON e.id=a.effect_id
   JOIN messages m ON m."runId"=r.id AND m.role='bot'
   WHERE g.id=$1 AND r.id=$2`,
    [id, run],
  );
}

function answer(url, file, input, job, atomic) {
  const child = spawnSync(
    process.execPath,
    ["--import", "tsx", fileURLToPath(new URL("answer-crash.mjs", import.meta.url))],
    {
      input: JSON.stringify({ url, file, input, job, atomic }),
      encoding: "utf8",
      timeout: 30000,
      env: { PATH: process.env.PATH, TZ: "UTC" },
    },
  );
  if (child.error || child.signal !== "SIGKILL" || child.status !== null)
    throw Error((child.error?.message ?? child.stderr).replaceAll(url, "[isolated]").slice(-1800));
  return child.signal;
}
async function authorize(pool, lease, checkFresh) {
  const { id, run, worker, fence } = lease;
  return tx(pool, async (c) => {
    await lockGoal(c, id);
    const row = await one(
      c,
      `SELECT e.request,e.id,
      (s.enabled AND s.epoch=a.connection_version AND s.cursor_version=(e.request->>'version')::bigint
        AND a.grant_epoch=g.grant_epoch) AS fresh
      FROM ao.goals g JOIN ao.actions a ON a.goal_id=g.id JOIN ao.sources s ON s.goal_id=g.id AND a.source_id=s.source_id
      JOIN ao.batches b ON b.goal_id=g.id AND b.batch_id=a.batch_id
      JOIN runs r ON r.id=b.run_id JOIN external_effects e ON e.id=a.effect_id AND e."runId"=r.id
      JOIN space_members m ON m.id=g.membership_id AND m."userId"=g.owner_id AND m."spaceId"=g.space_id
      WHERE g.id=$1 AND g.phase='running' AND g.generation=b.generation AND b.state='open' AND r.id=$2
        AND r."leaseOwner"=$3 AND r."leaseFence"=$4 AND r."leaseExpiresAt">clock_timestamp()
        AND e.status='approved' AND a.state='approved' AND a.expires_at>clock_timestamp()
        AND a.request_hash=encode(sha256(convert_to(e.request::text,'UTF8')),'hex') FOR UPDATE`,
      [id, run, worker, fence],
    );
    assert(row);
    const send = !checkFresh || row.fresh;
    await c.query("UPDATE ao.actions SET state=$2,attempt=attempt+$3 WHERE goal_id=$1", [
      id,
      send ? "sending" : "invalidated",
      Number(send),
    ]);
    await c.query("UPDATE external_effects SET status=$2 WHERE id=$1", [
      row.id,
      send ? "executing" : "denied",
    ]);
    await stamp(c, id, "dispatch", "fixture", send ? "sending" : "invalidated");
    if (send) return row;
    await c.query("UPDATE ao.goals SET phase='review' WHERE id=$1", [id]);
    await c.query("UPDATE ao.batches SET state='aborted' WHERE goal_id=$1 AND batch_id=$2", [
      id,
      run,
    ]);
    await c.query("UPDATE ao.inbox SET state='held' WHERE goal_id=$1 AND batch_id=$2", [id, run]);
    await c.query(
      `UPDATE tasks SET status='cancelled' WHERE id=(SELECT "taskId" FROM runs WHERE id=$1)`,
      [run],
    );
    await c.query(
      `UPDATE attempts SET status='interrupted',"finishedAt"=clock_timestamp() WHERE id=$1`,
      [worker],
    );
    await c.query(
      `UPDATE runs SET status='cancelled',"leaseOwner"=null,"leaseExpiresAt"=null WHERE id=$1`,
      [run],
    );
    await c.query("SELECT graphile_worker.remove_job($1)", [`goal.recover:${run}:${fence}`]);
    return null;
  });
}
async function sendAndConfirm(pool, lease, action, exchange) {
  const { id, run } = lease;
  await assert.rejects(exchange(run, action.id, action.request), { code: "ECONNRESET" });
  assert.equal(
    (
      await pool.query(
        "UPDATE ao.actions SET state='uncertain' WHERE goal_id=$1 AND state='sending'",
        [id],
      )
    ).rowCount,
    1,
  );
  const receipt = await exchange(run, action.id);
  assert.equal(receipt.key, action.id);
  assert.deepEqual(receipt.input, action.request);
  assert.equal(receipt.status, "applied");
  await tx(pool, async (c) => {
    await lockGoal(c, id);
    const changed = await c.query(
      `UPDATE ao.actions SET state='confirmed',receipt_ref=$2
      WHERE goal_id=$1 AND effect_id=$3 AND attempt=1 AND state='uncertain'`,
      [id, receipt.receipt, action.id],
    );
    assert.equal(changed.rowCount, 1);
    await c.query("UPDATE external_effects SET status='completed' WHERE id=$1", [action.id]);
    await stamp(c, id, "receipt", "fixture", "confirmed", receipt.receipt);
  });
  const result = await finish(pool, lease);
  assert.equal(await deliver(pool, result.delivery), 1);
  if (result.next) assert(await execute(pool, result.next));
}

async function trial(h, prisma, file, arm, cut) {
  const { pool, url } = h;
  const actor = await seed(pool);
  const id = await goal(pool, actor);
  const { input, job } = await pause(prisma, pool, actor, id);
  const waiting = await readState(pool, job);
  assert.deepEqual(
    [waiting.card, waiting.run, waiting.expiry, waiting.resume],
    ["pending", "waiting_input", 1, 0],
  );
  const atomic = arm === "B" || cut !== "commit";
  const signal = answer(url, file, input, job, atomic);
  const committed = await readState(pool, job);
  const duplicate = await answerRunInput(prisma, input);
  assert(!duplicate);
  assert.deepEqual(
    [committed.card, committed.run, committed.effect],
    ["answered", "queued", "approved"],
  );
  assert.deepEqual([committed.resume, committed.expiry], [Number(atomic), Number(!atomic)]);
  if (cut === "quote") assert.equal((await receive(pool, id, newer)).state, "ready");
  if (cut === "regrant")
    for (const enabled of [false, true])
      await tx(pool, async (c) => {
        await c.query("UPDATE ao.goals SET grant_epoch=grant_epoch+1 WHERE id=$1", [id]);
        await c.query("UPDATE ao.sources SET enabled=$2 WHERE goal_id=$1 AND source_id='stock'", [
          id,
          enabled,
        ]);
      });
  return withReceiver(
    { kind: "tool", capability: "lookup", loss: "after" },
    async ({ exchange, posts, lookups, effects }) => {
      const advanced = await pool.query(
        `SELECT id FROM graphile_worker.reschedule_jobs(
      ARRAY(SELECT id FROM graphile_worker.jobs WHERE key=$1),run_at=>clock_timestamp())`,
        [`goal.recover:${job.run}:${job.fence}`],
      );
      assert.equal(advanced.rowCount, committed.resume);
      let error,
        handled = 0;
      await runOnce({
        connectionString: url,
        taskList: {
          "goal.recover": async (payload) => {
            try {
              assert.deepEqual(payload, job);
              handled++;
              const lease = await work(pool, await claim(pool, payload));
              const action = await authorize(pool, lease, arm === "B");
              if (action) await sendAndConfirm(pool, lease, action, exchange);
            } catch (e) {
              error = e;
              throw e;
            }
          },
        },
      });
      if (error) throw error;
      const after = await readState(pool, job);
      const network = {
        posts: posts.length,
        lookups: lookups.length,
        effects: effects.length,
        values: effects.map((x) => x.input.value),
      };
      const sent = cut === "commit" ? arm === "B" : arm === "A";
      assert.equal(handled, Number(atomic));
      assert.deepEqual(
        [network.posts, network.lookups, network.effects],
        Array(3).fill(Number(sent)),
      );
      assert.deepEqual(
        [after.resume, after.reads, after.fence],
        [0, 1 + Number(sent && cut === "quote"), 1 + Number(atomic)],
      );
      assert.equal(after.action, sent ? "confirmed" : atomic ? "invalidated" : "pending");
      assert.equal(after.phase, sent ? "idle" : atomic ? "review" : "waiting_input");
      assert.equal(after.private, sent ? 1 + Number(cut === "quote") : 0);
      if (!sent && cut === "quote") assert.equal(after.events["quote:2"], "ready");
      return { arm, signal, atomic, waiting, committed, duplicate, handled, network, after };
    },
  );
}

mkdirSync(join(repo, ".tmp"), { recursive: true });
const temp = mkdtempSync(join(repo, ".tmp", "always-on-answer-"));
try {
  const { file, sourceSha256 } = exposeAnswer(temp);
  const result = await isolated(async (raw) => {
    const h = await install(raw);
    const db = createDb(h.url, { encryptContent: false });
    try {
      const prisma = asSystem(db.prisma);
      const trials = [];
      for (let round = 1; round <= 5; round++) {
        for (const cut of ["commit", "quote", "regrant"]) {
          const rows = [];
          for (const arm of round % 2 ? ["A", "B"] : ["B", "A"]) {
            console.error("Checking", round, cut, arm);
            rows.push(await trial(h, prisma, file, arm, cut));
          }
          trials.push({ round, cut, rows });
        }
      }
      return { environment: h.environment, sourceSha256, first, newer, request, trials };
    } finally {
      await db.prisma.$disconnect();
      await db.pool.end();
    }
  });
  const output = mkdtempSync(join(repo, ".tmp", "always-on-journey-"));
  writeFileSync(join(output, "journey.json"), `${JSON.stringify(result, null, 2)}\n`);
  console.error("Passed", relative(repo, output));
} finally {
  rmSync(temp, { recursive: true, force: true });
}
