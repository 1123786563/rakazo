import assert from "node:assert/strict";
import { tx } from "./postgres.mjs";
import { goal, one, seed, stamp } from "./seed.mjs";

const request = { destination: "room-a", args: { units: 1 } };
const digest = "encode(sha256(convert_to(jsonb_build_array(e.kind,e.request)::text,'UTF8')),'hex')";
const lockThread = "SELECT id FROM threads WHERE id=$1 FOR UPDATE";

async function write(c, sql, args) {
  const { rowCount } = await c.query(sql, args);
  assert.equal(rowCount, 1, sql);
}

async function waiting(pool, variant) {
  const actor = await seed(pool);
  const id = await goal(pool, actor);
  await tx(pool, async (c) => {
    await write(c, "UPDATE ao.goals SET phase='waiting_input' WHERE id=$1", [id]);
    await write(
      c,
      `INSERT INTO tasks(id,"spaceId","botId","threadId","userId",prompt,status,"updatedAt")
      SELECT id||'-task',space_id,bot_id,thread_id,owner_id,'lab','running',now() FROM ao.goals WHERE id=$1`,
      [id],
    );
    await write(
      c,
      `INSERT INTO runs(id,"spaceId","botId","threadId","userId","taskId",status,trigger,checkpoint,"leaseFence","updatedAt")
      SELECT id||'-run',space_id,bot_id,thread_id,owner_id,id||'-task','waiting_input','routine','lab:resume',1,now()
      FROM ao.goals WHERE id=$1`,
      [id],
    );
    await write(
      c,
      `INSERT INTO external_effects(id,"spaceId","runId",kind,"idempotencyKey",status,request,"updatedAt")
      SELECT id||'-effect',space_id,id||'-run','lab_send',id||'-key','intended',$2,now() FROM ao.goals WHERE id=$1`,
      [id, request],
    );
    await write(
      c,
      `INSERT INTO messages(id,"threadId","botId","runId",seq,role,blocks)
      SELECT id||'-card',thread_id,bot_id,id||'-run',1,'bot',
        jsonb_build_array(jsonb_build_object('kind','ask','status','pending','approvalEffectId',id||'-effect'))
      FROM ao.goals WHERE id=$1`,
      [id],
    );
    for (const suffix of ["-primary", "-replacement"]) {
      await write(
        c,
        `INSERT INTO connections(id,"spaceId","userId","connectorId",provider,"displayName",status,"updatedAt")
        SELECT id||$2,space_id,owner_id,'lab','lab','Lab','connected',now() FROM ao.goals WHERE id=$1`,
        [id, suffix],
      );
    }
    await write(
      c,
      "UPDATE ao.sources SET binding_ref=$1||'-primary' WHERE goal_id=$1 AND source_id='a'",
      [id],
    );
    await write(
      c,
      `INSERT INTO ao.batches(goal_id,batch_id,run_id,generation,state)
      SELECT id,'batch',id||'-run',generation,'open' FROM ao.goals WHERE id=$1`,
      [id],
    );
    await write(
      c,
      `INSERT INTO ao.actions(goal_id,action_id,batch_id,effect_id,request_hash,grant_epoch,
        connection_version,expires_at,wait_message_id,state)
      SELECT g.id,'send','batch',e.id,${digest},g.grant_epoch,s.epoch,clock_timestamp()+interval '30 minutes',g.id||'-card','pending'
      FROM ao.goals g JOIN ao.sources s ON s.goal_id=g.id AND s.source_id='a'
      JOIN external_effects e ON e.id=g.id||'-effect' WHERE g.id=$1`,
      [id],
    );
  });
  return { pool, id, actor, variant };
}

async function grant({ pool, id }, enabled) {
  await tx(pool, async (c) => {
    await write(c, "UPDATE ao.goals SET grant_epoch=grant_epoch+1 WHERE id=$1", [id]);
    await write(
      c,
      "UPDATE ao.sources SET enabled=$2 WHERE goal_id=$1 AND source_id='a' AND enabled<>$2",
      [id, enabled],
    );
  });
}

