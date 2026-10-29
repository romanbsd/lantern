-- An uncertain publication keeps its slot until its outcome or authorized
-- recovery is resolved. Enforce this across ALL approval/dispatch entrypoints,
-- including a concurrent approval of a different action. Existing conflicting
-- rows make this migration fail closed; never cancel ambiguous work implicitly.
CREATE UNIQUE INDEX google_play_publication_one_active_per_application
  ON external_actions (application_id)
  WHERE action_type = 'store_listing.publish.google_play'
    AND status IN ('approved', 'executing', 'reconciling');
