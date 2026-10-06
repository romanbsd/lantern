# M13-S01o — recovery receipt history and readback

This is a read-only accounting history, not provider reconciliation or mutation
authority. A missing receipt never proves that a release failed or a provider
was not called. Keep the saved command before leaving an ambiguous recovery form.

## Verify a prior recovery

From the held-call recovery queue choose **Read recovery receipts**, or from the
recovery form choose **Look up a saved recovery request receipt**. The application
workspace is `/applications/:applicationId/autonomy/recovery/receipts`.

Enter the saved request UUID in **Request ID** and select **Find receipts**.
Optionally filter by the canonical billed-tool call UUID; both filters are exact
and combined with AND. Compare the receipt's application, request, call,
reservation, actor, reason and snapshot hash against the saved release command
and its preview. A receipt proves the historical committed accounting release,
not current call/provider state, provider spending, a refund or permission to
dispatch. Released estimate means reserved capacity was freed.

No match is an explicit empty snapshot. Database/projection errors propagate;
they are not converted into empty or successful results. If the result remains
unknown, retain the exact saved command and use the existing recovery retry
workflow with its original identity. Never replay a provider call or create a
replacement release merely because the history is empty. This slice does not
persist the client command across navigation or reconstruct a missing command.

History is newest **recorded** first, by the immutable receipt row's
`(created_at, request_id)`. Released-at is the receipt's historical release time.
**Older receipts** preserves filters/limit; **Back to newest receipts** restarts
the snapshot. Filtering resets the cursor. New receipts before an existing
cursor require restarting at newest; pages are independently consistent reads.

## API and authoritative seam

`GET /api/applications/:applicationId/billed-tool-recovery-receipts` uses the
existing trusted-origin/operator middleware and responds with `Cache-Control:
no-store`. There is no POST or mutation route.

| Query              | Behavior                                                                   |
| ------------------ | -------------------------------------------------------------------------- |
| `limit`            | Integer 1–100, default 25                                                  |
| `cursor`           | Canonical lowercase request UUID, anchored within the application          |
| `requestId`        | Optional exact canonical lowercase request UUID                            |
| `billedToolCallId` | Optional canonical call UUID, normalized by the existing recovery contract |

Unknown/foreign request or call filters return zero matches without revealing
foreign existence. An unknown application or unknown/foreign cursor returns 404. Invalid/unknown query fields return 400; unauthenticated access returns 401. Malformed, foreign or filter-inconsistent output and persistence errors fail
as server errors. The response contains `applicationId`, `readCompletedAt`,
bounded `items` of the existing recovery receipt contract, `nextCursor` and
`dispatchPermissionGranted: false`.

`PostgresBilledToolRecoveryHistoryStore` is shared by API and Payload and reuses
their existing PostgreSQL pools. A repeatable-read, read-only transaction scopes
every lookup, resolves cursor timestamps in SQL without losing microseconds,
reads limit-plus-one and validates receipt JSON against its canonical relational
identifiers. No call/provider body, secret, session transcript or new audit
mutation is fetched or created. Operator reasons are rendered as escaped text.
The existing immutable `billed_tool_recoveries` table remains authoritative;
migration 0074 only adds its scoped chronology index, mirrored in Drizzle.
Release intent/preview/confirmation, request idempotency, locks, outcome-first
accounting and immutable receipt creation are unchanged.

## Verification and remaining work

Contracts exercise bounded strict filters, identity, scope, lifecycle and false
authority. Authenticated HTTP tests cover noncaching, exact filters, invalid
input, refusal of malformed/foreign projections, explicit empty results and
absence of writes. Dashboard tests cover authentication before reads, invalid
scope/filters, escaped reasons, independent readback identifiers, cursor reset,
preserved pagination filters and failure/absence distinctions. Real PostgreSQL
tests compare ordering against an independent SQL expectation, read back actual
release receipts, test AND filters and foreign cursors, and compare call and
budget state before and after reads. Existing recovery idempotency and atomic
accounting tests remain in the same suite.

Initial validation passed on 2026-10-06: 21 focused contract/API/dashboard/recovery
tests, 43 serialized PostgreSQL receipt/recovery/migration tests, CMS lint, full
quality (3,506 tests, 87 skipped, plus 23 recorded-session tests) and the production
server/all-eight-Eve-role/Payload build. Coverage was 87.96% lines, 86.73%
statements, 85.26% functions and 80.68% branches. The disposable PostgreSQL fixture
was stopped and removed.

Committed-range OCR (`0940b0f..7b98340`) completed all 15 selected files with no
failed items or warnings and reported three low findings. Each was verified and
fixed: internal navigation now uses Next Link; invalid-filter fallback derives
from the contract default without hardcoded bound text; API/Payload share one
defensive validator for malformed, foreign, overbroad or filter-inconsistent
responses. Validation remains fail-closed, not removed merely because the normal
store path is typed. A direct validator test covers success and each refusal.
The post-fix focused run passed 22 tests and targeted lint passed. Correction OCR
(`7b98340..4b97df7`) completed all four selected files with zero findings and no
warnings. The final server and Payload production builds and standalone packaging
passed. Final full quality passed: 3,507 tests, 87 skipped, plus 23 recorded-session
tests, with coverage unchanged at 87.96% lines, 86.73% statements, 85.26%
functions and 80.68% branches. Tests/docs excluded by OCR were
inspected locally. Local tests/builds are not browser, live provider, VPS or
production proof.

Next bounded candidate: a read-only billed-call diagnostic timeline joining
admissions, attributed reservation, recorded outcome presence and recovery
receipt references without exposing provider bodies. Executing/ambiguous call
reconciliation remains separate provider-specific work and must never infer
safe release or replay from age, missing data or receipt history.