const mutations = {
  deadline: ({ pool, id }) =>
    write(pool, "UPDATE ao.actions SET expires_at=clock_timestamp() WHERE goal_id=$1", [id]),
  stop: ({ pool, id }) => write(pool, "UPDATE ao.goals SET phase='stopped' WHERE id=$1", [id]),
  revised: ({ pool, id }) =>
    write(pool, "UPDATE ao.goals SET generation=generation+1 WHERE id=$1", [id]),
  revoke: (f) => grant(f, false),
  regrant: async (f) => {
    await grant(f, false);
    await grant(f, true);
  },
  disconnect: ({ pool, id }) =>
    write(pool, "UPDATE connections SET status='disabled' WHERE id=$1||'-primary'", [id]),
  rebind: ({ pool, id }) =>
    write(
      pool,
      `UPDATE ao.sources SET binding_ref=$1||'-replacement',epoch=epoch+1
    WHERE goal_id=$1 AND source_id='a'`,
      [id],
    ),
  args: ({ pool, id }) =>
    write(
      pool,
      `UPDATE external_effects SET request=jsonb_set(request,'{args,units}','2')
    WHERE id=$1||'-effect'`,
      [id],
    ),
  destination: ({ pool, id }) =>
    write(
      pool,
      `UPDATE external_effects SET request=jsonb_set(request,'{destination}','"room-b"')
    WHERE id=$1||'-effect'`,
      [id],
    ),
  remove: ({ pool, actor }) => write(pool, "DELETE FROM space_members WHERE id=$1", [actor.member]),
  rejoin: async (f) => {
    await mutations.remove(f);
    await write(
      f.pool,
      `INSERT INTO space_members(id,"spaceId","organizationId","userId","createdAt")
      SELECT g.membership_id||'-new',g.space_id,s."organizationId",g.owner_id,now()
      FROM ao.goals g JOIN spaces s ON s.id=g.space_id WHERE g.id=$1`,
      [f.id],
    );
  },
};

async function inspect(c, { id, actor }) {
  await write(c, lockThread, [actor.thread]);
  const row = await one(
    c,
    `SELECT a.state,a.request_hash,a.effect_id,a.wait_message_id,g.owner_id,
      r.status AS run,e.status AS effect,m.blocks->0->>'status' AS card,e.request,
      (g.phase IN ('waiting_input','ready','running') AND g.generation=b.generation AND b.state='open'
       AND s.enabled AND a.grant_epoch=g.grant_epoch AND a.connection_version=s.epoch
       AND p.status='connected' AND a.request_hash=${digest}) AS current
    FROM ao.goals g JOIN ao.actions a ON a.goal_id=g.id AND a.action_id='send'
    JOIN ao.batches b USING(goal_id,batch_id)
    JOIN ao.sources s ON s.goal_id=g.id AND s.source_id='a'
    JOIN connections p ON p.id=s.binding_ref AND p."userId"=g.owner_id AND p."spaceId"=g.space_id
    JOIN runs r ON r.id=b.run_id AND r."spaceId"=g.space_id AND r."threadId"=g.thread_id
        AND r."userId"=g.owner_id AND r."botId"=g.bot_id
    JOIN external_effects e ON e.id=a.effect_id AND e."runId"=r.id AND e."spaceId"=g.space_id
    JOIN messages m ON m.id=a.wait_message_id AND m."threadId"=r."threadId" AND m."runId"=r.id
        AND m.role='bot' AND m.blocks->0->>'approvalEffectId'=e.id
    WHERE g.id=$1 AND g.thread_id=$2 AND r.id=$1||'-run' FOR UPDATE`,
    [id, actor.thread],
  );
  assert(row);
  const member = await one(
    c,
    `SELECT m.id FROM space_members m JOIN ao.goals g ON g.membership_id=m.id
    AND m."spaceId"=g.space_id AND m."userId"=g.owner_id WHERE g.id=$1 FOR SHARE OF m`,
    [id],
  );
  const { expired } = await one(
    c,
    "SELECT clock_timestamp()>=expires_at AS expired FROM ao.actions WHERE goal_id=$1 AND action_id='send'",
    [id],
  );
  return { ...row, expired, valid: row.current && Boolean(member) };
}

function refusal(f, row) {
  if (f.variant === "A") return null;
  if (!row.valid) return "invalidated";
  return row.expired ? "expired" : null;
}

