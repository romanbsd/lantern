CREATE TABLE store_listing_owned_review_observations (
  application_id uuid NOT NULL,
  snapshot_id uuid NOT NULL,
  evidence_id uuid NOT NULL,
  listing_evidence_id uuid NOT NULL,
  company_id uuid NOT NULL,
  connection_id uuid NOT NULL,
  collection_run_id uuid NOT NULL,
  source_account_identity text NOT NULL,
  manifest_revision text,
  sampled_at timestamptz NOT NULL CHECK (date_trunc('milliseconds', sampled_at) = sampled_at),
  window_start timestamptz NOT NULL,
  window_end timestamptz NOT NULL,
  observation_sha256 text NOT NULL CHECK (observation_sha256 ~ '^[a-f0-9]{64}$'),
  full_content jsonb NOT NULL CHECK (jsonb_typeof(full_content) = 'object'),
  evidence_content jsonb NOT NULL CHECK (jsonb_typeof(evidence_content) = 'object'),
  PRIMARY KEY (application_id, snapshot_id),
  CONSTRAINT store_listing_owned_review_observations_evidence_unique
    UNIQUE (application_id, evidence_id),
  CONSTRAINT store_listing_owned_review_observations_application_fk
    FOREIGN KEY (company_id, application_id)
    REFERENCES applications(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT store_listing_owned_review_observations_snapshot_fk
    FOREIGN KEY (application_id, snapshot_id)
    REFERENCES store_listing_snapshots(application_id, id) ON DELETE RESTRICT,
  CONSTRAINT store_listing_owned_review_observations_evidence_fk
    FOREIGN KEY (application_id, evidence_id)
    REFERENCES evidence_records(application_id, id) ON DELETE RESTRICT,
  CONSTRAINT store_listing_owned_review_observations_listing_evidence_fk
    FOREIGN KEY (application_id, listing_evidence_id)
    REFERENCES evidence_records(application_id, id) ON DELETE RESTRICT,
  CONSTRAINT store_listing_owned_review_observations_connection_fk
    FOREIGN KEY (application_id, connection_id)
    REFERENCES integration_connections(application_id, id) ON DELETE RESTRICT,
  CONSTRAINT store_listing_owned_review_observations_run_fk
    FOREIGN KEY (application_id, collection_run_id)
    REFERENCES agent_runs(application_id, id) ON DELETE RESTRICT,
  CONSTRAINT store_listing_owned_review_observations_identity_check
    CHECK (source_account_identity = 'applications/' || (full_content->>'externalAppId')),
  CONSTRAINT store_listing_owned_review_observations_content_check
    CHECK (
      full_content->>'applicationId' = application_id::text AND
      full_content->>'listingSnapshotId' = snapshot_id::text AND
      full_content->>'sampledAt' = to_char(sampled_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AND
      full_content->>'windowStart' = to_char(window_start AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AND
      full_content->>'windowEnd' = to_char(window_end AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AND
      evidence_content->>'observationSha256' = observation_sha256 AND
      evidence_content->>'applicationId' = application_id::text AND
      evidence_content->>'listingSnapshotId' = snapshot_id::text
    )
);

CREATE TABLE store_listing_owned_review_sources (
  application_id uuid NOT NULL,
  snapshot_id uuid NOT NULL,
  evidence_id uuid NOT NULL,
  content_sha256 text NOT NULL CHECK (content_sha256 ~ '^[a-f0-9]{64}$'),
  observed_at timestamptz NOT NULL,
  source_updated_at timestamptz NOT NULL,
  collection_run_id uuid NOT NULL,
  is_overflow boolean NOT NULL DEFAULT false,
  PRIMARY KEY (application_id, snapshot_id, evidence_id),
  CONSTRAINT store_listing_owned_review_sources_observation_fk
    FOREIGN KEY (application_id, snapshot_id)
    REFERENCES store_listing_owned_review_observations(application_id, snapshot_id)
    ON DELETE RESTRICT,
  CONSTRAINT store_listing_owned_review_sources_evidence_fk
    FOREIGN KEY (application_id, evidence_id)
    REFERENCES evidence_records(application_id, id) ON DELETE RESTRICT,
  CONSTRAINT store_listing_owned_review_sources_run_fk
    FOREIGN KEY (application_id, collection_run_id)
    REFERENCES agent_runs(application_id, id) ON DELETE RESTRICT
);

CREATE UNIQUE INDEX store_listing_owned_review_sources_one_overflow_idx
  ON store_listing_owned_review_sources (application_id, snapshot_id)
  WHERE is_overflow;
CREATE INDEX store_listing_owned_review_sources_evidence_idx
  ON store_listing_owned_review_sources (application_id, evidence_id);

CREATE FUNCTION reject_owned_review_observation_mutation() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% rows are immutable', TG_TABLE_NAME
    USING ERRCODE = '23514';
END;
$$;

CREATE TRIGGER store_listing_owned_review_observations_immutable
BEFORE UPDATE OR DELETE ON store_listing_owned_review_observations
FOR EACH ROW EXECUTE FUNCTION reject_owned_review_observation_mutation();
CREATE TRIGGER store_listing_owned_review_observations_no_truncate
BEFORE TRUNCATE ON store_listing_owned_review_observations
FOR EACH STATEMENT EXECUTE FUNCTION reject_owned_review_observation_mutation();
CREATE TRIGGER store_listing_owned_review_sources_immutable
BEFORE UPDATE OR DELETE ON store_listing_owned_review_sources
FOR EACH ROW EXECUTE FUNCTION reject_owned_review_observation_mutation();
CREATE TRIGGER store_listing_owned_review_sources_no_truncate
BEFORE TRUNCATE ON store_listing_owned_review_sources
FOR EACH STATEMENT EXECUTE FUNCTION reject_owned_review_observation_mutation();

CREATE FUNCTION owned_review_rating_source_is_eligible(
  p_application_id uuid,
  p_evidence_id uuid,
  p_connection_id uuid,
  p_account_identity text,
  p_frozen_from timestamptz,
  p_frozen_to timestamptz,
  p_as_of timestamptz
) RETURNS boolean
LANGUAGE sql
SECURITY INVOKER
SET search_path = pg_catalog
BEGIN ATOMIC
  SELECT EXISTS (
    SELECT 1
      FROM applications app
      JOIN application_configurations configuration
        ON configuration.application_id = app.id
      JOIN integration_connections connection
        ON connection.application_id = app.id
       AND connection.company_id = app.company_id
       AND connection.id = p_connection_id
       AND connection.scope = 'application'
       AND connection.provider = 'google-play-console'
       AND connection.account_identity = p_account_identity
       AND connection.enabled
       AND connection.health_status = 'healthy'
       AND NULLIF(connection.secret_ref, '') IS NOT NULL
       AND connection.capabilities @> '["evidence.collect.customer_voice"]'::jsonb
       AND connection.granted_scopes @> '["https://www.googleapis.com/auth/androidpublisher"]'::jsonb
      JOIN customer_voice_items item
        ON item.application_id = app.id
       AND item.company_id = app.company_id
       AND item.connection_id = connection.id
       AND item.provider = 'google-play-console'
       AND item.stream = 'customer_voice.app_review.' || connection.id::text
       AND item.lifecycle = 'active'
       AND item.current_evidence_id = p_evidence_id
       AND item.source_updated_at >= p_frozen_from
       AND item.source_updated_at <= p_frozen_to
      JOIN evidence_records evidence
        ON evidence.application_id = item.application_id
       AND evidence.company_id = item.company_id
       AND evidence.id = item.current_evidence_id
       AND evidence.source = 'customer_voice:google-play-console:app_review'
       AND evidence.sensitivity IN ('public', 'internal')
       AND (evidence.expires_at IS NULL OR evidence.expires_at > p_as_of)
       AND evidence.observed_at <= p_as_of
       AND evidence.created_by_kind = 'service'
       AND evidence.created_by_id = 'customer-voice-collector'
       AND evidence.content->>'kind' = 'customer_voice'
       AND evidence.content->>'schemaVersion' = '1.0.0'
       AND evidence.content->>'lifecycle' = 'active'
       AND evidence.content->>'sourceKind' = 'app_review'
       AND evidence.content->>'provider' = 'google-play-console'
       AND evidence.content->'untrusted' = 'true'::jsonb
       AND evidence.content->>'externalKeySha256' = item.external_key_sha256
      JOIN agent_runs run
        ON run.id = evidence.causation_id
       AND run.application_id = item.application_id
       AND run.company_id = item.company_id
       AND run.capability = 'evidence.collect.customer_voice'
       AND run.input->>'provider' = 'google-play-console'
       AND run.input->>'connectionId' = item.connection_id::text
       AND run.input->>'expectedAccountIdentity' = p_account_identity
     WHERE app.id = p_application_id
       AND configuration.configuration->'stores'->>'googlePlayPackage' =
           substring(p_account_identity from length('applications/') + 1)
       AND p_account_identity = 'applications/' || (configuration.configuration->'stores'->>'googlePlayPackage')
       AND NOT EXISTS (
         SELECT 1
           FROM customer_voice_privacy_requests privacy
          WHERE privacy.application_id = item.application_id
            AND privacy.provider = item.provider
            AND privacy.external_key_sha256 = item.external_key_sha256
       )
  );
END;

CREATE FUNCTION owned_review_rating_observation_is_current(
  p_application_id uuid,
  p_evidence_id uuid
) RETURNS boolean
LANGUAGE sql
SECURITY INVOKER
SET search_path = pg_catalog
BEGIN ATOMIC
  SELECT EXISTS (
    SELECT 1
      FROM store_listing_owned_review_observations observation
      JOIN applications app
        ON app.id = observation.application_id
       AND app.company_id = observation.company_id
      JOIN application_configurations configuration
        ON configuration.application_id = app.id
       AND configuration.configuration->'stores'->>'googlePlayPackage' =
           observation.full_content->>'externalAppId'
      JOIN integration_connections connection
        ON connection.application_id = app.id
       AND connection.company_id = app.company_id
       AND connection.id = observation.connection_id
       AND connection.scope = 'application'
       AND connection.provider = 'google-play-console'
       AND connection.account_identity = observation.source_account_identity
       AND connection.manifest_revision IS NOT DISTINCT FROM observation.manifest_revision
       AND connection.enabled
       AND connection.health_status = 'healthy'
       AND NULLIF(connection.secret_ref, '') IS NOT NULL
       AND connection.capabilities @> '["evidence.collect.customer_voice"]'::jsonb
       AND connection.granted_scopes @> '["https://www.googleapis.com/auth/androidpublisher"]'::jsonb
      JOIN store_listing_snapshots snapshot
        ON snapshot.application_id = observation.application_id
       AND snapshot.id = observation.snapshot_id
       AND snapshot.platform = 'google_play'
       AND snapshot.external_app_id = observation.full_content->>'externalAppId'
       AND snapshot.revision_sha256 = observation.full_content->>'listingRevisionSha256'
      JOIN evidence_records derived
        ON derived.application_id = observation.application_id
       AND derived.id = observation.evidence_id
       AND derived.id = p_evidence_id
       AND derived.company_id = observation.company_id
       AND derived.source = 'lantern:owned-review-rating-observation'
       AND derived.created_by_kind = 'service'
       AND derived.created_by_id = 'store-listing-review-snapshot'
       AND derived.content = observation.evidence_content
       AND derived.content->>'kind' = 'owned_review_rating_observation'
       AND derived.content->>'applicationId' = observation.application_id::text
       AND derived.content->>'listingSnapshotId' = observation.snapshot_id::text
       AND derived.content->>'listingRevisionSha256' = snapshot.revision_sha256
       AND derived.content->>'observationSha256' = observation.observation_sha256
       AND derived.content->>'platform' = 'google_play'
       AND derived.content->>'externalAppId' = snapshot.external_app_id
       AND derived.observed_at = observation.sampled_at
       AND derived.sensitivity = 'internal'
       AND derived.confidence = 1
       AND (derived.expires_at IS NULL OR derived.expires_at > clock_timestamp())
      JOIN evidence_records listing
        ON listing.application_id = observation.application_id
       AND listing.id = observation.listing_evidence_id
       AND listing.company_id = observation.company_id
       AND listing.source = 'google-play-mcp:store-listing'
       AND listing.created_by_kind = 'service'
       AND listing.created_by_id = 'google-play-mcp-collector'
       AND listing.content->>'kind' = 'store_listing_snapshot'
       AND listing.content->>'platform' = 'google_play'
       AND listing.content->>'externalAppId' = snapshot.external_app_id
       AND listing.content->>'sourceRevision' = snapshot.source_revision
       AND listing.causation_id = observation.collection_run_id
      JOIN agent_runs run
        ON run.id = observation.collection_run_id
       AND run.application_id = observation.application_id
       AND run.company_id = observation.company_id
       AND run.capability = 'store_listing.collect.google_play'
       AND run.input->>'expectedAccountIdentity' = 'applications/' || snapshot.external_app_id
      JOIN integration_connections listing_connection
        ON listing_connection.application_id = app.id
       AND listing_connection.company_id = app.company_id
       AND listing_connection.id::text = run.input->>'connectionId'
       AND listing_connection.scope = 'application'
       AND listing_connection.provider = 'google-play-mcp'
       AND listing_connection.account_identity = 'applications/' || snapshot.external_app_id
       AND starts_with(snapshot.source_revision, listing_connection.manifest_revision || ':')
       AND listing_connection.enabled
       AND listing_connection.health_status = 'healthy'
       AND NULLIF(listing_connection.secret_ref, '') IS NOT NULL
       AND listing_connection.capabilities @> '["store_listing.collect.google_play"]'::jsonb
       AND listing_connection.granted_scopes @> '["https://www.googleapis.com/auth/androidpublisher"]'::jsonb
     WHERE observation.application_id = p_application_id
       AND EXISTS (
         SELECT 1 FROM store_listing_snapshot_evidence link
          WHERE link.application_id = observation.application_id
            AND link.snapshot_id = observation.snapshot_id
            AND link.evidence_id = observation.evidence_id
       )
       AND EXISTS (
         SELECT 1 FROM store_listing_snapshot_evidence link
          WHERE link.application_id = observation.application_id
            AND link.snapshot_id = observation.snapshot_id
            AND link.evidence_id = observation.listing_evidence_id
       )
       AND (observation.full_content->>'sampledAt')::timestamptz = observation.sampled_at
       AND (observation.full_content->>'windowStart')::timestamptz = observation.window_start
       AND (observation.full_content->>'windowEnd')::timestamptz = observation.window_end
       AND jsonb_typeof(observation.full_content->'sourceEvidenceRefs') = 'array'
       AND (SELECT count(*) FROM store_listing_owned_review_sources source
             WHERE source.application_id = observation.application_id
               AND source.snapshot_id = observation.snapshot_id)
           = jsonb_array_length(observation.full_content->'sourceEvidenceRefs')
             + CASE WHEN observation.full_content->'overflowEvidenceRef' = 'null'::jsonb THEN 0 ELSE 1 END
       AND NOT EXISTS (
         SELECT 1
           FROM store_listing_owned_review_sources source
          WHERE source.application_id = observation.application_id
            AND source.snapshot_id = observation.snapshot_id
            AND (
              NOT owned_review_rating_source_is_eligible(
                observation.application_id, source.evidence_id,
                observation.connection_id, observation.source_account_identity,
                observation.window_start, observation.window_end, clock_timestamp()
              ) OR
              NOT EXISTS (
                SELECT 1 FROM customer_voice_items current_item
                 WHERE current_item.application_id = source.application_id
                   AND current_item.connection_id = observation.connection_id
                   AND current_item.current_evidence_id = source.evidence_id
                   AND current_item.source_updated_at = source.source_updated_at
              ) OR
              NOT EXISTS (
                SELECT 1 FROM evidence_records source_evidence
                 WHERE source_evidence.application_id = source.application_id
                   AND source_evidence.id = source.evidence_id
                   AND source_evidence.company_id = observation.company_id
                   AND source_evidence.content_sha256 = source.content_sha256
                   AND source_evidence.observed_at = source.observed_at
                   AND source_evidence.causation_id = source.collection_run_id
                   AND source_evidence.observed_at <= observation.sampled_at
                   AND source.source_updated_at >= observation.window_start
                   AND source.source_updated_at <= observation.window_end
              )
            )
       )
       AND NOT EXISTS (
         SELECT 1
           FROM jsonb_array_elements(observation.full_content->'sourceEvidenceRefs') ref
          WHERE NOT EXISTS (
            SELECT 1 FROM store_listing_owned_review_sources source
             WHERE source.application_id = observation.application_id
               AND source.snapshot_id = observation.snapshot_id
               AND NOT source.is_overflow
               AND source.evidence_id = (ref->>'evidenceId')::uuid
               AND source.content_sha256 = ref->>'contentSha256'
               AND to_char(source.observed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') = ref->>'observedAt'
               AND to_char(source.source_updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') = ref->>'sourceUpdatedAt'
               AND source.collection_run_id = (ref->>'collectionRunId')::uuid
          )
       )
       AND (
         observation.full_content->'overflowEvidenceRef' = 'null'::jsonb OR
         EXISTS (
           SELECT 1 FROM store_listing_owned_review_sources source
            WHERE source.application_id = observation.application_id
              AND source.snapshot_id = observation.snapshot_id
              AND source.is_overflow
              AND source.evidence_id = (observation.full_content->'overflowEvidenceRef'->>'evidenceId')::uuid
              AND source.content_sha256 = observation.full_content->'overflowEvidenceRef'->>'contentSha256'
              AND to_char(source.observed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') = observation.full_content->'overflowEvidenceRef'->>'observedAt'
              AND to_char(source.source_updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') = observation.full_content->'overflowEvidenceRef'->>'sourceUpdatedAt'
              AND source.collection_run_id = (observation.full_content->'overflowEvidenceRef'->>'collectionRunId')::uuid
         )
       )
  );
END;
