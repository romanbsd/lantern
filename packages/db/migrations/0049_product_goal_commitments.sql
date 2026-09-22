-- M14-S01b: application-scoped, evidence-cited commitments against an
-- existing configuration.goals[] entry and an existing application-local
-- MetricSeries. Commitments are immutable and additive — a changed target or
-- window is a new commitment that explicitly supersedes the active one via
-- supersedes_commitment_id, never an edit to history. There is no separate
-- "goal" table: a goal lives in application_configurations.configuration and
-- is scoped to the application purely by that lookup, so a commitment can
-- never reference another application's goal. Everything else a commitment
-- cites (series, baseline observation, evidence, supersedes target) is
-- enforced by a composite (application_id, id) foreign key.

CREATE TABLE product_goal_commitments (
  application_id uuid NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  id uuid NOT NULL,
  request_id uuid NOT NULL,
  request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[a-f0-9]{64}$'),

  -- Goal snapshot, loaded and captured server-side at write time.
  goal_slug text NOT NULL CHECK (length(goal_slug) BETWEEN 2 AND 64),
  goal_title text NOT NULL CHECK (length(goal_title) BETWEEN 1 AND 200),
  goal_description text NOT NULL CHECK (length(goal_description) BETWEEN 1 AND 2000),
  goal_target_metric text NOT NULL CHECK (length(goal_target_metric) BETWEEN 1 AND 200),
  configuration_sha256 text NOT NULL CHECK (configuration_sha256 ~ '^[a-f0-9]{64}$'),

  -- MetricSeries snapshot, loaded and captured server-side at write time.
  series_id uuid NOT NULL,
  series_provider text NOT NULL,
  series_stream text NOT NULL,
  series_metric text NOT NULL,
  series_unit text NOT NULL,
  series_definition_sha256 text NOT NULL,

  target_direction text NOT NULL CHECK (target_direction IN ('increase', 'decrease', 'maintain')),
  target_value numeric NOT NULL,
  evaluation_window_days integer NOT NULL CHECK (evaluation_window_days BETWEEN 1 AND 3650),

  -- Baseline snapshot is optional; all four columns are null together or
  -- populated together — never a partial baseline.
  baseline_observation_id uuid,
  baseline_value numeric,
  baseline_window_start timestamptz,
  baseline_window_end timestamptz,

  cited_evidence_id uuid NOT NULL,
  supersedes_commitment_id uuid,

  specification jsonb NOT NULL,
  created_by text NOT NULL CHECK (length(created_by) BETWEEN 1 AND 200),
  created_at timestamptz NOT NULL,
  -- Assigned at insert time under the per-goal advisory lock used by the
  -- store; a strictly monotonic ordering key for "active commitment" reads
  -- and supersession history, independent of caller-supplied created_at.
  sequence bigint GENERATED ALWAYS AS IDENTITY,

  PRIMARY KEY (application_id, id),
  CONSTRAINT product_goal_commitments_request_unique
    UNIQUE (application_id, request_id),
  CONSTRAINT product_goal_commitments_series_fk
    FOREIGN KEY (application_id, series_id)
    REFERENCES metric_series(application_id, id) ON DELETE RESTRICT,
  CONSTRAINT product_goal_commitments_baseline_fk
    FOREIGN KEY (application_id, baseline_observation_id)
    REFERENCES metric_observations(application_id, id) ON DELETE RESTRICT,
  CONSTRAINT product_goal_commitments_evidence_fk
    FOREIGN KEY (application_id, cited_evidence_id)
    REFERENCES evidence_records(application_id, id) ON DELETE RESTRICT,
  CONSTRAINT product_goal_commitments_supersedes_fk
    FOREIGN KEY (application_id, supersedes_commitment_id)
    REFERENCES product_goal_commitments(application_id, id) ON DELETE RESTRICT,
  CONSTRAINT product_goal_commitments_no_self_supersession
    CHECK (supersedes_commitment_id IS NULL OR supersedes_commitment_id <> id),
  CONSTRAINT product_goal_commitments_baseline_all_or_none CHECK (
    (baseline_observation_id IS NULL AND baseline_value IS NULL
     AND baseline_window_start IS NULL AND baseline_window_end IS NULL)
    OR (baseline_observation_id IS NOT NULL AND baseline_value IS NOT NULL
        AND baseline_window_start IS NOT NULL AND baseline_window_end IS NOT NULL)
  ),
  CONSTRAINT product_goal_commitments_document_identity_check CHECK (
    specification->>'id' IS NOT DISTINCT FROM id::text
    AND specification->>'applicationId' IS NOT DISTINCT FROM application_id::text
    AND specification->>'requestId' IS NOT DISTINCT FROM request_id::text
    AND specification->>'requestSha256' IS NOT DISTINCT FROM request_sha256
    AND specification->>'goalSlug' IS NOT DISTINCT FROM goal_slug
    AND specification->'series'->>'id' IS NOT DISTINCT FROM series_id::text
    AND specification->>'targetDirection' IS NOT DISTINCT FROM target_direction
    AND specification->>'citedEvidenceId' IS NOT DISTINCT FROM cited_evidence_id::text
    AND specification->>'supersedesCommitmentId' IS NOT DISTINCT FROM supersedes_commitment_id::text
  )
);

CREATE INDEX product_goal_commitments_goal_sequence_idx
  ON product_goal_commitments(application_id, goal_slug, sequence DESC);

-- Supports listCommitments(applicationId) with no goalSlug filter (the
-- goal-slug-scoped route makes goalSlug optional), ordered by sequence DESC.
CREATE INDEX product_goal_commitments_application_sequence_idx
  ON product_goal_commitments(application_id, sequence DESC);

CREATE TABLE product_roadmap_item_goal_commitment_links (
  application_id uuid NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  id uuid NOT NULL,
  roadmap_item_id uuid NOT NULL,
  goal_commitment_id uuid NOT NULL,
  request_id uuid NOT NULL,
  request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[a-f0-9]{64}$'),
  created_by text NOT NULL CHECK (length(created_by) BETWEEN 1 AND 200),
  created_at timestamptz NOT NULL,

  PRIMARY KEY (application_id, id),
  CONSTRAINT product_roadmap_item_goal_commitment_links_request_unique
    UNIQUE (application_id, request_id),
  -- Defense in depth alongside the store's pre-insert existence check: a
  -- roadmap item may be linked to a given goal commitment at most once.
  CONSTRAINT product_roadmap_item_goal_commitment_links_pair_unique
    UNIQUE (application_id, roadmap_item_id, goal_commitment_id),
  CONSTRAINT product_roadmap_item_goal_commitment_links_item_fk
    FOREIGN KEY (application_id, roadmap_item_id)
    REFERENCES product_roadmap_items(application_id, id) ON DELETE RESTRICT,
  CONSTRAINT product_roadmap_item_goal_commitment_links_commitment_fk
    FOREIGN KEY (application_id, goal_commitment_id)
    REFERENCES product_goal_commitments(application_id, id) ON DELETE RESTRICT
);

CREATE INDEX product_roadmap_item_goal_commitment_links_item_idx
  ON product_roadmap_item_goal_commitment_links(application_id, roadmap_item_id, created_at DESC, id);

-- Supports listLinksByCommitment(applicationId, goalCommitmentId), ordered
-- by created_at DESC, id.
CREATE INDEX product_roadmap_item_goal_commitment_links_commitment_idx
  ON product_roadmap_item_goal_commitment_links(application_id, goal_commitment_id, created_at DESC, id);
