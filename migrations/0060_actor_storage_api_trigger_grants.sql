-- The actor storage tally is maintained by an entry-version trigger during
-- API uploads and deletes. Runtime API roles therefore need the same
-- write access as the worker roles for this table.

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'briefcase_api') THEN
        GRANT SELECT, INSERT, UPDATE, DELETE
            ON TABLE briefcase.actor_storage_usage TO briefcase_api;
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'briefcase_accounts_api') THEN
        GRANT SELECT, INSERT, UPDATE, DELETE
            ON TABLE briefcase.actor_storage_usage TO briefcase_accounts_api;
    END IF;
END;
$$;
