CREATE TABLE github_issue_intents (
  application_id uuid NOT NULL,
  binding_id uuid NOT NULL,
  roadmap_item_id uuid NOT NULL,
  marker text NOT NULL,
  active_action_id uuid NOT NULL,
  dispatch_started_at timestamptz,
  dispatch_action_id uuid,
  dispatch_lease_id uuid,
  dispatch_request_sha256 text,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (application_id, binding_id, roadmap_item_id),
  CONSTRAINT github_issue_intents_marker_unique UNIQUE (marker),
  CONSTRAINT github_issue_intents_application_fk
    FOREIGN KEY (application_id) REFERENCES applications(id) ON DELETE RESTRICT,
  CONSTRAINT github_issue_intents_binding_fk
    FOREIGN KEY (application_id, binding_id)
    REFERENCES repository_bindings(application_id, id) ON DELETE RESTRICT,
  CONSTRAINT github_issue_intents_roadmap_item_fk
    FOREIGN KEY (application_id, roadmap_item_id)
    REFERENCES product_roadmap_items(application_id, id) ON DELETE RESTRICT,
  CONSTRAINT github_issue_intents_active_action_fk
    FOREIGN KEY (application_id, active_action_id)
    REFERENCES external_actions(application_id, id)
    ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED,
  CONSTRAINT github_issue_intents_dispatch_action_fk
    FOREIGN KEY (application_id, dispatch_action_id)
    REFERENCES external_actions(application_id, id) ON DELETE RESTRICT,
  CONSTRAINT github_issue_intents_marker_scope_check CHECK (
    marker = '<!-- lantern:github-issue:v1:' || lower(application_id::text) || ':' ||
      lower(binding_id::text) || ':' || lower(roadmap_item_id::text) || ' -->'
  ),
  CONSTRAINT github_issue_intents_dispatch_shape_check CHECK (
    (dispatch_started_at IS NULL AND dispatch_action_id IS NULL AND
      dispatch_lease_id IS NULL AND dispatch_request_sha256 IS NULL)
    OR
    (dispatch_started_at IS NOT NULL AND dispatch_action_id IS NOT NULL AND
      dispatch_lease_id IS NOT NULL AND dispatch_request_sha256 IS NOT NULL)
  ),
  CONSTRAINT github_issue_intents_dispatch_active_action_check CHECK (
    dispatch_action_id IS NULL OR dispatch_action_id = active_action_id
  ),
  CONSTRAINT github_issue_intents_dispatch_digest_check CHECK (
    dispatch_request_sha256 IS NULL OR dispatch_request_sha256 ~ '^[a-f0-9]{64}$'
  )
);

CREATE INDEX github_issue_intents_active_action_idx
  ON github_issue_intents (application_id, active_action_id);
CREATE INDEX github_issue_intents_roadmap_item_idx
  ON github_issue_intents (application_id, roadmap_item_id);
CREATE INDEX github_issue_intents_dispatch_action_idx
  ON github_issue_intents (application_id, dispatch_action_id)
  WHERE dispatch_action_id IS NOT NULL;

CREATE FUNCTION protect_github_issue_intent() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  prior_action_status text;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.dispatch_started_at IS NOT NULL THEN
      RAISE EXCEPTION 'a fenced GitHub issue intent cannot be deleted'
        USING ERRCODE = '23514';
    END IF;
    SELECT status INTO prior_action_status
      FROM external_actions
     WHERE application_id = OLD.application_id AND id = OLD.active_action_id;
    IF prior_action_status IS DISTINCT FROM 'rejected' THEN
      RAISE EXCEPTION 'only a rejected GitHub issue action can be deleted'
        USING ERRCODE = '23514';
    END IF;
    RETURN OLD;
  END IF;

  IF NEW.application_id IS DISTINCT FROM OLD.application_id OR
     NEW.binding_id IS DISTINCT FROM OLD.binding_id OR
     NEW.roadmap_item_id IS DISTINCT FROM OLD.roadmap_item_id OR
     NEW.marker IS DISTINCT FROM OLD.marker THEN
    RAISE EXCEPTION 'GitHub issue intent scope and marker are immutable'
      USING ERRCODE = '23514';
  END IF;

  IF OLD.dispatch_started_at IS NOT NULL AND
     ROW(NEW.active_action_id, NEW.dispatch_started_at, NEW.dispatch_action_id,
         NEW.dispatch_lease_id, NEW.dispatch_request_sha256)
       IS DISTINCT FROM
     ROW(OLD.active_action_id, OLD.dispatch_started_at, OLD.dispatch_action_id,
         OLD.dispatch_lease_id, OLD.dispatch_request_sha256) THEN
    RAISE EXCEPTION 'a fenced GitHub issue intent is immutable'
      USING ERRCODE = '23514';
  END IF;

  IF NEW.active_action_id IS DISTINCT FROM OLD.active_action_id THEN
    SELECT status INTO prior_action_status
      FROM external_actions
     WHERE application_id = OLD.application_id AND id = OLD.active_action_id;
    IF prior_action_status IS DISTINCT FROM 'rejected' THEN
      RAISE EXCEPTION 'only a rejected GitHub issue action can be replaced'
        USING ERRCODE = '23514';
    END IF;
  END IF;

  NEW.updated_at := clock_timestamp();
  RETURN NEW;
END;
$$;

CREATE TRIGGER github_issue_intents_guard
BEFORE UPDATE OR DELETE ON github_issue_intents
FOR EACH ROW EXECUTE FUNCTION protect_github_issue_intent();
