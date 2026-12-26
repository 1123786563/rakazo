-- Additive: older releases never read goals. A later migration adds the policy that lets a
-- member read their own goals, so until then only a system context reaches the table.
CREATE TABLE "goals" (
    "id" TEXT NOT NULL,
    "spaceId" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "membershipId" TEXT NOT NULL,
    "botId" TEXT,
    "threadId" TEXT,
    "creationKey" TEXT NOT NULL,
    "creationHash" TEXT NOT NULL,
    "instructionRef" TEXT NOT NULL,
    "policyRef" TEXT NOT NULL,
    "endsAt" TIMESTAMP(3),
    "phase" TEXT NOT NULL DEFAULT 'idle',
    "generation" BIGINT NOT NULL DEFAULT 1,
    "revision" BIGINT NOT NULL DEFAULT 1,
    "grantEpoch" BIGINT NOT NULL DEFAULT 1,
    "nextSeq" BIGINT NOT NULL DEFAULT 1,
    "checkpointVersion" BIGINT NOT NULL DEFAULT 0,
    "readVersion" BIGINT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "goals_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "goals_spaceId_ownerId_creationKey_key" UNIQUE ("spaceId", "ownerId", "creationKey"),
    CONSTRAINT "goals_phase_check" CHECK ("phase" IN (
        'idle', 'ready', 'running', 'waiting_input', 'waiting_resource', 'paused', 'budget', 'review', 'stopped'
    )),
    CONSTRAINT "goals_generation_check" CHECK ("generation" > 0),
    CONSTRAINT "goals_revision_check" CHECK ("revision" > 0),
    CONSTRAINT "goals_grantEpoch_check" CHECK ("grantEpoch" > 0),
    CONSTRAINT "goals_nextSeq_check" CHECK ("nextSeq" > 0),
    CONSTRAINT "goals_checkpointVersion_check" CHECK ("checkpointVersion" >= 0),
    CONSTRAINT "goals_spaceId_fkey" FOREIGN KEY ("spaceId") REFERENCES "spaces"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "goals_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "goals_botId_fkey" FOREIGN KEY ("botId") REFERENCES "bots"("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "goals_threadId_fkey" FOREIGN KEY ("threadId") REFERENCES "threads"("id") ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE INDEX "goals_spaceId_ownerId_updatedAt_id_idx" ON "goals"("spaceId", "ownerId", "updatedAt" DESC, "id");

ALTER TABLE "goals" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "goals_system" ON "goals" USING ((SELECT app_rls_bypass()));

-- threads has no unique (id, "memberUserId"), and building one on the live chat table takes a
-- migration of its own, so a trigger holds the binding instead: a goal's chat is the member chat
-- of the owner, reached through the membership the row names. Deleting the chat or its bot
-- clears the binding through the foreign key and leaves the goal for review, so removing the
-- chat alone is the one write of these columns that has no chat to check.
CREATE FUNCTION goal_binding_belongs_to_owner() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW."threadId" IS NULL
     AND NEW."spaceId" = OLD."spaceId"
     AND NEW."ownerId" = OLD."ownerId"
     AND NEW."membershipId" = OLD."membershipId" THEN
    RETURN NEW;
  END IF;
  IF NOT EXISTS (
    SELECT 1
    FROM public."space_members" m
    JOIN public."threads" t
      ON t."id" = NEW."threadId" AND t."spaceId" = m."spaceId" AND t."memberUserId" = m."userId"
    WHERE m."id" = NEW."membershipId" AND m."spaceId" = NEW."spaceId" AND m."userId" = NEW."ownerId"
  ) THEN
    RAISE EXCEPTION 'Goal chat and membership must belong to its owner' USING ERRCODE = '23503';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER goal_binding_belongs_to_owner
  BEFORE INSERT OR UPDATE OF "spaceId", "ownerId", "membershipId", "threadId" ON "goals"
  FOR EACH ROW EXECUTE FUNCTION goal_binding_belongs_to_owner();

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rakazo_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON "goals" TO rakazo_app;
  END IF;
END $$;
