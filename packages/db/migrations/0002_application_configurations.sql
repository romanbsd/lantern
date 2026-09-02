-- Per-application provider, analytics, and content-policy configuration.
CREATE TABLE application_configurations (
  application_id uuid PRIMARY KEY REFERENCES applications(id) ON DELETE CASCADE,
  configuration jsonb NOT NULL CHECK (jsonb_typeof(configuration) = 'object'),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  updated_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO application_configurations (application_id, configuration)
VALUES
  (
    '11111111-1111-4111-8111-111111111111',
    '{"publicHost":"spore.example.com","locale":"en","productSummary":"Privacy-first structured self-observation for adults who choose to track microdosing routines.","analytics":{"ga4PropertyId":null,"searchConsoleSiteUrl":null},"contentPolicy":{"allowedTopics":["private tracking","structured self-observation","private journaling"],"forbiddenTopics":["efficacy claims","dosing advice","treatment claims"]}}'::jsonb
  ),
  (
    '22222222-2222-4222-8222-222222222222',
    '{"publicHost":"mycologist.example.com","locale":"en","productSummary":"A grow journal and planning tool for legal culinary and gourmet mushroom cultivation.","analytics":{"ga4PropertyId":null,"searchConsoleSiteUrl":null},"contentPolicy":{"allowedTopics":["grow journals","lifecycle tracking","cultivation planning"],"forbiddenTopics":["controlled species","law-enforcement evasion","unsupported medicinal claims"]}}'::jsonb
  );
