-- Additive. Previous writers omit resultVersion, so every preexisting or new goal starts at zero.
ALTER TABLE "goals"
  ADD COLUMN "resultVersion" BIGINT NOT NULL DEFAULT 0,
  ADD CONSTRAINT "goals_resultVersion_nonnegative" CHECK ("resultVersion" >= 0);

-- Existing RLS still admits writes only in system context. Only the publisher advances a
-- version. Old writers and repeated writes of the current value can leave it as it stands.
CREATE FUNCTION goal_result_version_progresses() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW."resultVersion" <> 0 THEN
      RAISE EXCEPTION 'A new goal has no published result' USING ERRCODE = '23514';
    END IF;
  ELSIF NEW."resultVersion" IS DISTINCT FROM OLD."resultVersion"
        AND NEW."resultVersion"::numeric - OLD."resultVersion"::numeric <> 1 THEN
    RAISE EXCEPTION 'A goal result version advances one at a time' USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER goal_result_version_progresses
  BEFORE INSERT OR UPDATE OF "resultVersion" ON "goals"
  FOR EACH ROW EXECUTE FUNCTION goal_result_version_progresses();

REVOKE EXECUTE ON FUNCTION goal_result_version_progresses() FROM PUBLIC;
