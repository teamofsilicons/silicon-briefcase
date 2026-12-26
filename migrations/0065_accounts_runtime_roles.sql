-- Most migrations before this one give rights to briefcase_api and briefcase_worker only. In a new database that has
-- only today's production users, give those the same rights and no more. A user who may use the schema already has its
-- rights: in a copied database nothing changes.
DO $$
DECLARE
    called text;
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'briefcase_accounts_api')
       AND NOT has_schema_privilege('briefcase_accounts_api', 'briefcase', 'USAGE') THEN
        GRANT USAGE ON SCHEMA briefcase TO briefcase_accounts_api;
        GRANT SELECT, INSERT, UPDATE, DELETE ON
            briefcase.access_requests, briefcase.actor_storage_usage, briefcase.audit_events,
            briefcase.call_budgets, briefcase.entries, briefcase.entry_closure, briefcase.entry_versions,
            briefcase.group_permission_grants, briefcase.idempotency_records, briefcase.member_contacts,
            briefcase.multipart_parts, briefcase.multipart_uploads, briefcase.organization_member_tags,
            briefcase.organization_members, briefcase.organization_storage_configs,
            briefcase.organization_tags, briefcase.organizations, briefcase.outbox_events,
            briefcase.permission_grants, briefcase.search_documents, briefcase.share_reviews,
            briefcase.staged_uploads, briefcase.tag_permission_grants,
            briefcase.testing_environment_idempotency, briefcase.testing_environments,
            briefcase.webhook_receipts
            TO briefcase_accounts_api;
        GRANT SELECT, INSERT, UPDATE ON
            briefcase.account_id_history, briefcase.accounts, briefcase.delegated_uploads,
            briefcase.honeycomb_environments, briefcase.honeycomb_operations, briefcase.notifications,
            briefcase.organization_usage
            TO briefcase_accounts_api;
        GRANT SELECT ON
            briefcase.account_uuid_mappings, briefcase.effective_permission_grants,
            briefcase.entry_previews, briefcase.invite_history
            TO briefcase_accounts_api;
        IF to_regclass('briefcase.identifier_path_aliases') IS NOT NULL THEN
            GRANT SELECT ON briefcase.identifier_path_aliases TO briefcase_accounts_api;
        END IF;
        GRANT SELECT, INSERT, DELETE ON
            briefcase.bug_reports, briefcase.contact_connections, briefcase.share_review_senders,
            briefcase.silicon_share_allowances
            TO briefcase_accounts_api;
        GRANT SELECT, INSERT ON
            briefcase.accounts_webhook_receipts
            TO briefcase_accounts_api;
        GRANT INSERT ON
            briefcase.object_cleanup_jobs
            TO briefcase_accounts_api;
        FOR called IN
            SELECT f.oid::regprocedure::text FROM pg_catalog.pg_proc AS f
             WHERE f.pronamespace = 'briefcase'::regnamespace AND f.proname = ANY (ARRAY[
                'active_testing_environment_count', 'active_testing_environment_iam_candidates',
                'current_org_id', 'current_testing_environment_has_iam_projection', 'database_identity',
                'delegated_upload_drive', 'deliver_notification',
                'discovered_testing_webhook_candidates', 'entry_drive',
                'erase_current_testing_environment', 'erase_deleted_account_drive',
                'group_shared_drives', 'honeycomb_active_environment_count',
                'honeycomb_activity_outbox', 'honeycomb_cleanup_pending', 'honeycomb_discovery_matches',
                'honeycomb_discovery_revision', 'honeycomb_environment_access',
                'honeycomb_owned_environment', 'honeycomb_purge_data', 'insert_entry_closure',
                'move_entry_closure', 'new_uuid_v7', 'observe_api_contract',
                'prepare_current_testing_environment_clean',
                'prepare_current_testing_environment_delegated_cleanup', 'prevent_entry_version_update',
                'principal_drives', 'protect_multipart_storage_descriptor',
                'protect_storage_config_descriptor', 'public_testing_environment_version',
                'purge_current_testing_environment', 'require_current_file_version',
                'reserve_drive_root_names', 'reset_current_iam_testing_environment',
                'resolve_iam_identity_key', 'resolve_iam_organization_id', 'resolve_identifier_path',
                'resolve_legacy_location', 'revoke_deleted_account_shares', 'set_updated_at',
                'shared_with_groups', 'shared_with_people', 'shared_with_principal', 'sign_bits',
                'testing_environment_by_iam_digest', 'testing_environment_by_root_digest',
                'testing_environment_version_matches', 'touch_testing_environment',
                'touch_testing_environment_generation', 'validate_entry_parent'
             ])
        LOOP
            EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO briefcase_accounts_api', called);
        END LOOP;
    END IF;

    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'briefcase_accounts_worker')
       AND NOT has_schema_privilege('briefcase_accounts_worker', 'briefcase', 'USAGE') THEN
        GRANT USAGE ON SCHEMA briefcase TO briefcase_accounts_worker;
        GRANT SELECT, INSERT, UPDATE, DELETE ON
            briefcase.access_requests, briefcase.actor_storage_usage, briefcase.audit_events,
            briefcase.call_budgets, briefcase.delegated_uploads, briefcase.entries, briefcase.entry_closure,
            briefcase.entry_previews, briefcase.entry_versions, briefcase.group_permission_grants,
            briefcase.idempotency_records, briefcase.member_contacts, briefcase.multipart_parts,
            briefcase.multipart_uploads, briefcase.notifications, briefcase.object_cleanup_jobs,
            briefcase.organization_member_tags, briefcase.organization_members,
            briefcase.organization_storage_configs, briefcase.organization_tags, briefcase.organizations,
            briefcase.outbox_events, briefcase.permission_grants, briefcase.search_documents,
            briefcase.staged_uploads, briefcase.tag_permission_grants, briefcase.webhook_receipts
            TO briefcase_accounts_worker;
        GRANT SELECT, DELETE ON
            briefcase.accounts_webhook_receipts, briefcase.bug_reports, briefcase.share_reviews,
            briefcase.silicon_share_allowances, briefcase.testing_environment_idempotency
            TO briefcase_accounts_worker;
        GRANT SELECT ON
            briefcase.account_id_history, briefcase.account_uuid_mappings,
            briefcase.effective_permission_grants
            TO briefcase_accounts_worker;
        GRANT SELECT, UPDATE ON
            briefcase.accounts, briefcase.api_contracts
            TO briefcase_accounts_worker;
        GRANT SELECT, INSERT, UPDATE ON
            briefcase.organization_usage
            TO briefcase_accounts_worker;
        GRANT SELECT, UPDATE, DELETE ON
            briefcase.testing_environments
            TO briefcase_accounts_worker;
        FOR called IN
            SELECT f.oid::regprocedure::text FROM pg_catalog.pg_proc AS f
             WHERE f.pronamespace = 'briefcase'::regnamespace AND f.proname = ANY (ARRAY[
                'current_org_id', 'database_identity', 'erase_current_testing_environment',
                'honeycomb_environment_access', 'honeycomb_owned_environment', 'insert_entry_closure',
                'move_entry_closure', 'new_uuid_v7', 'prepare_current_testing_environment_clean',
                'prepare_current_testing_environment_delegated_cleanup', 'prevent_entry_version_update',
                'protect_multipart_storage_descriptor', 'protect_storage_config_descriptor',
                'purge_current_testing_environment', 'require_current_file_version',
                'reserve_drive_root_names', 'set_updated_at', 'sign_bits',
                'testing_environment_version_matches', 'validate_entry_parent'
             ])
        LOOP
            EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO briefcase_accounts_worker', called);
        END LOOP;
    END IF;
END;
$$;

-- These rules let the functions of the tables' owner look across all accounts. They were made for the owner of that
-- time by name. After a copy to a server where the owner has another name, those functions would find nothing.
DO $$
DECLARE
    rule record;
BEGIN
    FOR rule IN
        SELECT polname, polrelid::regclass::text AS on_table FROM pg_catalog.pg_policy
         WHERE polname IN ('drive_definer_lookup', 'history_writer')
           AND polrelid IN (SELECT oid FROM pg_catalog.pg_class WHERE relnamespace = 'briefcase'::regnamespace)
    LOOP
        EXECUTE format('ALTER POLICY %I ON %s TO CURRENT_USER', rule.polname, rule.on_table);
    END LOOP;
END;
$$;
