CREATE TABLE public_campaign_templates (
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  id uuid NOT NULL,
  template_key text NOT NULL CHECK (template_key ~ '^[a-z][a-z0-9-]{0,99}$'),
  parameters jsonb NOT NULL,
  blueprint jsonb NOT NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  request_id uuid NOT NULL,
  request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[a-f0-9]{64}$'),
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, id),
  UNIQUE (company_id, template_key),
  UNIQUE (company_id, request_id)
);

CREATE TABLE application_campaign_templates (
  application_id uuid NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  id uuid NOT NULL,
  name text NOT NULL CHECK (length(name) > 0),
  parameters jsonb NOT NULL,
  blueprint jsonb NOT NULL,
  defaults jsonb NOT NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  request_id uuid NOT NULL,
  request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[a-f0-9]{64}$'),
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (application_id, id),
  UNIQUE (application_id, name),
  UNIQUE (application_id, request_id)
);

CREATE UNIQUE INDEX applications_company_id_id_unique
  ON applications(company_id, id);

CREATE TABLE campaign_template_instantiations (
  application_id uuid NOT NULL,
  campaign_id uuid NOT NULL,
  company_id uuid NOT NULL,
  scope text NOT NULL CHECK (scope IN ('public', 'application')),
  public_template_id uuid,
  application_template_id uuid,
  template_version integer NOT NULL CHECK (template_version > 0),
  template_sha256 text NOT NULL CHECK (template_sha256 ~ '^[a-f0-9]{64}$'),
  instantiated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (application_id, campaign_id),
  CONSTRAINT campaign_template_instantiations_scope CHECK (
    (scope = 'public' AND public_template_id IS NOT NULL AND application_template_id IS NULL)
    OR
    (scope = 'application' AND public_template_id IS NULL AND application_template_id IS NOT NULL)
  ),
  CONSTRAINT campaign_template_instantiations_campaign_fk
    FOREIGN KEY (application_id, campaign_id)
    REFERENCES campaigns(application_id, id) ON DELETE CASCADE,
  CONSTRAINT campaign_template_instantiations_application_fk
    FOREIGN KEY (company_id, application_id)
    REFERENCES applications(company_id, id) ON DELETE CASCADE,
  CONSTRAINT campaign_template_instantiations_public_fk
    FOREIGN KEY (company_id, public_template_id)
    REFERENCES public_campaign_templates(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT campaign_template_instantiations_private_fk
    FOREIGN KEY (application_id, application_template_id)
    REFERENCES application_campaign_templates(application_id, id) ON DELETE RESTRICT
);

ALTER TABLE campaign_mutations
  DROP CONSTRAINT campaign_mutations_kind_check;
ALTER TABLE campaign_mutations
  ADD CONSTRAINT campaign_mutations_kind
  CHECK (kind IN ('create', 'status', 'link', 'calendar', 'instantiate'));

CREATE INDEX public_campaign_templates_company_key_idx
  ON public_campaign_templates(company_id, template_key);
CREATE INDEX application_campaign_templates_application_name_idx
  ON application_campaign_templates(application_id, name);
