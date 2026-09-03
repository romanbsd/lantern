# Agent result materialization slice

This slice turns the model boundary into an enforced workflow rather than an
aspirational schema contract.

## Delivered

- Persist evidence in an application-scoped authoritative store.
- Recall PostgreSQL memory before marketing execution.
- Validate and retain model memory candidates only after policy and evidence
  checks.
- Normalize proposed external actions, hash their exact request, and create
  approval records for non-zero risk.
- Record evidence, memory, and action transitions in a durable company-event
  outbox.
- Preserve completed provider output when cancellation races the result.
- Use database message sequence numbers for progress idempotency.
- Correlate OpenAI retries by run ID and conservatively settle estimated usage
  when the provider omits token usage.
- Reject unknown HTTP capabilities before queueing and remove bootstrap-app host
  environment fallbacks.

## Verification gates

1. Typecheck and lint every workspace package.
2. Unit-test deterministic materialization, policy rejection, cancellation
   races, canonical hashing, and missing provider usage.
3. Apply all migrations to a clean PostgreSQL database and run the gated
   PostgreSQL suites.
4. Build the server and worker images; the shared worker runtime includes
   Python for bounded Growth OS execution.

## Next slice

- Execute only approved actions through capability-specific adapters after a
  final scope, policy, budget, kill-switch, and digest check.
- Project `company_events` and `memory_outbox` to optional transports and
  Mnemon, with retry/dead-letter observability and rebuild tests.
- Add restart-recovery and real pg-boss failure/dead-letter integration tests.
- Add opportunity, hypothesis, decision, outcome, and learning projections over
  the durable evidence/event substrate. Delivered by the authoritative
  evidence-to-learning lifecycle registry and Payload projection.

## Follow-on delivered

- Lease-safe approved-action claiming with final application, control, digest,
  capability, and retry-time checks.
- A capability adapter registry and bounded executor with success, retry,
  terminal failure, and unknown-outcome reconciliation paths.
- Expired execution leases fail safe into reconciliation.
- Lease-safe company-event and memory-outbox projectors with bounded retries and
  durable dead-letter state.
- Payload publication now uses the governed action status/lease vocabulary.

External-action provider adapters remain opt-in. Mnemon is active in the worker
with a configurable semantic endpoint and deterministic keyword/PostgreSQL
fallback; approved actions remain durably queued when their execution adapter
is not configured.
