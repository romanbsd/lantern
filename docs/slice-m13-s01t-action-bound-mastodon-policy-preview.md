# M13-S01t — action-bound Mastodon policy preview

## Operator boundary

The Autonomy dashboard can evaluate a persisted Mastodon action without
caller-authored risk, audience, spend or evidence descriptors. Select a scoped
action; Lantern pins its request digest and loads the exact immutable social
export revision. The API and signed Payload command use the same service.

This is advisory policy tooling, **not publication readiness or dispatch
admission**. It does not approve, enqueue, reserve, retry or publish anything.
Existing approval, connection, content, scheduling and publisher checks remain
unchanged. Other action kinds are refused rather than guessed.

## Profile and implementation

- Profile `mastodon_public_text_v1` uses the existing Mastodon publication
  capability and action type `publish_status`. It is deliberately conservative:
  risk class 4 (the highest class), public audience of unknown size, irreversible external mutation.
  Zero proposed direct spend means no ad-spend instruction, not zero model or
  infrastructure cost. A future less-conservative profile needs a new version.
  Execution-level policies currently require reversibility; this profile therefore
  retains the irreversible-action approval requirement even under an active
  execution-level policy. A kill switch adds a denial without erasing that reason.
- Validate action/application/company ownership, request SHA, strict frozen
  request, immutable revision identity and full revision equality. Recompute
  export content digests. Missing/foreign records are scoped 404s, stale request
  pins are conflicts, unsupported capabilities are lifecycle refusals, and
  corrupted persisted data is an unexpected invariant failure.
- Derive evidence UUIDs exclusively from the canonical revision and delegate to
  S01s's public-only canonical hydration and existing policy/control/accounting
  evaluator. No duplicate evaluator, store, pool or migration.
- Return only bounded metadata, profile/tuple identity, proposal and evaluation;
  never copy, URLs, account identities, secrets or raw requests. Response binding
  and dashboard labels must not turn a preview into execution permission.
- Batch at most 20 candidate identities for one application in the dashboard.
  Keep command validation, derivation and integrity checks in one domain service.

## Verification and next work

Test source integrity, exact revision and digest pins, unsupported actions,
cross-application records, descriptor injection, canonical evidence denial,
conservative classification and immutable read-only behavior. Exercise the
mounted API and signed Payload relay against real PostgreSQL, and the dashboard
readback/refusal lifecycle. Build imported workspace artifacts before focused
tests, then full quality, production build and configured committed-range OCR.

Actual policy/evidence admission at provider dispatch, durable action-bound
admission receipts, semantic relevance and approval-free execution are separate
follow-ons. No real-service, Linux-VPS or production proof is claimed by these
fixture-backed checks.

## Validation record (2026-10-07)

- Focused service and dashboard tests: 30 passed after review fixes.
- Real PostgreSQL suites (mounted API and signed relay, canonical hydration,
  immutable social exports): 34 passed, serialized against a disposable PG18
  fixture using `DATABASE_URL`.
- `./scripts/quality.sh`: passed, including formatting, lint, type checking,
  unused-code checks, shell validation, 3,587 tests (89 skipped) and 23 recorded
  provider replay tests. Coverage: 87.96% lines and 80.69% branches.
- `./scripts/build.sh`: passed again after review fixes for workspace packages,
  server, all eight Eve roles and the production Payload dashboard. Eve's existing
  bundler debug-name notices remain; this is not a host-runtime drill.
- Configured OCR reviewed `cd3b5fc..4cb971d`: all 14 selected files completed,
  six findings, no failed files, but five reported lookup-tool failures and a
  recovered deadline warning. This is not recorded as a clean review.
- All six findings were addressed in `bffc319`: preserve missing/malformed
  pinned-revision failures as integrity errors, retain infrastructure failures,
  normalize IDs without parameter reassignment, move the scope ref update into
  an effect, remove the duplicated UI cap, clarify cost copy and reuse the shared
  command-response helper. Production PostgreSQL tests now corrupt and remove
  the referenced revision to exercise the actual store mapper through both
  transports, rather than relying on a nullable fake.
- Fix-range OCR (`4cb971d..bffc319`) completed both selected files with zero
  findings, warnings, failed files or tool failures. Neither review overrides
  the configured provider or model. Tests and docs were inspected locally.
- The disposable PostgreSQL fixture and its temporary volume were removed;
  application data and other containers were untouched.

No live Mastodon call, browser end-to-end drill, Linux VPS deployment or production
readiness is inferred from these checks.
