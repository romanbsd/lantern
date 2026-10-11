-- Diagnostic human attribution does not upgrade a local gap into a provider result.
CREATE OR REPLACE FUNCTION refuse_gap_publication_judgment() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE observation_id text;
BEGIN
  IF NEW.source = 'mastodon:recovery_attribution' THEN
    observation_id := NEW.content->'input'->>'observationId';
    IF EXISTS (
      SELECT 1 FROM mastodon_reconciliation_observations o
      WHERE o.application_id=NEW.application_id AND o.id::text=observation_id
        AND o.record->>'companyId'=NEW.company_id::text
        AND (
          (o.provider_result_id IS NOT NULL
            AND NOT (NEW.content ? 'gapProvenance')
            AND NOT ((NEW.content->'input') ? 'dispatchGapId'))
          OR
          (o.provider_result_id IS NULL AND o.dispatch_gap_id IS NOT NULL
            AND o.record->>'version'='mastodon_reconciliation_observation_v2'
            AND o.record->>'outcome'='unique_candidate'
            AND NEW.causation_id=o.id
            AND NEW.content->'input'->>'dispatchGapId'=o.dispatch_gap_id::text
            AND NEW.content->'gapProvenance'->>'kind'='local_dispatch_gap'
            AND NEW.content->'gapProvenance'->>'dispatchGapId'=o.dispatch_gap_id::text
            AND NEW.content->'gapProvenance'->'providerResultId'='null'::jsonb
            AND EXISTS (
              SELECT 1 FROM external_actions a JOIN applications app
                ON app.id=a.application_id AND app.company_id=a.company_id
              WHERE a.application_id=o.application_id AND a.id=o.action_id
                AND a.status='reconciling' AND app.status='active'
                AND a.company_id=NEW.company_id
                AND a.execution_attempt_count=(o.record->>'attempt')::integer
                AND a.request_sha256=o.record->>'requestSha256'
            ))
        )
    ) THEN RETURN NEW; END IF;
  ELSIF NEW.source = 'mastodon:recovery_acceptance' THEN
    observation_id := NEW.content->>'observationId';
    IF EXISTS (
      SELECT 1 FROM mastodon_reconciliation_observations o
      WHERE o.application_id=NEW.application_id AND o.id::text=observation_id
        AND o.record->>'companyId'=NEW.company_id::text
        AND o.provider_result_id IS NOT NULL
    ) THEN RETURN NEW; END IF;
  ELSE
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'Publication judgments require a scoped provider-result observation unless this is an explicit diagnostic-only gap attribution' USING ERRCODE='23514';
END $$;
