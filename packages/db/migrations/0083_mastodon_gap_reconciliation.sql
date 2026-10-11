-- A local unanswered-intent inference is not a provider result.
ALTER TABLE mastodon_reconciliation_observations ALTER COLUMN provider_result_id DROP NOT NULL;
ALTER TABLE mastodon_reconciliation_observations ADD COLUMN dispatch_gap_id uuid;
ALTER TABLE mastodon_reconciliation_observations ADD CONSTRAINT mastodon_reconciliation_gap_fk
  FOREIGN KEY(application_id,dispatch_gap_id) REFERENCES evidence_records(application_id,id);
CREATE INDEX mastodon_reconciliation_gap_idx
  ON mastodon_reconciliation_observations(application_id,dispatch_gap_id);
ALTER TABLE mastodon_reconciliation_observations ADD CONSTRAINT mastodon_reconciliation_source
  CHECK ((provider_result_id IS NOT NULL AND dispatch_gap_id IS NULL
          AND record->>'version'='mastodon_reconciliation_observation_v1')
    OR (provider_result_id IS NULL AND dispatch_gap_id IS NOT NULL
          AND record->>'version'='mastodon_reconciliation_observation_v2'));
ALTER TABLE mastodon_reconciliation_observations ADD CONSTRAINT mastodon_reconciliation_gap_identity
  CHECK (record->>'dispatchGapId' IS NOT DISTINCT FROM dispatch_gap_id::text);
ALTER TABLE mastodon_reconciliation_observations DROP CONSTRAINT mastodon_reconciliation_claim;
ALTER TABLE mastodon_reconciliation_observations ADD CONSTRAINT mastodon_reconciliation_claim
  CHECK ((record->>'phase'='reconciliation_observed'
    AND record->>'version' IN ('mastodon_reconciliation_observation_v1','mastodon_reconciliation_observation_v2')
    AND record->'sourceClaim'='true'::jsonb AND record->'dispatchPermissionGranted'='false'::jsonb
    AND record->'replayPermissionGranted'='false'::jsonb) IS TRUE);

CREATE OR REPLACE FUNCTION validate_mastodon_reconciliation_observation() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE s mastodon_dispatch_checkpoints%ROWTYPE; r mastodon_dispatch_checkpoints%ROWTYPE; g evidence_records%ROWTYPE;
BEGIN
  IF TG_OP='DELETE' AND NOT EXISTS(SELECT 1 FROM applications WHERE id=OLD.application_id) THEN RETURN OLD; END IF;
  IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'Reconciliation immutable' USING ERRCODE='23514'; END IF;
  SELECT * INTO s FROM mastodon_dispatch_checkpoints WHERE application_id=NEW.application_id AND id=NEW.dispatch_started_id;
  IF s.id IS NULL OR s.phase<>'dispatch_started' OR s.action_id<>NEW.action_id
    OR NOT (NEW.record->>'companyId' IS NOT DISTINCT FROM s.record->>'companyId'
      AND NEW.record->>'admissionId' IS NOT DISTINCT FROM s.admission_id::text
      AND NEW.record->>'leaseId' IS NOT DISTINCT FROM s.record->>'leaseId'
      AND NEW.record->>'attempt' IS NOT DISTINCT FROM s.record->>'attempt'
      AND NEW.record->>'dispatchSequence' IS NOT DISTINCT FROM s.record->>'dispatchSequence'
      AND NEW.record->>'requestSha256' IS NOT DISTINCT FROM s.record->>'requestSha256') THEN
    RAISE EXCEPTION 'Reconciliation lacks exact scoped intent' USING ERRCODE='23514';
  END IF;
  IF NEW.dispatch_gap_id IS NULL THEN
    SELECT * INTO r FROM mastodon_dispatch_checkpoints WHERE application_id=NEW.application_id AND id=NEW.provider_result_id;
    IF r.id IS NULL OR r.phase<>'provider_result' OR r.record->>'outcome'<>'uncertain'
      OR r.action_id<>s.action_id OR r.admission_id<>s.admission_id OR r.record->>'startedId' IS DISTINCT FROM s.id::text THEN
      RAISE EXCEPTION 'Reconciliation lacks exact uncertain result' USING ERRCODE='23514';
    END IF;
  ELSE
    SELECT * INTO g FROM evidence_records WHERE application_id=NEW.application_id AND id=NEW.dispatch_gap_id;
    IF g.id IS NULL OR g.source<>'mastodon:dispatch_gap' OR g.company_id::text IS DISTINCT FROM s.record->>'companyId'
      OR g.causation_id IS DISTINCT FROM s.id OR g.content->'started' IS DISTINCT FROM s.record
      OR g.content->'input'->>'actionId' IS DISTINCT FROM s.action_id::text THEN
      RAISE EXCEPTION 'Reconciliation lacks exact immutable gap' USING ERRCODE='23514';
    END IF;
  END IF;
  IF (NEW.record->>'windowStartedAt')::timestamptz IS DISTINCT FROM s.recorded_at-interval '30 seconds'
    OR (NEW.record->>'windowEndedAt')::timestamptz IS DISTINCT FROM LEAST(s.recorded_at+interval '120 seconds',(NEW.record->>'readCompletedAt')::timestamptz+interval '30 seconds') THEN
    RAISE EXCEPTION 'Reconciliation window does not bind dispatch clock' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION refuse_gap_publication_judgment() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE observation_id text;
BEGIN
  IF NEW.source = 'mastodon:recovery_attribution' THEN
    observation_id := NEW.content->'input'->>'observationId';
  ELSIF NEW.source = 'mastodon:recovery_acceptance' THEN
    observation_id := NEW.content->>'observationId';
  ELSE
    RETURN NEW;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM mastodon_reconciliation_observations o WHERE o.application_id=NEW.application_id
      AND o.id::text=observation_id
      AND o.record->>'companyId'=NEW.company_id::text
      AND o.provider_result_id IS NOT NULL
  ) THEN RAISE EXCEPTION 'Publication judgments require a scoped provider-result observation; gap observations are diagnostic-only' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER mastodon_gap_judgment_guard BEFORE INSERT ON evidence_records
  FOR EACH ROW EXECUTE FUNCTION refuse_gap_publication_judgment();
