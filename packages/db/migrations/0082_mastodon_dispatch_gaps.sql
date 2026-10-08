-- Local missing-result inference is append-only, not a provider checkpoint.
CREATE UNIQUE INDEX mastodon_dispatch_gap_intent_idx ON evidence_records
 (application_id, (content->'input'->>'dispatchStartedId')) WHERE source='mastodon:dispatch_gap';
CREATE FUNCTION protect_mastodon_dispatch_gap() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='TRUNCATE' THEN
  IF EXISTS (SELECT 1 FROM evidence_records WHERE source='mastodon:dispatch_gap') THEN
   RAISE EXCEPTION 'Dispatch gap evidence immutable' USING ERRCODE='23514';
  END IF;
  RETURN NULL;
 END IF;
 IF TG_OP IN ('UPDATE','DELETE') THEN
  IF OLD.source='mastodon:dispatch_gap' THEN
   IF TG_OP='DELETE' AND NOT EXISTS (SELECT 1 FROM applications WHERE id=OLD.application_id) THEN RETURN OLD; END IF;
   RAISE EXCEPTION 'Dispatch gap evidence immutable' USING ERRCODE='23514';
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  IF NEW.source='mastodon:dispatch_gap' THEN RAISE EXCEPTION 'Cannot rewrite dispatch gap source' USING ERRCODE='23514'; END IF;
  RETURN NEW;
 END IF;
 IF NEW.source='mastodon:dispatch_gap' AND NOT COALESCE(
  NEW.created_by_kind='human' AND NEW.content->>'actorId'=NEW.created_by_id
  AND NEW.content->>'applicationId'=NEW.application_id::text AND NEW.content->>'companyId'=NEW.company_id::text
  AND NEW.content->>'evidenceId'=NEW.id::text AND NEW.content->>'classification'='local_missing_result_inference'
  AND NEW.content->'actionQuarantined'='true'::jsonb AND NEW.content->'providerOutcomeKnown'='false'::jsonb
  AND NEW.content->'dispatchPermissionGranted'='false'::jsonb AND NEW.content->'replayPermissionGranted'='false'::jsonb
  AND NEW.content->'input'->'uncertaintyAcknowledged'='true'::jsonb
  AND EXISTS (
   SELECT 1 FROM mastodon_dispatch_checkpoints s JOIN external_actions a ON a.application_id=s.application_id AND a.id=s.action_id
   WHERE s.application_id=NEW.application_id AND s.id=NEW.causation_id AND s.phase='dispatch_started'
    AND s.id::text=NEW.content->'input'->>'dispatchStartedId' AND s.action_id::text=NEW.content->'input'->>'actionId'
    AND s.record=NEW.content->'started' AND a.company_id=NEW.company_id AND a.action_type='social.publication.publish.mastodon'
    AND a.request_sha256=s.record->>'requestSha256' AND a.execution_attempt_count=(s.record->>'attempt')::integer
    AND a.status IN ('executing','reconciling') AND a.response IS NULL AND a.provider_reference IS NULL
    AND (
     (NEW.content->>'expirationBasis'='current_expired_lease' AND a.status='executing'
      AND a.execution_lease_id::text=s.record->>'leaseId'
      AND a.execution_lease_expires_at <= NEW.observed_at
      AND date_trunc('milliseconds',a.execution_lease_expires_at)=(NEW.content->>'expiredLeaseAt')::timestamptz
      AND NEW.content->'leaseRecoveryEventId'='null'::jsonb)
     OR (NEW.content->>'expirationBasis'='recorded_expired_lease_recovery' AND a.status='reconciling'
      AND a.last_error_code='execution_lease_expired' AND a.execution_lease_id IS NULL AND a.execution_lease_expires_at IS NULL
      AND NEW.content->'expiredLeaseAt'='null'::jsonb AND EXISTS (
       SELECT 1 FROM company_events e WHERE e.application_id=a.application_id AND e.company_id=a.company_id
        AND e.id::text=NEW.content->>'leaseRecoveryEventId' AND e.aggregate_id=a.id AND e.aggregate_type='external_action'
        AND e.event_type='external_action.reconciling' AND e.payload->>'errorCode'='execution_lease_expired'
        AND e.payload->>'attempt'=s.record->>'attempt'
        AND e.idempotency_key=a.id::text||':expired-lease:'||(s.record->>'attempt')
      ))
    )
    AND NOT EXISTS (SELECT 1 FROM mastodon_dispatch_checkpoints r WHERE r.application_id=s.application_id AND r.admission_id=s.admission_id AND r.phase='provider_result')
  ),false) THEN
   RAISE EXCEPTION 'Dispatch gap requires scoped unanswered intent without dispatch permission' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END;
$$;
CREATE TRIGGER mastodon_dispatch_gap_guard BEFORE INSERT OR UPDATE OR DELETE ON evidence_records FOR EACH ROW EXECUTE FUNCTION protect_mastodon_dispatch_gap();
CREATE TRIGGER mastodon_dispatch_gap_truncate_guard BEFORE TRUNCATE ON evidence_records FOR EACH STATEMENT EXECUTE FUNCTION protect_mastodon_dispatch_gap();
