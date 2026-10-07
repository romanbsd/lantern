CREATE TABLE mastodon_dispatch_checkpoints (
  application_id uuid NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  id uuid NOT NULL,
  action_id uuid NOT NULL,
  admission_id uuid NOT NULL,
  phase text NOT NULL,
  record jsonb NOT NULL,
  recorded_at timestamptz NOT NULL,
  PRIMARY KEY(application_id,id),
  CONSTRAINT mastodon_dispatch_phase_unique UNIQUE(application_id,admission_id,phase),
  CONSTRAINT mastodon_dispatch_action_fk FOREIGN KEY(application_id,action_id) REFERENCES external_actions(application_id,id) ON DELETE CASCADE,
  CONSTRAINT mastodon_dispatch_admission_fk FOREIGN KEY(application_id,admission_id) REFERENCES external_action_admissions(application_id,id),
  CONSTRAINT mastodon_dispatch_phase CHECK(phase IN ('dispatch_started','provider_result')),
  CONSTRAINT mastodon_dispatch_identity CHECK(record->>'id' IS NOT DISTINCT FROM id::text
    AND record->>'applicationId' IS NOT DISTINCT FROM application_id::text
    AND record->>'actionId' IS NOT DISTINCT FROM action_id::text
    AND record->>'admissionId' IS NOT DISTINCT FROM admission_id::text
    AND record->>'phase' IS NOT DISTINCT FROM phase
    AND (record->>'recordedAt')::timestamptz IS NOT DISTINCT FROM recorded_at),
  CONSTRAINT mastodon_dispatch_outcome CHECK(phase='dispatch_started' OR (
    record->>'outcome' IN ('response_recorded','definite_rejection','uncertain','not_sent')
    AND CASE WHEN record->>'outcome'='response_recorded' THEN
      record->>'responseSha256' ~ '^[a-f0-9]{64}$' AND record->>'failureKind' IS NULL AND record->>'statusCode' IS NULL
    ELSE record->>'responseSha256' IS NULL AND record->>'failureKind' IN
      ('authentication','authorization_scope','rate_limit','outage','integrity','network','dns','unreachable','aborted','unknown')
      AND (record->>'statusCode' IS NULL OR (record->>'statusCode')::integer BETWEEN 100 AND 599)
      AND (record->>'outcome'<>'definite_rejection' OR (record->>'statusCode')::integer>=400)
      AND (record->>'outcome'<>'not_sent' OR record->>'statusCode' IS NULL) END
  ) IS TRUE)
);
CREATE INDEX mastodon_dispatch_action_history ON mastodon_dispatch_checkpoints(application_id,action_id,recorded_at DESC,id DESC);
CREATE FUNCTION validate_mastodon_dispatch_checkpoint() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE admission external_action_admissions%ROWTYPE;
BEGIN
  IF TG_OP='DELETE' AND NOT EXISTS(SELECT 1 FROM applications WHERE id=OLD.application_id) THEN RETURN OLD; END IF;
  IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'Dispatch checkpoints are immutable' USING ERRCODE='23514'; END IF;
  SELECT * INTO admission FROM external_action_admissions WHERE application_id=NEW.application_id AND id=NEW.admission_id;
  IF NOT FOUND OR NOT admission.admitted OR admission.action_id<>NEW.action_id
    OR NOT (NEW.record->>'companyId' IS NOT DISTINCT FROM admission.record->>'companyId'
      AND NEW.record->>'leaseId' IS NOT DISTINCT FROM admission.record->>'leaseId'
      AND NEW.record->>'attempt' IS NOT DISTINCT FROM admission.record->>'attempt'
      AND NEW.record->>'dispatchSequence' IS NOT DISTINCT FROM admission.record->>'dispatchSequence'
      AND NEW.record->>'requestSha256' IS NOT DISTINCT FROM admission.request_sha256) THEN
    RAISE EXCEPTION 'Dispatch admission identity invalid' USING ERRCODE='23514';
  END IF;
  IF NEW.phase='dispatch_started' THEN
    IF NOT EXISTS(SELECT 1 FROM external_actions a JOIN applications app ON app.id=a.application_id AND app.company_id=a.company_id
      JOIN external_action_approvals approval ON approval.application_id=a.application_id AND approval.id=a.approval_id AND approval.external_action_id=a.id
      WHERE a.application_id=NEW.application_id AND a.id=NEW.action_id AND a.status='executing'
        AND a.execution_lease_id=admission.lease_id AND a.execution_lease_expires_at>clock_timestamp()
        AND a.execution_attempt_count=(admission.record->>'attempt')::integer
        AND a.request_sha256=admission.request_sha256 AND a.approved_request_sha256=admission.request_sha256
        AND approval.status='approved' AND approval.request_sha256=admission.request_sha256) THEN
      RAISE EXCEPTION 'Dispatch lacks live approved execution lease' USING ERRCODE='23514';
    END IF;
    IF EXISTS(SELECT 1 FROM mastodon_dispatch_checkpoints s
      LEFT JOIN mastodon_dispatch_checkpoints r ON r.application_id=s.application_id AND r.admission_id=s.admission_id AND r.phase='provider_result'
      WHERE s.application_id=NEW.application_id AND s.action_id=NEW.action_id AND s.phase='dispatch_started'
        AND (r.id IS NULL OR r.record->>'outcome' IN ('uncertain','response_recorded'))) THEN
      RAISE EXCEPTION 'Unresolved dispatch cannot be replayed' USING ERRCODE='23514';
    END IF;
    IF (admission.record->>'dispatchSequence')::integer=2 AND NOT EXISTS(
      SELECT 1 FROM mastodon_dispatch_checkpoints r JOIN external_action_admissions prior
        ON prior.application_id=r.application_id AND prior.id=r.admission_id
      WHERE prior.application_id=NEW.application_id AND prior.action_id=NEW.action_id AND prior.lease_id=admission.lease_id
        AND prior.record->>'attempt'=admission.record->>'attempt' AND prior.dispatch_sequence=1
        AND r.phase='provider_result' AND r.record->>'outcome'='definite_rejection'
        AND r.record->>'failureKind'='rate_limit' AND r.record->>'statusCode'='429') THEN
      RAISE EXCEPTION 'Second dispatch lacks definite 429 checkpoint' USING ERRCODE='23514';
    END IF;
  ELSE
    IF NOT EXISTS(SELECT 1 FROM mastodon_dispatch_checkpoints s WHERE s.application_id=NEW.application_id
      AND s.id::text=NEW.record->>'startedId' AND s.admission_id=NEW.admission_id AND s.phase='dispatch_started') THEN
      RAISE EXCEPTION 'Provider result lacks dispatch intent' USING ERRCODE='23514';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER mastodon_dispatch_immutable BEFORE INSERT OR UPDATE OR DELETE ON mastodon_dispatch_checkpoints
FOR EACH ROW EXECUTE FUNCTION validate_mastodon_dispatch_checkpoint();
CREATE TRIGGER mastodon_dispatch_no_truncate BEFORE TRUNCATE ON mastodon_dispatch_checkpoints
FOR EACH STATEMENT EXECUTE FUNCTION validate_mastodon_dispatch_checkpoint();
