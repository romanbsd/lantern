# M13-S01l: operator billed-tool admission diagnostics

**Read-only:** a historical allowed decision is not dispatch permission and does
not prove a provider call happened. This workspace cannot execute, retry, cancel,
approve, release funds or change policy. It covers the existing reviewed UnifAPI
public-read profile, not every external action in Lantern.

## Inspect a refused call

Open **Applications → application → Autonomy → View billed-tool admission history
and refusal diagnostics**, or `/applications/<application UUID>/autonomy/admissions`.
The normal Payload operator login is required.

1. Filter by **Allowed at admission**, **Refused at admission**, or all decisions.
   Optionally enter the canonical billed-tool call UUID (not the provider/Eve
   invocation ID). Filtering returns to the newest page.
2. Read the historical reason codes, then expand **Decision, policy and accounting
   provenance**. Inspect the evaluated policy revision/digest, hard guards,
   request digest, reservation/run/connection IDs, and recorded constraints.
   Rolling accounting shows its stored totals, window and own-reservation
   exclusion when that evaluation had a trusted snapshot.
3. Compare the separate current call and reservation state. A call may have been
   refused, retried through fresh admission after operator correction, and later
   completed. Its earlier refusal remains immutable; the current state does not
   rewrite it. Actual cost `0` is displayed as `$0`; absent usage is **not reported**.
4. Use **Review current public-read policy and controls** to inspect the existing
   Autonomy workspace. This navigates to current controls; it does not approve,
   apply or replay the old decision. Follow the
   [dispatch setup/recovery rules](slice-m13-s01k-billed-tool-dispatch-admission.md).

**Older admission decisions** preserves the decision/call filter and page size.
**Back to latest admissions (all decisions)** clears them. An empty list means no
recorded admissions match, not that no provider activity occurred or that the
application is healthy. A nonexistent or wrong-scope cursor returns not found.
For a changed filter, submit the filter form or return to the latest page rather
than reusing another filter's cursor.

## Meaning of the fields

| Data                                                                 | Meaning                                              | Authority                                        |
| -------------------------------------------------------------------- | ---------------------------------------------------- | ------------------------------------------------ |
| Admission time, decision, reasons, hard guards                       | Immutable facts recorded at dispatch admission       | Historical only                                  |
| Evaluated revision/digest and accounting constraints                 | The policy and trusted totals actually used then     | Not a current policy check                       |
| Current call state and update time                                   | Canonical call state in the read snapshot            | Not proof a new dispatch is allowed              |
| Current reservation status, estimate, actual cost, finalization time | Canonical accounting state in the same read snapshot | Not a provider payload or reconciliation receipt |
| Snapshot read completion time                                        | Server clock after the read                          | State can change after this read                 |

The read uses one repeatable-read, read-only PostgreSQL transaction. It never
invokes admission, provider, queue, budget reservation or mutation services.
Provider results/errors, credentials, session IDs and provider invocation IDs
are excluded from the projection. React escapes displayed text/constraint JSON;
the workspace contains no dynamic HTML from stored data.

## Query the authenticated API

`GET /api/applications/:applicationId/billed-tool-admissions` uses the existing
Lantern operator session gate, not the internal Eve tool API. Payload reads the
same store with its existing process-owned database pool; it does not proxy
through another credential or create a second source of truth.

| Query field        | Accepted value                                     | Default |
| ------------------ | -------------------------------------------------- | ------- |
| `limit`            | Integer 1–100                                      | 25      |
| `decision`         | `allowed` or `refused`                             | All     |
| `billedToolCallId` | Canonical call UUID                                | All     |
| `cursor`           | UUID returned as `nextCursor` by the previous page | Latest  |

Unknown fields and malformed/duplicate values are rejected. The response is the
strict shared `BilledToolAdmissionHistory` contract: application ID, read completion
time, diagnostic items, nullable `nextCursor`, and literal
`dispatchPermissionGranted: false`. Each item separates `admission`, `currentCall`
and `currentReservation`; every reference is checked against its application and
canonical call. The HTTP response must also match the requested application.

Pagination orders by database `(evaluated_at DESC, id DESC)`. The server hydrates
the cursor row in the requested application/filter and uses its exact database
timestamp, avoiding JavaScript Date's sub-millisecond truncation. It reads at
most `limit + 1` joined records; there is no per-record query fan-out. Each page
is a new read snapshot, not a portfolio-wide frozen export.

Unauthenticated reads return 401, invalid queries 400, and missing applications
or scoped/filter-mismatched cursors 404. Unexpected database errors or malformed
stored/returned projections remain server failures, never healthy empty results.
The authenticated API sends `Cache-Control: no-store` for these accounting
snapshots; SSR pages are dynamically rendered behind the operator login.

HTTP failures use existing app logging; mapped CMS not-found failures log
`billed_tool.admission_history_not_found` with operator/application IDs and a
normalized error, without stored provider content.

## Verification and follow-on

```sh
pnpm exec vitest run \
  packages/contracts/test/billed-tool-admission-history.test.ts \
  packages/server/test/billed-tool-admissions.test.ts \
  apps/cms/test/operator-billed-tool-admissions.test.tsx

LANTERN_INTEGRATION_TESTS=1 pnpm exec vitest run \
  packages/db/test/billed-tool-call-store.integration.test.ts \
  packages/agent-runtime/test/billed-tool-cost-attribution.integration.test.ts \
  packages/db/test/migrations.test.ts --pool=forks --maxWorkers=1
./scripts/quality.sh
```

Use the normal disposable `DATABASE_URL` for the PostgreSQL command. Unit tests
exercise strict scopes, refusal versus later success, measured zero, safe output,
authentication, query rejection, pagination links and propagated failures. Real
stores are checked against an independent ordered SQL expectation, including
sub-millisecond timestamps, foreign/filter-mismatched cursors, live accounting,
no provider/session leakage, and unchanged call/admission counts after reads.
These checks do not call a real provider or prove live VPS/browser operation.

Local validation passed: 30 focused UI/API/contract checks (including existing
Autonomy interactions), 48 serialized real-PostgreSQL/store/migration checks,
full quality (3,465 tests plus 23 recorded-session tests) and the production
Eve/Payload build. Coverage was 87.90% lines, 86.67% statements, 85.18%
functions and 80.55% branches. The disposable PostgreSQL container was stopped.

Root ESLint intentionally excludes CMS sources. The changed CMS source files
were additionally linted with `--no-ignore --parser-options
'{"project":["apps/cms/tsconfig.json"]}'`, alongside Next's typechecked build
and render/interaction tests. No global lint configuration was weakened.

The original configured OCR review completed all 12 selected source files and
returned three low-severity findings, all addressed. Its diagnostics included
three malformed search expressions and one timed-out round, but the final
manifest had no failed items. Test/document files excluded by OCR were inspected
locally; final corrections receive their own committed-range review.

The correction review completed three of six selected items with no new
findings. Three CMS files (the admissions page, Autonomy controls and admission
diagnostics component) timed out. Those final files passed targeted CMS lint,
typechecked builds and rendering/interaction tests, but the partial OCR result
is not a clean-review claim.

No new dependencies, migration, persistent cache or new write authority is
introduced. Next bounded follow-on: human recovery for canonical **authorized,
unexecuted** calls whose reservations remain held. Use the existing outcome-before-
release seam with a scoped preview, explicit confirmation and durable audit.
Never release or replay executing/ambiguous calls merely because history contains
a refusal or old allowed decision.
