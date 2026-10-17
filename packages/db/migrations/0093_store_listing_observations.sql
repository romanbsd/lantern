-- Fresh collection evidence is an observation, not a rewrite of provider state.
-- Request identity and serialized per-listing version uniqueness remain enforced.
ALTER TABLE store_listing_snapshots
  DROP CONSTRAINT store_listing_snapshots_revision_unique;
