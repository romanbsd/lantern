-- Local promise settlement never substitutes for a provider result.
ALTER TABLE mastodon_dispatch_checkpoints DROP CONSTRAINT mastodon_dispatch_phase;
ALTER TABLE mastodon_dispatch_checkpoints ADD CONSTRAINT mastodon_dispatch_phase
CHECK (phase IN ('dispatch_started','provider_result','invocation_settled'));
ALTER TABLE mastodon_dispatch_checkpoints DROP CONSTRAINT mastodon_dispatch_outcome;
ALTER TABLE mastodon_dispatch_checkpoints ADD CONSTRAINT mastodon_dispatch_outcome
CHECK (phase IN ('dispatch_started','invocation_settled') OR (
record->>'outcome' IN ('response_recorded','definite_rejection','uncertain','not_sent')
AND CASE WHEN record->>'outcome'='response_recorded' THEN
record->>'responseSha256' ~ '^[a-f0-9]{64}$' AND record->>'failureKind' IS NULL AND record->>'statusCode' IS NULL
ELSE record->>'responseSha256' IS NULL AND record->>'failureKind' IN
('authentication','authorization_scope','rate_limit','outage','integrity','network','dns','unreachable','aborted','unknown')
AND (record->>'statusCode' IS NULL OR (record->>'statusCode')::integer BETWEEN 100 AND 599)
AND (record->>'outcome'<>'definite_rejection' OR (record->>'statusCode')::integer>=400)
AND (record->>'outcome'<>'not_sent' OR record->>'statusCode' IS NULL) END
) IS TRUE);
ALTER TABLE mastodon_dispatch_checkpoints ADD CONSTRAINT mastodon_dispatch_settlement
CHECK (phase<>'invocation_settled' OR (
record->>'invocationState'='settled'
AND record->>'scope'='local_invocation_only'
AND record->>'providerResultConfirmation'='unconfirmed'
AND record->'dispatchPermissionGranted'='false'::jsonb
AND record->'replayPermissionGranted'='false'::jsonb
AND NOT (record ?| ARRAY['outcome','failureKind','statusCode','responseSha256'])
) IS TRUE);

-- Existing immutable/admission/start guards cover this phase as well.
CREATE FUNCTION validate_mastodon_invocation_settlement() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
IF NEW.phase='invocation_settled' AND NOT EXISTS (
  SELECT 1 FROM mastodon_dispatch_checkpoints s
  WHERE s.application_id=NEW.application_id AND s.id::text=NEW.record->>'startedId'
    AND s.admission_id=NEW.admission_id AND s.action_id=NEW.action_id
    AND s.phase='dispatch_started' AND s.recorded_at<=NEW.recorded_at
) THEN
  RAISE EXCEPTION 'Invocation settlement lacks scoped preceding intent' USING ERRCODE='23514';
END IF;
RETURN NEW;
END $$;
CREATE TRIGGER mastodon_invocation_settlement_guard BEFORE INSERT ON mastodon_dispatch_checkpoints
FOR EACH ROW EXECUTE FUNCTION validate_mastodon_invocation_settlement();
