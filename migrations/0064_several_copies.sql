-- What several copies of the API and the worker have to share. Only new tables.

-- Large bodies on their way through Briefcase's own bucket. A copy writes its
-- row before the object exists and deletes it after the object is gone, so a
-- copy that stops in between leaves a row, and the worker deletes the object.
CREATE TABLE briefcase.staged_uploads (
    staging_id uuid PRIMARY KEY,
    bucket_name text NOT NULL,
    storage_region text NOT NULL,
    storage_prefix text NOT NULL,
    object_key text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    -- Longer than any request may take.
    cleanup_after timestamptz NOT NULL DEFAULT clock_timestamp() + interval '24 hours'
);
CREATE INDEX staged_uploads_cleanup_idx ON briefcase.staged_uploads (cleanup_after);
COMMENT ON TABLE briefcase.staged_uploads IS
    'Temporary objects of running uploads. They hold no published file; no drive owns them yet.';

-- Calls all copies together may make to another service: one row per limit.
CREATE TABLE briefcase.call_budgets (
    name text PRIMARY KEY,
    tokens double precision NOT NULL,
    refilled_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
COMMENT ON TABLE briefcase.call_budgets IS
    'Token buckets shared by every copy, such as lookups at Silicon Accounts.';

REVOKE ALL ON briefcase.staged_uploads, briefcase.call_budgets FROM PUBLIC;

DO $$
DECLARE
    runtime_role text;
BEGIN
    FOREACH runtime_role IN ARRAY ARRAY[
        'briefcase_api', 'briefcase_worker', 'briefcase_accounts_api', 'briefcase_accounts_worker'
    ] LOOP
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = runtime_role) THEN
            EXECUTE format(
                'GRANT SELECT, INSERT, UPDATE, DELETE ON briefcase.staged_uploads, briefcase.call_budgets TO %I',
                runtime_role
            );
        END IF;
    END LOOP;
END;
$$;
