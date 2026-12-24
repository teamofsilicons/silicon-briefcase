-- Preview assets, semantic search vectors, and per-actor storage tallies.
-- All three projections are additive. Existing clients and rows remain valid.

ALTER TABLE briefcase.entry_versions
    ADD COLUMN owner_type text,
    ADD COLUMN owner_id text;

UPDATE briefcase.entry_versions AS version
   SET owner_type = entry.owner_type,
       owner_id = entry.owner_id
  FROM briefcase.entries AS entry
 WHERE entry.org_id = version.org_id
   AND entry.entry_id = version.entry_id
   AND version.owner_type IS NULL;

CREATE INDEX entry_versions_owner_idx
    ON briefcase.entry_versions (org_id, owner_type, owner_id);

CREATE TABLE briefcase.actor_storage_usage (
    org_id text NOT NULL,
    actor_type text NOT NULL CHECK (actor_type IN ('carbon', 'silicon')),
    actor_id text NOT NULL,
    stored_bytes bigint NOT NULL DEFAULT 0 CHECK (stored_bytes >= 0),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (org_id, actor_type, actor_id),
    FOREIGN KEY (org_id, actor_type, actor_id)
        REFERENCES briefcase.organization_members (org_id, actor_type, actor_id)
        ON DELETE CASCADE
);

CREATE TRIGGER actor_storage_usage_set_updated_at
BEFORE UPDATE ON briefcase.actor_storage_usage
FOR EACH ROW
EXECUTE FUNCTION briefcase.set_updated_at();

INSERT INTO briefcase.actor_storage_usage (org_id, actor_type, actor_id, stored_bytes)
SELECT version.org_id, entry.owner_type, entry.owner_id, SUM(version.size_bytes)
  FROM briefcase.entry_versions AS version
  JOIN briefcase.entries AS entry
    ON entry.org_id = version.org_id AND entry.entry_id = version.entry_id
 GROUP BY version.org_id, entry.owner_type, entry.owner_id
ON CONFLICT (org_id, actor_type, actor_id) DO UPDATE
    SET stored_bytes = EXCLUDED.stored_bytes;

CREATE FUNCTION briefcase.track_actor_stored_bytes()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, briefcase
AS $$
DECLARE
    changed_org text;
    changed_type text;
    changed_id text;
    delta bigint;
BEGIN
    IF TG_OP = 'INSERT' THEN
        changed_org := NEW.org_id;
        changed_type := NEW.owner_type;
        changed_id := NEW.owner_id;
    ELSE
        changed_org := OLD.org_id;
        changed_type := OLD.owner_type;
        changed_id := OLD.owner_id;
    END IF;

    -- Older fixtures and third-party imports may not carry the additive
    -- owner projection. Resolve it while the entry still exists.
    IF changed_type IS NULL OR changed_id IS NULL THEN
        SELECT entry.owner_type, entry.owner_id
          INTO changed_type, changed_id
          FROM briefcase.entries AS entry
         WHERE entry.org_id = changed_org
           AND entry.entry_id = CASE WHEN TG_OP = 'INSERT' THEN NEW.entry_id ELSE OLD.entry_id END;
    END IF;
    IF changed_type IS NULL OR changed_id IS NULL THEN
        RETURN NULL;
    END IF;

    delta := CASE WHEN TG_OP = 'INSERT' THEN NEW.size_bytes ELSE -OLD.size_bytes END;
    INSERT INTO briefcase.actor_storage_usage AS usage_row
        (org_id, actor_type, actor_id, stored_bytes)
    VALUES (changed_org, changed_type, changed_id, GREATEST(delta, 0))
    ON CONFLICT (org_id, actor_type, actor_id) DO UPDATE
        SET stored_bytes = GREATEST(usage_row.stored_bytes + delta, 0);
    RETURN NULL;
END;
$$;

