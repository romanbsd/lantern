CREATE UNIQUE INDEX approvals_pending_asset_unique
  ON approvals (application_id, asset_id)
  WHERE status = 'pending';
