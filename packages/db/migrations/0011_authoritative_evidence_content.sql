ALTER TABLE evidence_records ADD COLUMN content jsonb;

-- Preserve pre-content records as explicit legacy attestations. The digest is
-- recalculated over the canonical single-key JSON object used by Lantern.
WITH legacy AS (
  SELECT application_id, id, content_sha256 AS legacy_sha256
    FROM evidence_records
)
UPDATE evidence_records evidence
   SET content = jsonb_build_object('legacyContentSha256', legacy.legacy_sha256),
       content_sha256 = encode(
         sha256(
           convert_to(
             '{"legacyContentSha256":"' || legacy.legacy_sha256 || '"}',
             'UTF8'
           )
         ),
         'hex'
       )
  FROM legacy
 WHERE evidence.application_id = legacy.application_id
   AND evidence.id = legacy.id;

ALTER TABLE evidence_records ALTER COLUMN content SET NOT NULL;
CREATE INDEX evidence_records_content_gin_idx
  ON evidence_records USING gin (content jsonb_path_ops);
