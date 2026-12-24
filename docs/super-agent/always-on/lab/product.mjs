import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { claimRun } from "../../../../packages/adapters/src/runs/lifecycle/run-lifecycle.ts";
import { recordUsage } from "../../../../packages/db/src/billing/usage.ts";
import { createDb } from "../../../../packages/db/src/database/client.ts";
import { asSystem } from "../../../../packages/db/src/database/row-security.ts";
import { RUN_TURN_CHECKPOINT_KIND } from "../../../../packages/db/src/runs/run-turn-checkpoint.ts";
import { finalizeRun } from "../../../../packages/db/src/threads/events.ts";
import { one, seed } from "./seed.mjs";

async function claimAndFinish(pool, prisma, actor, trigger) {
  const task = randomUUID(),
    id = randomUUID();
  const scope = {
    spaceId: actor.space,
    userId: actor.owner,
    botId: actor.bot,
    threadId: actor.thread,
  };
  await prisma.task.create({ data: { ...scope, id: task, prompt: "fixture", status: "queued" } });
  const first = await prisma.run.create({
    data: { ...scope, id, taskId: task, trigger, status: "queued", clientNonce: id },
  });
  const initial = await Promise.all(
    Array.from({ length: 4 }, (_, i) => claimRun({ prisma }, first, `lab-${i}`)),
  );
  const winners = initial.filter(Boolean).length;
  assert.equal(winners, 1);
  const run = await prisma.run.findUniqueOrThrow({ where: { id } });
  const old = await prisma.attempt.create({
    data: { runId: id, fence: run.leaseFence, status: "running" },
  });
  await prisma.externalEffect.create({
    data: {
      spaceId: scope.spaceId,
      runId: id,
      kind: RUN_TURN_CHECKPOINT_KIND,
      status: RUN_TURN_CHECKPOINT_KIND,
      idempotencyKey: id,
      request: { source: "fixture" },
    },
  });
  const expired = await prisma.run.update({ where: { id }, data: { leaseExpiresAt: new Date(0) } });
  const takeover = await claimRun({ prisma }, expired, "lab-successor");
  assert.equal(takeover.fence, 2);
  const attempt = await prisma.attempt.create({
    data: { runId: id, fence: takeover.fence, status: "running" },
  });
  const args = {
    ...scope,
    runId: id,
    taskId: task,
    outcome: "completed",
    explicitSilence: true,
    blocks: [],
    attemptId: attempt.id,
    leaseOwner: "lab-successor",
    leaseFence: takeover.fence,
  };
  const stale = await finalizeRun(prisma, {
    ...args,
    attemptId: old.id,
    leaseOwner: run.leaseOwner,
    leaseFence: run.leaseFence,
  });
  assert.equal(stale, false);
  const state = () =>
    one(
      pool,
      `SELECT r.status AS run,t.status AS task,old.status AS previous,a.status AS current,
    (SELECT count(*)::int FROM events WHERE "runId"=$1 AND type='run.completed') AS completed,
    (SELECT count(*)::int FROM external_effects WHERE "runId"=$1 AND kind=$2) AS checkpoints
    FROM runs r JOIN tasks t ON r."taskId"=t.id JOIN attempts old ON old."runId"=r.id AND old.fence=1
      JOIN attempts a ON a."runId"=r.id AND a.fence=2 WHERE r.id=$1`,
      [id, RUN_TURN_CHECKPOINT_KIND],
    );
  await assert.rejects(
    finalizeRun(prisma, {
      ...args,
      enqueueWorkspaceSave: async () => {
        throw Error("synthetic rollback");
      },
    }),
    /synthetic rollback/,
  );
  const rolledBack = await state();
  assert.equal(rolledBack.run, "running");
  assert.equal(rolledBack.previous, "interrupted");
  assert.equal(rolledBack.checkpoints, 1);
  assert.equal(rolledBack.completed, 0);
  const winner = await finalizeRun(prisma, args);
  assert(winner);
  const replay = await finalizeRun(prisma, args);
  assert.equal(replay, false);
  const completed = await state();
  assert.deepEqual(completed, {
    run: "completed",
    task: "completed",
    previous: "interrupted",
    current: "completed",
    completed: 1,
    checkpoints: 0,
  });
  return { trigger, winners, stale, rolledBack, replay, completed };
}

async function usage(pool, prisma, actor, arm) {
  const callId = randomUUID();
  const observation = {
    type: "usage",
    provider: "fixture",
    model: "lab",
    callId,
    inputTokens: 8,
    outputTokens: 1,
  };
  const attribution = { spaceId: actor.space, userId: actor.owner, fundingSource: "customer" };
  await recordUsage(prisma, observation, attribution);
  const amount = 0.00005;
  const update = () =>
    pool.query(
      `UPDATE usage_records SET "costUsd"=$1,"costSource"='fixture'
    WHERE "callId"=$2 AND "spaceId"=$3 AND "userId"=$4 AND "fundingSource"='customer'
      AND provider='fixture' AND model='lab' AND "costUsd" IS NULL`,
      [amount, callId, actor.space, actor.owner],
    );
  const read = () =>
    one(
      pool,
      `SELECT count(*)::int AS calls,max("costUsd") AS amount FROM usage_records WHERE "callId"=$1`,
      [callId],
    );
  const before = await read();
  assert.deepEqual(before, { calls: 1, amount: null });
  await recordUsage(prisma, { ...observation, costUsd: amount }, attribution, true);
  const afterReconcile = await read();
  assert.deepEqual(afterReconcile, before);
  const writes =
    arm === "B" ? (await Promise.all([update(), update()])).map((row) => row.rowCount).sort() : [];
  const after = await read();
  if (arm === "B") assert.deepEqual(writes, [0, 1]);
  assert.deepEqual(after, { calls: 1, amount: arm === "A" ? null : amount });
  return { arm, before, afterReconcile, writes, after };
}

export async function product(h) {
  const db = createDb(h.apiUrl, { encryptContent: false });
  const prisma = asSystem(db.prisma);
  try {
    const rounds = [];
    for (let round = 1; round <= 5; round++) {
      const actor = await seed(h.pool);
      const lifecycle = [],
        late = [];
      for (const arm of round % 2 ? ["A", "B"] : ["B", "A"]) {
        lifecycle.push(
          await claimAndFinish(h.pool, prisma, actor, arm === "A" ? "user" : "routine"),
        );
        late.push(await usage(h.pool, prisma, actor, arm));
      }
      rounds.push({ round, lifecycle, late });
    }
    return rounds;
  } finally {
    await db.prisma.$disconnect();
    await db.pool.end();
  }
}
