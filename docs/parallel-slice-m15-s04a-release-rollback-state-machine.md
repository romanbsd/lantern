# M15-S04a release rollback state machine

Status: **implemented and PostgreSQL concurrency-tested; rollout actuator
pending**.

## Delivered behavior

Lantern now has a provider-neutral, deterministic release-train decision model.
It links an immutable application-scoped intent to a release artifact, store
submission action, delivery-gate evidence, rollout stages, guardrails, owner,
and rollback criteria.

```mermaid
stateDiagram-v2
  [*] --> Draft
  Draft --> Eligible: current artifact, gate, and approval
  Eligible --> RollingOut
  RollingOut --> Paused: breach or uncertainty
  RollingOut --> Completed: reconciled final stage
  Paused --> RollingBack: approved rollback authorization
  RollingBack --> RolledBack: attested provider state
```

All commands use versioned compare-and-set transitions and replay-safe request
IDs. Eligibility and subsequent transitions re-read authoritative artifact,
approval, gate, provider, and guardrail records under transaction locks. Missing,
stale, superseded, tied, future-dated, cross-application, or non-passing evidence
cannot authorize a transition. Kill switches prevent entry into or advancement
of rollout while still permitting a recorded pause and rollback intent.

Guardrail samples are admitted through their own command, tied to the train,
artifact, track, version, metric, reporter, method, and freshness window. The
generic evidence endpoint cannot forge reserved release-decision evidence.
Rollback authorization is minted as an approval-gated, deliberately
undispatchable external action and is atomically pinned to the transition that
consumes it.

## Explicit seams

- This slice records rollout percentage intent but does not mutate a provider's
  staged-rollout percentage. A later actuator must bind each percentage change
  to its own preview, approval, external action, and reconciliation evidence.
- `finish_rollback` requires a post-transition provider lifecycle observation.
  The existing Google Play collector currently authorizes only active
  applications, so collecting while an application is paused is a separate,
  narrow policy decision; the release train does not weaken attestation to work
  around it.

## Verification

Unit, route, and serialized PostgreSQL suites cover legal and illegal
transitions, optimistic concurrency, request replay, application isolation,
stale and superseded observations, kill switches, rollback approval lineage,
and concurrent authorization attempts. The slice performs no live store
mutation and must not be described as production-proven.
