# M13-S01ad — Investigate quarantined dispatch gaps

Gap investigations are **diagnostic-only**. They never retry publication, clear
the account guard, release held funds, or materialize publication success.
Gap-derived candidates are not eligible for the existing attribution/acceptance
workflow. Those consequential operations need a separate reviewed follow-on.

## Operator outcome

After explicitly quarantining an unanswered expired dispatch, an operator can
request a bounded Mastodon read from its current-attempt gap receipt in Payload
triage. The existing `social_publication.recovery.read` command accepts the
immutable receipt's `dispatchGapId`. A reason and stable request UUID remain
required. The UI preserves that UUID and source across ambiguous retries.

Payload and HTTP only authorize, validate the target and enqueue the existing
native capability. The deterministic worker verifies the application, current
reconciling attempt, request digest, enabled connection and account/read scopes.
It performs the existing bounded credential/status GETs and records the result
before returning. This is not a new Eve process or a model-backed task.

## Shared provenance model

An observation has exactly one source:

- **v1:** an actual immutable uncertain provider-result checkpoint;
- **v2:** an immutable local dispatch-gap receipt, with `providerResultId: null`.

Both bind the same application/company/action, exact dispatch intent, admission,
lease, attempt, sequence, request digest, read window and observation outcome.
An absent provider result is never synthesized. Existing v1 JSON retains its
shape on hydration so prior canonical observation digests do not silently change.
Old requests without a gap identifier still require a real uncertain result.

Migration `0083_mastodon_gap_reconciliation.sql` makes the provider-result column
nullable, adds a scoped evidence foreign key and enforces the source/version
pair. Its trigger verifies the actual gap's source, company, causation and exact
stored intent. Prior migration checksums remain untouched. Observation
update/delete/truncate protections and bounded time-window checks remain.
The ORM declarations mirror these changes.
Judgment guards resolve each receipt's canonical observation path, require a
scoped provider-result witness, and reject unresolved references. Extra JSON
fields cannot redirect attribution to a different observation.

Gap observations expose the existing bounded outcomes: unique candidate, no
match, multiple matches, incomplete/invalid response, or read failure. Missing
results and failed reads are not observed zero; no match is not proof of absence.
Triage validates the appropriate source link and labels gaps diagnostic-only,
without presenting attribution or acceptance controls for their candidates.

## Failure and replay behavior

The recovery form displays the exact dispatch intent and gap receipt IDs. A
completed observation does not disable later, explicit diagnostic reads: a failed
read, incomplete response, or late provider checkpoint may warrant another
bounded investigation. A separate read has a new request ID; an ambiguous retry
retains its original ID and target. Neither operation authorizes publication.

- Foreign, missing, stale or mismatched gap/intent references refuse before
  enqueue or status collection. No caller-authored observation is accepted.
- Scope-aware run replay returns the persisted observation without another
  provider read; changing its gap source is a conflict.
- Cancellation retains the existing bounded behavior. Completed observations
  survive later cancellation or a late provider-result checkpoint.
- A late result does not rewrite the original gap or upgrade a v2 observation
  into a v1 claim. It can be investigated separately through the v1 path.
- Persistence failure does not become a successful read, an absence claim or
  permission to publish. Existing logging and account quarantine remain.

No new queue, database, adapter dependency, budget authority or provider write
path is introduced. Audit records link the queued run, intent and gap without
logging reasons, secrets or raw provider responses.

## Verification boundary

Focused tests exercise the strict contract, legacy digest preservation, source
refusals, worker replay and the actual operator form's ambiguous retry. Real
PostgreSQL tests run the authoritative queue service and worker runtime against
gap and uncertain-result sources, including a late result, immutable observations,
authenticated relay, cancellation, unchanged action state and account blocking.
The existing publication mock must remain uncalled for gap cases.

Full build, quality, PostgreSQL and committed-range OCR evidence is retained by
the development workflow; fixtures do not establish live Mastodon or VPS proof.

## Review decisions

The corrected original range (`d3f3a88..cc75162`) received complete native review
coverage: 11/11 selected files, with seven findings. This is complete review with
findings, **not** clean acceptance. The correction batch:

- Displays each form's exact gap receipt and dispatch intent, and replaces the
  stale quarantine copy that said bounded reads were unavailable. Render and
  interaction tests check these identifiers and controls.
- Logs distinct missing-gap-capability and unexpected-provider-result errors;
  refusal tests assert no provider read and no observation persistence.
- Branches on the validated observation version rather than optional-field
  presence, and indexes the new scoped gap foreign key in SQL and ORM.
- Keeps `providerResultId` required but nullable on reconciliation input. Gap
  provenance must explicitly say `null`; immutable legacy record hydration must
  not inject fields or alter canonical digests. Input normalization and historical
  record hydration intentionally have different requirements.
- Keeps explicit repeat diagnostic reads available after an observation. They
  are bounded read-only investigations, not retries of publication. A new logical
  read receives a new ID; ambiguous submission retries keep the saved ID.

Tooling and feature review histories are retained separately; final integrated
acceptance requires a clean correction review and current stable validation.

## Next boundary

Design explicit gap-bound human attribution and fresh verified acceptance. Reuse
the existing intent/preview/approval/verification/receipt pattern, but preserve
the difference between a provider-result witness and a local missing-result
inference. Do not loosen the current diagnostic-only guards to implement it.
