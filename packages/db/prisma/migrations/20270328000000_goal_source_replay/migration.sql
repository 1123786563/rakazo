ALTER TABLE "goal_sources"
  ADD COLUMN "replayThrough" BIGINT,
  ADD CONSTRAINT "goal_sources_replay_range" CHECK ("replayThrough" > "cursorVersion");

-- Older writers can also advance a cursor or replace the binding during rollout.
CREATE FUNCTION clear_goal_source_replay() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."epoch" <> OLD."epoch" OR NEW."cursorVersion" >= NEW."replayThrough" THEN
    NEW."replayThrough" := NULL;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER goal_source_replay
  BEFORE UPDATE OF "epoch", "cursorVersion" ON "goal_sources"
  FOR EACH ROW EXECUTE FUNCTION clear_goal_source_replay();
