-- Human attribution is append-only evidence, never publication authority.
-- Do not impose new mutation policy on unrelated evidence sources.
CREATE FUNCTION protect_mastodon_recovery_attribution() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'TRUNCATE' THEN
    IF EXISTS (SELECT 1 FROM evidence_records WHERE source = 'mastodon:recovery_attribution') THEN
      RAISE EXCEPTION 'Recovery attribution evidence is immutable' USING ERRCODE = '23514';
    END IF;
    RETURN NULL;
  END IF;
  IF TG_OP = 'DELETE' THEN
    IF OLD.source = 'mastodon:recovery_attribution'
      AND EXISTS (SELECT 1 FROM applications WHERE id = OLD.application_id) THEN
      RAISE EXCEPTION 'Recovery attribution evidence is immutable' USING ERRCODE = '23514';
    END IF;
    RETURN OLD;
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF OLD.source = 'mastodon:recovery_attribution' OR NEW.source = 'mastodon:recovery_attribution' THEN
      RAISE EXCEPTION 'Recovery attribution evidence is immutable' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.source = 'mastodon:recovery_attribution' AND NOT COALESCE(
    NEW.created_by_kind = 'human'
    AND NEW.content ->> 'applicationId' = NEW.application_id::text
    AND NEW.content ->> 'evidenceId' = NEW.id::text
    AND NEW.content ->> 'actorId' = NEW.created_by_id
    AND NEW.content ->> 'judgment' = 'operator_attributed_candidate'
    AND NEW.content -> 'actionMaterialized' = 'false'::jsonb
    AND NEW.content -> 'dispatchPermissionGranted' = 'false'::jsonb
    AND NEW.content -> 'replayPermissionGranted' = 'false'::jsonb
    AND NEW.content -> 'input' -> 'attributionAcknowledged' = 'true'::jsonb
    AND EXISTS (
      SELECT 1 FROM mastodon_reconciliation_observations o
      WHERE o.application_id = NEW.application_id
        AND o.id::text = NEW.content -> 'input' ->> 'observationId'
        AND o.action_id::text = NEW.content -> 'input' ->> 'actionId'
        AND o.record ->> 'companyId' = NEW.company_id::text
        AND o.record ->> 'outcome' = 'unique_candidate'
        AND o.id = NEW.causation_id
    ), false
  ) THEN
    RAISE EXCEPTION 'Recovery attribution must be a scoped human judgment without authority' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER mastodon_recovery_attribution_guard BEFORE INSERT OR UPDATE OR DELETE
  ON evidence_records FOR EACH ROW EXECUTE FUNCTION protect_mastodon_recovery_attribution();
CREATE TRIGGER mastodon_recovery_attribution_truncate_guard BEFORE TRUNCATE
  ON evidence_records FOR EACH STATEMENT EXECUTE FUNCTION protect_mastodon_recovery_attribution();
