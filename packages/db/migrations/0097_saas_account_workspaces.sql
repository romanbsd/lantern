CREATE TABLE account_workspaces (
  user_id text PRIMARY KEY REFERENCES "user"(id) ON DELETE RESTRICT,
  company_id uuid NOT NULL UNIQUE REFERENCES companies(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE platform_operator_grants (
  user_id text PRIMARY KEY REFERENCES "user"(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now()
);
