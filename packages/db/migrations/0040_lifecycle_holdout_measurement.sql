-- M09-S03a: lifecycle holdout measurement.
-- Lantern persists immutable measurement plan revisions and the admission of
-- normalized aggregate provider results. Only counts, rates, provider
-- calculation metadata, time bounds, source evidence ids, and digests cross
-- this boundary: no recipient-shaped name the contract's classifiers recognize
-- does -- not an address, not a device token, not a key opening with a subject
-- namespace -- and a name no shape separates from a measurement's own words is
-- admitted by the contract's stated residual, not by this schema being silent
-- about it.

-- Plan and journey keys are the measurement contract's key shape, not only the
-- base journey regex: a key also has to carry a letter and must not be an opaque
-- hex token, a subject reference, or a run of seven or more digits, so a row
-- written directly in SQL can never carry a key the contract's readers refuse to
-- map.
CREATE TABLE lifecycle_measurement_plans (
  application_id uuid NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  id uuid NOT NULL,
  connection_id uuid NOT NULL,
  plan_key text NOT NULL CHECK (
    length(plan_key) BETWEEN 2 AND 80
    AND plan_key ~ '^[a-z0-9]+(?:-[a-z0-9]+)*$'
    AND plan_key ~ '[a-z]'
    -- The contract's long-digit-run refinement, mirrored: seven or more
    -- digits in a row is a dialable or account-length number, and a key is
    -- not only stored — it names the row in audit, progress, and adapter
    -- logs and travels to the provider as a query parameter.
    AND plan_key !~ '[0-9]{7}'
    AND NOT (plan_key ~ '^[0-9a-f]{12,}$' AND plan_key ~ '[0-9]')
    -- The contract's subject-reference refinement, mirrored: a key that
    -- opens with a subject namespace is recipient-shaped however plausible
    -- it looks, so a row written directly in SQL cannot carry one either.
    AND NOT (plan_key ~* '^(user|usr|uid|acct|account|device|subscriber|profile|recipient|customer|contact|member|buyer|shopper|lead|patient|employee|student|guest|attendee|person|individual|identity|handle|visitor|player|tel|phone|mobile|msisdn)(?:[-._:][0-9a-z]+)+$')
  ),
  revision integer NOT NULL CHECK (revision BETWEEN 1 AND 1000000),
  journey_key text NOT NULL CHECK (
    length(journey_key) BETWEEN 2 AND 80
    AND journey_key ~ '^[a-z0-9]+(?:-[a-z0-9]+)*$'
    AND journey_key ~ '[a-z]'
    -- The contract's long-digit-run refinement, mirrored: seven or more
    -- digits in a row is a dialable or account-length number, and a key is
    -- not only stored — it names the row in audit, progress, and adapter
    -- logs and travels to the provider as a query parameter.
    AND journey_key !~ '[0-9]{7}'
    AND NOT (journey_key ~ '^[0-9a-f]{12,}$' AND journey_key ~ '[0-9]')
    -- The contract's subject-reference refinement, mirrored: a key that
    -- opens with a subject namespace is recipient-shaped however plausible
    -- it looks, so a row written directly in SQL cannot carry one either.
    AND NOT (journey_key ~* '^(user|usr|uid|acct|account|device|subscriber|profile|recipient|customer|contact|member|buyer|shopper|lead|patient|employee|student|guest|attendee|person|individual|identity|handle|visitor|player|tel|phone|mobile|msisdn)(?:[-._:][0-9a-z]+)+$')
  ),
  journey_revision integer NOT NULL
    CHECK (journey_revision BETWEEN 1 AND 1000000),
  eligible_population_sha256 text NOT NULL
    CHECK (eligible_population_sha256 ~ '^[a-f0-9]{64}$'),
  plan jsonb NOT NULL,
  -- The document is the record and the columns beside it are what queries and
  -- constraints read, so the two have to agree: a row written directly in SQL
  -- must not be able to keep a clean identity in a column while the document it
  -- stores carries a recipient handle. `IS NOT DISTINCT FROM` is deliberate —
  -- a missing document field has to fail the check rather than evaluate to
  -- NULL, which a CHECK treats as satisfied.
  CONSTRAINT lifecycle_measurement_plans_document_identity_check CHECK (
    plan->>'planKey' IS NOT DISTINCT FROM plan_key
    AND plan->>'journeyKey' IS NOT DISTINCT FROM journey_key
    AND plan->>'connectionId' IS NOT DISTINCT FROM connection_id::text
    AND plan->>'eligiblePopulationSha256'
      IS NOT DISTINCT FROM eligible_population_sha256
    AND (plan->>'revision') ~ '^[0-9]{1,6}$'
    AND (plan->>'revision')::integer IS NOT DISTINCT FROM revision
    AND (plan->>'journeyRevision') ~ '^[0-9]{1,6}$'
    AND (plan->>'journeyRevision')::integer IS NOT DISTINCT FROM journey_revision
    -- The experiment a plan predicts about is retained only as a digest of the
    -- identity its connection names, never as the identity itself, and the
    -- digest is what a read is checked against before dispatch: a document
    -- carrying anything else would leave a plan whose experiment cannot be
    -- resolved, or one whose field holds a recipient-shaped value.
    --
    -- These two are the only conjuncts that read their key and nothing else, so
    -- they are the only ones a missing or JSON-null field leaves NULL: a bare
    -- regex against a missing key evaluates to NULL, and a CHECK treats NULL as
    -- satisfied, which would admit exactly the document the check exists to
    -- refuse. The fields above survive a missing key because a false conjunct
    -- settles the conjunction, and the integer casts below because a NULL cast
    -- is not distinct from a NOT NULL column.
    AND COALESCE((plan->>'experimentSha256') ~ '^[a-f0-9]{64}$', false)
    -- The assignment the arms have to be drawn from is the plan author's
    -- declaration, and the row keeps it a digest like the rest of the identity
    -- fields: the answer is refused unless it states the same assignment, which
    -- is only checkable while the declaration is a digest and not free text.
    AND COALESCE(
      (plan->>'assignmentConfigurationSha256') ~ '^[a-f0-9]{64}$', false
    )
  ),
  -- The schema version the persisted plan was written under, so hydration can
  -- refuse a plan whose parser no longer exists instead of misreading it.
  plan_schema_version text NOT NULL CHECK (
    plan_schema_version ~ '^[0-9]{1,6}(?:\.[0-9]{1,6}){1,3}$'
  ),
  request_id text NOT NULL CHECK (length(request_id) BETWEEN 16 AND 200),
  plan_sha256 text NOT NULL CHECK (plan_sha256 ~ '^[a-f0-9]{64}$'),
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (application_id, id),
  -- A plan revision is an application-scoped identity: the connection that
  -- submits it is a property of the plan, not part of which plan it is.
  CONSTRAINT lifecycle_measurement_plans_revision_unique
    UNIQUE (application_id, plan_key, revision),
  CONSTRAINT lifecycle_measurement_plans_request_unique
    UNIQUE (application_id, request_id),
  -- The identity a snapshot copies is one plan row's, fields and all, so the
  -- fields a copy is made of are unique only together with the row they name.
  -- A key covering `(application_id, id)` alone would leave the copied plan
  -- key, revision, journey, and connection free to describe another revision
  -- under this row's id.
  CONSTRAINT lifecycle_measurement_plans_identity_unique
    UNIQUE (
      application_id, id, plan_key, revision, journey_key, journey_revision,
      connection_id
    )
);

