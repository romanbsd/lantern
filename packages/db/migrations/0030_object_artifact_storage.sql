ALTER TABLE raw_artifacts
  ALTER COLUMN content DROP NOT NULL,
  ADD COLUMN storage_backend text,
  ADD COLUMN storage_key text,
  DROP CONSTRAINT raw_artifacts_byte_size_check,
  ADD CONSTRAINT raw_artifacts_byte_size_check CHECK (
    byte_size BETWEEN 0 AND 1073741824
  ),
  ADD CONSTRAINT raw_artifacts_exactly_one_storage_location CHECK (
    (content IS NOT NULL AND storage_backend IS NULL AND storage_key IS NULL)
    OR (content IS NULL AND storage_backend = 's3' AND storage_key IS NOT NULL)
  );

CREATE INDEX raw_artifacts_storage_key_idx
  ON raw_artifacts (storage_backend, storage_key)
  WHERE storage_key IS NOT NULL;
