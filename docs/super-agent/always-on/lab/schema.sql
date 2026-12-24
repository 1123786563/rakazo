CREATE SCHEMA ao;

CREATE TABLE ao.goals (
  id text PRIMARY KEY,
  space_id text NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
  owner_id text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  membership_id text NOT NULL,
  bot_id text REFERENCES bots(id) ON DELETE SET NULL,
  thread_id text REFERENCES threads(id) ON DELETE SET NULL,
  creation_key text NOT NULL,
  creation_hash text NOT NULL,
  instruction_ref text NOT NULL,
  policy_ref text NOT NULL,
  ends_at timestamptz,
  UNIQUE (space_id,owner_id,creation_key),
  generation bigint NOT NULL DEFAULT 1 CHECK (generation > 0),
  revision bigint NOT NULL DEFAULT 1 CHECK (revision > 0),
  grant_epoch bigint NOT NULL DEFAULT 1 CHECK (grant_epoch > 0),
  next_seq bigint NOT NULL DEFAULT 1 CHECK (next_seq > 0),
  checkpoint_version bigint NOT NULL DEFAULT 0 CHECK (checkpoint_version >= 0),
  phase text NOT NULL DEFAULT 'idle' CHECK (phase IN
    ('idle','ready','running','waiting_input','waiting_resource','paused','budget','review','stopped')),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX goal_owner ON ao.goals(space_id,owner_id,updated_at DESC,id);

CREATE TABLE ao.sources (
  goal_id text NOT NULL REFERENCES ao.goals ON DELETE CASCADE,
  source_id text NOT NULL,
  binding_ref text NOT NULL,
  routine_id text UNIQUE REFERENCES routines(id) ON DELETE SET NULL,
  rule_ref text,
  replay_until timestamptz,
  epoch bigint NOT NULL DEFAULT 1 CHECK (epoch > 0),
  mode text NOT NULL CHECK (mode IN ('append','snapshot','delta')),
  cursor_version bigint NOT NULL DEFAULT 0 CHECK (cursor_version >= 0),
  cursor_ref text,
  enabled boolean NOT NULL DEFAULT true,
  PRIMARY KEY (goal_id,source_id)
);

CREATE TABLE ao.timers (
  goal_id text NOT NULL,
  timer_id text NOT NULL,
  version bigint NOT NULL CHECK (version > 0),
  due_at timestamptz NOT NULL,
  zone text NOT NULL,
  state text NOT NULL CHECK (state IN ('armed','fired','cancelled')),
  PRIMARY KEY (goal_id,timer_id),
  FOREIGN KEY (goal_id,timer_id) REFERENCES ao.sources ON DELETE CASCADE
);
CREATE INDEX armed_time ON ao.timers(due_at,goal_id) WHERE state='armed';

CREATE TABLE ao.batches (
  goal_id text NOT NULL REFERENCES ao.goals ON DELETE CASCADE,
  batch_id text NOT NULL,
  run_id text UNIQUE REFERENCES runs(id) ON DELETE SET NULL,
  generation bigint NOT NULL,
  state text NOT NULL CHECK (state IN ('open','closed','aborted')),
  PRIMARY KEY (goal_id,batch_id)
);
CREATE UNIQUE INDEX one_open ON ao.batches(goal_id) WHERE state='open';

CREATE TABLE ao.inbox (
  goal_id text NOT NULL,
  seq bigint NOT NULL,
  source_id text NOT NULL,
  epoch bigint NOT NULL,
  generation bigint NOT NULL CHECK (generation>0),
  event_key text NOT NULL CHECK (octet_length(event_key) BETWEEN 1 AND 192),
  kind text NOT NULL,
  input_ref text,
  payload_hash text NOT NULL,
  source_version bigint,
  received_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  state text NOT NULL CHECK (state IN ('gap','ready','attached','applied','obsolete','held','quarantined')),
  batch_id text,
  PRIMARY KEY (goal_id,seq),
  FOREIGN KEY (goal_id,source_id) REFERENCES ao.sources ON DELETE CASCADE,
  FOREIGN KEY (goal_id,batch_id) REFERENCES ao.batches,
  UNIQUE (goal_id,source_id,epoch,event_key),
  CHECK (state <> 'attached' OR batch_id IS NOT NULL)
);
CREATE INDEX unbound ON ao.inbox(goal_id,seq) WHERE state='ready';
CREATE INDEX batch_events ON ao.inbox(goal_id,batch_id) WHERE batch_id IS NOT NULL;
CREATE UNIQUE INDEX version_event ON ao.inbox(goal_id,source_id,epoch,source_version)
  WHERE source_version IS NOT NULL AND state NOT IN ('quarantined','obsolete');

CREATE TABLE ao.checkpoints (
  goal_id text NOT NULL,
  version bigint NOT NULL CHECK (version > 0),
  generation bigint NOT NULL,
  batch_id text NOT NULL,
  step_key text NOT NULL,
  schema_version smallint NOT NULL DEFAULT 1,
  progress jsonb NOT NULL CHECK (jsonb_typeof(progress)='object' AND octet_length(progress::text)<=16384),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (goal_id,version),
  FOREIGN KEY (goal_id,batch_id) REFERENCES ao.batches ON DELETE CASCADE,
  UNIQUE (goal_id,step_key)
);

CREATE TABLE ao.actions (
  goal_id text NOT NULL,
  action_id text NOT NULL,
  batch_id text NOT NULL,
  effect_id text UNIQUE REFERENCES external_effects(id) ON DELETE SET NULL,
  request_hash text NOT NULL,
  intent_ref text,
  source_id text,
  FOREIGN KEY (goal_id,source_id) REFERENCES ao.sources,
  grant_epoch bigint NOT NULL,
  connection_version bigint NOT NULL,
  expires_at timestamptz NOT NULL,
  wait_message_id text,
  state text NOT NULL CHECK (state IN
    ('pending','approved','denied','expired','invalidated','sending','confirmed','uncertain','failed')),
  attempt bigint NOT NULL DEFAULT 0,
  receipt_ref text,
  PRIMARY KEY (goal_id,action_id),
  FOREIGN KEY (goal_id,batch_id) REFERENCES ao.batches ON DELETE CASCADE,
  CHECK (state<>'confirmed' OR receipt_ref IS NOT NULL)
);
CREATE INDEX approval_expiry ON ao.actions(expires_at) WHERE state='pending';

CREATE TABLE ao.budget_windows (
  goal_id text NOT NULL REFERENCES ao.goals ON DELETE CASCADE,
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  cap_micros bigint NOT NULL CHECK (cap_micros>=0),
  held_micros bigint NOT NULL DEFAULT 0 CHECK (held_micros>=0),
  spent_micros bigint NOT NULL DEFAULT 0 CHECK (spent_micros>=0),
  PRIMARY KEY (goal_id,starts_at),
  CHECK (ends_at>starts_at)
);
CREATE TABLE ao.reservations (
  goal_id text NOT NULL,
  starts_at timestamptz NOT NULL,
  call_id text PRIMARY KEY,
  upper_micros bigint NOT NULL CHECK (upper_micros>0),
  state text NOT NULL CHECK (state IN ('held','unknown','settled','released')),
  actual_micros bigint CHECK (actual_micros>=0),
  FOREIGN KEY (goal_id,starts_at) REFERENCES ao.budget_windows ON DELETE CASCADE,
  CHECK ((state='settled')=(actual_micros IS NOT NULL))
);

CREATE TABLE ao.outbox (
  goal_id text NOT NULL REFERENCES ao.goals ON DELETE CASCADE,
  delivery_key text NOT NULL,
  generation bigint NOT NULL CHECK (generation>0),
  grant_epoch bigint NOT NULL CHECK (grant_epoch>0),
  action_id text,
  FOREIGN KEY (goal_id,action_id) REFERENCES ao.actions,
  recipient_key text NOT NULL,
  channel text NOT NULL,
  body_ref text,
  payload_hash text NOT NULL,
  not_before timestamptz NOT NULL,
  state text NOT NULL CHECK (state IN
    ('pending','deferred','sending','accepted','confirmed','cancelled','uncertain','failed')),
  attempt bigint NOT NULL DEFAULT 0,
  lease_until timestamptz,
  receipt_ref text,
  PRIMARY KEY (goal_id,delivery_key,recipient_key,channel),
  CHECK (state <> 'sending' OR lease_until IS NOT NULL),
  CHECK (state NOT IN ('accepted','confirmed') OR receipt_ref IS NOT NULL)
);
CREATE INDEX due_delivery ON ao.outbox(not_before,goal_id) WHERE state IN ('pending','deferred');

CREATE TABLE ao.journal (
  goal_id text NOT NULL REFERENCES ao.goals ON DELETE CASCADE,
  command_key text NOT NULL,
  revision bigint NOT NULL,
  input_hash text NOT NULL,
  actor_kind text NOT NULL,
  disposition text NOT NULL,
  subject_ref text,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  reason text,
  rule_version text,
  PRIMARY KEY (goal_id,command_key)
);
CREATE INDEX changes ON ao.journal(goal_id,revision,command_key);

ALTER TABLE ao.goals ENABLE ROW LEVEL SECURITY;
CREATE POLICY owner_read ON ao.goals FOR SELECT USING (
  space_id = nullif(current_setting('app.space_id',true),'')
  AND owner_id = nullif(current_setting('app.user_id',true),'')
  AND EXISTS (SELECT FROM public.space_members m WHERE m.id=membership_id
              AND m."spaceId"=space_id AND m."userId"=owner_id)
  AND EXISTS (SELECT FROM public.threads t WHERE t.id=thread_id AND t."spaceId"=space_id
              AND t."memberUserId"=owner_id AND t."memberBotId"=bot_id)
);
CREATE POLICY server ON ao.goals USING ((SELECT public.app_rls_bypass()));

DO $policies$
DECLARE child text;
BEGIN
  FOREACH child IN ARRAY ARRAY['sources','timers','batches','inbox','checkpoints','actions',
                                'budget_windows','reservations','outbox','journal']
  LOOP
    EXECUTE format('ALTER TABLE ao.%I ENABLE ROW LEVEL SECURITY',child);
    EXECUTE format('CREATE POLICY owner_read ON ao.%I FOR SELECT USING
      (EXISTS (SELECT FROM ao.goals g WHERE g.id=goal_id))',child);
    EXECUTE format('CREATE POLICY server ON ao.%I USING ((SELECT public.app_rls_bypass()))',child);
  END LOOP;
END
$policies$;
