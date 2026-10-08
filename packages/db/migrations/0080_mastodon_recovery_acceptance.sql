-- Acceptance receipts and their referenced official publication are immutable.
CREATE INDEX mastodon_recovery_acceptance_publication_idx ON evidence_records (application_id, (content->>'publicationEvidenceId')) WHERE source='mastodon:recovery_acceptance';
CREATE FUNCTION protect_mastodon_recovery_acceptance() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP = 'TRUNCATE' THEN
  IF EXISTS (SELECT 1 FROM evidence_records WHERE source='mastodon:recovery_acceptance') THEN
   RAISE EXCEPTION 'Recovery acceptance evidence immutable' USING ERRCODE='23514';
  END IF;
  RETURN NULL;
 END IF;
 IF TG_OP IN ('UPDATE','DELETE') THEN
  IF OLD.source='mastodon:recovery_acceptance'
   OR (OLD.source='social:official_publication' AND EXISTS (SELECT 1 FROM evidence_records r WHERE r.application_id=OLD.application_id AND r.source='mastodon:recovery_acceptance' AND r.content->>'publicationEvidenceId'=OLD.id::text)) THEN
   IF TG_OP='DELETE' AND NOT EXISTS (SELECT 1 FROM applications WHERE id=OLD.application_id) THEN RETURN OLD; END IF;
   IF TG_OP='UPDATE' AND OLD.source<>'mastodon:recovery_acceptance' AND NEW IS NOT DISTINCT FROM OLD THEN RETURN NEW; END IF;
   RAISE EXCEPTION 'Recovery acceptance evidence immutable' USING ERRCODE='23514';
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  IF NEW.source='mastodon:recovery_acceptance' THEN RAISE EXCEPTION 'Cannot rewrite acceptance source' USING ERRCODE='23514'; END IF;
  RETURN NEW;
 END IF;
 IF NEW.source='mastodon:recovery_acceptance' AND NOT COALESCE(
  NEW.created_by_kind='human' AND NEW.content->>'actorId'=NEW.created_by_id
  AND NEW.content->>'applicationId'=NEW.application_id::text AND NEW.content->>'evidenceId'=NEW.id::text
  AND NEW.content->'actionMaterialized'='true'::jsonb
  AND NEW.content->'dispatchPermissionGranted'='false'::jsonb AND NEW.content->'replayPermissionGranted'='false'::jsonb
  AND NEW.content->'input'->'publicationAcceptanceAcknowledged'='true'::jsonb
  AND EXISTS (
   SELECT 1 FROM evidence_records j
   JOIN mastodon_reconciliation_observations o ON o.application_id=j.application_id AND o.id::text=j.content->'input'->>'observationId'
   JOIN evidence_records p ON p.application_id=j.application_id AND p.id::text=NEW.content->>'publicationEvidenceId'
   WHERE j.application_id=NEW.application_id AND j.company_id=NEW.company_id AND p.company_id=NEW.company_id
    AND j.id::text=NEW.content->'input'->>'attributionEvidenceId' AND j.source='mastodon:recovery_attribution'
    AND j.id=NEW.causation_id AND j.content_sha256=NEW.content->'input'->>'expectedAttributionSha256'
    AND o.id::text=NEW.content->>'observationId' AND o.action_id::text=NEW.content->'input'->>'actionId'
    AND o.record->>'outcome'='unique_candidate' AND o.record->>'observedStatusSha256'=NEW.content->>'verifiedStatusSha256'
    AND p.source='social:official_publication' AND p.causation_id=o.action_id
    AND p.content->>'statusId'=o.record->>'observedStatusId' AND p.content->'recoveredViaReconciliation'='true'::jsonb
  ),false) THEN
   RAISE EXCEPTION 'Recovery acceptance requires scoped attribution and publication evidence without dispatch permission' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END;
$$;
CREATE TRIGGER mastodon_recovery_acceptance_guard BEFORE INSERT OR UPDATE OR DELETE ON evidence_records FOR EACH ROW EXECUTE FUNCTION protect_mastodon_recovery_acceptance();
CREATE TRIGGER mastodon_recovery_acceptance_truncate_guard BEFORE TRUNCATE ON evidence_records FOR EACH STATEMENT EXECUTE FUNCTION protect_mastodon_recovery_acceptance();
