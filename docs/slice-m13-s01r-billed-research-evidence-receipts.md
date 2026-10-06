# M13-S01r — billed research cost-to-evidence receipts

## Scope and authority

Link the existing successfully settled UnifAPI research producer to its actual
projected evidence and observations with an immutable canonical receipt. The
receipt records the call's settled cost once, not once per evidence item. It
does not demonstrate usefulness, business success, provider truth or permission
to dispatch/replay/release funds.

Source inspection after S01q found only two automatic budget producers: Eve
model calls and billed-tool calls; both already classify new costs. Manual
reservations remain unclassified by design. Rather than inventing a producer or
guessing historical purpose, this slice closes the downstream cost-to-evidence
seam for the existing public-read producer.

## Implementation

1. Define strict input and receipt contracts, bounded to the adapter's 20 results.
   Preserve paired evidence/observation IDs and their canonical content digests,
   skipped-result count, outcome digest, run, reservation, settled amount and
   settlement/projection timestamps. A zero-link receipt is valid and visible.
2. Persist one receipt per scoped call plus normalized scoped links with foreign
   keys. Verify successful canonical outcome, matching settled reservation and
   attribution, evidence causation and observation links. Serialize projection
   receipt creation and reject changed replay payloads. Rows are append-only.
3. Record the receipt only after all deterministic evidence/observation writes
   succeed. Partial projection remains recoverable by replaying persisted output,
   never by replaying the provider call. A persistence failure is not success.
4. Hydrate the receipt in the existing API/Payload billed-call diagnostic and
   render its single batch cost and exact scoped IDs/digests. No new mutation UI.

Real production-path testing exposed existing prerequisites: evidence causation
is not necessarily a run ID, identical evidence inserts can race a secondary
unique index, and immediate evidence-link foreign-key checks can block application
cascades. Resolve only scoped run causation into event run IDs (preserving the
actual cause in the event payload), serialize identical evidence writes, and use
opt-in idempotent observation writes. Defer the observation-evidence reference
check to commit without permitting independent evidence deletion. Receipt/link
immutability still refuses independent observation deletion and truncation.

Receipt reads and inserts are batched under the same transaction and locks.
The database guard enforces observation identity/membership plus normalized
scoped foreign keys; TypeScript verifies the canonical observation JSON digest.
PostgreSQL's JSON text serialization is not Lantern's canonical JSON, so the
trigger deliberately does not pretend to recompute that hash. Run-causation
resolution is embedded in the event insert, avoiding a query round-trip per item.
Runtime producer/store source identifiers share a contract constant. The SQL
migration deliberately pins that identifier for this schema version; changing
it requires a reviewed migration, not only a runtime constant edit. Foreign-key
reference columns have supporting indexes. Parent cascades exist for owning
application deletion; immutable guards reject independent parent cleanup.

## Acceptance

Test duplicate and foreign IDs, missing/wrong scope or causation, incompatible
settlement, changed replay content, persistence failure, zero usable results,
single batch cost, immutable rows and application deletion. Exercise the real
projector and PostgreSQL store together, not only a mocked receipt insert. Run
focused tests, serialized PostgreSQL tests, full quality and production builds;
review committed source ranges using configured OCR without provider overrides.

## Operator interpretation

Open an application's Autonomy → billed-call diagnostics. A projection receipt
means the stored successful call's results were converted to the displayed
canonical links at that time. An absent receipt means projection is unverified
or incomplete, not that the provider was never billed. Multiple links share one
call cost; never sum that amount per link. Skipped/zero links still retain cost.
Evidence remains an untrusted source claim, not a validated market fact.

## Next seam

Add another real producer only with a reviewed deterministic capability profile,
canonical cost identity and outcome evidence. Broader external-action cost
links and policy hydration remain open; unknown manual/historical costs continue
to block rolling-spend checks.

## Validation and review evidence

Implemented and locally tested on 2026-10-06/07. Focused contracts, projector,
rendered dashboard, event-correlation refusal and API suites passed. Serialized
PostgreSQL accounting/call-store suites passed all 33 tests; subsequent tests also
verified truncate refusal, independent evidence/observation deletion refusal,
typed invariant errors, both run/tool causation and owning application cascade.
The final full quality run passed 3,535 tests (89 skipped), followed by all 23
recorded-session tests. Coverage: 87.98% lines, 86.75% statements, 85.31%
functions and 80.74% branches. No thresholds or safety guards were relaxed.

One intervening full run overlapped a contracts rebuild and imported an older
cached artifact without the newly shared source constant. That run failed and
is not acceptance evidence. The fresh focused/PostgreSQL and full quality runs
passed with stable rebuilt artifacts. `AGENTS.md` now records that validation
must not overlap source/artifact changes. The final row-type cleanup passed lint
and build and produced byte-identical `lifecycle-store.js` (SHA-256
`5fac5e17aeae104fdf7747426275a4195366492b7c80681b717ca8c8134421e1`).

Committed-range OCR used its configured provider/model without overrides:

- Initial range `43aaa95..16dd700`, session
  `fe718eba-7cd7-49ef-b9b5-d4a229325c09`, was **partial**: 11/13 files completed,
  two failed and two warnings. Its five findings were verified and corrected;
  the partial run was not treated as a clean review.
- Full-file reruns completed the originally timed-out receipt store and
  migration, and reviewed the changed lifecycle, evidence and event helpers.
  Three reruns had round-timeout warnings but no failed items. Findings led to
  batched persistence, explicit shared-interface semantics, typed invariant
  errors, observation membership guards, shared source/link keys, FK indexes,
  cascade documentation and mutually exclusive event correlation inputs.
- Evidence-store review (`21a615af-380b-4ce7-a445-fcce2bada9d6`), event-guard
  correction (`82741336-76fd-4a6d-bb8d-9fb7e2b7346c`), five-file identity/index
  correction (`bab744c2-bd7f-44a4-a484-8780bc728a8a`) and final type-only cleanup
  (`5cd8014a-41ad-45a9-94f1-7bf02ddf489a`) completed without findings or warnings.

Combined manifests cover every selected source file and all later source
corrections; excluded tests and documentation were inspected locally. Final
production server/package, all-eight-Eve-role and Payload builds plus standalone
packaging passed. The disposable PostgreSQL container and its anonymous test
volume were removed; other local services were not changed. This is not
live-provider, browser, Linux VPS or production-proven evidence.
