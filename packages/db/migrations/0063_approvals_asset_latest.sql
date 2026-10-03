CREATE INDEX approvals_asset_latest_idx
  ON approvals (application_id, asset_id, requested_at DESC, id DESC)
  INCLUDE (status);
