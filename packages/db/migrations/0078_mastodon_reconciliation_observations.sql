CREATE TABLE mastodon_reconciliation_observations (
  application_id uuid NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  id uuid NOT NULL,
  action_id uuid NOT NULL,
  dispatch_started_id uuid NOT NULL,
  provider_result_id uuid NOT NULL,
  record jsonb NOT NULL,
  recorded_at timestamptz NOT NULL,
  PRIMARY KEY(application_id,id),
  CONSTRAINT mastodon_reconciliation_action_fk FOREIGN KEY(application_id,action_id) REFERENCES external_actions(application_id,id) ON DELETE CASCADE,
  CONSTRAINT mastodon_reconciliation_start_fk FOREIGN KEY(application_id,dispatch_started_id) REFERENCES mastodon_dispatch_checkpoints(application_id,id),
  CONSTRAINT mastodon_reconciliation_result_fk FOREIGN KEY(application_id,provider_result_id) REFERENCES mastodon_dispatch_checkpoints(application_id,id),
  CONSTRAINT mastodon_reconciliation_identity CHECK(record->>'id' IS NOT DISTINCT FROM id::text
    AND record->>'applicationId' IS NOT DISTINCT FROM application_id::text
    AND record->>'actionId' IS NOT DISTINCT FROM action_id::text
    AND record->>'dispatchStartedId' IS NOT DISTINCT FROM dispatch_started_id::text
    AND record->>'providerResultId' IS NOT DISTINCT FROM provider_result_id::text
    AND (record->>'recordedAt')::timestamptz IS NOT DISTINCT FROM recorded_at),
  CONSTRAINT mastodon_reconciliation_claim CHECK((record->>'phase'='reconciliation_observed'
    AND record->>'version'='mastodon_reconciliation_observation_v1'
    AND record->'sourceClaim'='true'::jsonb AND record->'dispatchPermissionGranted'='false'::jsonb
    AND record->'replayPermissionGranted'='false'::jsonb) IS TRUE),
  CONSTRAINT mastodon_reconciliation_outcome CHECK((record->>'outcome' IN ('unique_candidate','no_match','multiple_matches','incomplete_response','invalid_response','read_failed')
    AND record->>'targetTextSha256' ~ '^[a-f0-9]{64}$'
    AND (record->>'readStartedAt')::timestamptz <= (record->>'readCompletedAt')::timestamptz
    AND (record->>'windowStartedAt')::timestamptz <= (record->>'windowEndedAt')::timestamptz
    AND CASE WHEN record->>'outcome'='read_failed' THEN
      record->>'failureKind' IN ('authentication','authorization_scope','rate_limit','outage','integrity','network','dns','unreachable','timeout','unknown')
      AND record->>'candidateCount' IS NULL AND record->>'matchingCandidateCount' IS NULL AND record->>'responseSha256' IS NULL
      AND record->>'observedStatusId' IS NULL AND record->>'observedStatusSha256' IS NULL
    ELSE record->>'failureKind' IS NULL AND (record->>'candidateCount')::integer BETWEEN 0 AND 200
      AND (record->>'matchingCandidateCount')::integer BETWEEN 0 AND (record->>'candidateCount')::integer
      AND CASE WHEN record->>'outcome'='unique_candidate' THEN
        (record->>'candidateCount')::integer<20 AND (record->>'matchingCandidateCount')::integer=1
        AND record->>'observedStatusId' ~ '^[A-Za-z0-9_-]{1,200}$' AND record->>'observedStatusSha256' ~ '^[a-f0-9]{64}$'
        AND record->>'responseSha256' ~ '^[a-f0-9]{64}$'
      ELSE record->>'observedStatusId' IS NULL AND record->>'observedStatusSha256' IS NULL
        AND (record->>'outcome'='invalid_response' OR (record->>'responseSha256' ~ '^[a-f0-9]{64}$'
          AND CASE record->>'outcome' WHEN 'incomplete_response' THEN (record->>'candidateCount')::integer>=20
            WHEN 'no_match' THEN (record->>'matchingCandidateCount')::integer=0
            ELSE (record->>'matchingCandidateCount')::integer>1 END)) END END) IS TRUE)
);
CREATE INDEX mastodon_reconciliation_history ON mastodon_reconciliation_observations(application_id,action_id,recorded_at DESC,id DESC);
CREATE FUNCTION validate_mastodon_reconciliation_observation() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE s mastodon_dispatch_checkpoints%ROWTYPE; r mastodon_dispatch_checkpoints%ROWTYPE;
BEGIN
  IF TG_OP='DELETE' AND NOT EXISTS(SELECT 1 FROM applications WHERE id=OLD.application_id) THEN RETURN OLD; END IF;
  IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'Reconciliation observations are immutable' USING ERRCODE='23514'; END IF;
  SELECT * INTO s FROM mastodon_dispatch_checkpoints WHERE application_id=NEW.application_id AND id=NEW.dispatch_started_id;
  SELECT * INTO r FROM mastodon_dispatch_checkpoints WHERE application_id=NEW.application_id AND id=NEW.provider_result_id;
  IF s.id IS NULL OR r.id IS NULL OR s.phase<>'dispatch_started' OR r.phase<>'provider_result' OR r.record->>'outcome'<>'uncertain'
    OR s.action_id<>NEW.action_id OR r.admission_id<>s.admission_id OR r.record->>'startedId' IS DISTINCT FROM s.id::text
    OR NOT (NEW.record->>'companyId' IS NOT DISTINCT FROM s.record->>'companyId'
      AND NEW.record->>'admissionId' IS NOT DISTINCT FROM s.admission_id::text
      AND NEW.record->>'leaseId' IS NOT DISTINCT FROM s.record->>'leaseId'
      AND NEW.record->>'attempt' IS NOT DISTINCT FROM s.record->>'attempt'
      AND NEW.record->>'dispatchSequence' IS NOT DISTINCT FROM s.record->>'dispatchSequence'
      AND NEW.record->>'requestSha256' IS NOT DISTINCT FROM s.record->>'requestSha256') THEN
    RAISE EXCEPTION 'Reconciliation lacks exact uncertain dispatch' USING ERRCODE='23514';
  END IF;
  IF (NEW.record->>'windowStartedAt')::timestamptz IS DISTINCT FROM s.recorded_at-interval '30 seconds'
    OR (NEW.record->>'windowEndedAt')::timestamptz IS DISTINCT FROM LEAST(s.recorded_at+interval '120 seconds',(NEW.record->>'readCompletedAt')::timestamptz+interval '30 seconds') THEN
    RAISE EXCEPTION 'Reconciliation window does not bind dispatch clock' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER mastodon_reconciliation_immutable BEFORE INSERT OR UPDATE OR DELETE ON mastodon_reconciliation_observations
FOR EACH ROW EXECUTE FUNCTION validate_mastodon_reconciliation_observation();
CREATE TRIGGER mastodon_reconciliation_no_truncate BEFORE TRUNCATE ON mastodon_reconciliation_observations
FOR EACH STATEMENT EXECUTE FUNCTION validate_mastodon_reconciliation_observation();
