import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createDb } from "../../../../packages/db/src/database/client.ts";
import { asSystem } from "../../../../packages/db/src/database/row-security.ts";

const { url, file, input, job, atomic } = JSON.parse(readFileSync(0, "utf8"));
const address = new URL(url);
assert.equal(address.hostname, "127.0.0.1");
assert.equal(address.pathname, "/ao_lab");
const { commitAnswerRunInput } = await import(file);
const prisma = asSystem(createDb(url, { encryptContent: false }).prisma);
const { id, run, fence } = job;
assert.equal(input.runId, run);

await prisma.$transaction(async (tx) => {
  const outcome = await commitAnswerRunInput(tx, input);
  assert.equal(outcome?.approval?.effectId, input.approvalEffectId);
  assert.equal(outcome.approval.decision, "allow");
  if (!atomic) return;
  assert.equal(
    await tx.$executeRaw`
    UPDATE ao.actions a SET state='approved', wait_message_id=${input.messageId}
    FROM ao.goals g,ao.sources s,ao.batches b,space_members m,external_effects e
    WHERE a.goal_id=${id} AND g.id=a.goal_id AND g.phase='waiting_input'
      AND g.owner_id=${input.answeredByUserId} AND g.membership_id=m.id
      AND m."userId"=g.owner_id AND m."spaceId"=g.space_id
      AND a.batch_id=b.batch_id AND b.run_id=${run} AND b.goal_id=g.id AND b.state='open'
      AND g.generation=b.generation AND g.grant_epoch=a.grant_epoch
      AND s.goal_id=g.id AND s.source_id=a.source_id AND s.enabled AND s.epoch=a.connection_version
      AND e.id=a.effect_id AND e.id=${input.approvalEffectId} AND e.status='approved'
      AND s.cursor_version=(e.request->>'version')::bigint
      AND a.request_hash=encode(sha256(convert_to(e.request::text,'UTF8')),'hex')
      AND a.state='pending' AND a.expires_at>clock_timestamp()`,
    1,
  );
  await tx.$executeRaw`UPDATE ao.goals SET phase='ready',revision=revision+1 WHERE id=${id}`;
  await tx.$executeRaw`INSERT INTO ao.journal(goal_id,command_key,revision,input_hash,actor_kind,disposition,subject_ref)
    SELECT a.goal_id,'answer',g.revision,a.request_hash,'owner','approved',a.effect_id
    FROM ao.goals g JOIN ao.actions a ON a.goal_id=g.id WHERE g.id=${id}`;
  await tx.$executeRaw`SELECT graphile_worker.remove_job(${`goal.expire:${run}:${fence}`})`;
  await tx.$executeRaw`SELECT graphile_worker.add_job('goal.recover',${JSON.stringify(job)}::json,
    run_at=>clock_timestamp()+interval '330 seconds',job_key=>${`goal.recover:${run}:${fence}`})`;
});
process.kill(process.pid, "SIGKILL");
