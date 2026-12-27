-- A goal is read by the member instance that created it, while that membership and its private
-- chat anchor still exist, and only in the Space the row names. The helper carries the
-- cross-tenant bypass so the policy itself stays a plain predicate beside the Space policies.
CREATE FUNCTION app_goal_readable(
  space_id text,
  owner_id text,
  membership_id text,
  bot_id text,
  thread_id text
) RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
  AS $$
    SELECT public.app_rls_bypass()
      OR (owner_id = NULLIF(current_setting('app.user_id', true), '')
        AND space_id = NULLIF(current_setting('app.space_id', true), '')
        AND EXISTS (
          SELECT 1 FROM public.space_members m
          WHERE m."id" = membership_id
            AND m."spaceId" = space_id
            AND m."userId" = owner_id
        )
        AND EXISTS (
          SELECT 1 FROM public.threads t
          WHERE t."id" = thread_id
            AND t."spaceId" = space_id
            AND t."memberUserId" = owner_id
            AND t."memberBotId" = bot_id
        ))
  $$;

-- Reads only: the request role never inserts, updates or deletes a goal, even its own.
-- A system context keeps writing through goals_system and the binding trigger.
CREATE POLICY "goals_tenant" ON "goals" FOR SELECT
  USING ("spaceId" = NULLIF(current_setting('app.space_id', true), ''));

-- Restrictive, so the Space policy above or any later permissive policy cannot authorize a
-- goal on its own: the owner, the original member instance and the chat anchor must match too.
CREATE POLICY "goals_owner" ON "goals" AS RESTRICTIVE FOR SELECT
  USING (app_goal_readable("spaceId", "ownerId", "membershipId", "botId", "threadId"));
