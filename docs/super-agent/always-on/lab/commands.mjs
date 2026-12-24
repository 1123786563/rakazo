import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { digest } from "./inbox.mjs";
import { tx } from "./postgres.mjs";
import { goal, one, seed, stamp } from "./seed.mjs";

const { z } = createRequire(
  new URL("../../../../packages/contracts/package.json", import.meta.url),
)("zod");
const revision = z
  .string()
  .regex(/^[1-9][0-9]{0,18}$/)
  .refine((s) => BigInt(s) <= 9223372036854775807n);
export const command = z.strictObject({
  goalId: z.uuid(),
  commandId: z.uuid(),
  expectedRevision: revision,
  op: z.enum(["pause", "resume", "stop"]),
});
const transitions = {
  idle: { pause: "paused", stop: "stopped" },
  paused: { resume: "idle", stop: "stopped" },
  stopped: {},
};

async function apply(pool, actor, input, arm) {
  const parsed = command.safeParse(input);
  if (!parsed.success) return { code: "invalid" };
  const { goalId: id, op, commandId, expectedRevision } = parsed.data;
  const hash = digest([id, op, expectedRevision]);
  return tx(pool, async (c) => {
    const g = await one(
      c,
      `SELECT g.phase,g.revision FROM ao.goals g
      JOIN space_members m ON m.id=g.membership_id AND m."userId"=g.owner_id AND m."spaceId"=g.space_id
      JOIN threads t ON t.id=g.thread_id AND t."memberUserId"=g.owner_id AND t."memberBotId"=g.bot_id AND t."spaceId"=g.space_id
      WHERE g.id=$1 AND g.space_id=$2 AND g.owner_id=$3 FOR UPDATE OF g`,
      [id, actor.space, actor.owner],
    );
    if (!g) return { code: "not_found" };
    const old = await one(
      c,
      "SELECT input_hash,revision,disposition FROM ao.journal WHERE goal_id=$1 AND command_key=$2",
      [id, commandId],
    );
    if (old)
      return old.input_hash === hash
        ? { code: "replayed", revision: old.revision, phase: old.disposition }
        : { code: "idempotency_conflict" };
    if (arm === "B" && expectedRevision !== g.revision) return { code: "stale" };
    const target = transitions[g.phase]?.[op];
    if (!target) return { code: "invalid_transition" };
    await c.query(
      `UPDATE ao.goals SET phase=$2,generation=generation+1,grant_epoch=grant_epoch+1 WHERE id=$1`,
      [id, target],
    );
    await stamp(c, id, commandId, hash, target);
    return { code: "applied", revision: String(BigInt(g.revision) + 1n), phase: target };
  });
}

export async function commands(h) {
  const actor = await seed(h.pool);
  const other = await seed(h.pool);
  const trials = [];
  for (let round = 1; round <= 5; round++) {
    const rows = [];
    for (const arm of round % 2 ? ["A", "B"] : ["B", "A"]) {
      const goalId = await goal(h.pool, actor);
      const input = { goalId, commandId: randomUUID(), expectedRevision: "1", op: "pause" };
      const run = (changes = {}, session = actor) =>
        apply(h.pool, session, { ...input, ...changes }, arm);
      const receipts = await Promise.all([run(), run()]);
      receipts.sort((a, b) => a.code.localeCompare(b.code));
      assert.deepEqual(receipts, [
        { code: "applied", revision: "2", phase: "paused" },
        { code: "replayed", revision: "2", phase: "paused" },
      ]);
      const conflict = await run({ op: "stop" });
      const denied = await run({}, other);
      const malformed = await Promise.all(
        [
          { ownerId: actor.owner },
          { expectedRevision: 1 },
          { expectedRevision: "9223372036854775808" },
          { op: "execute" },
        ].map((v) => run(v)),
      );
      const resume = await run({ commandId: randomUUID(), expectedRevision: "2", op: "resume" });
      const offline = await run({ commandId: randomUUID(), expectedRevision: "1", op: "stop" });
      const replay = await run();
      const current = await one(
        h.pool,
        `SELECT phase,revision,generation,grant_epoch FROM ao.goals WHERE id=$1`,
        [goalId],
      );
      assert.equal(conflict.code, "idempotency_conflict");
      assert.equal(denied.code, "not_found");
      assert(malformed.every((r) => r.code === "invalid"));
      assert.equal(resume.phase, "idle");
      assert.equal(replay.revision, "2");
      assert.equal(offline.code, arm === "A" ? "applied" : "stale");
      assert.equal(current.phase, arm === "A" ? "stopped" : "idle");
      assert.equal(current.generation, current.grant_epoch);
      rows.push({ arm, receipts, conflict, denied, malformed, resume, offline, replay, current });
    }
    trials.push({ round, rows });
  }
  return trials;
}
