-- A file of any size may now arrive in parts, because its sender can store them
-- straight in the bucket. Only an empty file cannot be cut into parts.
ALTER TABLE briefcase.multipart_uploads
    DROP CONSTRAINT multipart_uploads_declared_size_bytes_check,
    ADD CONSTRAINT multipart_uploads_declared_size_bytes_check
        CHECK (declared_size_bytes BETWEEN 1 AND 5497558138880);
