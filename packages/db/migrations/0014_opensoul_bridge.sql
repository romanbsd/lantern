CREATE TABLE opensoul_company_bindings (
  company_id uuid PRIMARY KEY REFERENCES companies(id) ON DELETE CASCADE,
  opensoul_company_id text NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT opensoul_company_id_nonempty CHECK (
    length(opensoul_company_id) BETWEEN 1 AND 200
  )
);

CREATE UNIQUE INDEX applications_company_id_unique
  ON applications (company_id, id);

CREATE TABLE opensoul_agent_bindings (
  company_id uuid NOT NULL,
  application_id uuid NOT NULL,
  opensoul_agent_id text NOT NULL,
  lantern_role text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (application_id, opensoul_agent_id),
  CONSTRAINT opensoul_agents_application_fk FOREIGN KEY (
    company_id, application_id
  ) REFERENCES applications(company_id, id) ON DELETE CASCADE,
  CONSTRAINT opensoul_agent_id_nonempty CHECK (
    length(opensoul_agent_id) BETWEEN 1 AND 200
  ),
  CONSTRAINT opensoul_lantern_role_nonempty CHECK (
    length(lantern_role) BETWEEN 1 AND 120
  )
);

CREATE TABLE opensoul_tasks (
  company_id uuid NOT NULL,
  application_id uuid NOT NULL,
  opensoul_task_id text NOT NULL,
  opensoul_agent_id text NOT NULL,
  run_id uuid,
  request_sha256 text NOT NULL,
  command jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (company_id, opensoul_task_id),
  UNIQUE (run_id),
  CONSTRAINT opensoul_tasks_application_fk FOREIGN KEY (
    company_id, application_id
  ) REFERENCES applications(company_id, id) ON DELETE CASCADE,
  CONSTRAINT opensoul_tasks_run_fk FOREIGN KEY (
    application_id, run_id
  ) REFERENCES agent_runs(application_id, id) ON DELETE RESTRICT,
  CONSTRAINT opensoul_tasks_agent_fk FOREIGN KEY (
    application_id, opensoul_agent_id
  ) REFERENCES opensoul_agent_bindings(application_id, opensoul_agent_id)
    ON DELETE RESTRICT,
  CONSTRAINT opensoul_task_id_nonempty CHECK (
    length(opensoul_task_id) BETWEEN 1 AND 200
  ),
  CONSTRAINT opensoul_task_request_sha256 CHECK (
    request_sha256 ~ '^[a-f0-9]{64}$'
  ),
  CONSTRAINT opensoul_task_command_object CHECK (
    jsonb_typeof(command) = 'object'
  )
);
CREATE INDEX opensoul_tasks_pending_idx
  ON opensoul_tasks (created_at, company_id, opensoul_task_id)
  WHERE run_id IS NULL;
CREATE INDEX opensoul_tasks_application_idx
  ON opensoul_tasks (application_id, updated_at DESC);

CREATE TABLE opensoul_request_nonces (
  service_id text NOT NULL,
  nonce uuid NOT NULL,
  request_sha256 text NOT NULL,
  expires_at timestamptz NOT NULL,
  received_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (service_id, nonce),
  CONSTRAINT opensoul_nonce_service_id_nonempty CHECK (
    length(service_id) BETWEEN 3 AND 64
  ),
  CONSTRAINT opensoul_nonce_request_sha256 CHECK (
    request_sha256 ~ '^[a-f0-9]{64}$'
  ),
  CONSTRAINT opensoul_nonce_expiry CHECK (expires_at > received_at)
);
CREATE INDEX opensoul_request_nonces_expiry_idx
  ON opensoul_request_nonces (expires_at);
