-- Foreign-key cascades run the child triggers without the request setting that
-- protected the parent delete. Keep that setting for the accounting triggers.
CREATE FUNCTION briefcase.set_entry_delete_context()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, briefcase
AS $$
BEGIN
    PERFORM set_config('briefcase.org_id', OLD.org_id, true);
    RETURN OLD;
END;
$$;

CREATE TRIGGER entries_set_delete_context
BEFORE DELETE ON briefcase.entries
FOR EACH ROW
EXECUTE FUNCTION briefcase.set_entry_delete_context();
