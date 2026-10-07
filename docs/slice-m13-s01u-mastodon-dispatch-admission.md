# M13-S01u — approval-bound Mastodon dispatch admission

## Deployment boundary

Mastodon publishing now requires an active policy for the exact tuple
`social.publication.publish.mastodon` / `publish_status`, valid public canonical
evidence, and a digest-bound approval. Previously approved work is not exempt.
The S01t dashboard preview remains advisory and cannot authorize dispatch.

Missing/expired/observe-only policy, unresolved evidence, unsupported rolling
accounting, controls or lease failures deny before the provider write. The
existing action runtime records a permanent failure rather than automatically
replaying an admission refusal. Review configuration and explicitly propose and
approve replacement work; never retry an uncertain publication blindly.

## Implementation

1. Reuse one code-owned highest-risk/public/irreversible Mastodon profile and one
   canonical evidence hydrator for preview, simulation and dispatch.
2. Carry the runtime's lease and execution attempt into the publisher. Inside
   the existing account lock, retain connection, credential, content, latest
   revision, schedule and frequency checks, then admit immediately before each
   write (including the bounded retry after a definite 429).
3. Admission locks the policy tuple and capability pause using the same keys as
   their writers, shares platform/application/control rows, and locks the action.
   Re-read canonical action, immutable revision, exact approval and live lease.
   Publishing must still be enabled; the connection's scope/company/account,
   health, manifest and grants must remain authorized under a shared row lock.
   Bind its current secret reference to the credential just verified by the
   publisher. Neither the reference nor the token enters the receipt or logs.
   Use the database clock after lock waits to hydrate public evidence and evaluate
   current policy/control/accounting in the same transaction.
4. Persist an immutable `external_action_admissions` receipt per
   application/action/lease/dispatch sequence. Save pins, policy/evidence metadata,
   guards, reasons and the allow/refuse decision, not copy, credentials or account
   identity. SQL validates identity and a permitted receipt's bound approval and
   current execution lease. Receipt replay is diagnostic, never fresh permission.
5. Log admission identity and reasons with actor and application scope. A commit
   or backend failure prevents the provider call; post-write ambiguity retains
   existing reconciliation behavior.

An approval can satisfy `require_approval`, but not a hard `deny`. This profile
always requires approval, even if a future policy would otherwise authorize it.
No new budget producer, provider, fleet service or approval-free execution is added.

## Concurrency and compromises

The transaction is the local admission boundary, not a distributed transaction
with Mastodon. Policy/pause writers serialize against it; a stop committed after
admission cannot retract a remote request already in flight. Existing provider
idempotency and unknown-outcome reconciliation remain essential. No claim of a
globally instantaneous cutoff or exactly-once external delivery is made.

The receipt does not prove a provider request was sent or succeeded. It also does
not replace connection/content/scheduling guards, complete provider-attempt audit,
semantic evidence relevance or outcome attribution. Other external-action kinds
are unchanged. Dedicated operator receipt history is a follow-on; current failure
codes and structured logs remain the operator surface for this slice.

## Acceptance and validation

Exercise the actual runtime, publisher gate and PostgreSQL stores together with
a controlled provider boundary: successful approved publication persists its
receipt/result/evidence; kill changes during credential verification, absent or
private evidence, stale leases, mismatched approvals and replay cannot write.
Verify bounded 429 re-admission, concurrent receipt identity, cross-application
isolation and immutable SQL guards. Keep all existing publisher/reconciliation,
preview and simulation regressions. Then run full quality, production build and
configured committed-range OCR. Record actual results below before handoff;
fixture-backed validation is not live Mastodon, VPS or production proof.

## Validation record (2026-10-07)

- Focused shared-evaluator, preview, gate, publisher and runtime suites: 181 passed
  (one database-only placeholder skipped).
- Serialized PostgreSQL publisher/admission, preview/simulation and mounted API
  suites: 107 passed. This includes the real worker-to-publisher-to-gate path,
  persisted publication evidence/results, bound approvals, fresh refusals after
  429, concurrent/replayed receipts, SQL immutability and forged lease rejection.
  Publishing disablement, revoked connection grants, manifest changes and
  secret-reference rotation during credential verification also refuse dispatch.
- `./scripts/quality.sh`: passed, including formatting, lint, type checking,
  unused-code and shell checks, 3,615 tests (90 skipped), and 23 recorded-provider
  replay tests. Post-review coverage: 87.75% lines and 80.47% branches. The final
  locked publishing/connection checks and review fixes are included in this run.
- Final `./scripts/build.sh`: passed for workspace packages, server, all eight
  Eve roles and the production Payload dashboard. Existing bundler debug-name
  notices remain; this is not a host-runtime or live-provider drill.
- Production packaging also passed again after review fixes.
- Initial configured OCR (`af60130..83a0b43`) was partial: 14/19 selected files
  completed, five database files timed out, seven low-priority findings, and zero
  lookup-tool failures. It is not recorded as a clean review.
- `72ae35f` addresses the findings: validate the request once before lookup and
  derive from that validated request, narrow untrusted JSON arrays with a typed
  string-array validator rather than assuming database contents are valid, log
  integrity mismatches under expected scope, include attempt/guard metadata, and
  clarify evidence-helper mutation and style. Focused/PG/full-quality/build gates
  passed again. OCR cannot resume after its input range changes.
- Fresh configured OCR (`af60130..72ae35f`, session
  `1f80bbb1-787d-4822-a21a-ecef2a10a34e`) completed all 19 selected files with
  five findings. It recorded one invalid-regex lookup failure, so this is a
  qualified review, not a clean review.
- `ba96825` aligns Drizzle's constraint names, descending history index and
  anti-forgery checks with migration 0076; shares the kill-lock helper across both
  admission paths and the control writer; and documents intentional validation
  at the injectable gate boundary. Changed package builds and ESLint passed;
  serialized PostgreSQL publisher, policy store, migration and gate regressions:
  134 passed. The full quality/build results above precede this final mechanical
  follow-up; they were not rerun in full afterward.
- Workspace type checking, unused-code checks, targeted formatting and diff checks
  also passed after `ba96825`.
- Configured OCR on `ba96825` (session
  `d5ee5045-520a-44f1-bf39-4ea2223e7c37`) ended partial: three of six files
  completed, three timed out, no findings and no lookup-tool failures. This does
  not constitute a clean review; full automated follow-up coverage remains open.
  Provider and model settings were unchanged in every review.

No live Mastodon request or Linux VPS/production drill was performed.
