# M13-S01w — bounded Mastodon refusal triage

Triage is advisory inference from recorded checkpoints, not provider-attempt proof
or permission to replay. No dispatch, retry, approval or reconciliation mutation
is added. Missing admissions never prove that the provider was inactive.

## Diagnose a selected action

Open **Applications → your application → Autonomy → View Mastodon admission
history and refusal diagnostics**. Filter by the canonical Mastodon action ID.
The new selected-action card appears even if the decision filter yields no
historical receipts. It reads the action independently of history pagination and
decision filters. Each snapshot has its own read-completion timestamp; the two
reads can observe different states.

| Classification            | Recorded basis                                                                            | Operator interpretation                                                                                                            |
| ------------------------- | ----------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `reconciliation_required` | Current reconciling state or a reviewed uncertainty code                                  | Do not blindly retry; resolve the uncertain outcome through the existing reconciliation process                                    |
| `in_progress`             | Current executing state                                                                   | Wait for the current attempt; this is not a failure result                                                                         |
| `no_recorded_failure`     | Current succeeded state, or no failure code on a non-failed action                        | Not independent provider/business outcome measurement or proof of readiness                                                        |
| `preflight_class_failure` | Reviewed preflight-class code with no current-attempt admissions                          | Inspect preflight configuration, bindings, schedules or authority; absence does not prove no write, especially for legacy attempts |
| `admission_refused`       | Recorded admission-refused code and a matching refused receipt                            | Inspect the receipt and current policy, evidence, approval and guards; an earlier allowed receipt cannot authorize another write   |
| `post_admission_failure`  | Failure metadata with an allowed current-attempt receipt                                  | An admission existed; it does not prove provider execution, success or that replay is safe                                         |
| `unclassified_failure`    | Unknown/missing failure evidence, inconsistent phase evidence or truncated checkpoint set | Insufficient recorded checkpoints; do not manufacture a phase or recovery decision                                                 |

Current reconciling, executing and succeeded states take priority. Reviewed
uncertainty codes keep other states reconciliation-required even if no admission
exists. A truncated current-attempt checkpoint set is not classified by a partial
sample (except the current-state/uncertainty rules). A failure code without a
refused receipt cannot be called a recorded policy refusal.

The card shows safe current metadata, a reviewed failure code, and at most 25
current-attempt admission references. Unknown persisted error strings become
literal `unrecognized`, never raw text. Provider responses and references are
presence booleans only. Requests, post copy, account identities, credentials,
provider bodies and error messages are omitted.

## Read through the operator API

`GET /api/applications/:applicationId/external-action-admissions/actions/:actionId/triage`
uses the existing trusted-origin/operator authentication and returns
`Cache-Control: no-store`. It accepts no query fields and has no mutation method.
Malformed UUIDs or injected queries return 400. Missing/foreign applications or
actions and unsupported capabilities return the same scoped 404. Persistence
faults and invalid/misclassified injected responses fail as 500, not empty results
or caller-invalid data.

The versioned response is `mastodon_refusal_triage_v1`, with `currentAction`,
`lastFailureCode`, `currentAttemptAdmissions`, `hasOlderCurrentAttemptAdmissions`,
`readCompletedAt`, `classification`, literal `advisoryOnly: true`,
`dispatchPermissionGranted: false` and `replayPermissionGranted: false`.

## Canonical seam and limits

`PostgresExternalActionAdmissionReadStore.diagnose` reuses the existing pool in a
repeatable-read, read-only transaction. It scopes the action through its current
application/company and fixed Mastodon capability, then filters receipts by the
current execution attempt before ordering and bounding them. The 26th record
signals truncation; only 25 are returned. Older-attempt receipts remain available
in history but cannot diagnose the current attempt. SQL receipt headers, canonical
schema and current action/company/request/attempt identity are validated.

The shared pure classifier in `@lantern/core` is also used to validate the
derived classification at API and Payload boundaries. Strict contracts refuse
duplicate, stale or cross-scope references, hidden provider data, excess records
and permission escalation. The reviewed error-code whitelist is not arbitrary
provider input. Unknown codes intentionally remain unclassified unless canonical
current state or an allowed checkpoint supplies a separate recorded basis.

No migration, new pool, worker, provider request, mutable diagnostic record or
change to execution/retry behavior is introduced. This is checkpoint triage, not
a complete attempt timeline or proof of the exact external send boundary. The
existing history-reader metadata/receipt validation is shared rather than copied.

## Validation and future work

Initial focused suites pass 41 tests. Serialized PostgreSQL publisher/history,
triage and mounted API regressions pass 96 tests. Cases exercise recorded
preflight failures without receipts, admitted provider failures, uncertain
outcomes, a definite-429 followed by refusal, old-attempt exclusion, unknown-code
redaction, strict scope, unsupported profiles, truncated checkpoints and corrupt
current digest refusal. Each integration test isolates leftover approved fixture
work to avoid claiming another test's action; immutable history is retained.

Validation record (2026-10-07):

- Initial `./scripts/quality.sh` passed: 3,656 tests (90 skipped), 23 strict
  recorded-provider replay tests, formatting/lint/types/unused-code/shell/diff
  checks. Coverage: 87.87% lines, 80.71% branches, 85.19% functions.
- Initial production build passed for workspace packages, server, all eight Eve
  roles and Payload. Existing bundler debug-name notices remain.
- Configured OCR on `0ea8747..22b0c3e` (session
  `aeedff0a-be52-4130-8708-f8178fe2ec3e`) completed all 10 selected files, with
  five low findings, one invalid-regex lookup failure and review-round timeout
  warnings. This is a qualified review, not a clean review.
- `d01271e` addresses those findings: one shared receipt bound, flat safe-code
  derivation, exhaustive typed error taxonomy, one operator route helper and
  concurrent independent history/triage reads. Changed package builds passed;
  42 focused tests and 96 serialized PostgreSQL tests passed again, including a
  test proving concurrent read initiation.
- Post-fix `./scripts/quality.sh` passed: 3,657 tests (90 skipped), all 23
  recorded-provider replay tests and the full static/shell/diff gates. Coverage:
  87.87% lines, 80.71% branches and 85.20% functions.
- Follow-up OCR on `d01271e` (session
  `6bcb50e2-5992-47c9-a5f5-1179996fe4c9`) completed all eight selected files with
  no lookup-tool failures, and one remaining import-layout finding. `ed80a5a`
  moves the constant below imports without changing runtime behavior; contract
  compilation, formatting and all 42 focused tests passed afterward. Full quality
  above precedes only this layout-only cleanup.
- Final configured OCR on `ed80a5a` (session
  `ddf0c090-22ea-4954-9e50-d42b355e548f`) completed its one selected file with no
  findings and no lookup-tool failures. All findings from the review chain are
  addressed; the original full-range review remains qualified by its recorded
  lookup failure and timeout warnings. Provider/model settings were unchanged;
  tests/docs were inspected locally.
- Final production `./scripts/build.sh` passed again after all fixes for workspace
  packages, server, all eight Eve roles and Payload. Existing bundler debug-name
  notices remain. No dependency versions or runtime services were changed.
- The owned disposable PostgreSQL fixture and temporary volumes were removed
  after validation. Other containers and application data were untouched.

Fixture-backed tests are not live Mastodon, browser end-to-end, VPS or production
proof. No live publishing was performed.

Next: explicit durable provider-attempt checkpoints before/after dispatch and
outcome reconciliation, so future diagnostics can cite a recorded send boundary
instead of inferring it from admission and failure metadata. This must retain
intent/approval/request/outcome lineage and must never turn an uncertain write
into replay permission.
