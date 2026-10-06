# M13-S01n — Find held billed-tool calls

Implemented read-only discovery; local validation is recorded below. Apply the
normal deployment migrations first: `0073` adds the scoped oldest-first index.
This queue cannot release funds, retry a provider or grant dispatch permission.

## Operator workflow

Open **Applications → Autonomy → View held billed-tool recovery queue** at
`/applications/:applicationId/autonomy/recovery`. Filter by call state or inspect
all held calls, oldest first. Rows show canonical call/run/connection IDs,
creation/update timestamps, held reservation/estimate, actual-cost availability,
latest historical admission if any, and deterministic recovery refusal reasons.

An eligible authorized row offers **Review unused reservation**. This opens
admission diagnostics with the canonical call ID prefilled in the existing
recovery form. No command is sent by opening the link. Choose **Preview unused
reservation**, review current state, enter an audit reason and explicitly confirm
using [M13-S01m's recovery workflow](slice-m13-s01m-unexecuted-billed-tool-recovery.md).
The queue snapshot is not release authority; changed state can refuse the preview
or confirmation. Preserve/copy an unresolved saved recovery command before
navigating away from that form.

Preparing calls may already own an attributed reservation without attachment.
They appear with their held funds but cannot be released by this workflow.
Executing, settling and ambiguous calls remain read-only. Legacy or unsupported
calls are visible where a held reservation can be found, but cannot qualify for
release. No admission history is required. Missing admissions or an empty page
never prove no provider activity, measured zero, or healthy portfolio accounting.
The queue is call-centric; it does not total exposure, deduplicate legacy shared
holds, list model-only reservations, or act as a complete budget ledger.

## API and shared read seam

Authenticated `GET /api/applications/:applicationId/billed-tool-recovery-queue`
returns `BilledToolRecoveryQueue`. `Cache-Control: no-store` prevents stale cache
reuse. Strict query fields are `state` (preparing/authorized/executing/settling/
ambiguous), `limit` (1–100, default 25), and optional canonical call-UUID `cursor`.
Unsupported/malformed/scope-injecting queries return 400; missing application or
foreign/unknown cursor returns 404; invalid persisted projections return 500.
There is no mutation route.

API and Payload share `PostgresBilledToolRecoveryQueueStore` and the existing
process-owned pool. Each read is one repeatable-read, read-only transaction:
scope/cursor validation, bounded candidate selection, one batched recovery
hydration, and a completion clock. Candidates require nonterminal calls and a
held reservation found through the call pointer or immutable call attribution.
Joins and the latest-admission lookup are application-scoped. No per-call query
fan-out, provider requests or new cache/pool are introduced.

Cursor ordering uses immutable database `(created_at, id)` values, including
sub-millisecond precision. A scoped cursor remains a valid anchor when its state
changes or its reservation is released. It need not remain in the current filter.
Changing filters through the form starts at the beginning. New/changed holds
before an existing cursor require restarting at **Back to oldest held calls**;
pages are independent current snapshots, not a frozen historical scan.

The queue and confirmation share the existing deterministic recovery evaluator
and scoped hydration. Queue eligibility is advisory; confirmation independently
rehydrates under locks. Recovery reads now use only outcome presence, not raw
provider output; authorized-call snapshot digests remain unchanged because their
outcome is null. DTOs omit sessions, secrets, invocation strings, provider bodies
and ambiguity payloads. The only recovery mutation seam remains M13-S01m.

## Verification and next work

Focused contracts/API/UI tests cover authentication, strict scope/filters,
foreign/malformed responses, null versus measured-zero accounting, empty-page
claims, read-only ambiguous rows, navigation and prefill without auto-submit.
Real PostgreSQL tests compare queue order with an independent SQL expectation,
discover holds without admissions, retain preparing/legacy/unsupported holds,
reuse canonical eligibility, reject foreign cursors, continue after an anchor's
release, and assert unchanged call/ledger state after reading. Existing recovery,
attribution, budget and migration suites run alongside them.

These checks are local, not real-provider, browser, VPS or production proof.
Next bounded feature: a scoped human recovery-receipt history/readback so an
operator can independently verify a prior release after navigation or an unknown
HTTP result. Keep provider-specific reconciliation of executing/ambiguous calls
separate and fail closed; never infer safe replay/release from age or missing data.

Local validation passed on 2026-10-06: 24 focused contract/API/UI checks,
68 serialized real-PostgreSQL queue/recovery/attribution/budget/migration checks,
full quality (3,490 tests plus 23 recorded-session tests), targeted CMS lint,
and the production server/Eve/Payload build. Coverage: 87.95% lines,
86.71% statements, 85.23% functions and 80.64% branches. The disposable
PostgreSQL fixture was stopped. Committed-range OCR completed all 17 selected
files (no failed items), with one reported round-timeout warning. Its two low
findings were verified and addressed: queue filters now derive states from the
canonical contract, and idle call-selection changes invalidate the old preview
and update the prefill. In-flight or ambiguous saved requests deliberately keep
their original identity across navigation. Two additional interaction tests
exercise both navigation behaviors; the post-fix focused UI run passed 11 tests,
with CMS lint and typechecking passing. Tests/docs excluded by OCR were inspected
locally.

Correction review (`3be6d9a..cbbeefe`) completed both selected source files with
zero findings and no warnings. The post-fix Payload production build passed.
The full quality rerun passed formatting, lint, typechecks and knip, but its
54-minute coverage run ended with four timeout failures in three pre-existing
subprocess-backed suites (delivery-gate CLI, AdPort and recovery scripts):
3,488 tests passed, 86 skipped. All three affected suites then passed serially
(27 tests, unchanged timeouts). This is a successful targeted rerun, not a claim
that the original full rerun was green. The initial full quality/coverage pass
above predates the two UI corrections. No test timeouts or safety gates were
weakened.

The isolated recorded-session suite also passed after the fix (23 tests), as did
shell syntax checks and the final diff-whitespace check.
