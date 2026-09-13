# M09-S02a lifecycle delivery port

Status: **implemented and fixture-tested; real Dittofeed canary pending**.

## Delivered behavior

Lantern now owns the application-scoped intent, journey revision, preview,
approval, idempotency claim, aggregate observations, and audit trail. Dittofeed
owns recipient membership, consent identities, suppression data, addresses, and
device tokens.

```mermaid
flowchart LR
  J[Approved journey revision] --> P[Preview and policy checks]
  P --> X[ExternalAction and approval]
  X --> W[Worker action adapter]
  W --> D[Dittofeed port]
  D --> R[Reconciliation]
  R --> E[(Aggregate evidence)]
```

The implementation includes:

- provider-neutral contracts and deterministic validation;
- durable journey revisions, per-operation command claims, and aggregate
  delivery observations in PostgreSQL;
- preview and proposal routes through `OperatorCommandService`;
- approved `ExternalAction` execution in the worker through the Dittofeed
  adapter, including follow-up observation actions;
- connection health, application lifecycle, kill-switch, revision, audience
  evidence, and schedule-window checks at proposal and execution time;
- bounded error handling, stable idempotency, and get-before-retry treatment of
  ambiguous outcomes.

## Verification and remaining proof

Unit and route suites cover scope isolation, stale revisions and evidence,
disabled or degraded connections, duplicate and conflicting requests,
ambiguous writes, provider failures, kill switches, and `no_data` versus zero.
PostgreSQL suites cover durable claims, observations, and end-to-end proposal
idempotency.

This is not production-proven until a dedicated Dittofeed tenant completes an
approved test-send and small-cohort schedule and Lantern reconciles the remote
state plus aggregate delivery evidence.
