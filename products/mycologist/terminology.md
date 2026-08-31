# Mycologist Product Pack — Terminology

## Core Terms

- `activation`: completion of `batch_created`.
- `batch stage`: lifecycle state for a batch (spawned, vegetative, fruiting, etc.) represented as controlled enumerations.
- `contamination event`: structured indicator of contamination check state; no unsafe recipe-level instructions.
- `harvest milestone`: any controlled, structured completion marker for harvest action.
- `feature_usage`: product feature interactions that do not persist unsafe procedural details.
- `source event`: local app event emitted before Lantern normalization (`batch_created`, `batch_updated`, `feature_usage`).
- `normalized event`: Lantern-side event after forbidden fields are removed.

## Scope Terms

- `legal cultivation`: culinary, gourmet, and non-controlled mushroom cultivation only.
- `prohibited cultivation`: psychoactive/controlled cultivation, evasion behavior, or unsafe process attempts.
- `forbidden content`: actionable medical claims, evasion support, and procurement/lab-grade manipulation guidance.
- `normalized aggregate`: aggregated safe fields such as phase bucket, legal scope bucket, and usage family.

## Control Taxonomy

- `event_type` (for `batch_updated`): `stage`, `contamination`, `harvest`, `completion`, `feature_progress`
- `outcome`: `in_progress`, `paused`, `harvested`, `terminated`
- `retention_bucket`: `d7`, `d30`
