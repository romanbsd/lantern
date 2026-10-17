-- Current feedback reads batch source availability by application and feedback.
CREATE INDEX support_product_materializations_feedback_lookup
  ON support_product_materializations (application_id, feedback_id);
