-- The production roles include the Accounts namespace. Older migrations grant
-- the legacy names, so finish the empty-database path for the current roles.
DO $$
DECLARE
    runtime_role text;
BEGIN
    FOREACH runtime_role IN ARRAY ARRAY['briefcase_accounts_api', 'briefcase_accounts_worker'] LOOP
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = runtime_role) THEN
            EXECUTE format('GRANT USAGE ON SCHEMA briefcase TO %I', runtime_role);
            EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA briefcase TO %I', runtime_role);
            EXECUTE format('GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA briefcase TO %I', runtime_role);
            EXECUTE format('GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA briefcase TO %I', runtime_role);
        END IF;
    END LOOP;
END;
$$;

REVOKE ALL ON briefcase.identity_link_runs, briefcase.identity_links,
    briefcase.identity_link_ledger, briefcase.legacy_path_aliases
    FROM briefcase_accounts_api, briefcase_accounts_worker;
