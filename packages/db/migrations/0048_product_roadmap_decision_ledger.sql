-- M14-S01a: application-scoped product roadmap items and their evidence-cited
-- propose/commit/reject decision ledger. A decision request is
-- deterministically accepted or refused; refusals are recorded for the audit
-- trail, not silently dropped. Decision rows are immutable and additive —
-- "superseded" is never stored, it's derived by a later decision that cites
-- an earlier one via supersedes_decision_id, and an accepted decision can
-- only be superseded by explicitly targeting the roadmap item's current
-- active decision.

CREATE TABLE product_roadmap_items (
  application_id uuid NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  id uuid NOT NULL,
  request_id uuid NOT NULL,
  request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[a-f0-9]{64}$'),
  title text NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
  problem text NOT NULL CHECK (length(problem) BETWEEN 1 AND 2000),
  origin_evidence_id uuid NOT NULL,
  origin_opportunity_id uuid,
  created_by text NOT NULL CHECK (length(created_by) BETWEEN 1 AND 200),
  created_at timestamptz NOT NULL,
  PRIMARY KEY (application_id, id),
  CONSTRAINT product_roadmap_items_origin_evidence_fk
    FOREIGN KEY (application_id, origin_evidence_id)
    REFERENCES evidence_records(application_id, id) ON DELETE RESTRICT,
  CONSTRAINT product_roadmap_items_origin_opportunity_fk
    FOREIGN KEY (application_id, origin_opportunity_id)
    REFERENCES opportunities(application_id, id) ON DELETE RESTRICT,
  CONSTRAINT product_roadmap_items_request_unique
    UNIQUE (application_id, request_id)
);

CREATE TABLE product_roadmap_decisions (
  application_id uuid NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  id uuid NOT NULL,
  roadmap_item_id uuid NOT NULL,
  request_id uuid NOT NULL,
  request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[a-f0-9]{64}$'),
  action text NOT NULL CHECK (action IN ('propose', 'commit', 'reject')),
  cited_evidence_id uuid NOT NULL,
  supersedes_decision_id uuid,
  rationale text NOT NULL CHECK (length(rationale) BETWEEN 1 AND 2000),
  verdict text NOT NULL CHECK (verdict IN ('accepted', 'refused')),
  specification jsonb NOT NULL,
  created_at timestamptz NOT NULL,
  -- created_at is caller-supplied and can tie across concurrent requests;
  -- sequence is assigned at insert time under the per-item advisory lock, so
  -- it's a strictly monotonic, unique ordering key for "active decision" and
  -- history reads.
  sequence bigint GENERATED ALWAYS AS IDENTITY,
  PRIMARY KEY (application_id, id),
  CONSTRAINT product_roadmap_decisions_item_fk
    FOREIGN KEY (application_id, roadmap_item_id)
    REFERENCES product_roadmap_items(application_id, id) ON DELETE RESTRICT,
  CONSTRAINT product_roadmap_decisions_evidence_fk
    FOREIGN KEY (application_id, cited_evidence_id)
    REFERENCES evidence_records(application_id, id) ON DELETE RESTRICT,
  CONSTRAINT product_roadmap_decisions_supersedes_fk
    FOREIGN KEY (application_id, supersedes_decision_id)
    REFERENCES product_roadmap_decisions(application_id, id) ON DELETE RESTRICT,
  CONSTRAINT product_roadmap_decisions_no_self_supersession
    CHECK (supersedes_decision_id IS NULL OR supersedes_decision_id <> id),
  CONSTRAINT product_roadmap_decisions_request_unique
    UNIQUE (application_id, request_id),
  CONSTRAINT product_roadmap_decisions_document_identity_check CHECK (
    specification->>'id' IS NOT DISTINCT FROM id::text
    AND specification->>'applicationId' IS NOT DISTINCT FROM application_id::text
    AND specification->>'roadmapItemId' IS NOT DISTINCT FROM roadmap_item_id::text
    AND specification->>'requestId' IS NOT DISTINCT FROM request_id::text
    AND specification->>'requestSha256' IS NOT DISTINCT FROM request_sha256
    AND specification->>'action' IS NOT DISTINCT FROM action
    AND specification->>'citedEvidenceId' IS NOT DISTINCT FROM cited_evidence_id::text
    AND specification->>'supersedesDecisionId' IS NOT DISTINCT FROM supersedes_decision_id::text
    AND specification->>'verdict' IS NOT DISTINCT FROM verdict
  )
);

CREATE INDEX product_roadmap_decisions_item_sequence_idx
  ON product_roadmap_decisions(application_id, roadmap_item_id, sequence DESC);
