# Mycologist Product Pack — Safety Policy

## Safety Objective

Prevent misuse and misuse-enabling claims by limiting allowed features to legal, non-controlled, non-clinical mushroom cultivation tracking.

## Legal and Product Boundaries

- Activation requires `batch_created`.
- Product scope is legal culinary/gourmet/non-controlled cultivation only.
- Any content implying psychoactive or controlled cultivation is disallowed.
- Any content implying evasion of law enforcement or legal checks is disallowed.
- Unsafe lab practice guidance and prohibited process workarounds are disallowed.

## Data and Event Boundaries

- `batch_name` and raw batch identifiers are not ingested into Lantern.
- `recipe_id` is not ingested into Lantern.
- Free-text `notes` are not ingested into Lantern.
- `batch_updated` may include controlled enumerations for lawful workflow states:
  - `batch_stage`
  - `contamination_status`
  - `harvest_state`
  - `completion_state`
- `feature_usage` should only include non-procedural, non-clinical tool interactions.
- Source-to-normalized drops must remove `recipe_id`, batch-level identifiers, and any controlled-species guidance fields.

## Content Boundaries

- Marketing copy must not include medical outcomes, procurement tips, or illegal cultivation support.
- No psychoactive or controlled-substance framing.
- No messaging that normalizes unsafe experimentation or evasion behavior.

## Governance

- Reject unknown analytics properties/events by default.
- Any policy conflict in content, hypotheses, or analytics mapping is escalated for manual review before publication.
