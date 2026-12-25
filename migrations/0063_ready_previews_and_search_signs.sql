-- Previews made by the render function, and a quick first look at embeddings.

-- In the order an upload takes them, so the two cannot end up waiting for each other.
SET LOCAL lock_timeout = '10s';
LOCK TABLE briefcase.entries, briefcase.search_documents, briefcase.entry_previews IN ACCESS EXCLUSIVE MODE;

ALTER TABLE briefcase.entry_previews
    -- Tries by the render function: a file it cannot finish gets a card in the end.
    ADD COLUMN attempts smallint NOT NULL DEFAULT 0,
    -- Size of a sound file's light copy, when it has one.
    ADD COLUMN audio_bytes bigint CHECK (audio_bytes > 0);

-- One bit per number of an embedding, its sign. Counting the bits two of them differ in ranks
-- files almost as well as multiplying their hundreds of numbers, at a fraction of the work.
CREATE FUNCTION briefcase.sign_bits(embedding real[]) RETURNS varbit
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
AS $$
    SELECT string_agg(CASE WHEN value < 0 THEN '0' ELSE '1' END, '' ORDER BY position)::varbit
      FROM unnest(embedding) WITH ORDINALITY AS item(value, position)
$$;
REVOKE ALL ON FUNCTION briefcase.sign_bits(real[]) FROM PUBLIC;

ALTER TABLE briefcase.search_documents
    ADD COLUMN embedding_attempts smallint NOT NULL DEFAULT 0,
    ADD COLUMN embedding_signs varbit GENERATED ALWAYS AS (briefcase.sign_bits(embedding)) STORED;

DO $$
DECLARE
    runtime_role text;
BEGIN
    FOREACH runtime_role IN ARRAY ARRAY[
        'briefcase_api', 'briefcase_worker', 'briefcase_accounts_api', 'briefcase_accounts_worker'
    ] LOOP
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = runtime_role) THEN
            EXECUTE format('GRANT EXECUTE ON FUNCTION briefcase.sign_bits(real[]) TO %I', runtime_role);
        END IF;
    END LOOP;
END;
$$;

-- Everything is read once more: cards were drawn, and embeddings made, before the text was there.
-- The schema's owner is subject to forced row security, and would see no rows of these tables.
ALTER TABLE briefcase.entry_previews NO FORCE ROW LEVEL SECURITY;
ALTER TABLE briefcase.search_documents NO FORCE ROW LEVEL SECURITY;
ALTER TABLE briefcase.entries NO FORCE ROW LEVEL SECURITY;
UPDATE briefcase.entry_previews
   SET status = 'pending', image_bytes = NULL, error_code = NULL, generated_at = NULL
 WHERE content_type = 'image/svg+xml';
UPDATE briefcase.search_documents AS document
   SET extraction_status = 'pending'
  FROM briefcase.entries AS entry
 WHERE entry.org_id = document.org_id
   AND entry.entry_id = document.entry_id
   AND document.extraction_status = 'unsupported'
   AND split_part(lower(entry.content_type), ';', 1) IN (
       'application/pdf',
       'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
       'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
       'application/vnd.openxmlformats-officedocument.presentationml.presentation'
   );
UPDATE briefcase.search_documents
   SET embedding = NULL, embedding_model = NULL, embedding_version_id = NULL,
       embedding_status = 'pending', embedding_error_code = NULL, embedding_updated_at = NULL;
ALTER TABLE briefcase.entries FORCE ROW LEVEL SECURITY;
ALTER TABLE briefcase.search_documents FORCE ROW LEVEL SECURITY;
ALTER TABLE briefcase.entry_previews FORCE ROW LEVEL SECURITY;
