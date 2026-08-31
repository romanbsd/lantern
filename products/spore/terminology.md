# Spore Product Pack — Terminology

## Core Terms

- `activation`: completion of `onboarding_completed` plus one later privacy-safe record event.
- `privacy-safe record`: an event that excludes sensitive raw values and supports only approved Lantern properties.
- `meaningful session`: a sequence containing at least one activity event and one tab/screen interaction.
- `microdosing observation`: user-reported state logging without inference of clinical status.
- `mood track`: a non-diagnostic event linked only to generalized mood buckets.
- `cognitive test event`: `cognitive_test_completed` with `test_type`, progress metadata only, no scores.
- `source event`: raw local event emitted by the app before Lantern normalization.
- `normalized event`: event representation after dropping sensitive fields.
- `local-to-Lantern boundary`: any value retained locally but not ingested into Lantern.

## Policy Terms

- `restricted datum`: any value explicitly forbidden from collection, logging, or analytics export.
- `analytics allowlist`: strict event/property schema used by the product pack.
- `local-to-Lantern boundary`: explicit drop or redaction of forbidden source fields.
- `safe claim`: non-clinical, non-prescriptive language that describes behavior tracking only.

## Controlled Vocabularies

- `session_scope`: `onboarding`, `tracking`, `journal`, `insight`
- `event_status`: `completed`, `started`, `opened`
- `retention_bucket`: `d7`, `d30`
