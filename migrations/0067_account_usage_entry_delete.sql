-- The entry-version trigger cannot recover an owner after an entry cascade has
-- removed its parent, so subtract that entry's tally before the cascade starts.
CREATE FUNCTION briefcase.track_actor_entry_delete()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, briefcase
AS $$
DECLARE
    stored bigint;
BEGIN
    SELECT COALESCE(sum(size_bytes), 0)
      INTO stored
      FROM briefcase.entry_versions
     WHERE org_id = OLD.org_id AND entry_id = OLD.entry_id;
    IF stored > 0 THEN
        UPDATE briefcase.actor_storage_usage
           SET stored_bytes = GREATEST(stored_bytes - stored, 0)
         WHERE org_id = OLD.org_id
           AND actor_type = OLD.owner_type
           AND actor_id = OLD.owner_id;
    END IF;
    RETURN OLD;
END;
$$;

CREATE TRIGGER entries_track_actor_storage_delete
BEFORE DELETE ON briefcase.entries
FOR EACH ROW
EXECUTE FUNCTION briefcase.track_actor_entry_delete();
