CREATE TABLE external_action_admissions (
  application_id uuid NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  id uuid NOT NULL,
  action_id uuid NOT NULL,
  lease_id uuid NOT NULL,
  dispatch_sequence integer NOT NULL CHECK (dispatch_sequence BETWEEN 1 AND 2),
  request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[a-f0-9]{64}$'),
  policy_revision_id uuid,
  admitted boolean NOT NULL,
  record jsonb NOT NULL,
  evaluated_at timestamptz NOT NULL,
  PRIMARY KEY (application_id, id),
  CONSTRAINT external_action_admissions_dispatch_unique UNIQUE (application_id, action_id, lease_id, dispatch_sequence),
  FOREIGN KEY (application_id, action_id) REFERENCES external_actions(application_id, id) ON DELETE CASCADE,
  FOREIGN KEY (application_id, policy_revision_id) REFERENCES capability_autonomy_policy_revisions(application_id, id),
  CONSTRAINT external_action_admissions_record_identity CHECK (record->>'applicationId' IS NOT DISTINCT FROM application_id::text
    AND record->>'id' IS NOT DISTINCT FROM id::text
    AND record->>'actionId' IS NOT DISTINCT FROM action_id::text
    AND record->>'leaseId' IS NOT DISTINCT FROM lease_id::text
    AND record->>'requestSha256' IS NOT DISTINCT FROM request_sha256
    AND (record->>'dispatchSequence')::integer IS NOT DISTINCT FROM dispatch_sequence
    AND (record->>'admitted')::boolean IS NOT DISTINCT FROM admitted
    AND (record->>'evaluatedAt')::timestamptz IS NOT DISTINCT FROM evaluated_at
    AND record->'evaluation'->>'policyRevisionId' IS NOT DISTINCT FROM policy_revision_id::text),
  CONSTRAINT external_action_admissions_admitted_guards CHECK (NOT admitted OR (policy_revision_id IS NOT NULL AND record->'evaluation'->>'disposition' IN ('require_approval','authorize_without_approval')
    AND record->'guards' = '{"applicationActive":true,"actionExecuting":true,"leaseCurrent":true,"leaseFresh":true,"approvalBound":true,"dispatchSequenceValid":true,"publishingEnabled":true,"connectionAuthorized":true}'::jsonb))
);
CREATE INDEX external_action_admissions_history ON external_action_admissions(application_id, action_id, evaluated_at DESC, id DESC);

CREATE FUNCTION validate_external_action_admission() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF NOT EXISTS (SELECT 1 FROM applications WHERE id = OLD.application_id) THEN RETURN OLD; END IF;
  END IF;
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'External-action admissions are immutable' USING ERRCODE = '23514';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM external_actions a JOIN applications app
    ON app.id = a.application_id AND app.company_id = a.company_id
    WHERE a.application_id = NEW.application_id AND a.id = NEW.action_id
      AND a.action_type = 'social.publication.publish.mastodon'
      AND a.request_sha256 = NEW.request_sha256 AND a.company_id::text = NEW.record->>'companyId') THEN
    RAISE EXCEPTION 'Admission canonical action identity invalid' USING ERRCODE = '23514';
  END IF;
  IF NEW.policy_revision_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM capability_autonomy_policy_revisions p
    WHERE p.application_id = NEW.application_id AND p.id = NEW.policy_revision_id
      AND p.capability = 'social.publication.publish.mastodon' AND p.action_type = 'publish_status'
      AND p.policy_sha256 = NEW.record->'evaluation'->>'policySha256') THEN
    RAISE EXCEPTION 'Admission policy identity invalid' USING ERRCODE = '23514';
  END IF;
  IF NEW.admitted AND NOT EXISTS (SELECT 1 FROM external_actions a JOIN external_action_approvals approval
    ON approval.application_id = a.application_id AND approval.id = a.approval_id AND approval.external_action_id = a.id
    WHERE a.application_id = NEW.application_id AND a.id = NEW.action_id AND a.status = 'executing'
      AND a.execution_lease_id = NEW.lease_id AND a.execution_lease_expires_at > clock_timestamp()
      AND a.execution_attempt_count = (NEW.record->>'attempt')::integer
      AND a.approved_request_sha256 = NEW.request_sha256 AND approval.status = 'approved'
      AND approval.request_sha256 = NEW.request_sha256) THEN
    RAISE EXCEPTION 'Admission lacks current approved execution lease' USING ERRCODE = '23514';
  END IF;
  IF NEW.admitted AND NEW.dispatch_sequence = 2 AND NOT EXISTS (
    SELECT 1 FROM external_action_admissions first_dispatch
    WHERE first_dispatch.application_id=NEW.application_id AND first_dispatch.action_id=NEW.action_id
      AND first_dispatch.lease_id=NEW.lease_id AND first_dispatch.dispatch_sequence=1 AND first_dispatch.admitted
      AND first_dispatch.record->>'attempt'=NEW.record->>'attempt') THEN
    RAISE EXCEPTION 'Retry admission lacks its first dispatch proof' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER external_action_admissions_immutable BEFORE INSERT OR UPDATE OR DELETE ON external_action_admissions
FOR EACH ROW EXECUTE FUNCTION validate_external_action_admission();
CREATE TRIGGER external_action_admissions_no_truncate BEFORE TRUNCATE ON external_action_admissions
FOR EACH STATEMENT EXECUTE FUNCTION validate_external_action_admission();
