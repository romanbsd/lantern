CREATE TABLE store_proceeds_snapshots (
  application_id uuid NOT NULL,
  company_id uuid NOT NULL,
  raw_artifact_id uuid NOT NULL,
  window_from date NOT NULL,
  window_to date NOT NULL,
  manifest jsonb NOT NULL,
  manifest_sha256 text NOT NULL CHECK (manifest_sha256 ~ '^[a-f0-9]{64}$'),
  PRIMARY KEY (application_id, raw_artifact_id),
  FOREIGN KEY (company_id, application_id) REFERENCES applications(company_id, id),
  FOREIGN KEY (application_id, raw_artifact_id) REFERENCES raw_artifacts(application_id, id),
  CHECK (window_to > window_from AND window_to - window_from <= 93),
  CHECK (manifest->>'from' = window_from::text AND manifest->>'to' = window_to::text)
);
CREATE INDEX store_proceeds_snapshots_window_idx
  ON store_proceeds_snapshots(application_id, window_from, window_to);

CREATE FUNCTION protect_store_proceeds_snapshot() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Store proceeds snapshots are immutable' USING ERRCODE = '23514';
END;
$$;
CREATE TRIGGER store_proceeds_snapshots_immutable BEFORE UPDATE OR DELETE
  ON store_proceeds_snapshots FOR EACH ROW EXECUTE FUNCTION protect_store_proceeds_snapshot();
CREATE TRIGGER store_proceeds_snapshots_no_truncate BEFORE TRUNCATE
  ON store_proceeds_snapshots FOR EACH STATEMENT EXECUTE FUNCTION protect_store_proceeds_snapshot();
