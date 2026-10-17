# W07b: compare proceeds with collected advertising spend

## Operator outcome

In an application's Economics tab, select one paid-media account binding to view
its collected daily spend alongside proceeds and automation costs. This is a
read-only comparison of provider claims, not profit, CAC, LTV, causal attribution,
invoice reconciliation, or proof all campaigns/accounts were collected.

No provider calls, new credentials, schema, dependencies, FX, activation, or
monetary writes. Existing Measurement/Paid media workflows collect the reports.
The original automation-only comparison remains explicitly separate.

## Rules and seams

- Extend the shared economics query with optional paidMediaBindingId. An empty
  form value means no selection. Missing/foreign selected binding returns 404.
- The existing same-pool read-only repeatable-read transaction reads a bounded
  app/company binding catalog and one selected binding's immutable daily reports.
  Never aggregate overlapping accounts or silently pick a binding.
- Use latest collected revision per day at full PostgreSQL microsecond precision,
  not the older closed report when a newer partial/no-data correction exists.
  Identical latest content may collapse; differing latest content is ambiguous.
  This deliberately does not reuse or change the Paid media dashboard's
  closed-report-preferred projection: finance comparison is withheld when a newer
  source revision introduces uncertainty, while older evidence remains intact.
- Require closed, nonempty, explicitly priced reports, no unbound campaigns,
  matching binding/report currency and UTC timezone. Missing/no-data is unknown,
  not zero; an explicit nonempty zero-spend report is zero.
- Bound raw revisions at 10,000 (+1 sentinel); refuse truncated totals. Preserve
  report/artifact IDs, date, collection timestamp, state and selected-source issues.
  The binding catalog is separately bounded; report that limitation.
- Compute all money with BigInt. Add a separate proceeds-minus-automation-and-
  selected-advertising comparison only when the original comparison is available,
  every requested day has valid selected-source spend, and currencies are USD.
  This is a selected binding only, not a complete business cost statement.

Shared DTOs and pure advertising reconciliation feed the existing authoritative
PostgresApplicationEconomicsStore, authenticated route, and SSR Payload page.
No transport-specific accounting. Current binding metadata is an explicit
comparison constraint, never permission to dispatch ads.

## Adverse-case matrix and acceptance

Test no selection, invalid/foreign/missing binding, explicit zero vs absent data,
partial/no-data/newer corrections, equivalent/conflicting ties, huge exact totals,
UTC/currency drift, unbound campaigns, source mismatch, truncated input, and
unknown automation cost. Real PostgreSQL fixtures must use app-scoped shared IDs,
independent apps per case, exact timestamp text casts and source-linked reports.
Mounted HTTP tests assert auth, scope, query matching and absence of writes.
Rendered tests assert selection, provenance, caveats and unavailable comparisons.

Focused checks → commit → configured OCR (resume unchanged input; no overrides)
→ verified corrections → stable full build, serialized PostgreSQL and quality/VCR
gates → integrate. Retain evidence on canonical Kanban #31. This does not close
W07's source-total/subscription/all-cost certification or any live release gate.
