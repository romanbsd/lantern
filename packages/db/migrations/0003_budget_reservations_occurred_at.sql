ALTER TABLE budget_reservations
  ADD COLUMN occurred_at timestamptz NOT NULL DEFAULT now();