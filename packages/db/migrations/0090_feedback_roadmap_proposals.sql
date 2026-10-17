-- Feedback proposals remain part of the canonical immutable roadmap item.
ALTER TABLE product_roadmap_items ADD COLUMN feedback_proposal jsonb;
ALTER TABLE product_roadmap_items ADD CONSTRAINT product_roadmap_feedback_proposal_shape
  CHECK (feedback_proposal IS NULL OR (
    jsonb_typeof(feedback_proposal) = 'object'
    AND feedback_proposal->>'schemaVersion' IS NOT DISTINCT FROM '1.0.0'
  ));