async function respond(c, f, input) {
  const row = await inspect(c, f);
  if (
    row.state !== "pending" ||
    row.run !== "waiting_input" ||
    row.effect !== "intended" ||
    row.card !== "pending"
  )
    return "conflict";
  if (
    input.user !== row.owner_id ||
    input.message !== row.wait_message_id ||
    input.effect !== row.effect_id
  )
    return "refused";
  if (input.decision === "timeout" && !row.expired) return "early";
  const decision = refusal(f, row) ?? (input.decision === "timeout" ? "expired" : input.decision);
  const cancelled = decision === "invalidated";
  await write(
    c,
    `UPDATE runs SET status=$2,"updatedAt"=now() WHERE id=$1||'-run' AND status='waiting_input'
    AND "leaseOwner" IS NULL AND "leaseExpiresAt" IS NULL`,
    [f.id, cancelled ? "cancelled" : "queued"],
  );
  await write(
    c,
    `UPDATE messages SET blocks=jsonb_set(blocks,'{0,status}','"answered"') WHERE id=$1`,
    [row.wait_message_id],
  );
  await write(
    c,
    `UPDATE external_effects SET status=$2,"updatedAt"=now() WHERE id=$1 AND status='intended'`,
    [row.effect_id, decision === "approved" ? "approved" : "denied"],
  );
  await write(c, "UPDATE ao.actions SET state=$2 WHERE goal_id=$1 AND state='pending'", [
    f.id,
    decision,
  ]);
  await write(
    c,
    `UPDATE ao.goals SET phase=CASE WHEN phase='stopped' THEN phase ELSE $2 END WHERE id=$1`,
    [f.id, cancelled ? "review" : "ready"],
  );
  await stamp(c, f.id, "answer", row.request_hash, decision, row.effect_id);
  return decision;
}

async function overlap(f, first, second) {
  const started = Promise.withResolvers();
  let contender;
  const winner = await tx(f.pool, async (c) => {
    await write(c, lockThread, [f.actor.thread]);
    contender = tx(f.pool, async (other) => {
      started.resolve((await one(other, "SELECT pg_backend_pid() AS pid")).pid);
      return second(other);
    });
    contender.catch(started.reject);
    const pid = await started.promise;
    for (let i = 0; i < 256; i++) {
      const { blocked } = await one(
        c,
        "SELECT pg_backend_pid()=ANY(pg_blocking_pids($1)) AS blocked",
        [pid],
      );
      if (blocked) return first(c);
    }
    throw Error("Transactions did not overlap");
  });
  return [winner, await contender];
}

async function answer(f, test, input) {
  const { cut, fault, second } = test;
  if (cut === "beforeAnswer" && fault === "deadline" && !second) {
    const [, decision] = await overlap(
      f,
      (c) => mutations.deadline({ pool: c, id: f.id }),
      async (c) => {
        const result = await respond(c, f, input);
        const { crossed } = await one(
          c,
          `SELECT transaction_timestamp()<expires_at
            AND clock_timestamp()>=expires_at AS crossed FROM ao.actions WHERE goal_id=$1`,
          [f.id],
        );
        assert(crossed, "The response must begin before expiry and acquire the lock after expiry");
        return result;
      },
    );
    const lateJob = await tx(f.pool, (c) => respond(c, f, { ...input, decision: "timeout" }));
    return [decision, lateJob];
  }
  if (cut === "beforeAnswer") await mutations[fault](f);
  const first = (c) => respond(c, f, input);
  if (second) return overlap(f, first, (c) => respond(c, f, { ...input, decision: second }));
  return [await tx(f.pool, first)];
}