CREATE TRIGGER entry_versions_track_actor_stored_bytes
AFTER INSERT OR DELETE ON briefcase.entry_versions
FOR EACH ROW
EXECUTE FUNCTION briefcase.track_actor_stored_bytes();

ALTER TABLE briefcase.actor_storage_usage ENABLE ROW LEVEL SECURITY;
ALTER TABLE briefcase.actor_storage_usage FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON briefcase.actor_storage_usage
    USING (org_id = briefcase.current_org_id())
    WITH CHECK (org_id = briefcase.current_org_id());
REVOKE ALL ON TABLE briefcase.actor_storage_usage FROM PUBLIC;

CREATE TABLE briefcase.entry_previews (
    org_id text NOT NULL,
    entry_id uuid NOT NULL,
    version_id uuid NOT NULL,
    status text NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'ready', 'failed')),
    content_type text NOT NULL DEFAULT 'image/svg+xml',
    image_bytes bytea,
    width integer NOT NULL DEFAULT 640 CHECK (width > 0),
    height integer NOT NULL DEFAULT 360 CHECK (height > 0),
    error_code text,
    generated_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (org_id, entry_id),
    FOREIGN KEY (org_id, entry_id, version_id)
        REFERENCES briefcase.entry_versions (org_id, entry_id, version_id)
        ON DELETE CASCADE,
    CHECK ((status = 'ready') = (image_bytes IS NOT NULL)),
    CHECK ((status = 'failed') = (error_code IS NOT NULL)),
    CHECK ((status = 'ready') = (generated_at IS NOT NULL))
);

CREATE INDEX entry_previews_status_idx
    ON briefcase.entry_previews (org_id, status, updated_at, entry_id);

CREATE TRIGGER entry_previews_set_updated_at
BEFORE UPDATE ON briefcase.entry_previews
FOR EACH ROW
EXECUTE FUNCTION briefcase.set_updated_at();

ALTER TABLE briefcase.entry_previews ENABLE ROW LEVEL SECURITY;
ALTER TABLE briefcase.entry_previews FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON briefcase.entry_previews
    USING (org_id = briefcase.current_org_id())
    WITH CHECK (org_id = briefcase.current_org_id());
REVOKE ALL ON TABLE briefcase.entry_previews FROM PUBLIC;

ALTER TABLE briefcase.search_documents
    ADD COLUMN embedding real[],
    ADD COLUMN embedding_model text,
    ADD COLUMN embedding_version_id uuid,
    ADD COLUMN embedding_status text NOT NULL DEFAULT 'pending'
        CHECK (embedding_status IN ('pending', 'indexed', 'unsupported', 'failed')),
    ADD COLUMN embedding_error_code text,
    ADD COLUMN embedding_updated_at timestamptz;

ALTER TABLE briefcase.search_documents
    ADD CONSTRAINT search_documents_embedding_state_check CHECK (
        (embedding_status = 'indexed' AND embedding IS NOT NULL AND embedding_model IS NOT NULL
            AND embedding_version_id IS NOT NULL
            AND embedding_updated_at IS NOT NULL AND embedding_error_code IS NULL)
        OR (embedding_status = 'failed' AND embedding IS NULL AND embedding_error_code IS NOT NULL)
        OR (embedding_status IN ('pending', 'unsupported') AND embedding IS NULL
            AND embedding_error_code IS NULL)
    );

CREATE INDEX search_documents_embedding_status_idx
    ON briefcase.search_documents (org_id, embedding_status, updated_at, entry_id);

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'briefcase_api') THEN
        EXECUTE 'GRANT SELECT ON TABLE briefcase.actor_storage_usage, briefcase.entry_previews TO briefcase_api';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'briefcase_worker') THEN
        EXECUTE 'GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE briefcase.actor_storage_usage TO briefcase_worker';
        EXECUTE 'GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE briefcase.entry_previews TO briefcase_worker';
        EXECUTE 'GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE briefcase.search_documents TO briefcase_worker';
    END IF;
END;
$$;
