import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { tsImport } from "tsx/esm/api";
import { fanout } from "./fanout.mjs";
import { isolated, Pool, tx } from "./postgres.mjs";
import { install } from "./role.mjs";
import { goal, one, seed } from "./seed.mjs";

const changes = readFileSync(new URL("bridge.sql", import.meta.url), "utf8");
const [policyChange, writes] = changes.split("DO $writes$\n");
const inputs = [
  ["A", 1],
  ["A", 1],
  ["B", 1],
  ["A", 2],
];

async function keys(pool, arm) {
  const actor = await seed(pool);
  const ids = { A: await goal(pool, actor), B: await goal(pool, actor) };
  const accepted = [],
    messages = [];
  for (const [key, epoch] of inputs) {
    const id = ids[key];
    const source = arm === "A" ? "account" : JSON.stringify(["v1", id, "account", epoch]);
    const semantic = arm === "A" ? "change" : JSON.stringify(["v1", id, "change", 1]);
    const next = await tx(pool, async (c) => {
      const inbox = await c.query(
        `INSERT INTO agent_inboxes("spaceId",source,"sourceKey","taskId","eventRef")
        VALUES ($1,$2,'event-1',$3,'event-ref') ON CONFLICT DO NOTHING`,
        [actor.space, source, key],
      );
      const outbox = await c.query(
        `INSERT INTO agent_deliveries("spaceId",recipient,channel,"semanticKey","taskId",status,"nextAt")
        VALUES ($1,$2,'private',$3,$4,'pending',now()) ON CONFLICT DO NOTHING`,
        [actor.space, actor.owner, semantic, key],
      );
      return [inbox.rowCount, outbox.rowCount];
    });
    accepted.push(next[0]);
    messages.push(next[1]);
  }
  assert.deepEqual(accepted, arm === "A" ? [1, 0, 0, 0] : [1, 0, 1, 1]);
  assert.deepEqual(messages, arm === "A" ? [1, 0, 0, 0] : [1, 0, 1, 0]);
  const claim = async () =>
    one(
      pool,
      `UPDATE agent_deliveries SET status='sending',fence=fence+1,
    "leaseUntil"=clock_timestamp()+interval '1 minute' WHERE "spaceId"=$1 AND "taskId"='A'
    AND (status='pending' OR (status='sending' AND "leaseUntil"<=clock_timestamp()))
    RETURNING fence`,
      [actor.space],
    );
  const first = await claim();
  assert.equal(await claim(), undefined);
  await pool.query(
    `UPDATE agent_deliveries SET "leaseUntil"=clock_timestamp()
    WHERE "spaceId"=$1 AND status='sending'`,
    [actor.space],
  );
  const second = await claim();
  const settle = async ({ fence }) =>
    (
      await pool.query(
        `UPDATE agent_deliveries SET status='accepted', receipt='proof-'||$2::integer
    WHERE "spaceId"=$1 AND "taskId"='A' AND status='sending'
    AND ($3 OR (fence=$2 AND "leaseUntil">clock_timestamp()))`,
        [actor.space, fence, arm === "A"],
      )
    ).rowCount;
  const stale = await settle(first);
  const current = await settle(second);
  const { receipt } = await one(
    pool,
    `SELECT receipt FROM agent_deliveries WHERE "spaceId"=$1 AND "taskId"='A'`,
    [actor.space],
  );
  assert.deepEqual([stale, current, receipt], arm === "A" ? [1, 0, "proof-1"] : [0, 1, "proof-2"]);
  return { arm, accepted, messages, stale, current, receipt };
}

