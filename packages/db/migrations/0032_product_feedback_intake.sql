ALTER TABLE customer_voice_items ALTER COLUMN connection_id DROP NOT NULL;
ALTER TABLE customer_voice_items ADD CONSTRAINT customer_voice_items_connection_origin
  CHECK (connection_id IS NOT NULL OR provider = 'lantern-product-feedback');

CREATE TABLE product_feedback_submissions (
  application_id uuid NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  id uuid NOT NULL,
  request_id uuid NOT NULL,
  request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[a-f0-9]{64}$'),
  provider text NOT NULL DEFAULT 'lantern-product-feedback' CHECK (provider = 'lantern-product-feedback'),
  stream text NOT NULL DEFAULT 'customer_voice.feedback.operator' CHECK (stream = 'customer_voice.feedback.operator'),
  external_key_sha256 text NOT NULL CHECK (external_key_sha256 ~ '^[a-f0-9]{64}$'),
  category text NOT NULL CHECK (category IN ('feature_request', 'bug_report', 'usability', 'content', 'other')),
  platform text CHECK (platform IS NULL OR platform IN ('ios', 'android', 'web', 'other')),
  locale text,
  app_version text,
  status text NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'considering', 'planned', 'resolved', 'dismissed')),
  priority text NOT NULL DEFAULT 'normal' CHECK (priority IN ('low', 'normal', 'high', 'urgent')),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  triage_reason text,
  submitted_by text NOT NULL,
  occurred_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (application_id, id),
  CONSTRAINT product_feedback_request_unique UNIQUE (application_id, request_id),
  CONSTRAINT product_feedback_voice_fk FOREIGN KEY (
    application_id, provider, stream, external_key_sha256
  ) REFERENCES customer_voice_items(application_id, provider, stream, external_key_sha256) ON DELETE RESTRICT
);

CREATE TABLE product_feedback_events (
  application_id uuid NOT NULL,
  feedback_id uuid NOT NULL,
  sequence integer NOT NULL CHECK (sequence > 0),
  request_id uuid NOT NULL,
  request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[a-f0-9]{64}$'),
  kind text NOT NULL CHECK (kind IN ('submitted', 'triaged')),
  status text NOT NULL CHECK (status IN ('new', 'considering', 'planned', 'resolved', 'dismissed')),
  priority text NOT NULL CHECK (priority IN ('low', 'normal', 'high', 'urgent')),
  reason text,
  actor_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (application_id, feedback_id, sequence),
  CONSTRAINT product_feedback_events_feedback_fk FOREIGN KEY (application_id, feedback_id)
    REFERENCES product_feedback_submissions(application_id, id) ON DELETE CASCADE,
  CONSTRAINT product_feedback_events_request_unique UNIQUE (application_id, request_id)
);

CREATE INDEX product_feedback_queue_idx ON product_feedback_submissions
  (application_id, status, priority, updated_at DESC, id);
