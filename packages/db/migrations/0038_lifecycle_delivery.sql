-- M09-S02a: provider-neutral lifecycle delivery port.
-- Lantern persists only an approved journey revision (digest-bound) and
-- aggregate delivery observations. Recipient membership, consent identities,
-- suppression lists, addresses, and device tokens stay in the provider.

CREATE TABLE lifecycle_journey_revisions (
  application_id uuid NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  id uuid NOT NULL,
  connection_id uuid NOT NULL,
  journey_key text NOT NULL CHECK (
    length(journey_key) BETWEEN 2 AND 80
    AND journey_key ~ '^[a-z0-9]+(?:-[a-z0-9]+)*$'
  ),
  revision integer NOT NULL CHECK (revision > 0),
  selection_policy_sha256 text NOT NULL
    CHECK (selection_policy_sha256 ~ '^[a-f0-9]{64}$'),
  audience_evidence_id uuid NOT NULL,
  journey jsonb NOT NULL,
  request_id text NOT NULL CHECK (length(request_id) BETWEEN 16 AND 200),
  request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[a-f0-9]{64}$'),
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (application_id, id),
  CONSTRAINT lifecycle_journey_revisions_evidence_fk
    FOREIGN KEY (application_id, audience_evidence_id)
    REFERENCES evidence_records(application_id, id) ON DELETE RESTRICT,
  CONSTRAINT lifecycle_journey_revisions_revision_unique
    UNIQUE (application_id, connection_id, journey_key, revision),
  CONSTRAINT lifecycle_journey_revisions_request_unique
    UNIQUE (application_id, request_id)
);

CREATE INDEX lifecycle_journey_revisions_latest_idx
  ON lifecycle_journey_revisions (
    application_id, connection_id, journey_key, revision DESC
  );

CREATE TABLE lifecycle_delivery_observations (
  application_id uuid NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  id uuid NOT NULL,
  action_id uuid NOT NULL,
  journey_key text NOT NULL CHECK (
    length(journey_key) BETWEEN 2 AND 80
    AND journey_key ~ '^[a-z0-9]+(?:-[a-z0-9]+)*$'
  ),
  journey_revision integer NOT NULL CHECK (journey_revision > 0),
  command_kind text NOT NULL CHECK (
    command_kind IN (
      'create_journey', 'update_journey', 'pause_journey', 'test_send',
      'schedule_cohort'
    )
  ),
  provider text NOT NULL CHECK (length(provider) BETWEEN 1 AND 80),
  provider_reference text NOT NULL CHECK (
    provider_reference ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{1,199}$'
  ),
  provider_snapshot_id text NOT NULL
    CHECK (provider_snapshot_id ~ '^[a-f0-9]{64}$'),
  source_sha256 text NOT NULL CHECK (source_sha256 ~ '^[a-f0-9]{64}$'),
  observed_at timestamptz NOT NULL,
  status text NOT NULL CHECK (status IN ('observed', 'no_data')),
  accepted integer NOT NULL CHECK (accepted >= 0),
  delivered integer NOT NULL CHECK (delivered >= 0),
  failed integer NOT NULL CHECK (failed >= 0),
  unsubscribed integer NOT NULL CHECK (unsubscribed >= 0),
  suppressed integer NOT NULL CHECK (suppressed >= 0),
  paused integer NOT NULL CHECK (paused >= 0),
  evidence_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (application_id, id),
  CONSTRAINT lifecycle_delivery_observations_action_fk
    FOREIGN KEY (application_id, action_id)
    REFERENCES external_actions(application_id, id) ON DELETE RESTRICT,
  CONSTRAINT lifecycle_delivery_observations_evidence_fk
    FOREIGN KEY (application_id, evidence_id)
    REFERENCES evidence_records(application_id, id) ON DELETE RESTRICT,
  CONSTRAINT lifecycle_delivery_observations_snapshot_unique
    UNIQUE (application_id, action_id, provider_snapshot_id),
  CONSTRAINT lifecycle_delivery_observations_counts_check CHECK (
    delivered <= accepted
    AND (
      status <> 'no_data'
      OR (
        accepted = 0 AND delivered = 0 AND failed = 0 AND unsubscribed = 0
        AND suppressed = 0 AND paused = 0
      )
    )
  )
);

CREATE INDEX lifecycle_delivery_observations_action_idx
  ON lifecycle_delivery_observations (application_id, action_id, observed_at DESC);

-- Atomic per-command claim. The primary key makes the list-then-insert duplicate
-- check in the application service race-free: concurrent proposals for the same
-- logical journey operation can only ever be inserted once. The operation key
-- distinguishes repeatable kinds (test sends, cohort schedules) from the
-- single-per-revision journey mutations.
CREATE TABLE lifecycle_delivery_command_claims (
  application_id uuid NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  connection_id uuid NOT NULL,
  journey_key text NOT NULL CHECK (
    length(journey_key) BETWEEN 2 AND 80
    AND journey_key ~ '^[a-z0-9]+(?:-[a-z0-9]+)*$'
  ),
  revision integer NOT NULL CHECK (revision > 0),
  command_kind text NOT NULL CHECK (
    command_kind IN (
      'create_journey', 'update_journey', 'pause_journey', 'test_send',
      'schedule_cohort'
    )
  ),
  operation_key text NOT NULL CHECK (length(operation_key) BETWEEN 2 AND 300),
  idempotency_key text NOT NULL CHECK (length(idempotency_key) BETWEEN 16 AND 300),
  request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[a-f0-9]{64}$'),
  action_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (application_id, connection_id, journey_key, revision, operation_key),
  CONSTRAINT lifecycle_delivery_command_claims_idempotency_unique
    UNIQUE (application_id, idempotency_key),
  CONSTRAINT lifecycle_delivery_command_claims_action_fk
    FOREIGN KEY (application_id, action_id)
    REFERENCES external_actions(application_id, id) ON DELETE RESTRICT
);
