# W03c — Retain confirmed provider mutation receipts

The Payload adapter persists a confirmed mutation before attempting public
delivery. A failed public GET therefore cannot erase the known provider effect.
This receipt is **not** a successful publication event, external-action completion,
public delivery proof, or authority to repeat a mutation.

## Persistence and recovery

- `PayloadMutationReceiptSchema` normalizes application/company/action identity,
  approved request digest, operation, canonical URL, provider document/revision,
  resulting provider status and first observation time. No API credentials or
  raw provider bodies are retained.
- The existing PostgreSQL publication repository writes canonical immutable
  evidence under `payload:mutation_receipt`. A deterministic, UUID-case-normalized
  ID separates it from the final publication evidence. No table or event bus is
  added: canonical evidence insertion emits the existing transactional company
  event. Operational logging occurs after the transaction commits.
- Recording requires a matching persisted action, company, capability, exact
  request/digest, approved digest, trace and run. The evidence lock covers replay
  lookup and insertion. Identical replay preserves the first timestamp; changed
  identity or provider revision refuses rather than rewriting history.
- A confirmed response or authoritative readback is required before persistence.
  Unknown mutation outcomes produce no claimed confirmed receipt. Receipt-write
  failure raises `mutation_receipt_persistence_failed` with reconciliation required,
  preventing automatic mutation replay.
- Restart still reads the provider's current identity and action marker. It does
  not trust a receipt as current state. Later confirmed public delivery produces
  the normal, separate publication event/evidence without a second PATCH.

## Verification boundary

Tests cover failed delivery retaining a receipt without a success event, restart
with a fresh repository/adapter, one-PATCH replay, first-timestamp preservation,
revision/company conflicts, foreign scope, UUID-case retrieval, and ambiguous
mutation/receipt-write failure. PostgreSQL tests inject a late company-event write
fault to prove rollback and use independent connections to race first insertion,
asserting one evidence row and one event.

Task #23 tracks OCR and serialized production build/PostgreSQL/quality acceptance.
See [development validation](development-validation.md) for guarded database use.
No live publication is authorized or proven by these tests. W03 still needs its
independent live drill; delivery readiness remains 1/8 (12.5%), production gates 0/6.
