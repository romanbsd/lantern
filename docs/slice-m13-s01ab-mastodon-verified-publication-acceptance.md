# M13-S01ab — verified historical publication acceptance

Explicitly accept an attributed Mastodon recovery candidate as a historical
publication, without sending another publication request. This is human
reconciliation, not an autonomous retry or independent proof of business impact.
Missing-result crash gaps remain unsupported.

## Operator workflow

1. In external-action triage, request a recovery read for a recorded uncertain
   current attempt. Inspect its unique candidate and record attribution.
2. The attribution confirmation shows its evidence ID and content SHA-256.
   Copy both into **Verify and accept historical publication**, enter a reason
   and explicitly acknowledge publication acceptance. If the page was reloaded,
   recover the attribution record from the authenticated application evidence
   read API (`GET /api/applications/:applicationId/evidence`); use the record's
   `id` and `contentSha256`, not the observation digest. The listing is bounded,
   so absence from the latest page is not proof of non-commit.
3. Lantern verifies the current connected account and performs
   `GET /api/v1/statuses/:id`. Both reads share one 15-second abort deadline.
   No POST, media upload, publication claim or provider mutation is performed.
4. Acceptance requires the exact original candidate digest, verified account,
   approved plaintext (including canonical tracking URL), original dispatch
   time window, and an HTTPS status URL on the connected host. The provider
   status must not have changed. Even changed counters cause refusal: obtain a
   new recovery observation and attribution judgment rather than bypassing it.
5. Confirm the acceptance and official-publication evidence IDs, then refresh
   triage and current controls. The receipt describes a historical operation,
   not a promise that today's guard/control state is unchanged.

On timeout, 5xx, refusal after an earlier ambiguous attempt or a malformed echo,
retain and retry the same saved command. A committed acceptance returns its
existing receipt without provider reads or current-state validation. Do not
reload or create a new request before checking canonical evidence/current action
state. Saved browser requests are component-memory only. Never retry publication.

## Contract and authoritative seam

`social_publication.recovery.accept` uses the existing authenticated Payload
operator relay and `OperatorCommandService`. Input binds application, action,
request UUID, attribution evidence ID, expected attribution content digest,
reason and literal `publicationAcceptanceAcknowledged: true`. The trusted relay
supplies the human actor; another operator may accept an existing attribution,
but reusing the same acceptance request with a different actor conflicts.

`MastodonRecoveryAcceptanceService` orchestrates bounded, read-only verification.
`PostgresMastodonRecoveryAcceptanceStore` uses the existing SQL pool. No new
service, database or worker topology is introduced. This deliberately bounded
HTTP operation resembles existing provider-preview operations; long-running or
scheduled recovery still belongs in the worker queue.

Prepare resolves an already-committed receipt first. A fresh target must be an
active application with the current reconciling action/attempt and canonical
request digest, immutable attribution/observation with correct scope and digest,
and the exact uncertain dispatch/result pair. Prepare's locks are released before
network I/O. Commit rechecks these under action/application locks and takes a
share lock on the application-scoped enabled read connection, requiring the same
connection snapshot. Verification expires after 30 seconds (with up to 30 seconds
of server/database clock skew tolerance). Its timestamp is captured before
client cleanup, so slow cleanup cannot freshen old proof.

The commit transaction records or reuses official publication evidence, records
the immutable human acceptance receipt, updates the original action to
`succeeded` with publication/receipt links and provider reference, clears its
expired execution lease/error, and inserts the existing company events. Any
persistence fault rolls back all new evidence, events and action state.
Concurrent identical requests converge to one receipt; conflicting inputs or
actors are refused. Concurrent pre-commit requests may duplicate safe GETs,
never publication. Operator audit logs are deduplicable receipt confirmations,
not new-judgment counters, and can repair a post-commit audit failure on replay.

## Evidence and authority

Normal publishing and acceptance share the same publication-evidence builder,
deterministic evidence identity, normalized text and publication result contract.
Mastodon wire-schema and HTML normalization live only in the adapter. Core and
store consume a strict canonical candidate DTO (identity, plaintext, publication
time/URL and original source digest), never raw provider field names. Its source
digest is over the complete validated provider status, preserving drift refusal.
Official publication remains an untrusted provider **source claim**. The separate
`mastodon:recovery_acceptance` receipt links the human attribution, observation,
fresh verification digest/time and official evidence, with
`dispatchPermissionGranted: false` and `replayPermissionGranted: false`.

