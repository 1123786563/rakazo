-- Disposable database only. These are the minimum changes exercised by bridge.mjs.
ALTER TABLE ao.goals ADD UNIQUE(space_id,id);
ALTER TABLE agent_plans ADD COLUMN goal_id text,
  ADD FOREIGN KEY ("spaceId",goal_id) REFERENCES ao.goals(space_id,id);
ALTER TABLE agent_inboxes ADD COLUMN goal_id text,
  ADD FOREIGN KEY ("spaceId",goal_id) REFERENCES ao.goals(space_id,id),
  ALTER COLUMN "taskId" DROP NOT NULL,
  ADD CHECK ("taskId" IS NOT NULL OR goal_id IS NOT NULL);
ALTER TABLE agent_deliveries ADD COLUMN goal_id text,
  ADD FOREIGN KEY ("spaceId",goal_id) REFERENCES ao.goals(space_id,id);

DO $rls$
DECLARE rel text;
BEGIN
  FOREACH rel IN ARRAY ARRAY['agent_plans','agent_inboxes','agent_deliveries']
  LOOP
    EXECUTE format('CREATE POLICY private_goal ON %I AS RESTRICTIVE USING (
      goal_id IS NULL OR (SELECT app_rls_bypass()) OR
      EXISTS (SELECT FROM ao.goals g WHERE g.id=goal_id AND g.space_id="spaceId")
    )', rel);
  END LOOP;
END
$rls$;

DO $writes$
DECLARE rel text;
DECLARE allowed text;
BEGIN
  FOREACH rel IN ARRAY ARRAY['agent_plans','agent_inboxes','agent_deliveries','agent_steps']
  LOOP
    allowed := CASE WHEN rel = 'agent_steps' THEN
      'EXISTS (SELECT FROM agent_plans p WHERE p."taskId"=agent_steps."taskId" AND p.goal_id IS NULL)'
      ELSE 'goal_id IS NULL' END || ' OR (SELECT app_rls_bypass())';
    EXECUTE format('CREATE POLICY internal_insert ON %I AS RESTRICTIVE FOR INSERT WITH CHECK (%s)', rel, allowed);
    EXECUTE format('CREATE POLICY internal_update ON %I AS RESTRICTIVE FOR UPDATE USING (%s) WITH CHECK (%s)', rel, allowed, allowed);
    EXECUTE format('CREATE POLICY internal_delete ON %I AS RESTRICTIVE FOR DELETE USING (%s)', rel, allowed);
  END LOOP;
END
$writes$;
