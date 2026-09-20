# Learning promotion and memory quality

M10-S03 turns experiment learning into reusable, application-scoped memory only
after deterministic quality evaluation and an explicit operator command.
PostgreSQL remains authoritative. Mnemon asynchronously indexes the canonical
memory outbox and is always rebuildable.

## Promotion flow

```mermaid
flowchart LR
  E[Terminal experiment] --> H[Hydrate outcome evidence]
  H --> Q[Deterministic quality policy]
  Q -->|rejected| D[Durable rejected decision]
  Q -->|eligible| P[Durable pending promotion]
  P --> M[Retain or supersede canonical memory]
  M --> C[Mark promotion completed]
  M --> O[Memory outbox]
  O --> N[Mnemon projection]
```

`POST /api/applications/:applicationId/learning-promotions` accepts an
experiment, applicability boundary, optional expiry, optional current memory to
supersede, and a caller-generated request ID. `GET` lists recent decisions.

The v1 policy requires:

- a terminal `won`, `lost`, or `inconclusive` experiment;
- a non-empty learning recorded by the lifecycle transition;
- confidence of at least `0.6`;
- at least one immutable outcome-evidence record;
- an expiry that is absent or still in the future.

Rejected evaluations retain explicit reason codes. Eligible promotions create
application-scoped, internal, semantic memory carrying the experiment ID as
causation plus the evidence IDs, confidence, applicability, and expiry.
Company-scoped promotion is deliberately unavailable in this slice.

## Scheduled reevaluation

The worker registers the deterministic
`memory.reevaluate.learning_promotions` capability. Operators attach it to the
existing application-scoped durable scheduler with input such as
`{ "limit": 100 }`; this adds no second timer or control plane.

Each run selects only promoted learnings that need attention. Canonical memory
is invalidated when its validity window expires, cited evidence expires or is
no longer the current active customer-voice record, or another canonical memory
supersedes it.

```mermaid
flowchart LR
  S[Durable application schedule] --> R[Agent run]
  R --> Q[Query authoritative promotion, memory and evidence state]
  Q -->|still current| K[No mutation]
  Q -->|stale| P[Mark invalidation pending]
  P --> I[Invalidate canonical PostgreSQL memory]
  I --> O[Outbox removes Mnemon projection]
  I --> C[Complete promotion invalidation and audit]
```

## Reliability seams

Promotion records become `pending` before the canonical memory write. Their
memory IDs are fixed at that point, so interrupted requests resume without
creating another record. The active-experiment constraint prevents concurrent
promotions of the same result, and conflicting reuse of a request ID fails
closed.

Invalidation similarly moves through `invalidation_pending` before mutating
canonical memory and then becomes `invalidated`. Replaying the same canonical
invalidation reason is idempotent; a conflicting reason fails closed. The audit
event retains promotion, experiment, memory, run, and reason-code lineage.
Recall excludes invalidated and superseded memory while PostgreSQL retains the
history.

## Retrieval-quality measurement

Each production Eve recall now records an application-scoped quality event.
Mnemon supplies candidate IDs and rank signals, while PostgreSQL re-hydrates and
classifies rejected candidates as stale, superseded, or policy-filtered. Raw
recall text is never stored in the telemetry tables; the event retains only a
SHA-256 digest, counts, backend, run/request lineage, and the canonical memory
IDs actually returned to the agent. Cross-application rejected IDs are counted
but not persisted.

Relevance and contradiction cannot be inferred safely from a missing database
row. The authenticated Eve assessment endpoint therefore accepts an explicit
assessment only for memories returned by the cited recall event. A
contradiction must cite current evidence from the same application. Request IDs
are idempotent and one assessment is allowed per recall event.

The Payload learning dashboard reports a rolling 30-day view of recall volume,
assessment coverage, stale/superseded rejection rates, and assessed irrelevant
and contradictory return rates. A `null` rate means there is no denominator;
it is not displayed as a healthy zero.

## Deliberate limits and next work

- Derive contradiction candidates from new outcomes; operators currently name
  memory to supersede explicitly.
- Add agent/evaluator workflows that submit relevance and contradiction
  assessments often enough to make assessed rates representative.
- Add a setup command that installs a recommended reevaluation cadence; the
  generic durable-schedule command currently supplies cadence explicitly.
- Permit portfolio/company promotion only through separately validated abstract
  patterns with all application identifiers and raw facts removed.
- Surface promotion decisions and upcoming expiry in the Payload dashboard.
