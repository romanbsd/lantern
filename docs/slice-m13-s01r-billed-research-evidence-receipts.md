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
