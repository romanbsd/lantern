# Spore Product Pack — Safety Policy

## Safety Objective

Protect users from unsafe medical inference and reduce legal/regulatory exposure by limiting local-to-Lantern ingestion and restricting content and analytics.

## Strict Boundaries

- Lantern-side analytics must never ingest exact dose values.
- Lantern-side analytics must never ingest strain names.
- Lantern-side analytics must never ingest journal text or free-form notes.
- Lantern-side analytics must never ingest safety outcome records or interpretations.
- Lantern-side analytics must never ingest cognitive results.
- Lantern-side analytics must never ingest dosing-advice or procurement content.
- Lantern output claims must not include medical efficacy promises.

## Data Collection Boundaries

- Only event-level metadata required for product analytics is allowed.
- The local app may retain richer context for user-facing features.
- Lantern ingestion stores only normalized analytics fields:
  - `dose_logged`: `dose_amount_band`, `dose_type_normalized`
  - `mood_logged`: `mood_bucket`
  - `journal_entry_created`: `entry_length_bucket`, `is_prompted`
  - `cognitive_test_completed`: `test_type` and completion timing
- For each normalized field, raw source values are discarded.

## Content and UX Boundaries

- Copy must remain descriptive and behavioral.
- No language that recommends dosing changes, treatment plans, or diagnostic conclusions.
- If a screen requests more than observational context, it must be redesigned or removed before rollout.

## Governance

- Any policy violation in local-to-Lantern mapping, copy, events, features, or hypotheses triggers immediate block and human review.
- Unknown analytics fields are rejected; unknown events are dropped.
