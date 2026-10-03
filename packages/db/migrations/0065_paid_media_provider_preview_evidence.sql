-- Immutable provider-preview observations are queried by exact application and
-- saved draft. The partial expression index keeps that history bounded even as
-- unrelated application evidence grows.
CREATE INDEX evidence_paid_media_provider_preview_history_idx
  ON evidence_records (application_id, (content ->> 'draftId'), created_at DESC, id DESC)
  WHERE source = 'paid_media:provider_shell_preview';
