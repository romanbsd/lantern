ALTER TABLE account_workspaces
  ADD CONSTRAINT account_workspaces_user_company_unique
  UNIQUE (user_id, company_id);

CREATE TABLE account_application_requests (
  user_id text NOT NULL REFERENCES "user" (id) ON DELETE RESTRICT,
  company_id uuid NOT NULL REFERENCES companies (id) ON DELETE RESTRICT,
  request_id uuid NOT NULL,
  input_sha256 text NOT NULL CHECK (input_sha256 ~ '^[0-9a-f]{64}$'),
  application_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT account_application_requests_user_company_request_unique
    UNIQUE (user_id, company_id, request_id),
  CONSTRAINT account_application_requests_owner_application_fk
    FOREIGN KEY (company_id, application_id)
    REFERENCES applications (company_id, id) ON DELETE RESTRICT,
  CONSTRAINT account_application_requests_workspace_owner_fk
    FOREIGN KEY (user_id, company_id)
    REFERENCES account_workspaces (user_id, company_id) ON DELETE RESTRICT
);