Migration `0080` protects acceptance receipts and their referenced publication
evidence against semantic rewrite or independent deletion, validates scoped
links/no-dispatch authority, permits identical publication upserts and owning
application cascades, and prevents truncation while receipts exist. The generic
evidence API reserves official-publication, attribution and acceptance sources;
only their dedicated producers may mint them. Rejections are audited.

The resolved action no longer contributes its own unresolved-publication guard.
Other uncertain actions still block the account. Existing approvals, admission
and uncertain checkpoints remain intact. Stops, kill switches, publishing
controls, budgets and future approval/admission requirements are neither
released nor raised. Recording an already-observed effect is allowed while new
publishing is held; approval at the original admitted dispatch remains historical
provenance, not fresh authority.

## Verification and remaining work

Tests exercise the real PostgreSQL transaction and authenticated command route,
provider GET adapter, exact digest/account/text/time/URL checks, stale attempt and
connection refusal, expired proof, immutable links, actor/input conflicts,
read-free replay, final-event rollback and stable UI retries/duplicate suppression.
Controlled provider ports are not live Mastodon proof. Gate and review results
are appended after validation.

Local validation (2026-10-08): production build passed; the six focused suites
passed all 226 tests, including actual PostgreSQL and authenticated HTTP checks.
`./scripts/quality.sh` passed lint, formatting, typechecks, dependency-use checks,
3,774 tests (90 skipped), and 23 isolated VCR tests. Coverage was 86.74% statements,
80.67% branches, 85.04% functions and 87.94% lines. Function coverage has only a
small portfolio-wide margin; the new recovery helpers have full function coverage.
The configured committed-range OCR review follows this validation.

Initial OCR completed all 27 selected files (zero failed items; one tool failure
was reported) and returned 15 comments, including duplicate/style suggestions.
Verified hardening fixes preserve invalid numeric HTML entities instead of
throwing, give malformed URLs the same fail-closed verification error, and narrow
the evidence trigger's lookup to official publications with a partial scoped
index. Shared constants, the database-clock reader, normalized text and explicit
result typing remove small sources of drift.

Retained decisions: the two GETs intentionally share a 15-second operation
deadline, rather than granting each a new full timeout; raw caught provider
errors are not logged because they can contain bodies or credentials (safe error
type/provider kind are logged). The publication evidence builder remains a
package export because the runtime uses it; an internal import is not an
authorization boundary. The two small UI forms keep their independently tested
receipt validators and stable retry identities; a generic hook is deferred until
another recovery flow needs the abstraction. Follow-up gates and OCR are recorded
after checking the fix commit.

Post-fix validation passed: production build, all 229 focused tests with actual
PostgreSQL, and the full quality gate (3,777 tests, 90 skipped; 23 VCR tests).
Coverage: 86.73% statements, 80.67% branches, 85.04% functions, 87.93% lines.
Malformed numeric entities now remain literal and produce a bounded `no_match`
when their text differs; they still grant neither acceptance nor proof of absence.

Follow-up OCR completed all eight selected files with no failed items or tool
failures. Its migration-checksum finding is addressed by restoring `0080` byte
for byte and moving the trigger/index optimization into additive migration
`0081`. Repeated mismatch error text is intentionally kept local; it is not an
authorization or behavioral difference. The additive migration is verified
against the fixture already carrying the original `0080`, as well as fresh
schemas, before final review.

The original-`0080` fixture upgraded successfully with `0081`; the focused
migration and publication suite passed all 182 tests afterward. Runtime code is
unchanged from the green post-fix build and full quality gate.

Final migration OCR completed both selected files with no failures or tool
failures. Its request for a regression guard is addressed by querying actual
`pg_indexes` and `pg_get_functiondef` in the PostgreSQL acceptance test, asserting
the scoped partial index and official-publication-only lookup. All 182 focused
migration/publication tests and the full quality gate passed again. The final
test-only guard is locally inspected because OCR excludes tests/docs by default.

Next: missing-result crash-gap recovery with explicit provenance and bounded
read-only investigation; additional provider adapters and production drills.
Approximate overall project completion remains **83%** pending live evidence.
