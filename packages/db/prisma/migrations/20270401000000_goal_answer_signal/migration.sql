-- Notify on committed changes from every writer, including workers and older releases.
CREATE OR REPLACE FUNCTION notify_goal_member() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  target_id text;
BEGIN
  IF TG_TABLE_NAME = 'goals' THEN
    target_id := NEW.id;
  ELSE
    target_id := CASE WHEN TG_OP = 'DELETE' THEN OLD."goalId" ELSE NEW."goalId" END;
  END IF;
  -- The answer service publishes this goal after commit so notification failure cannot abort T5.
  IF target_id = current_setting('rakazo.answer_signal_after_commit', true) THEN
    RETURN NULL;
  END IF;
  -- PostgreSQL folds identical notifications in a transaction. Match publishGoalChangeIn
  -- byte for byte, including the compact JSON separators, when both writers signal.
  PERFORM pg_notify('rakazo_events', format(
    '{"topic":%s,"payload":%s}',
    to_json('goal-changes:' || g."spaceId" || ':' || m.id),
    to_json('{"type":"goals"}'::text)
  ))
  FROM public.goals g JOIN public.space_members m
    ON m.id = g."membershipId" AND m."spaceId" = g."spaceId" AND m."userId" = g."ownerId"
  WHERE g.id = target_id;
  RETURN NULL;
END;
$$;
