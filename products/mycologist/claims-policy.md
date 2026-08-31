# Mycologist Product Pack — Claims Policy

## Objective

Keep the product within lawful non-clinical educational scope by permitting only lawful cultivation-process claims and rejecting harmful, illegal, or medical claims.

## Local App vs Lantern Ingestion

- The local app may keep richer operational context for user workflows.
- Lantern ingests only normalized fields from allowed source events.
- `batch_name`, `recipe_id`, free-form notes, and controlled-species guidance are explicitly rejected before analytics export.

## Allowed Claim Types

- Tracking claims around batch progress, contamination checks, timing discipline, and harvest logging.
- Safety-oriented process claims that encourage legal compliance and non-clinical prudence.

## Explicitly Forbidden Claims and Data

The following are prohibited in product copy, events, dashboards, and analytics narratives:

- psychoactive cultivation
- controlled cultivation
- unsafe lab practices
- law-enforcement evasion
- medical claims
- evasion tactics
- dosage guidance
- procurement support
- batch names
- free-form notes

## Acceptance Rule

- Any claim implying controlled-substance or medical outcomes is rejected automatically.
- Any feature that requires batch names, user notes, or procedural bypass language is rejected unless replaced with a legal-safe structure.

## Escalation Rule

- Borderline content around legality or safety must route to manual review before publishing or experimentation.
