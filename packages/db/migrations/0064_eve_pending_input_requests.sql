ALTER TABLE eve_run_bindings
  ADD COLUMN pending_input_requests jsonb NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(pending_input_requests) = 'array');
