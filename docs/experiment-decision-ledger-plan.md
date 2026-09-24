# M10-S01a — Experiment decision ledger

Status: implemented, with accepted-decision materialization and authenticated
Payload operator controls now delivered. Automatic decision scheduling and
remaining provider work remain future work.

## Purpose

Lantern already admits provider-neutral lifecycle measurement snapshots and
derives `inconclusive`, `continue`, `stop_harm`, or `candidate_win` verdicts.
Those verdicts are evidence, not authority to mutate an experiment. This slice
adds the missing boundary between measurement and action:

1. an operator binds one canonical Lantern experiment to one precommitted
   lifecycle measurement plan;
2. a requested `stop`, `continue`, or `scale` action cites one admitted
   measurement evidence record;
3. deterministic policy accepts or refuses the request; and
4. both accepted and refused decisions are retained with their full lineage.

No model, prompt, provider adapter, or dashboard route can bypass this policy.

```mermaid
flowchart LR
  E[Canonical experiment] --> B[Immutable measurement binding]
  P[Precommitted measurement plan] --> B
  S[Admitted provider snapshot] --> V[Measurement verdict]
  V --> D[Experiment decision policy]
  B --> D
  R[Operator decision request] --> D
  D --> L[(Experiment decision ledger)]
  L --> M[Accepted-decision materializer]
  M --> T[Experiment lifecycle transition]
```

## Contract and policy

The shared contracts define the binding request, binding record, decision
request, policy result, and persisted decision. Every identifier is explicitly
application-scoped at the service and storage seams.

The policy is versioned as `1.0.0` and has deliberately narrow authority:

| Requested action | Accepted only when                                                                                                  |
| ---------------- | ------------------------------------------------------------------------------------------------------------------- |
| `scale`          | experiment is active; snapshot is fresh, admissible, `candidate_win`, and authorizes `experiment_decision_evidence` |
| `continue`       | experiment is active; snapshot is fresh, admissible, and its verdict is `continue`                                  |
| `stop`           | experiment is active; the cited snapshot belongs to the binding                                                     |

`stop` ignores snapshot age because stopping is the safe action. It does not
claim that the measurement proved harm, mark the experiment won/lost, or create
a learning. Inactive experiments are always refused. Policy refusals are stored
rather than converted to transport errors, making attempted unsafe decisions
auditable.

Snapshot freshness defaults to 168 hours and is configurable with
`LANTERN_EXPERIMENT_DECISION_MAX_AGE_HOURS` (integer `1..8760`). The chosen
value is copied into every ledger record so later policy changes cannot rewrite
the historical decision.

## Authoritative storage

Migration `0046_experiment_decision_ledger.sql` adds:

- `experiment_measurement_bindings`: immutable, one-to-one experiment/plan
  association with request digest and actor;
- `experiment_decisions`: append-only decision records with experiment,
  binding, snapshot, evidence, request, policy, actor, and measurement lineage.

Composite foreign keys prevent cross-application references. A request ID is
bound to one canonical request digest. One experiment/snapshot pair can produce
only one decision. PostgreSQL advisory locks serialize competing binding and
snapshot decisions before the uniqueness constraints are reached.

The ledger stores the complete validated contract document and mirrors its
identity/action/verdict columns under a database check. Reads rehydrate through
the shared Zod schema instead of trusting unvalidated JSON.

## Service and HTTP API

All writes pass through `ExperimentDecisionService`; routes only parse scoped
identifiers and relay the authenticated operator.

- `POST /api/applications/:applicationId/lifecycle/experiments/:experimentId/measurement-binding`
- `POST /api/applications/:applicationId/lifecycle/experiments/:experimentId/decisions`
- `GET /api/applications/:applicationId/lifecycle/experiments/:experimentId/decisions`

The service resolves the binding and admitted measurement from authoritative
PostgreSQL state, validates plan lineage, evaluates policy, and then persists
the result. It logs identifiers, action, verdict, refusal codes, and replay
state, but not free-text rationale or provider content.

## Seams and compromises

- The existing lifecycle measurement evaluator remains the only component that
  interprets provider aggregates. This slice does not duplicate statistics.
- Binding is explicit because the provider-side experiment identity in a
  measurement plan is not the canonical Lantern experiment ID.
- This ledger deliberately does not transition `experiments.status` or write an
  outcome. Separating the decision from its effect keeps intent, policy verdict,
  and resulting state independently auditable.
- The first UI surface may display ledger records, but UI state is never the
  source of truth.
- Provider-specific GrowthBook/PostHog collectors are outside this slice. They
  must continue to normalize into admitted evidence rather than write this
  ledger directly.

## Verification and delivered follow-on

Behavior tests cover accepted and refused actions, stale/future evidence,
inactive experiments, safe stopping, cross-plan rejection, HTTP validation, and
lineage persistence. Migration/application and repository quality gates verify
the PostgreSQL schema and production wiring.

M10-S01b delivered the idempotent materializer: an accepted ledger row becomes
an explicit experiment lifecycle transition and outcome evidence while
preserving the decision ID as causation. Commit `1add604e` subsequently exposed
measurement binding, decision recording, and explicit materialization through
the authenticated Payload Learning workspace. These controls relay to the same
authoritative services; they do not evaluate provider results or mutate
PostgreSQL directly.

Automatic evaluation scheduling, credentialed provider exercises, and the
separate `won → scaled` rollout decision remain outside this slice.
