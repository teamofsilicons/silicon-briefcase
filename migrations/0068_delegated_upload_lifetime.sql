ALTER TABLE briefcase.delegated_uploads
    ADD COLUMN self_destruct_minutes integer
    CHECK (self_destruct_minutes BETWEEN 1 AND 43200 AND destination_entry_id IS NULL
           OR self_destruct_minutes IS NULL);
