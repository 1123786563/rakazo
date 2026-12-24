INSERT INTO ao.goals(id,space_id,owner_id,membership_id,bot_id,thread_id,creation_key,creation_hash,instruction_ref,policy_ref,phase)
VALUES ('g','s','u','m','bot','t','cmd','h','instruction','policy','running');
INSERT INTO ao.batches VALUES ('g','b','r',1,'open');
INSERT INTO ao.actions(goal_id, action_id, batch_id, request_hash, grant_epoch, connection_version, expires_at,state)
  VALUES ('g','a','b','hash1',1,1,now()+interval '1 hour','approved'),
         ('g','a2','b','hash2',1,1,now()+interval '1 hour','approved');
INSERT INTO ao.outbox(goal_id,delivery_key,generation,grant_epoch,action_id,recipient_key,channel,payload_hash,not_before,state)
  VALUES ('g','key1',1,1,'a','recipient','local','hash1',now(),'pending');
INSERT INTO agent_plans(task_id,revision,goal_id,batch_id,generation,phase,criteria_ref)
  VALUES ('root',1,'g','b',1,'active','criteria');
INSERT INTO agent_steps(task_id,revision,step_key,mode,state,objective_ref,source_digest,child_run_id)
  VALUES ('root',1,'read','delegate','running','readRef','source1','child'),
         ('root',1,'verify','verify','blocked','verifyRef','source1',NULL);
INSERT INTO agent_step_dependencies VALUES ('root',1,'verify','read');
INSERT INTO agent_evidence VALUES ('root',1,'read','e','ref',repeat('0',64),'obj','candidate',now());
-- pg_database_owner 仅在该库生效。pg_read_all_data 是已有的非 BYPASSRLS 读取角色。
CREATE TABLE receiver (delivery_key text PRIMARY KEY, payload_hash text NOT NULL, receipt text NOT NULL);
