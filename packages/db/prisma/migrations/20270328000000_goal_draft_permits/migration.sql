-- Isolated prototype. No seed rows or application writer.
CREATE TABLE goal_draft_permits (
  space_id text NOT NULL,
  member_id text NOT NULL,
  thread_id text NOT NULL,
  bot_id text NOT NULL,
  sources text[] NOT NULL,
  currency text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  cap_micros bigint NOT NULL CHECK (cap_micros = 0),
  expires_at timestamptz NOT NULL,
  version bigint NOT NULL CHECK (version > 0),
  revoked_at timestamptz,
  PRIMARY KEY (space_id, member_id, thread_id, bot_id)
);
ALTER TABLE goal_draft_permits ENABLE ROW LEVEL SECURITY;
ALTER TABLE goal_draft_permits FORCE ROW LEVEL SECURITY;
-- Production must apply the repository's system-only policy and grant the trusted
-- provisioning role update access. Tenant-facing routes never query this table directly.

-- A keyed transaction lock is shared by the create transaction and trusted provisioning.
-- The application role receives read privilege only.
CREATE POLICY goal_draft_permits_system_read ON goal_draft_permits
  FOR SELECT USING ((SELECT app_rls_bypass()));

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rakazo_app') THEN
    REVOKE ALL ON goal_draft_permits FROM rakazo_app;
    GRANT SELECT ON goal_draft_permits TO rakazo_app;
  END IF;
END $$;

CREATE FUNCTION lock_goal_draft_permit(text, text, text, text) RETURNS void
LANGUAGE sql VOLATILE AS $$
  SELECT pg_advisory_xact_lock(hashtextextended(jsonb_build_array(
    'goal-draft-permit', $1, $2, $3, $4)::text, 0))
$$;

CREATE FUNCTION lock_goal_draft_permit_write() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Revoke a goal draft permit in place';
  END IF;
  IF TG_OP = 'UPDATE' AND (
    ROW(OLD.space_id, OLD.member_id, OLD.thread_id, OLD.bot_id)
      IS DISTINCT FROM ROW(NEW.space_id, NEW.member_id, NEW.thread_id, NEW.bot_id)
    OR NEW.version <= OLD.version
  ) THEN
    RAISE EXCEPTION 'Goal draft permit scope is immutable and version must advance';
  END IF;
  PERFORM lock_goal_draft_permit(NEW.space_id, NEW.member_id, NEW.thread_id, NEW.bot_id);
  RETURN NEW;
END
$$;
CREATE TRIGGER goal_draft_permits_serialize
  BEFORE INSERT OR UPDATE OR DELETE ON goal_draft_permits
  FOR EACH ROW EXECUTE FUNCTION lock_goal_draft_permit_write();
