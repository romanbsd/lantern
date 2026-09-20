ALTER TABLE learning_promotions
  DROP CONSTRAINT learning_promotions_status_check;

ALTER TABLE learning_promotions
  ADD CONSTRAINT learning_promotions_status
  CHECK (
    status IN (
      'pending',
      'promoted',
      'rejected',
      'invalidation_pending',
      'invalidated'
    )
  );

DROP INDEX learning_promotions_active_experiment_unique;

CREATE UNIQUE INDEX learning_promotions_active_experiment_unique
  ON learning_promotions (application_id, experiment_id)
  WHERE status IN ('pending', 'promoted', 'invalidation_pending');
