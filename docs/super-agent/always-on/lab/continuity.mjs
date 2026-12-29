import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { claim, deliver, execute, finish, receive, work } from "./engine.mjs";
import { Pool, tx } from "./postgres.mjs";
import { goal, one, seed } from "./seed.mjs";
import { workspace } from "./workspace.mjs";

const { runHoldsChat } = await workspace("@rakazo/db");

async function identity(pool, arm) {
  const actor = await seed(pool);
  const id = await goal(pool, actor);
  const first = await receive(pool, id, { source: "a", key: "first" });
  assert(await execute(pool, first.job));
  const second = await receive(pool, id, { source: "a", key: "second" });
  const lease = await claim(pool, second.job);
  const read = () =>
    one(
      pool,
      `SELECT count(DISTINCT r."taskId")::int AS tasks,
    count(DISTINCT b.batch_id)::int AS batches, count(DISTINCT r.id)::int AS runs,
    max(t.status) FILTER (WHERE r.id=$2) AS first_task,
    max(r.status) FILTER (WHERE r.id=$2) AS first_run, max(g.phase) AS phase,
    max(g.checkpoint_version)::int AS version
   FROM ao.goals g JOIN ao.batches b ON b.goal_id=g.id JOIN runs r ON r.id=b.run_id
   JOIN tasks t ON t.id=r."taskId" WHERE g.id=$1`,
      [id, first.job.run],
    );
  if (arm === "A") {
    await tx(pool, async (c) => {
      const root = await one(c, 'SELECT "taskId" AS task FROM runs WHERE id=$1', [first.job.run]);
      const fresh = await one(c, 'SELECT "taskId" AS task FROM runs WHERE id=$1', [second.job.run]);
      await c.query('UPDATE runs SET "taskId"=$1 WHERE id=$2', [root.task, second.job.run]);
      await c.query("DELETE FROM tasks WHERE id=$1", [fresh.task]);
      await c.query("UPDATE tasks SET status='running' WHERE id=$1", [root.task]);
    });
  }
  const active = await read();
  assert.equal(active.phase, "running");
  assert.equal(active.first_run, "completed");
  assert.equal(active.first_task, arm === "A" ? "running" : "completed");
  assert.equal(active.tasks, arm === "A" ? 1 : 2);
  assert.equal(active.version, 2);
  const closed = await finish(pool, await work(pool, lease));
  await deliver(pool, closed.delivery);
  const final = await read();
  assert.equal(final.version, 4);
  assert.equal(final.runs, 2);
  assert.equal(final.batches, 2);
  return { active, final };
}

const facts = {
  unchanged: "A",
  edited: "B",
  deleted: "X",
  revoked: "X",
  switched: "X",
  cleared: "X",
};
async function recall(pool, api, arm, change) {
  const actor = await seed(pool);
  const id = await goal(pool, actor);
  const doc = randomUUID();
  await pool.query(
    `INSERT INTO member_memory_documents(id,"spaceId","botId","memberUserId",path,content,"updatedAt")
   VALUES ($1,$2,$3,$4,'MEMORY.md','A',now())`,
    [doc, actor.space, actor.bot, actor.owner],
  );
  const first = await receive(pool, id, { source: "a", key: "plan" });
  assert(await execute(pool, first.job));
  const context = await one(
    pool,
    `SELECT d.content,d.id AS doc,d.revision,t."historyCompactionGeneration" AS history,g.grant_epoch
    FROM ao.goals g JOIN threads t ON t.id=g.thread_id JOIN member_memory_documents d
    ON d."memberUserId"=g.owner_id AND d."botId"=g.bot_id AND d."spaceId"=g.space_id WHERE g.id=$1`,
    [id],
  );
  const { content, ...pointer } = context;
  assert.equal(content, "A");
  const saved = JSON.stringify(arm === "A" ? context : pointer);
  if (change === "edited")
    await pool.query(
      "UPDATE member_memory_documents SET revision=revision+1,content='B' WHERE id=$1",
      [doc],
    );
  if (change === "deleted")
    await pool.query("DELETE FROM member_memory_documents WHERE id=$1", [doc]);
  if (change === "revoked")
    await pool.query("UPDATE ao.goals SET grant_epoch=grant_epoch+1 WHERE id=$1", [id]);
  if (change === "cleared")
    await pool.query(
      'UPDATE threads SET "historyCompactionGeneration"="historyCompactionGeneration"+1 WHERE id=$1',
      [actor.thread],
    );
  const state = JSON.parse(saved);
  const fresh = await tx(api, async (c) => {
    await c.query("SELECT set_config('app.space_id',$1,true),set_config('app.user_id',$2,true)", [
      actor.space,
      change === "switched" ? "other-member" : actor.owner,
    ]);
    return one(
      c,
      `SELECT d.content,d.revision FROM ao.goals g JOIN threads t ON t.id=g.thread_id
    JOIN member_memory_documents d ON d."memberUserId"=g.owner_id AND d."botId"=g.bot_id AND d."spaceId"=g.space_id
    WHERE g.id=$1 AND d.id=$2 AND g.grant_epoch=$3 AND t."historyCompactionGeneration"=$4 AND d.revision>=$5`,
      [id, state.doc, state.grant_epoch, state.history, state.revision],
    );
  });
  const value = arm === "A" ? state.content : (fresh?.content ?? "X");
  const expected = facts[change];
  if (arm === "B") assert.equal(value, expected);
  else assert.equal(value, "A");
  return {
    change,
    expected,
    value,
    hasCopy: "content" in state,
    readRevision: fresh?.revision ?? null,
  };
}

export async function continuity(h, rounds = 5) {
  const blockers = {
    goal: runHoldsChat({ trigger: "goal" }),
    chat: runHoldsChat({ trigger: "chat" }),
    routine: runHoldsChat({ trigger: "routine", routine: { inChat: false } }),
  };
  // Delegated goals now run beside the foreground chat (goal-chat.postgres.test.ts).
  assert.deepEqual(blockers, { goal: false, chat: true, routine: false });
  const api = new Pool({ connectionString: h.apiUrl, max: 1 });
  const trials = [];
  try {
    for (let round = 1; round <= rounds; round++) {
      const rows = [];
      for (const arm of round % 2 ? ["A", "B"] : ["B", "A"]) {
        const reads = [];
        for (const change of Object.keys(facts)) reads.push(await recall(h.pool, api, arm, change));
        rows.push({ arm, reads, identity: await identity(h.pool, arm) });
      }
      trials.push({ round, rows });
    }
  } finally {
    await api.end();
  }
  return { blockers, trials };
}