async function setup(pool) {
  const a = await seed(pool),
    b = await seed(pool);
  const goalId = await goal(pool, a);
  const id = `task-${goalId}`;
  await pool.query(
    `INSERT INTO member(id,"organizationId","userId",role,"createdAt")
    SELECT $1,"organizationId",$2,'member',now() FROM spaces WHERE id=$3`,
    [`${b.member}-peer`, b.owner, a.space],
  );
  await pool.query(
    `INSERT INTO space_members(id,"spaceId","organizationId","userId","createdAt")
    SELECT $1,id,"organizationId",$2,now() FROM spaces WHERE id=$3`,
    [`${b.member}-peer`, b.owner, a.space],
  );
  await pool.query(
    `INSERT INTO tasks(id,"spaceId","botId","threadId","userId",prompt,status,"updatedAt")
    VALUES ($1,$2,$3,$4,$5,'fixture','queued',now())`,
    [id, a.space, a.bot, a.thread, a.owner],
  );
  await pool.query(
    `INSERT INTO agent_plans("taskId","spaceId",phase,budget,"updatedAt") VALUES ($1,$2,'draft','{}',now())`,
    [id, a.space],
  );
  await pool.query(
    `INSERT INTO agent_steps("taskId",revision,key,objective,state,"sourceDigest") VALUES ($1,1,'one','fixture','ready','v1')`,
    [id],
  );
  await pool.query(
    `INSERT INTO agent_inboxes("spaceId",source,"sourceKey","taskId","eventRef") VALUES ($1,'s','k',$2,'e')`,
    [a.space, id],
  );
  await pool.query(
    `INSERT INTO agent_deliveries("spaceId",recipient,channel,"semanticKey","taskId",status,"nextAt")
    VALUES ($1,$2,'private','result',$3,'pending',now())`,
    [a.space, a.owner, id],
  );
  return { a, b, id, goalId };
}

async function access(api, { a, b, id }, label) {
  const read = (space, owner) =>
    tx(api, async (c) => {
      await c.query("SELECT set_config('app.space_id',$1,true),set_config('app.user_id',$2,true)", [
        space,
        owner,
      ]);
      const { visible } = await one(
        c,
        `SELECT ARRAY[
      (SELECT count(*)::int FROM agent_plans WHERE "taskId"=$1),
      (SELECT count(*)::int FROM agent_steps WHERE "taskId"=$1),
      (SELECT count(*)::int FROM agent_inboxes WHERE "taskId"=$1),
      (SELECT count(*)::int FROM agent_deliveries WHERE "taskId"=$1)
    ] AS visible`,
        [id],
      );
      const writes = [];
      for (const rel of ["agent_plans", "agent_steps", "agent_inboxes", "agent_deliveries"]) {
        writes.push(
          (await c.query(`UPDATE ${rel} SET "taskId"="taskId" WHERE "taskId"=$1`, [id])).rowCount,
        );
      }
      return { visible, writes };
    });
  const result = {
    label,
    owner: await read(a.space, a.owner),
    peer: await read(a.space, b.owner),
    other: await read(b.space, b.owner),
    empty: await read("", ""),
  };
  for (const k of ["owner", "peer", "other", "empty"]) {
    const expected = Number(
      k === "owner" || (k === "peer" && ["space", "permissive"].includes(label)),
    );
    assert.deepEqual(result[k], {
      visible: Array(4).fill(expected),
      writes: Array(4).fill(label === "internal" ? 0 : expected),
    });
  }
  return { result, read };
}

async function sqlError(call, expected) {
  try {
    await call();
  } catch (e) {
    assert.equal(e.code, expected);
    return e.code;
  }
  assert.fail("Expected a database constraint");
}

