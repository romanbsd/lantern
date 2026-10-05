# Parallel implementation plan: M13-S02a capability reliability scorecards

Status: **implemented and PostgreSQL-tested (store, service, and safety
projector against real PostgreSQL); not end-to-end exercised in a running
deployment**. Scorecards recommend only. The one automatic effect is a
capability kill after an attributed critical incident.

## Outcome and ownership

Each application gets immutable, reproducible reliability scorecards per exact
`(application, capability, actionType)` tuple. Scorecards are built only from
authoritative records. Each ends in a deterministic `promote`, `hold`, or
`downgrade` recommendation. An attributed critical incident kills the
capability right away, through the M13-S01a capability-autonomy seam.
Migration: `0056_capability_reliability.sql`.

Owned files:

- `packages/contracts/src/capability-reliability.ts` — the configuration
  body/revision, source facts, dimension results, reason catalogs,
  evaluation, scorecard, decision, safety receipt, and command inputs.
- `packages/core/src/capability-reliability.ts` — the classifier registry,
  `evaluateCapabilityReliability`, and `reliabilityDigests`.
- `packages/db/migrations/0056_capability_reliability.sql` and
  `packages/db/src/capability-reliability-store.ts`.
- `packages/agent-runtime/src/capability-reliability-service.ts` — the single
  seam for configs, scorecards, and decisions.
- `packages/agent-runtime/src/capability-reliability-safety-projector.ts` —
  the worker poller for critical incidents.
- `packages/server/src/routes/capability-reliability.ts` — read-only routes.

`CapabilityAutonomyService` moved from `packages/server` to
`packages/agent-runtime`, so the worker's projector kills through the same
seam. The server module is now a re-export.

Untouched: provider adapters, ExternalAction dispatch, Payload, and UI.

## Writes

Only three `OperatorCommandService` commands write, and each is audited:

- `capability_reliability.config.create` — appends a config revision.
  Optimistic concurrency uses `expectedActiveConfigId`. Replay is keyed by
  request ID.
- `capability_reliability.recompute` — scores the active config at an
  explicit `cutoff`, which must not be in the future.
- `capability_reliability.decision.record` — records `accept` or `decline`.
  Replay is keyed by request ID.

No route or command accepts observations, outcomes, or a caller-chosen actor.
Every input is strict.

## Dimensions and thresholds

The config is versioned and immutable. It holds:

- `windowDays`, `minCompletedActions`, `maxFailureRateBps`,
  `maxUnresolvedReconciliationRateBps`, `maxSeriousIncidents`, and
  `minEvidenceCoverageBps`.
- Optional `reviewer {minDecisions, maxRejectionRateBps}`.
- Optional `outcomeConfidence {minAssessed, minConfidentRateBps}`.
- Optional `cost {minSamples, toleranceBps}`.

All rates are integer basis points compared with BigInt arithmetic. At the
limit counts as passing.

| Dimension               | Numerator / denominator                 | Failing effect                     |
| ----------------------- | --------------------------------------- | ---------------------------------- |
| schema_validation       | invalid / records                       | hold                               |
| evidence_sufficiency    | fully resolved / matched                | hold                               |
| reviewer_acceptance     | rejected / decided                      | hold                               |
| external_action_success | failed / completed                      | downgrade                          |
| reconciliation          | reconciling / (completed + reconciling) | downgrade                          |
| incidents               | serious count (always measured)         | downgrade                          |
| outcome_confidence      | moderate or strong / assessed           | hold                               |
| cost_predictability     | aggregate actual vs predicted           | overrun: downgrade; underrun: hold |

Incident rules:

- Any critical incident in the window downgrades.
- An error-severity incident still open at the cutoff downgrades.
- More serious incidents (error or critical) than `maxSeriousIncidents`
  downgrades.

Recommendation precedence is downgrade, then hold, then promote.
`promote` requires every dimension to be either measured and passing, or not
applicable. Reason codes are unique, follow catalog order, and are validated by
the contract.

## Insufficient data is not zero

Every dimension reports `measured`, `insufficient_data`, or `not_applicable`.