CREATE INDEX lifecycle_measurement_plans_latest_idx
  ON lifecycle_measurement_plans (application_id, plan_key, revision DESC);

CREATE TABLE lifecycle_measurement_snapshots (
  application_id uuid NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  id uuid NOT NULL,
  plan_id uuid NOT NULL,
  plan_key text NOT NULL CHECK (
    length(plan_key) BETWEEN 2 AND 80
    AND plan_key ~ '^[a-z0-9]+(?:-[a-z0-9]+)*$'
    AND plan_key ~ '[a-z]'
    -- The contract's long-digit-run refinement, mirrored: seven or more
    -- digits in a row is a dialable or account-length number, and a key is
    -- not only stored — it names the row in audit, progress, and adapter
    -- logs and travels to the provider as a query parameter.
    AND plan_key !~ '[0-9]{7}'
    AND NOT (plan_key ~ '^[0-9a-f]{12,}$' AND plan_key ~ '[0-9]')
    -- The contract's subject-reference refinement, mirrored: a key that
    -- opens with a subject namespace is recipient-shaped however plausible
    -- it looks, so a row written directly in SQL cannot carry one either.
    AND NOT (plan_key ~* '^(user|usr|uid|acct|account|device|subscriber|profile|recipient|customer|contact|member|buyer|shopper|lead|patient|employee|student|guest|attendee|person|individual|identity|handle|visitor|player|tel|phone|mobile|msisdn)(?:[-._:][0-9a-z]+)+$')
  ),
  plan_revision integer NOT NULL CHECK (plan_revision BETWEEN 1 AND 1000000),
  journey_key text NOT NULL CHECK (
    length(journey_key) BETWEEN 2 AND 80
    AND journey_key ~ '^[a-z0-9]+(?:-[a-z0-9]+)*$'
    AND journey_key ~ '[a-z]'
    -- The contract's long-digit-run refinement, mirrored: seven or more
    -- digits in a row is a dialable or account-length number, and a key is
    -- not only stored — it names the row in audit, progress, and adapter
    -- logs and travels to the provider as a query parameter.
    AND journey_key !~ '[0-9]{7}'
    AND NOT (journey_key ~ '^[0-9a-f]{12,}$' AND journey_key ~ '[0-9]')
    -- The contract's subject-reference refinement, mirrored: a key that
    -- opens with a subject namespace is recipient-shaped however plausible
    -- it looks, so a row written directly in SQL cannot carry one either.
    AND NOT (journey_key ~* '^(user|usr|uid|acct|account|device|subscriber|profile|recipient|customer|contact|member|buyer|shopper|lead|patient|employee|student|guest|attendee|person|individual|identity|handle|visitor|player|tel|phone|mobile|msisdn)(?:[-._:][0-9a-z]+)+$')
  ),
  journey_revision integer NOT NULL
    CHECK (journey_revision BETWEEN 1 AND 1000000),
  connection_id uuid NOT NULL,
  provider text NOT NULL CHECK (
    length(provider) BETWEEN 1 AND 120
    AND provider ~ '^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$'
    -- The contract's provider refinement, mirrored in full: a provider named
    -- after a subject is recipient data once the snapshot is stored, whatever
    -- the connection it was submitted through claims, and the long digit run
    -- and opaque token the contract refuses are refused here too.
    AND NOT (provider ~* '^(user|usr|uid|acct|account|device|subscriber|profile|recipient|customer|contact|member|buyer|shopper|lead|patient|employee|student|guest|attendee|person|individual|identity|handle|visitor|player|tel|phone|mobile|msisdn)(?:[-._:][0-9a-z]+)+$')
    AND provider !~ '[0-9]{7}'
    AND NOT (provider ~ '^[0-9a-f]{12,}$' AND provider ~ '[0-9]')
  ),
  provider_snapshot_id text NOT NULL
    CHECK (provider_snapshot_id ~ '^[a-f0-9]{64}$'),
  source_sha256 text NOT NULL CHECK (source_sha256 ~ '^[a-f0-9]{64}$'),
  snapshot_sha256 text NOT NULL CHECK (snapshot_sha256 ~ '^[a-f0-9]{64}$'),
  observed_at timestamptz NOT NULL,
  status text NOT NULL CHECK (status IN ('complete', 'incomplete', 'no_data')),
  decision text NOT NULL CHECK (
    decision IN ('inconclusive', 'continue', 'stop_harm', 'candidate_win')
  ),
  decision_detail jsonb NOT NULL,
  -- The denormalized decision column is the one the single-win index and the
  -- uniqueness of a provider result are keyed by, while readers take the
  -- verdict from the document. A row where the two disagree would be indexed as
  -- a verdict it does not carry, so the column is bound to the document it
  -- summarizes rather than trusted to agree by construction.
  CONSTRAINT lifecycle_measurement_snapshots_verdict_check CHECK (
    decision_detail->>'decision' IS NOT DISTINCT FROM decision
  ),
  snapshot jsonb NOT NULL,
  -- The same agreement between the document and its denormalized identities as
  -- the plan table requires, so a snapshot written directly in SQL cannot carry
  -- a clean plan, journey, or provider column and a handle inside the document.
  -- The columns a query resolves a snapshot by are covered too, not only the
  -- ones a constraint keys it by: the natural key a repeated result is
  -- recognized under, the source digest a readout cites, and the status a
  -- listing reports are read from the columns, while the verdict is graded from
  -- the document, so a row where those disagree answers with one result and
  -- grades another.
  CONSTRAINT lifecycle_measurement_snapshots_document_identity_check CHECK (
    snapshot->>'planKey' IS NOT DISTINCT FROM plan_key
    AND snapshot->>'journeyKey' IS NOT DISTINCT FROM journey_key
    AND snapshot->>'provider' IS NOT DISTINCT FROM provider
    AND snapshot->>'providerSnapshotId'
      IS NOT DISTINCT FROM provider_snapshot_id
    AND snapshot->>'sourceSha256' IS NOT DISTINCT FROM source_sha256
    AND snapshot->>'status' IS NOT DISTINCT FROM status
    AND (snapshot->>'planRevision') ~ '^[0-9]{1,6}$'
    AND (snapshot->>'planRevision')::integer IS NOT DISTINCT FROM plan_revision
    AND (snapshot->>'journeyRevision') ~ '^[0-9]{1,6}$'
    AND (snapshot->>'journeyRevision')::integer
      IS NOT DISTINCT FROM journey_revision
    AND snapshot ? 'observedAt'
    AND (snapshot->>'observedAt')::timestamptz IS NOT DISTINCT FROM observed_at
  ),
  -- The schema version the persisted snapshot was written under; hydration
  -- refuses a row this build cannot read the way it was written.
  snapshot_schema_version text NOT NULL CHECK (
    snapshot_schema_version ~ '^[0-9]{1,6}(?:\.[0-9]{1,6}){1,3}$'
  ),
  evidence_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (application_id, id),
  -- Every denormalized identity this row copies is bound to one plan row, not
  -- only to the document beside it. `plan_id` alone leaves the plan key,
  -- revision, journey, and connection free to describe another revision, which
  -- would let two rows claim the winning verdict of one revision under two
  -- identities and slip past both the single-win index and the
  -- one-result-per-revision rule. Independent foreign keys cannot close that:
  -- each one finds a different valid row, so a snapshot could name this plan by
  -- id while naming another plan's key, revision, journey, and connection. One
  -- composite key is what makes them the identity of a single row.
  CONSTRAINT lifecycle_measurement_snapshots_plan_identity_fk
    FOREIGN KEY (
      application_id, plan_id, plan_key, plan_revision, journey_key,
      journey_revision, connection_id
    )
    REFERENCES lifecycle_measurement_plans (
      application_id, id, plan_key, revision, journey_key, journey_revision,
      connection_id
    )
    ON DELETE RESTRICT,
  CONSTRAINT lifecycle_measurement_snapshots_evidence_fk
    FOREIGN KEY (application_id, evidence_id)
    REFERENCES evidence_records(application_id, id) ON DELETE RESTRICT,
  -- One provider result per plan revision: a second, different result for the
  -- same revision is a contradiction, never a silent overwrite.
  CONSTRAINT lifecycle_measurement_snapshots_provider_unique
    UNIQUE (application_id, plan_id, provider_snapshot_id)
);