async function policies(h, api) {
  const data = await setup(h.pool);
  const { a, b, id, goalId } = data;
  const direct = (await access(api, data, "space")).result;
  const original = await sqlError(
    () =>
      h.pool.query(
        `INSERT INTO agent_inboxes("spaceId",source,"sourceKey","eventRef") VALUES ($1,'s','gap','e')`,
        [a.space],
      ),
    "23502",
  );
  await h.pool.query(policyChange.replace("AS RESTRICTIVE", "AS PERMISSIVE"));
  const rels = ["agent_plans", "agent_inboxes", "agent_deliveries"];
  for (const rel of rels)
    await h.pool.query(`UPDATE ${rel} SET goal_id=$1 WHERE "taskId"=$2`, [goalId, id]);
  const permissive = (await access(api, data, "permissive")).result;
  await tx(h.pool, async (c) => {
    for (const rel of rels) await c.query(`DROP POLICY private_goal ON ${rel}`);
    await c.query(policyChange.slice(policyChange.indexOf("DO $rls$")));
  });
  const attached = (
    await h.pool.query(
      `INSERT INTO agent_inboxes("spaceId",source,"sourceKey","eventRef",goal_id)
    VALUES ($1,'s','gap','e',$2) RETURNING "taskId"`,
      [a.space, goalId],
    )
  ).rows;
  assert.deepEqual(attached, [{ taskId: null }]);
  const crossed = await sqlError(
    () =>
      h.pool.query(
        `INSERT INTO agent_inboxes("spaceId",source,"sourceKey","eventRef",goal_id)
    VALUES ($1,'s','foreign','e',$2)`,
        [b.space, goalId],
      ),
    "23503",
  );
  const { result: restricted } = await access(api, data, "restricted");
  await h.pool.query(`DO $writes$\n${writes}`);
  const { result: internal, read } = await access(api, data, "internal");
  const legacy = await setup(h.pool);
  const legacyAccess = (await access(api, legacy, "space")).result;
  await h.pool.query("DELETE FROM space_members WHERE id=$1", [a.member]);
  const left = await read(a.space, a.owner);
  await h.pool.query(
    `INSERT INTO space_members(id,"spaceId","organizationId","userId","createdAt")
    SELECT $1,id,"organizationId",$2,now() FROM spaces WHERE id=$3`,
    [`${a.member}-new`, a.owner, a.space],
  );
  const rejoined = await read(a.space, a.owner);
  for (const r of [left, rejoined])
    assert.deepEqual(r, { visible: [0, 0, 0, 0], writes: [0, 0, 0, 0] });
  return {
    direct,
    permissive,
    restricted,
    internal,
    legacyAccess,
    left,
    rejoined,
    original,
    attached,
    crossed,
  };
}

async function boundary() {
  const { TaskCommandSchema } = await tsImport(
    "../../../../packages/contracts/src/threads/super-agent/commands.ts",
    import.meta.url,
  );
  const { runStructuredPlan, fixedPlanModel } = await tsImport(
    "../../../../packages/adapters/src/runs/turn/super-agent/model.ts",
    import.meta.url,
  );
  const cmd = { task: "t1", version: 1, nonce: "n1", action: "approve", effect: "e1" };
  const parse = (requires) =>
    runStructuredPlan(
      fixedPlanModel(
        JSON.stringify([{ key: "s", requires, objective: "read", tools: ["unavailable"] }]),
      ),
      "",
    );
  const observed = {
    task: TaskCommandSchema.safeParse(cmd).success,
    extended: TaskCommandSchema.safeParse({ ...cmd, approvalVersion: 1, previewDigest: "v1" })
      .success,
    unknownTool: (await parse([])).ok,
    cycle: (await parse(["s"])).ok,
  };
  assert.deepEqual(observed, { task: true, extended: false, unknownTool: true, cycle: false });
  return observed;
}
const output = await isolated(async (raw) => {
  const h = await install(raw);
  const api = new Pool({ connectionString: h.apiUrl });
  try {
    const trials = [];
    for (let round = 1; round <= 5; round++) {
      const rows = [];
      for (const arm of round % 2 ? ["A", "B"] : ["B", "A"]) rows.push(await keys(h.pool, arm));
      trials.push({ round, rows });
    }
    return {
      environment: h.environment,
      inputs,
      trials,
      policies: await policies(h, api),
      fanout: await fanout(h.pool),
      contracts: await boundary(),
    };
  } finally {
    await api.end();
  }
});
console.log(JSON.stringify(output, null, 2));
