import { createHash, randomUUID } from "node:crypto";
import { tx } from "./postgres.mjs";

export async function seed(pool) {
  const id = `lab_${randomUUID()}`;
  const actor = {
    space: `${id}-s`,
    owner: `${id}-u`,
    member: `${id}-m`,
    bot: `${id}-b`,
    thread: `${id}-t`,
  };
  await tx(pool, async (c) => {
    for (const sql of [
      `INSERT INTO "user"(id,name,email,"updatedAt") VALUES ($1||'-u','Lab',$1||'@example.invalid',now())`,
      `INSERT INTO organization(id,name,slug,"createdAt") VALUES ($1,'Fixture',$1,now())`,
      `INSERT INTO member(id,"organizationId","userId",role,"createdAt") VALUES ($1,$1,$1||'-u','owner',now())`,
      `INSERT INTO spaces(id,"organizationId",name) VALUES ($1||'-s',$1,'Lab')`,
      `INSERT INTO space_members(id,"spaceId","organizationId","userId","createdAt") VALUES ($1||'-m',$1||'-s',$1,$1||'-u',now())`,
      `INSERT INTO bots(id,"spaceId","userId",name,color,"conversationMode","updatedAt")
     VALUES ($1||'-b',$1||'-s',$1||'-u','Assistant','blue','private',now())`,
      `INSERT INTO threads(id,"spaceId","userId","memberBotId","memberUserId") VALUES ($1||'-t',$1||'-s',$1||'-u',$1||'-b',$1||'-u')`,
    ])
      await c.query(sql, [id]);
  });
  return actor;
}

export async function goal(pool, actor, key = randomUUID(), instruction = "private:instruction") {
  const id = randomUUID();
  const hash = createHash("sha256")
    .update(JSON.stringify([actor.bot, actor.thread, instruction, "policy:lab"]))
    .digest("hex");
  return tx(pool, async (c) => {
    const created = await one(
      c,
      `INSERT INTO ao.goals (id,space_id,owner_id,membership_id,bot_id,thread_id,instruction_ref,creation_key,creation_hash,policy_ref)
       SELECT $1,$2,$3,$4,$5,$6,$7,$8,$9,'policy:lab' FROM space_members m JOIN threads t ON t."spaceId"=m."spaceId"
       WHERE m.id=$4 AND m."userId"=$3 AND m."spaceId"=$2 AND t.id=$6 AND t."memberUserId"=$3 AND t."memberBotId"=$5
       ON CONFLICT(space_id,owner_id,creation_key) DO NOTHING RETURNING id`,
      [id, actor.space, actor.owner, actor.member, actor.bot, actor.thread, instruction, key, hash],
    );
    if (!created) {
      const prior = await one(
        c,
        `SELECT g.id,g.creation_hash FROM ao.goals g JOIN space_members m ON m.id=g.membership_id
        WHERE g.space_id=$1 AND g.owner_id=$2 AND g.creation_key=$3 AND g.membership_id=$4
        AND m."userId"=$2 AND m."spaceId"=$1 AND g.thread_id=$5 AND g.bot_id=$6`,
        [actor.space, actor.owner, key, actor.member, actor.thread, actor.bot],
      );
      if (!prior) throw Error("Unbound actor");
      if (prior.creation_hash !== hash) throw Error("Creation conflict");
      return prior.id;
    }
    await c.query(
      `INSERT INTO ao.sources (goal_id,source_id,binding_ref,mode)
     SELECT $1,source,'lab:'||source,mode FROM (VALUES ('a','append'),('b','append'),
       ('stock','snapshot'),('ledger','delta'),('reminder','append')) source(source,mode)`,
      [id],
    );
    return id;
  });
}

export async function stamp(c, id, command, hash, disposition, subject = null) {
  const g = await c.query(
    `UPDATE ao.goals SET revision=revision+1,updated_at=clock_timestamp()
   WHERE id=$1 RETURNING revision`,
    [id],
  );
  await c.query(
    `INSERT INTO ao.journal(goal_id,command_key,revision,input_hash,actor_kind,disposition,subject_ref)
   VALUES($1,$2,$3,$4,'lab',$5,$6)`,
    [id, command, g.rows[0].revision, hash, disposition, subject],
  );
}

export async function lockGoal(c, id) {
  const [locked] = (
    await c.query(
      "SELECT *,(ends_at IS NOT NULL AND ends_at<=clock_timestamp()) AS expired FROM ao.goals WHERE id=$1 FOR UPDATE",
      [id],
    )
  ).rows;
  if (!locked) throw Error("Unknown fixture");
  return locked;
}

export const one = async (db, sql, args = []) => (await db.query(sql, args)).rows[0];