async function dispatch(f, cut) {
  const { pool, id } = f;
  const send = await tx(pool, async (c) => {
    const row = await inspect(c, f);
    if (row.state !== "approved" || row.effect !== "approved" || row.run !== "running") return null;
    await write(
      c,
      `SELECT id FROM runs WHERE id=$1||'-run' AND "leaseOwner"='lab-worker'
      AND "leaseFence"=2 AND "leaseExpiresAt">clock_timestamp()`,
      [id],
    );
    const blocked = refusal(f, row);
    if (blocked) {
      await write(c, "UPDATE ao.actions SET state=$2 WHERE goal_id=$1 AND state='approved'", [
        id,
        blocked,
      ]);
      await write(
        c,
        `UPDATE external_effects SET status='denied',"updatedAt"=now() WHERE id=$1 AND status='approved'`,
        [row.effect_id],
      );
      await write(
        c,
        `UPDATE runs SET status='cancelled',"leaseOwner"=null,"leaseExpiresAt"=null,"updatedAt"=now()
        WHERE id=$1||'-run' AND status='running'`,
        [id],
      );
      await write(
        c,
        "UPDATE ao.goals SET phase=CASE WHEN phase='stopped' THEN phase ELSE 'review' END WHERE id=$1",
        [id],
      );
    } else {
      await write(
        c,
        "UPDATE ao.actions SET state='sending',attempt=attempt+1 WHERE goal_id=$1 AND state='approved'",
        [id],
      );
      await write(
        c,
        `UPDATE external_effects SET status='executing',"updatedAt"=now() WHERE id=$1 AND status='approved'`,
        [row.effect_id],
      );
    }
    await stamp(c, id, "dispatch", row.request_hash, blocked ?? "sending", row.effect_id);
    return blocked ? null : row.request;
  });
  if (!send) return [];
  if (cut === "afterClaim") await grant(f, false);
  const accepted = [send];
  if (cut === "afterAcceptance") await grant(f, false);
  await tx(pool, async (c) => {
    await write(
      c,
      `UPDATE ao.actions SET state='confirmed',receipt_ref='lab:accepted'
      WHERE goal_id=$1 AND state='sending' AND attempt=1`,
      [id],
    );
    await write(
      c,
      `UPDATE external_effects SET status='completed',"updatedAt"=now()
      WHERE id=$1||'-effect' AND status='executing'`,
      [id],
    );
  });
  return accepted;
}

const cases = [
  { name: "allow" },
  { name: "deny", first: "denied" },
  { name: "wrongOwner", wrong: "user" },
  { name: "staleMessage", wrong: "message" },
  { name: "staleEffect", wrong: "effect" },
  { name: "doubleAllow", second: "approved" },
  { name: "denyFirst", first: "denied", second: "approved" },
  { name: "allowFirst", second: "denied" },
  { name: "earlyTimeout", first: "timeout", second: "approved" },
  { name: "allowBeforeTimeout", second: "timeout" },
  {
    name: "timeoutFirst",
    first: "timeout",
    second: "approved",
    fault: "deadline",
    cut: "beforeAnswer",
  },
  { name: "lateAllowFirst", second: "timeout", fault: "deadline", cut: "beforeAnswer" },
  ...Object.keys(mutations).flatMap((fault) =>
    ["beforeAnswer", "beforeDispatch"].map((cut) => ({ name: `${fault}.${cut}`, fault, cut })),
  ),
  { name: "revokeAfterClaim", cut: "afterClaim" },
  { name: "revokeAfterAcceptance", cut: "afterAcceptance" },
];