- A dimension below its minimum sample reports `insufficient_data`. It adds
  `<dimension>_insufficient_data` and forces at least `hold`. It is never
  scored as 0% or 100%.
- Incidents are always measured, because no alerts is a real zero.
- Optional dimensions set to `null` are `not_applicable`.
- A downgrade on incidents fires even when every sample-gated dimension is
  insufficient.

## Source-to-dimension mappings

All reads are scoped to the application and taken as of the cutoff, from
these tables:

- `external_actions`: `action_type` holds the capability, and rows must fall
  in `[cutoff − windowDays, cutoff)`. An action counts as succeeded or failed
  only if `completed_at` is before the cutoff. A `reconciling` action counts
  as unresolved. Everything else is not completed.
- `external_action_approvals`: approved or rejected, but only if resolved
  before the cutoff.
- `attribution_confidence_assessments`: the latest assessment of
  `external_action:<id>` evaluated before the cutoff.
- `evidence_records`: a linked evidence ID resolves only if it belongs to the
  same application and was observed before the cutoff.
- `operational_alerts`:
  - The alert must have the same application and a `details.capability`
    equal to the capability.
  - Severity must be error or critical.
  - The alert must have been first seen before the cutoff and last seen
    within the window.
  - It counts as resolved only if resolved before the cutoff.

The exact actionType comes only from a pinned classifier registry. Each entry
strict-parses the stored request with its contract schema, and loose JSON is
never inspected. A request under a registered capability that fails the
strict parse is `invalid`. Because its action type is unknown, it counts
against every tuple of that capability.

| Capability                               | actionType                                      | Evidence link         |
| ---------------------------------------- | ----------------------------------------------- | --------------------- |
| support.chatwoot.human_assist            | Chatwoot operation (private_note, add_label, …) | request `evidenceIds` |
| store_listing.publish.google_play        | publish                                         | none                  |
| release.submit.google_play               | submit                                          | none                  |
| release.promote.google_play.open_testing | promote                                         | none                  |
| social.publication.publish.mastodon      | publish                                         | none                  |
| aso.listing.publish.aso_connect          | publish                                         | none                  |

## Unsupported mappings

- An unregistered capability or action type gets `mapping.actionType =
unsupported`, so no actions are read and the reason is
  `action_type_mapping_unsupported`. Incidents still count, so it can still
  be downgraded.
- Capabilities without an evidence link are always
  `evidence_sufficiency_insufficient_data`, so they can never be promoted
  until one is added.
- No billed-tool cost is linked to external actions yet. A non-null `cost`
  config is therefore always `cost_predictability_insufficient_data`.

## Immutability and reproducibility

- Config revisions allow only the change active → superseded, and a partial
  unique index keeps one active revision per tuple.
- Scorecards, decisions, and the configs themselves are append-only, and
  deletes are refused. Only the application's own cascade removes them.
- Each scorecard stores:
  - the normalized source facts (sorted), with their `sourceRecordsSha256`
  - the evaluation, with its `evaluationSha256`
  - the source watermarks
  - the config revision ID and its digest
  - `[windowStart, windowEnd)`
- The same `(config, cutoff)` returns the first stored scorecard, even under
  concurrent calls, because of the tuple advisory lock and a unique key. A
  new cutoff appends a new version.
- A read never exceeds 10,000 source records; beyond that, the recompute
  refuses (`source_record_limit_exceeded`) rather than score a truncated
  sample.

## Promotion is recommendation-only

Accepting a `promote` records a decision and changes nothing, and neither
does `hold`. Raising autonomy remains a separate human action on the
capability-autonomy service, where human-only authority increases are
enforced.

`applyKill` is refused unless the decision is `accept` and the scorecard
recommended `downgrade`. When it is allowed, the store gives it a stable
`killRequestId`, so a replay retries the same kill idempotently.

## Automatic authority reduction

The worker's `CapabilityReliabilitySafetyProjector` polls every 15 seconds
with a 7-day lookback:

1. **Receipts.** It records one receipt per (application, alert,
   occurrence) for each critical `operational_alerts` row that has an
   existing application and a well-formed `details.capability`. The receipt
   carries a stable kill request ID.
