CREATE TABLE github_issue_receipts (
  application_id uuid NOT NULL,
  action_id uuid NOT NULL,
  company_id uuid NOT NULL,
  binding_id uuid NOT NULL,
  roadmap_item_id uuid NOT NULL,
  dispatch_lease_id uuid NOT NULL,
  request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[a-f0-9]{64}$'),
  evidence_id uuid NOT NULL,
  effect jsonb NOT NULL CHECK (jsonb_typeof(effect) = 'object'),
  recorded_at timestamptz NOT NULL CHECK (
    isfinite(recorded_at) AND
    date_trunc('milliseconds', recorded_at) = recorded_at
  ),
  PRIMARY KEY (application_id, action_id),
  CONSTRAINT github_issue_receipts_application_fk
    FOREIGN KEY (company_id, application_id)
    REFERENCES applications(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT github_issue_receipts_action_fk
    FOREIGN KEY (application_id, action_id)
    REFERENCES external_actions(application_id, id) ON DELETE RESTRICT,
  CONSTRAINT github_issue_receipts_binding_fk
    FOREIGN KEY (application_id, binding_id)
    REFERENCES repository_bindings(application_id, id) ON DELETE RESTRICT,
  CONSTRAINT github_issue_receipts_roadmap_item_fk
    FOREIGN KEY (application_id, roadmap_item_id)
    REFERENCES product_roadmap_items(application_id, id) ON DELETE RESTRICT,
  CONSTRAINT github_issue_receipts_evidence_fk
    FOREIGN KEY (application_id, evidence_id)
    REFERENCES evidence_records(application_id, id) ON DELETE RESTRICT,
  CONSTRAINT github_issue_receipts_effect_identity CHECK (
    (
      jsonb_typeof(effect) = 'object' AND
      effect ?& ARRAY[
        'schemaVersion', 'applicationId', 'bindingId', 'roadmapItemId',
        'repositoryIdentity', 'requestSha256', 'contentSha256', 'issueId',
        'issueNumber'
      ] AND
      effect - ARRAY[
        'schemaVersion', 'applicationId', 'bindingId', 'roadmapItemId',
        'repositoryIdentity', 'requestSha256', 'contentSha256', 'issueId',
        'issueNumber'
      ] = '{}'::jsonb AND
      effect->>'schemaVersion' = '1.0.0' AND
      effect->>'applicationId' = application_id::text AND
      effect->>'bindingId' = binding_id::text AND
      effect->>'roadmapItemId' = roadmap_item_id::text AND
      effect->>'requestSha256' = request_sha256 AND
      jsonb_typeof(effect->'issueId') = 'string' AND
      CASE
        WHEN effect->>'issueId' ~ '^[1-9][0-9]*$'
         AND length(effect->>'issueId') <= 16
        THEN (effect->>'issueId')::numeric <= 9007199254740991
        ELSE false
      END AND
      jsonb_typeof(effect->'issueNumber') = 'number' AND
      CASE
        WHEN (effect->>'issueNumber') ~ '^[1-9][0-9]*$'
         AND length(effect->>'issueNumber') <= 16
        THEN (effect->>'issueNumber')::numeric <= 9007199254740991
        ELSE false
      END AND
      jsonb_typeof(effect->'repositoryIdentity') = 'string' AND
      effect->>'repositoryIdentity' ~ '^github://installations/[1-9][0-9]*/repositories/[1-9][0-9]*$' AND
      effect->>'contentSha256' ~ '^[a-f0-9]{64}$'
    ) IS TRUE
  )
);

CREATE INDEX github_issue_receipts_evidence_idx
  ON github_issue_receipts (application_id, evidence_id);

CREATE FUNCTION validate_github_issue_receipt() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'GitHub issue receipts are immutable'
      USING ERRCODE = '23514';
  END IF;

  IF NOT EXISTS (
    SELECT 1
      FROM applications app
      JOIN external_actions action
        ON action.application_id = app.id
       AND action.id = NEW.action_id
      JOIN external_action_approvals approval
        ON approval.application_id = action.application_id
       AND approval.id = action.approval_id
       AND approval.external_action_id = action.id
      JOIN github_issue_intents intent
        ON intent.application_id = action.application_id
       AND intent.active_action_id = action.id
      JOIN repository_bindings binding
        ON binding.application_id = intent.application_id
       AND binding.id = intent.binding_id
      JOIN product_roadmap_items item
        ON item.application_id = intent.application_id
       AND item.id = intent.roadmap_item_id
      JOIN evidence_records evidence
        ON evidence.application_id = NEW.application_id
       AND evidence.id = NEW.evidence_id
     WHERE app.id = NEW.application_id
       AND app.company_id = NEW.company_id
       AND action.company_id = NEW.company_id
       AND action.action_type = 'repository.issue.create.github'
       AND action.risk_class = 3
       AND action.request->>'kind' = 'github_issue_create'
       AND action.request_sha256 = NEW.request_sha256
       AND action.approved_request_sha256 = NEW.request_sha256
       AND action.request->>'applicationId' = NEW.application_id::text
       AND action.request->'content'->>'bindingId' = NEW.binding_id::text
       AND action.request->'content'->>'roadmapItemId' = NEW.roadmap_item_id::text
       AND action.request->'repository'->'repositoryIdentity' = NEW.effect->'repositoryIdentity'
       AND action.request->'content'->>'contentSha256' = NEW.effect->>'contentSha256'
       AND approval.status = 'approved'
       AND approval.request_sha256 = NEW.request_sha256
       AND intent.binding_id = NEW.binding_id
       AND intent.roadmap_item_id = NEW.roadmap_item_id
       AND intent.dispatch_started_at IS NOT NULL
       AND intent.dispatch_action_id = NEW.action_id
       AND intent.dispatch_lease_id = NEW.dispatch_lease_id
       AND intent.dispatch_request_sha256 = NEW.request_sha256
       AND intent.marker = action.request->'content'->>'marker'
       AND binding.company_id = NEW.company_id
       AND binding.repository_identity = NEW.effect->>'repositoryIdentity'
       AND evidence.company_id = NEW.company_id
       AND evidence.source = 'github:issue_confirmed_effect'
       AND evidence.confidence = 1
       AND evidence.sensitivity = 'internal'
       AND evidence.artifact_id IS NULL
       AND evidence.expires_at IS NULL
       AND evidence.content_sha256 ~ '^[a-f0-9]{64}$'
       AND evidence.content->>'schemaVersion' = '1.0.0'
       AND evidence.content->>'kind' = 'github_issue_confirmed_effect'
       AND evidence.content->>'actionId' = NEW.action_id::text
       AND evidence.content->>'dispatchLeaseId' = NEW.dispatch_lease_id::text
       AND evidence.content->'effect' = NEW.effect
       AND evidence.created_at = NEW.recorded_at
       AND evidence.observed_at = NEW.recorded_at
       AND evidence.trace_id = action.trace_id
       AND evidence.causation_id = action.id
       AND evidence.correlation_id IS NOT DISTINCT FROM action.correlation_id
       AND evidence.created_by_kind = 'service'
       AND evidence.created_by_id = 'github-issue-receipt-store'
       AND jsonb_typeof(evidence.provenance) = 'array'
       AND jsonb_array_length(evidence.provenance) = 1
       AND evidence.provenance->0->>'kind' = 'tool'
       AND evidence.provenance->0->>'source' = 'github'
       AND evidence.provenance->0->>'observedAt' = to_char(
         NEW.recorded_at AT TIME ZONE 'UTC',
         'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'
       )
       AND evidence.provenance->0->>'contentSha256' = NEW.request_sha256
       AND evidence.provenance->0->>'revision' = 'github-issue-create.v1'
  ) THEN
    RAISE EXCEPTION 'GitHub issue receipt does not match its approved dispatch fence'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER github_issue_receipts_guard
BEFORE INSERT OR UPDATE OR DELETE ON github_issue_receipts
FOR EACH ROW EXECUTE FUNCTION validate_github_issue_receipt();

CREATE TRIGGER github_issue_receipts_no_truncate
BEFORE TRUNCATE ON github_issue_receipts
FOR EACH STATEMENT EXECUTE FUNCTION validate_github_issue_receipt();