async function trial(f, test) {
  const { pool, id, actor, variant } = f;
  const { name, cut, fault, wrong, first = "approved", second } = test;
  const input = {
    decision: first,
    user: actor.owner,
    message: `${id}-card`,
    effect: `${id}-effect`,
  };
  if (wrong) input[wrong] = "other";
  const answers = await answer(f, test, input);
  const queued = await one(
    pool,
    `SELECT r.status='queued' AS resumed, r.id=$1||'-run' AND r.checkpoint='lab:resume'
       AND r."leaseOwner" IS NULL AND r."leaseExpiresAt" IS NULL AS original
    FROM runs r JOIN tasks t ON t.id=r."taskId" WHERE t.id=$1||'-task'`,
    [id],
  );
  assert(queued.original);
  if (answers.includes("approved")) {
    await tx(pool, async (c) => {
      await write(
        c,
        `UPDATE runs SET status='leased',"leaseOwner"='lab-worker',"leaseFence"="leaseFence"+1,
        "leaseExpiresAt"=clock_timestamp()+interval '5 minutes' WHERE id=$1||'-run' AND status='queued'`,
        [id],
      );
      await write(c, "UPDATE runs SET status='running' WHERE id=$1||'-run' AND status='leased'", [
        id,
      ]);
    });
  }
  if (cut === "beforeDispatch") await mutations[fault](f);
  const accepted = await dispatch(f, cut);
  assert.deepEqual(await dispatch(f), []);
  const result = await one(
    pool,
    `SELECT a.state, a.attempt::int AS attempts,e.status AS effect,
      (SELECT count(*)::int FROM runs WHERE "taskId"=$1||'-task') AS runs,
      (SELECT count(*)::int FROM ao.journal WHERE goal_id=$1 AND command_key='answer') AS decisions,
      (SELECT disposition FROM ao.journal WHERE goal_id=$1 AND command_key='answer') AS answer,
      (a.receipt_ref IS NOT NULL) AS receipt,
      g.grant_epoch::int AS epoch,s.enabled,s.epoch::int AS connection
    FROM ao.goals g JOIN ao.actions a ON a.goal_id=g.id JOIN external_effects e ON e.id=a.effect_id
    JOIN ao.sources s ON s.goal_id=g.id AND s.source_id='a' WHERE g.id=$1`,
    [id],
  );

  const denied = first === "denied";
  const timeout = name === "timeoutFirst";
  const unsafe = Boolean(fault) && !timeout;
  const blocked = unsafe && variant === "B";
  const reason = fault === "deadline" ? "expired" : "invalidated";
  const decision = wrong
    ? null
    : denied
      ? "denied"
      : timeout
        ? "expired"
        : blocked && cut === "beforeAnswer"
          ? reason
          : "approved";
  const expected = decision === "approved" && !blocked ? 1 : 0;
  const expectedAnswers = name === "earlyTimeout" ? ["early", "approved"] : [decision ?? "refused"];
  if ((second && name !== "earlyTimeout") || name === "deadline.beforeAnswer")
    expectedAnswers.push("conflict");
  assert.deepEqual(answers, expectedAnswers, name);
  assert.equal(result.runs, 1);
  assert.equal(result.decisions, wrong ? 0 : 1);
  assert.equal(result.answer, decision);
  assert.equal(queued.resumed, Boolean(decision) && decision !== "invalidated");
  assert.equal(
    result.state,
    wrong ? "pending" : expected ? "confirmed" : blocked ? reason : decision,
  );
  assert.equal(result.effect, wrong ? "intended" : expected ? "completed" : "denied");
  assert.equal(result.attempts, expected);
  assert.equal(result.receipt, expected === 1);
  assert.equal(accepted.length, expected);
  if (expected)
    assert.deepEqual(accepted[0], {
      destination: fault === "destination" ? "room-b" : "room-a",
      args: { units: fault === "args" ? 2 : 1 },
    });
  const revoked = fault === "revoke" || cut === "afterClaim" || cut === "afterAcceptance";
  assert.equal(result.epoch, revoked ? 2 : fault === "regrant" ? 3 : 1);
  assert.equal(result.enabled, !revoked);
  assert.equal(result.connection, fault === "rebind" ? 2 : 1);
  return {
    answers,
    resumed: queued.resumed,
    state: result.state,
    effect: result.effect,
    attempts: result.attempts,
    accepted: accepted.length,
    unsafe: unsafe ? accepted.length : 0,
  };
}

export async function approval({ pool }) {
  const outcomes = [];
  const rounds = [];
  for (let round = 1; round <= 5; round++) {
    const order = round % 2 ? "AB" : "BA";
    const runs = [];
    for (const variant of order) {
      let unsafe = 0;
      const observed = [];
      for (const test of cases) {
        const row = await trial(await waiting(pool, variant), test);
        unsafe += row.unsafe;
        const index = outcomes.findIndex((value) => JSON.stringify(value) === JSON.stringify(row));
        observed.push(index < 0 ? outcomes.push(row) - 1 : index);
      }
      assert.equal(unsafe, variant === "A" ? 2 * Object.keys(mutations).length + 1 : 0);
      runs.push({ variant, unsafe, observed });
    }
    rounds.push({ round, order, runs });
  }
  return {
    A: "Constructed control. Serialize answers but rely on approval until the expiry job wins.",
    B: "Check current authority, request and database deadline at answer and again at dispatch.",
    inputs: {
      request,
      deadline:
        "30 minutes. Set expires_at to database time. In deadline.beforeAnswer the answer starts first, blocks on a thread lock and crosses expiry. The expiry job runs last.",
      grant:
        "Revoke disables source a and increments goal grant_epoch from 1 to 2. Restore enables it at 3.",
      connection:
        "Disconnect disables the current connection. Rebind selects a replacement and advances source epoch from 1 to 2.",
      membership:
        "Remove the original space membership. Rejoin creates a new membership for the same user.",
      change: "Change units to 2 or destination to room-b. Revision increments goal generation.",
      receipt:
        "Local array only. Revocation after claim can race acceptance. Later revocation cannot recall an accepted send. Both are outside the pre-claim count.",
    },
    cases,
    observed: "Zero-based outcome indexes in case order",
    outcomes,
    rounds,
  };
}
