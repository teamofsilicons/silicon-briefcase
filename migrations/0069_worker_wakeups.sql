-- Every publication (including a restored version) writes a version row.
-- Only this trigger, not the API role, may write the worker's preview table.
CREATE FUNCTION briefcase.queue_preview() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
    INSERT INTO briefcase.entry_previews (org_id, entry_id, version_id)
    VALUES (NEW.org_id, NEW.entry_id, NEW.version_id)
    ON CONFLICT (org_id, entry_id) DO UPDATE SET
        version_id = EXCLUDED.version_id, status = 'pending', attempts = 0,
        image_bytes = NULL, audio_bytes = NULL, error_code = NULL, generated_at = NULL;
    PERFORM pg_notify('briefcase_jobs', 'preview');
    RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION briefcase.queue_preview() FROM PUBLIC;
CREATE TRIGGER queue_preview AFTER INSERT ON briefcase.entry_versions
    FOR EACH ROW EXECUTE FUNCTION briefcase.queue_preview();

-- Notifications are commit-bound hints. Never send tenant data on the channel.
CREATE FUNCTION briefcase.wake_worker() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
    PERFORM pg_notify('briefcase_jobs', TG_ARGV[0]);
    RETURN NULL;
END $$;
CREATE TRIGGER wake_mail AFTER INSERT ON briefcase.outbox_events
    FOR EACH ROW WHEN (NEW.topic = 'briefcase.invitation-email.v1')
    EXECUTE FUNCTION briefcase.wake_worker('mail');
CREATE TRIGGER wake_entry_expiry AFTER INSERT OR UPDATE OF self_destruct_at, link_expires_at, deleted_at
    ON briefcase.entries FOR EACH ROW
    WHEN (NEW.self_destruct_at IS NOT NULL OR NEW.link_expires_at IS NOT NULL)
    EXECUTE FUNCTION briefcase.wake_worker('expiry');
CREATE TRIGGER wake_member_expiry AFTER INSERT OR UPDATE OF expires_at ON briefcase.permission_grants
    FOR EACH ROW WHEN (NEW.expires_at IS NOT NULL) EXECUTE FUNCTION briefcase.wake_worker('expiry');
CREATE TRIGGER wake_group_expiry AFTER INSERT OR UPDATE OF expires_at ON briefcase.group_permission_grants
    FOR EACH ROW WHEN (NEW.expires_at IS NOT NULL) EXECUTE FUNCTION briefcase.wake_worker('expiry');
