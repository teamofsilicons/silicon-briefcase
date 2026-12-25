-- Accounts production uses account-specific runtime roles. Keep the feature
-- tables usable there as well as on installations using the generic roles.

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'briefcase_accounts_api') THEN
        GRANT SELECT ON TABLE briefcase.actor_storage_usage, briefcase.entry_previews TO briefcase_accounts_api;
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'briefcase_accounts_worker') THEN
        GRANT SELECT, INSERT, UPDATE, DELETE
            ON TABLE briefcase.actor_storage_usage, briefcase.entry_previews, briefcase.search_documents
            TO briefcase_accounts_worker;
    END IF;
END;
$$;
