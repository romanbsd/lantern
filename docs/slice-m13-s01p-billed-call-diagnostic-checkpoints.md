# M13-S01p — billed-call diagnostic checkpoints

Read-only evidence and accounting diagnostics never authorize dispatch, release
or replay. These are recorded checkpoints plus a current-state snapshot, **not**
a complete immutable transition timeline or independent provider verification.

## Investigate a billed call

Choose **Call diagnostic checkpoints** on a held-call queue row or recovery
receipt. The authenticated application route is
`/applications/:applicationId/autonomy/calls/:billedToolCallId`.

Review the call's current state and estimate, run and connection IDs, prepared
time and last call-row update. The last update is not a provider-response time
or the timestamp of every intermediate transition. Canonical attribution is
shown separately from the call's attached reservation pointer. Both references
are fetched independently; an unattached hold, different references or an
unavailable referenced reservation remains visible, not hidden by COALESCE.
Missing canonical attribution does not make a legacy attachment recoverable.

Each referenced reservation shows current ledger status, estimated and actual
cost and settlement timestamp. Unknown actual cost is distinct from measured
zero. Released capacity is not a refund or provider spending. Even a settled
ledger value is recorded Lantern accounting, not independent provider proof.

Outcome diagnostics show only presence, kind and recorded SHA-256. The digest
is not recomputed in this view: no request, response body, provider request ID,
error text, ambiguity reason, invocation identifier or session transcript is
fetched/exposed. Unknown persisted outcome kinds are labeled `unrecognized`.

The newest 25 admissions are historical decision checkpoints, not proof of
execution or current authorization. **Full admission diagnostics** links to the
existing call-filtered paginated workspace. A flag explicitly states whether
older records exist. An immutable human-recovery checkpoint links to exact
request-ID receipt readback. A missing admission, outcome or receipt never
means zero activity, successful cancellation, failed release or safe replay.

The view sends no commands. Open the existing preview/confirmation workflow
separately for eligible unused reservations. Executing and ambiguous calls
still require provider-specific reconciliation; age or absent records are not
permission to free funds or retry provider execution.

## API and authoritative read seam

`GET /api/applications/:applicationId/billed-tool-calls/:billedToolCallId/diagnostics`
uses existing trusted-origin/operator authentication and `Cache-Control:
no-store`. No query filters or write methods are supported. Recovery UUID
contracts normalize application/call IDs at the boundary. Invalid IDs or query
fields return 400; unauthenticated access returns 401; an unknown/foreign call
or application returns 404. Database failures and invalid, foreign or wrong-call
projections remain server errors, never fabricated empty/healthy snapshots.

`PostgresBilledToolDiagnosticStore.get` is the API/Payload shared seam. It reuses
existing pools and runs a repeatable-read, read-only transaction. All queries
include application and call/reference scope. It reads:

| Source                              | Safe projection                                                                         |
| ----------------------------------- | --------------------------------------------------------------------------------------- |
| Billed call + canonical attribution | Allowlisted IDs, state, money, timestamps and attribution identity                      |
| Referenced reservations             | At most two independently scoped ledger records                                         |
| Admissions                          | Limit-plus-one to return at most 25 IDs, decisions and timestamps                       |
| Human recovery                      | The existing immutable receipt contract bound to its relational request/reservation IDs |

The existing contract schemas supply field validators without copying provider
schemas. Summary schemas deliberately use field shapes, not a whole refined
object's `.pick()`: omitted admission evaluation/guard fields and budget request
identity fields cannot support their original full-object refinements. The new
strict diagnostic contract separately enforces scope, references, bounded unique
records, outcome presence and recovery-call identity. A shared validator protects
both transports from overbroad/malformed output. Current state remains distinct
from immutable historical facts. No migration, extra pool, new event ledger,
provider request or change to admission/recovery/accounting authority is added.

## Verification and limits

Contract tests reject provider-bearing output, foreign references, wrong calls,
duplicate records, invalid outcome presence and unsafe authority while allowing
legacy/unattached diagnostics. Authenticated API and dashboard tests cover
input validation before reads, no caching/write route, unavailable/error
distinctions, safe links, escaped audit text, reference disagreement and measured
zero versus unknown accounting.

Real PostgreSQL tests exercise production preparation/reservation, admission,
ambiguous state, settlement and human recovery. They verify safe outcome summaries,
no provider text leakage, exact receipt links, scoped not-found behavior and
unchanged call state after reading. A paused-application fixture generates 26
actual refused admissions and compares bounded results against independent SQL
ordering; diagnostic reads remain available for paused applications. Existing
recovery/migration suites run alongside these tests.

Local validation passed on 2026-10-06: 17 focused contract/API/dashboard tests,
45 serialized real-PostgreSQL diagnostic/recovery/migration tests, CMS lint,
full quality (3,516 tests, 89 skipped, plus 23 recorded-session tests), production
server/all-eight-Eve-role builds, and the corrected Payload build/standalone
packaging. Coverage: 87.97% lines, 86.74% statements, 85.26% functions and 80.68%
branches. The disposable PostgreSQL fixture was stopped and removed. Initial
checks caught refined-schema projection, fixture money-format expectations and
branded fixture types; these were corrected without weakening validation or
changing accounting semantics.

Committed-range OCR (`c4da79c..7a9df60`) completed all 13 selected files with no
failed items, three low findings and two round-timeout warnings. The unattached
reservation wording now explicitly distinguishes a null call pointer from
different attached/attributed IDs, and null/undefined reference filtering uses
strict string narrowing. A proposed removal of API response validation was not
applied: API/Payload intentionally enforce the expected application/call at
their replaceable store boundaries using the same shared validator. Existing
wrong-scope/wrong-call/corrupt-port tests verify that defensive behavior.
The post-fix focused run passed 18 tests, including the new unattached-versus-
missing-attribution test, with CMS lint and typechecking passing. Tests/docs
excluded by OCR were inspected locally. Correction OCR (`7a9df60..b9a29d3`)
completed its one selected source file with zero findings and no warnings.
Corrected Payload production build and standalone packaging passed. Final full
quality passed: 3,517 tests, 89 skipped, plus 23 recorded-session tests; coverage
87.97% lines, 86.74% statements, 85.26% functions and 80.70% branches. No accounting,
authorization or retry-safety gates were weakened.

Local checks do not establish browser, live-provider, VPS or production proof.
The system still lacks a full append-only call transition history; no timestamps
for unrecorded transitions are invented here.

Next M13 work should return to canonical ledger-producer completeness and
additional governed dispatch profiles rather than widening this snapshot into
a second control plane. Provider-specific uncertain-outcome reconciliation needs
independent evidence and must remain separate from operator read projections.
