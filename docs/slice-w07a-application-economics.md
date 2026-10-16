# W07a: application economics workspace

## Operator outcome

An authenticated operator can inspect one application's collected store proceeds
and recorded automation costs over up to 93 whole UTC days. The API and dashboard
use one PostgreSQL reporting seam and the existing connection pool. This is an
observational report, not an accounting statement or causal attribution.

## Contract and boundaries

- Require application, inclusive `from`, exclusive `to`, selected Apple or Google
  proceeds provider, and ISO currency. Never combine stores, perform FX, collect
  new data, enable agents, change budgets, or move money.
- Use signed integer micros serialized as strings. Preserve refunds; reject
  nonrepresentable fractional micros. Never sum money through JavaScript Number.
- Read a consistent, read-only repeatable-read snapshot. Bound raw observations
  and reservations independently; truncation blocks totals rather than silently
  treating a prefix as complete.
- Use latest immutable observation per logical series/day. Conflicting revisions
  tied at the latest normalization timestamp block the result. Preserve selected
  observation/artifact identifiers and freshness. Unknown units, non-daily windows,
  and mixed dimension key sets block aggregation to avoid combining rollups with
  breakdowns. Multiple series defining the same dimension values also block it.
  Revision ordering retains PostgreSQL microseconds; whole-day boundaries are
  checked in SQL before JavaScript Date can discard fractional precision.
- Daily coverage means at least one observation for each date, **not** proof all
  transactions or dimension partitions were collected. Missing days are not zero.
  An observed zero remains zero. Stale observations block the comparison.
- Costs use reservation `occurred_at` (not settlement date), USD actual settled
  amounts only. Released reservations are not spend. Open reservations and
  settlements without actual amounts remain unresolved. Provider omissions that
  settled using an estimate remain ledger costs, not independently verified bills.
- Show an observed proceeds-minus-recorded-automation-cost comparison only for
  USD, full daily observed coverage, valid fresh inputs, and no unresolved costs.
  Always label incomplete business coverage: no payroll, taxes, advertising,
  infrastructure, accruals, CAC, LTV, or net profit claims. This does not close W07's
  full revenue reconciliation or production validation outcome.

## Implementation and adverse cases

Shared contracts → pure exact arithmetic/report builder → scoped PostgreSQL
reader → authenticated HTTP and Payload workspace/navigation. No new dependency,
table, or pool. Parameterized queries scope both sides of measurement joins to
application/company. Invalid requests fail before querying; unknown apps return 404. Reads have no audit/state side effects and inherit ordinary operational
error logging.

Tests cover invalid/cross-application requests, inclusive/exclusive dates, refunds,
precision/large values, recollection/tied revisions, rollup ambiguity, missing
days versus zero, staleness, currency mismatch, reservation states, and row-bound
refusal. PostgreSQL tests use actual canonical tables and independent expectations;
HTTP tests exercise authentication and UI tests assert rendered operator meaning.

## Acceptance evidence

Open an application's **Economics** tab. Select inclusive from/exclusive to dates,
store source and currency. For absent proceeds, first use the existing Measurement
workspace's store-report collection workflow; viewing economics never collects or
spends. Equivalent authenticated API:

```text
GET /api/applications/:applicationId/economics?from=2026-10-01&to=2026-10-08&provider=apple-app-store-connect&currency=USD
```

Focused tests first, configured committed-range OCR with findings verified, then
stable build, serialized real-PostgreSQL suites, and full quality/coverage. Record
actual evidence on the local task board. No live-provider or production claims
follow from fixture tests. No implementation is accepted on partial OCR coverage.
