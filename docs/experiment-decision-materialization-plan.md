# M10-S01b — Accepted experiment decision materialization

Status: implemented and exposed through authenticated Payload operator
controls; [scheduled evaluation](slice-m10-s01-scheduled-evaluation.md) records
decisions without automatic materialization. Provider proof and the separate
`won → scaled` rollout action remain future work.

## Purpose

M10-S01a made provider measurement an immutable input to a deterministic
decision ledger, but intentionally left accepted decisions unapplied. This
slice closes that internal loop without giving provider data or the dashboard
authority over canonical experiment state.

```mermaid
flowchart LR
  D[(Accepted decision)] --> M[Materialization service]
  R[Idempotent operator request] --> M
  M -->|stop| X[retired]
  M -->|continue from insufficient data| A[running]
  M -->|continue while running| N[recorded no-change effect]
  M -->|scale candidate| W[won outcome]
  W -. later explicit action .-> S[scaled]
  M --> E[(Immutable materialization effect)]
```

## Deterministic effects

The materializer consumes an existing ledger row; it never reruns the
statistical evaluator and never accepts a caller-supplied lifecycle outcome.
For a scale effect it hydrates the immutable admitted snapshot only to carry
its already-recorded effect and confidence into the canonical outcome.

| Accepted action                     | Canonical effect                                                                                |
| ----------------------------------- | ----------------------------------------------------------------------------------------------- |
| `stop`                              | transition an active experiment to `retired`; do not claim loss or harm                         |
| `continue` from `insufficient_data` | transition back to `running`                                                                    |
| `continue` while `running`          | record a deliberate `no_change` effect                                                          |
| `scale`                             | transition to `won`, retaining the admitted measurement evidence and provider effect/confidence |

`scale` does not jump directly to `scaled`. Winning an experiment and rolling
the winner out are separate decisions with different operational risk. The
existing `won → scaled` transition remains the explicit rollout boundary.

Refused decisions cannot be materialized. A safe stop remains safe even when
the cited snapshot was stale: retirement records the operational choice but
does not rewrite the experiment as a measured loss.

## Idempotency and recovery

The endpoint accepts no caller-selected operation identity. Every materialization
uses the immutable decision ID as both its effect request ID and lifecycle
request ID. The lifecycle store already returns the original transition for a
replayed request, so a crash after the transition but before effect persistence
can be reconciled without applying the transition twice.

Migration `0047_experiment_decision_materializations.sql` records one effect
per application-scoped decision. It retains the initiating request digest,
decision causation, lifecycle request ID, actor, prior/resulting status, and
whether the effect changed lifecycle state. PostgreSQL constraints prevent
cross-application references and duplicate effects.

```mermaid
sequenceDiagram
  participant O as Operator/Payload
  participant S as Materialization service
  participant L as Lifecycle store
  participant E as Effect ledger
  O->>S: materialize(decisionId)
  S->>S: require accepted decision
  S->>L: transition(requestId = decisionId)
  L-->>S: transitioned or deterministic replay
  S->>E: record effect
  E-->>S: inserted or replayed
  S-->>O: authoritative materialization
```

## API and dashboard

- `POST /api/applications/:applicationId/lifecycle/experiments/:experimentId/decisions/:decisionId/materializations`
- `GET /api/applications/:applicationId/lifecycle/experiments/:experimentId/decision-materializations`

Payload shows the resulting status change beside each decision, calls out
accepted decisions that have not yet been materialized, and requires an
explicit confirmation before relaying materialization through the signed
operator command boundary. The same Learning workspace can bind an experiment
to a measurement plan and record a `stop`, `continue`, or `scale` decision
against admitted measurement evidence. PostgreSQL remains the source of truth;
Payload does not infer an effect from the decision verdict.

## Verification boundary

Contract tests cover effect consistency. Service tests cover scale-to-win,
safe stop, no-change continuation, refusal, lineage, and lifecycle request
causation. Route tests prove authenticated actor relay and application/
experiment/decision scoping. Migration tests verify the exactly-once and
composite-foreign-key constraints; real-PostgreSQL migration and lifecycle
suites exercise the production schema and transition store.

Commit `1add604e` adds RTL/component coverage for measurement binding and
confirmed materialization plus dashboard-store tests for the
application-scoped read model. Direct UI coverage of decision recording, a
credentialed provider-to-decision browser exercise, and production deployment
proof have not yet been completed.