-- At most one candidate win per plan revision. Sequential contradictory
-- results are recorded as inconclusive evidence, but if two winning results
-- race, the loser is refused here rather than both claiming the experiment.
-- Keyed by the plan row the snapshot is bound to: the plan key and revision
-- columns are denormalized copies, and a copy is what the foreign key above
-- makes them agree with, so the plan identity is what the index actually
-- enforces.
CREATE UNIQUE INDEX lifecycle_measurement_snapshots_single_win_idx
  ON lifecycle_measurement_snapshots (application_id, plan_id)
  WHERE decision = 'candidate_win';

CREATE INDEX lifecycle_measurement_snapshots_plan_idx
  ON lifecycle_measurement_snapshots (
    application_id, plan_key, plan_revision, observed_at DESC, id
  );

CREATE INDEX lifecycle_measurement_snapshots_observed_idx
  ON lifecycle_measurement_snapshots (application_id, observed_at DESC, id);

-- One row per logical request, for plan recording and result admission alike.
-- A request key names exactly one payload, so a key recycled for different
-- content conflicts. This is recorded even when the request produced no new row
-- of its own because the natural key it named was already committed: otherwise
-- a key whose first use was absorbed by another key's row would be free to
-- carry unrelated content afterwards.
CREATE TABLE lifecycle_measurement_requests (
  application_id uuid NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  request_id text NOT NULL CHECK (length(request_id) BETWEEN 16 AND 200),
  target_id uuid NOT NULL,
  request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[a-f0-9]{64}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (application_id, request_id)
);
