-- Immutable receipt pagination keeps database timestamp precision in SQL.
CREATE INDEX billed_tool_recoveries_history_idx
  ON billed_tool_recoveries (application_id, created_at DESC, request_id DESC);
