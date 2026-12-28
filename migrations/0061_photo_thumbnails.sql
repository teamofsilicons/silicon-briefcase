-- Photos get a small copy of themselves instead of a card: their previews are made again.
-- The schema's owner is subject to forced row security, and would see no rows of either table.
SET LOCAL lock_timeout = '10s';
LOCK TABLE briefcase.entries, briefcase.entry_previews IN ACCESS EXCLUSIVE MODE;
ALTER TABLE briefcase.entry_previews NO FORCE ROW LEVEL SECURITY;
ALTER TABLE briefcase.entries NO FORCE ROW LEVEL SECURITY;
UPDATE briefcase.entry_previews AS preview
   SET status = 'pending', image_bytes = NULL, error_code = NULL, generated_at = NULL
  FROM briefcase.entries AS entry
 WHERE entry.org_id = preview.org_id
   AND entry.entry_id = preview.entry_id
   AND split_part(lower(entry.content_type), ';', 1) IN ('image/jpeg', 'image/png', 'image/webp');
ALTER TABLE briefcase.entries FORCE ROW LEVEL SECURITY;
ALTER TABLE briefcase.entry_previews FORCE ROW LEVEL SECURITY;
