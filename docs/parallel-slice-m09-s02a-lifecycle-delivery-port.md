# Parallel implementation plan: M09-S02a lifecycle delivery port

## Outcome and ownership

Implement the provider-neutral lifecycle delivery application service and a Dittofeed adapter without changing social, engineering-gate, or support modules. Own new lifecycle delivery contracts/core/store/route files and narrowly extend `OperatorCommandService`; do not edit Chatwoot, social exports, or delivery gates.

```mermaid
flowchart LR
  A[Approved journey revision] --> S[LifecycleDeliveryService]
  S --> P[Preview and policy]
  P --> X[ExternalAction approval]
  X --> D[Dittofeed adapter]
  D --> R[Remote reconciliation]
  R --> E[(Aggregate delivery evidence)]
```

## Slice

- Define exact create, update, pause, test-send, and small-cohort schedule commands with one application scope and stable idempotency key.
- Keep recipient membership, consent identities, suppression lists, addresses, and device tokens in Dittofeed.
- Bind every mutation to the M09-S01 journey/selection-policy digest and a healthy capability-scoped integration connection.
- Route consequential writes through preview, approval, `ExternalAction`, request/response evidence, and get-before-retry reconciliation.
- Persist aggregate accepted, delivered, failed, unsubscribed, suppressed, and paused observations with provider timestamps and source digests.

## Tests and done

Prove cross-application isolation; disabled/degraded connections; stale approval; changed journey after approval; duplicate and conflicting retries; timeout-after-write reconciliation; provider 429/5xx; no-data versus zero; kill switch; and log/prompt absence of recipient data. Finish with focused tests, serialized real-PostgreSQL tests, production build, and `./scripts/quality.sh`. Do not claim production readiness without a real Dittofeed canary.
