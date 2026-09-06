ALTER TABLE external_actions
  ADD CONSTRAINT external_actions_next_attempt_not_before_created
  CHECK (next_attempt_at >= created_at);

CREATE UNIQUE INDEX payload_publication_one_open_per_document
  ON external_actions (application_id, (request->>'documentKey'))
  WHERE action_type = 'payload_content_publication'
    AND status IN ('pending_approval', 'approved', 'executing', 'reconciling');

CREATE TABLE payload_publication_events (
  application_id uuid NOT NULL,
  id uuid NOT NULL,
  action_id uuid NOT NULL,
  draft_id uuid NOT NULL,
  operation text NOT NULL,
  status text NOT NULL,
  provider_document_id text NOT NULL,
  remote_revision text NOT NULL,
  canonical_url text NOT NULL,
  evidence_id uuid NOT NULL,
  compensates_action_id uuid,
  occurred_at timestamptz NOT NULL,
  PRIMARY KEY (application_id, id),
  CONSTRAINT payload_publication_events_action_unique
    UNIQUE (application_id, action_id),
  CONSTRAINT payload_publication_events_action_fk
    FOREIGN KEY (application_id, action_id)
    REFERENCES external_actions(application_id, id) ON DELETE RESTRICT,
  CONSTRAINT payload_publication_events_draft_fk
    FOREIGN KEY (application_id, draft_id)
    REFERENCES payload_content_drafts(application_id, id) ON DELETE RESTRICT,
  CONSTRAINT payload_publication_events_evidence_fk
    FOREIGN KEY (application_id, evidence_id)
    REFERENCES evidence_records(application_id, id) ON DELETE RESTRICT,
  CONSTRAINT payload_publication_events_compensation_fk
    FOREIGN KEY (application_id, compensates_action_id)
    REFERENCES external_actions(application_id, id) ON DELETE RESTRICT,
  CONSTRAINT payload_publication_events_operation
    CHECK (operation IN ('publish', 'unpublish', 'restore')),
  CONSTRAINT payload_publication_events_status
    CHECK (status IN ('draft', 'published'))
);

CREATE INDEX payload_publication_events_application_time_idx
  ON payload_publication_events (application_id, occurred_at DESC, id);
