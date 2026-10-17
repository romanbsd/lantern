# W07c1: audit collected Google earnings against the ledger

## Operator outcome and limits

The Economics workspace shows whether the latest collected Google earnings
snapshot reconciles with its normalized proceeds observations, by UTC date and
merchant currency. This is source-to-ledger integrity, **not** Google finality,
transaction completeness, bank settlement, subscription authority or profit.
Apple and older collections without manifests remain explicitly unverified.

## Authoritative seams

The Google export adapter sums matching raw transaction rows before coalescing
dimensions. A versioned canonical snapshot contains its requested dates,
downloaded part count, matched row counts and signed integer-micro totals.
No amount may disappear because a required value is empty. Missing dates or
currencies and empty listings are unknown, never inferred zero.

The collector passes the manifest to the existing measurement ingestion service.
That service validates scope/provider/window and atomically inserts an immutable
artifact-linked snapshot with the artifact, observations and cursor. Replay must
match exactly; transaction failure rolls everything back. No second pool or
outbox, provider request or write-authority path is introduced.

Economics reads snapshots in its existing application/company-scoped repeatable
read. Latest snapshot per stream/day is selected using exact PostgreSQL
microseconds, including empty corrections. The audit compares that snapshot's
currency/day total with the selected normalized rows and reports stale partition
residue, missing rows, conflicting tied snapshots and unknown coverage rather
than certifying a mixed revision. Any detected mismatch blocks the observational
comparison. Unsupported/unmanifested history remains labelled unverified.

## Failure matrix and acceptance

- Refunds, explicit nonempty zero totals and values beyond safe Number range
  retain exact signed arithmetic; missing amounts and fractional micros refuse.
- Foreign packages never enter the manifest; foreign application/company joins
  never hydrate it. Manifest dates, unique day/currency pairs and row counts
  validate before a database write.
- A later correction which removes a partition/date/currency must not certify
  old observations. Tied incompatible snapshots, truncation and stale evidence
  block verification. Empty sources never certify zero.
- Assert actual database rows, rollback, immutable replay and scoped read state;
  exercise the production adapter and collector, pure reconciliation and rendered
  operator meaning. Do not substitute hand-made CSV-shaped outputs for adapter
  tests or a SQL mock for persistence tests.
- Complete configured OCR on committed source, then stable build, serialized
  PostgreSQL and full quality gates. Retain acceptance references on Kanban #33.

This slice is a prerequisite under W07c, not closure of W07c or W07. Provider
coverage/finality must be established separately from actual source guarantees;
no operator assertion can fabricate a completeness certificate.

## Retention and review decisions

Snapshots intentionally prevent ordinary row updates/deletes, cascaded application
deletion and truncation. Retire an application; do not erase its financial evidence
through a generic delete. A future explicit retention/privacy-erasure workflow
must reconcile evidence references before destructive removal. Test resets use
fresh, owned schemas and drop only those schemas, not truncation of shared data.

The source audit suppresses daily comparisons when source or ledger reads are
truncated; it does not misdiagnose a query limit as a source inconsistency.
Unknown/conflicting source amounts and row counts remain null. The dashboard
shows all requested days (at most 93), caps each artifact-ID preview at ten with
an explicit remainder, and retains full evidence in the scoped Economics API.

Review concerns about missing transaction-date validation and raw manifest-schema
exceptions were checked against `earningsDate`, `requiredDate` and the collector's
outer error normalization. Request dates already refused before I/O, but their
raw validation errors now map to typed non-retryable configuration errors.
Focused regressions exercise the production parser/error taxonomy. The shared ZIP builder uses the adapter's existing pinned
dependency; PostgreSQL cross-layer fixtures dynamically import the real parser
and handler only when SQL testing is enabled. No production package dependency
cycle or new test-only production export is introduced.