2. **Kills.** It leases due receipts (`FOR UPDATE SKIP LOCKED`). For each, it
   kills the capability through `CapabilityAutonomyService.setKill`, marks
   the receipt applied, and audits
   `capability_reliability.safety_downgrade_applied` at warn. It then
   regenerates scorecards for the capability's active tuples
   (trigger `safety_receipt`).
3. **Kill failures.** A failed kill logs
   `capability_reliability.safety_kill_failed` at error and retries with
   backoff from 1 second up to a 5-minute cap. It never skips the kill.
4. **Unattributable alerts.** A critical alert that has an application or a
   capability, but not both valid, raises one error alert of kind
   `capability_reliability.incident_unclassified` and kills nothing.

Occurrences and resolution:

- A new occurrence of the same alert is a new incident, and it kills again.
- Resolving an alert never re-enables a capability. Re-enabling stays a
  human-only command on the autonomy service.
- Error-severity alerts are scored as serious incidents but never kill
  automatically.

**Existing producer.** `external_action.reconciliation_required` is critical
and carries `details.capability`. As a result, any external action that ends
outcome-unknown now kills its capability for that application until a human
re-enables it. This fails closed on purpose.

## Privacy and retention

Scorecards store IDs, timestamps, statuses, grades, counts, and digests only.
They never store request bodies, provider payloads, message content, or
secrets. Audit metadata carries IDs, reason codes, and counts. Rows are
retained for the life of the application; no automatic expiry is defined yet.

## Reads

Authenticated, operator-scoped `GET`s under
`/api/applications/:applicationId/capability-reliability`: `/current`,
`/history?limit=`, `/config`, and `/safety` (the kill control plus recent
receipts). Each takes a strict `capability` and `actionType` query. A missing
application returns 404.

## Verification

- Core tests cover:
  - contract strictness
  - promote, hold, and downgrade outcomes
  - missing data vs a real zero
  - threshold boundaries, including the exact cost boundaries
  - reason ordering
  - byte-determinism
  - the classifier registry, including loose-JSON refusal
- PostgreSQL store tests cover:
  - config versioning, replay, conflict, and stale concurrency
  - immutability triggers
  - scoring real Chatwoot rows as of the cutoff, including exact action-type
    and cross-application exclusion
  - concurrent and idempotent recompute
  - invalid records
  - incidents
  - decision refusal and replay
  - receipt detection, occurrence handling, and leasing
  - unclassified alerts
- PostgreSQL production-path tests (real stores, autonomy service, alert
  store, and projector) cover:
  - an exact kill with isolation
  - duplicate polls
  - resolution not re-enabling, and a human re-enable standing
  - error severity not killing
  - an unattributable alert raising one alert and no kill
  - kill-failure retry with backoff
  - promote changing no authority
  - an accepted downgrade killing idempotently
  - cross-application refusal
  - future-cutoff refusal
- Server tests cover route scoping and validation, 404 mapping, the absence
  of write routes, command dispatch as the authenticated human, input
  strictness, fail-closed wiring when the service is missing, and a 401
  without a session.

## Follow-on (not done here)

1. Link billed-tool settlements to external actions, so cost predictability
   can be measured.
2. Add evidence links to remaining non-Chatwoot request contracts. Listing,
   Mastodon, release submission, and open-testing requests now expose pinned
   evidence to the scorecard classifier; future capabilities still need an
   explicit, strictly parsed source rather than inferred loose JSON.
3. Add a Payload/OpenSoul read view and command relay.
4. Delivered in M13-S01c: mounted capability-autonomy HTTP router and Payload
   command relay/current-policy/history/pause workspace. Guided policy authoring
   UI now supports guided draft recording and current-policy previews (M13-S01d).
   M13-S01e adds reviewed activation and active-policy retirement. M13-S01f adds
   read-only saved-draft simulation against current rules; neither scorecards nor
   simulations raise authority or bypass dispatch gates.
   The emergency-stop source is PostgreSQL-backed.
5. Consult the full autonomy policy and reliability at ExternalAction dispatch
   (M13-S01a follow-on 1). The PostgreSQL claim query now respects committed
   application-scoped capability kills, except separately registered
   shutdown-safe work; this is not a full policy check.
6. Define scorecard retention.
