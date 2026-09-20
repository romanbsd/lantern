# Learning promotion and memory quality

This slice implements the first half of M10-S03: an experiment learning becomes
reusable memory only after deterministic quality evaluation and an explicit,
application-scoped operator command. PostgreSQL remains authoritative; Mnemon
indexes the resulting memory outbox asynchronously and is always rebuildable.

## Implemented flow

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
supersede, and caller-generated request ID. `GET` lists the latest decisions.

The v1 policy requires:

- a terminal `won`, `lost`, or `inconclusive` experiment;
- a non-empty learning recorded by the lifecycle transition;
- confidence of at least `0.6`;
- at least one immutable outcome-evidence record;
- an expiry that is either absent or still in the future.

Rejected evaluations are retained with explicit reason codes. Eligible
promotions create application-scoped, internal, semantic memory carrying the
experiment ID as causation, the complete evidence IDs, confidence,
applicability, and expiry. Company-scoped promotion is deliberately impossible
in this slice.

## Reliability and seams

The promotion table records `pending` before writing memory. Its memory ID is
fixed in that pending record, so an interrupted request can resume without
creating a second canonical memory. The active-experiment constraint prevents
two requests from racing to promote the same result. Request-ID reuse with
different content fails closed.

Supersession reuses the canonical memory service, which verifies that the
previous record is current and belongs to the same company/application. Recall
already excludes invalidated and superseded rows, while their audit lineage is
retained.

## Deliberate limits and next work

- Add a scheduled reevaluator that rejects or invalidates expired, contradicted,
  or evidence-superseded learnings.
- Add contradiction candidates from new outcomes; an operator currently names
  the memory being superseded explicitly.
- Add memory-quality measurements for irrelevant retrieval, stale retrieval,
  contradiction rate, and superseded-memory retrieval.
- Permit portfolio/company promotion only through separately validated abstract
  patterns with all application identifiers and raw facts removed.
- Surface promotion decisions and upcoming expiry in the Payload learning
  dashboard.
