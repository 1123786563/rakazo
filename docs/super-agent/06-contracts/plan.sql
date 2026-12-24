-- 在隔离实验中接在 always-on/lab/schema.sql 之后。正式迁移按已合入表名与字段映射。
CREATE TABLE agent_plans (
  task_id text NOT NULL REFERENCES tasks(id),
  revision integer NOT NULL CHECK (revision > 0),
  goal_id text NOT NULL,
  batch_id text NOT NULL,
  generation bigint NOT NULL CHECK (generation > 0),
  version bigint NOT NULL DEFAULT 1 CHECK (version > 0),
  phase text NOT NULL CHECK (phase IN ('draft','active','superseded','verified','partial','failed','cancelled')),
  criteria_ref text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (task_id, revision),
  FOREIGN KEY (goal_id,batch_id) REFERENCES ao.batches(goal_id,batch_id)
);
CREATE UNIQUE INDEX agent_plan_active ON agent_plans (goal_id) WHERE phase = 'active';
CREATE INDEX agent_plan_history ON agent_plans (goal_id, batch_id, revision DESC);
CREATE TABLE agent_steps (
  task_id text NOT NULL,
  revision integer NOT NULL,
  step_key text NOT NULL CHECK (length(step_key) BETWEEN 1 AND 96),
  mode text NOT NULL CHECK (mode IN ('direct','tool','delegate','verify','deliver')),
  state text NOT NULL CHECK (state IN ('blocked','ready','running','waiting','succeeded','failed','cancelled','uncertain')),
  objective_ref text NOT NULL,
  source_digest text NOT NULL,
  child_run_id text UNIQUE REFERENCES runs(id),
  attempt_no integer NOT NULL DEFAULT 0 CHECK (attempt_no >= 0),
  PRIMARY KEY (task_id, revision, step_key),
  FOREIGN KEY (task_id,revision) REFERENCES agent_plans
);
CREATE INDEX agent_step_ready ON agent_steps(task_id,revision,step_key) WHERE state='ready';
CREATE TABLE agent_step_dependencies (
  task_id text NOT NULL,
  revision integer NOT NULL,
  step_key text NOT NULL,
  requires_key text NOT NULL CHECK (requires_key <> step_key),
  PRIMARY KEY(task_id, revision, step_key, requires_key),
  FOREIGN KEY(task_id,revision,step_key) REFERENCES agent_steps,
  FOREIGN KEY(task_id,revision,requires_key) REFERENCES agent_steps
);
CREATE INDEX agent_dependents ON agent_step_dependencies(task_id,revision,requires_key);
CREATE TABLE agent_evidence (
  task_id text NOT NULL,
  revision integer NOT NULL,
  step_key text NOT NULL,
  evidence_key text NOT NULL,
  source_ref text NOT NULL,
  digest text NOT NULL CHECK (digest ~ '^[0-9a-f]{64}$'),
  result_ref text,
  verdict text NOT NULL CHECK (verdict IN ('candidate','verified','rejected')),
  observed_at timestamptz NOT NULL,
  PRIMARY KEY(task_id,revision,step_key,evidence_key),
  FOREIGN KEY(task_id,revision,step_key) REFERENCES agent_steps
);
-- 终端只读经过过滤的投影。下列 RLS 同时保护服务端以普通身份读表的路径。
ALTER TABLE agent_plans ENABLE ROW LEVEL SECURITY;
CREATE POLICY visible_plan ON agent_plans FOR SELECT USING
  (EXISTS (SELECT 1 FROM ao.goals g WHERE g.id = goal_id));
CREATE POLICY server_plan ON agent_plans USING ((SELECT public.app_rls_bypass()));
DO $p$
DECLARE child text;
BEGIN
  FOREACH child IN ARRAY ARRAY['agent_steps','agent_step_dependencies','agent_evidence']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',child);
    EXECUTE format('CREATE POLICY visible_child ON %I FOR SELECT USING
      (EXISTS (SELECT FROM agent_plans p WHERE p.task_id=%I.task_id AND p.revision=%I.revision))',
      child,child,child);
    EXECUTE format('CREATE POLICY server_child ON %I USING ((SELECT public.app_rls_bypass()))',child);
  END LOOP;
END
$p$;
