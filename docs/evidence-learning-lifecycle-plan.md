# Evidence-to-learning lifecycle slice

Lantern needs an authoritative causal chain between collected evidence and the
learning reused by future agents. This slice makes that chain durable and
application-scoped without adding a scheduler, analytics provider, or external
control-plane dependency.

## Delivered scope

1. Persist observations that reference existing authoritative evidence.
2. Persist opportunities that reference observations in the same application.
3. Persist hypotheses that reference opportunities in the same application.
4. Create draft experiments from hypotheses and enforce the existing experiment
   state machine under a row lock.
5. Require terminal outcomes to include a measured result, confidence,
   stop/continue/scale decision, learning, and at least one authoritative
   evidence record.
6. Make experiment transitions idempotent by application and request ID while
   rejecting request-ID reuse for a different transition.
7. Emit company events and human-attributed audit records for lifecycle writes.
8. Expose the lifecycle through authenticated application-scoped Lantern APIs
   and show its status in the read-only Payload dashboard projection.

## Causal and authority rules

```mermaid
flowchart LR
  evidence[Evidence record] --> observation[Observation]
  observation --> opportunity[Opportunity]
  opportunity --> hypothesis[Hypothesis]
  hypothesis --> experiment[Experiment]
  experiment --> outcome[Measured outcome]
  outcome --> learning[Reusable learning]
  outcome --> evidence
```

Every edge is stored with the application ID in its key and foreign key. A UUID
from another application therefore cannot be used to construct a local causal
chain. PostgreSQL is authoritative; company events, Payload views, semantic
memory, Hindsight, and future OpenSoul tasks are projections or consumers.

An experiment is not allowed to claim a win, loss, or inconclusive result from
model prose alone. A terminal transition must cite an independently stored
evidence record and state the measured value and decision explicitly.

## API surface

All routes require the existing operator session and trusted-origin protection.

| Method | Route                                                                              | Purpose                                                  |
| ------ | ---------------------------------------------------------------------------------- | -------------------------------------------------------- |
| `GET`  | `/api/applications/:applicationId/lifecycle`                                       | Read the complete application lifecycle snapshot         |
| `POST` | `/api/applications/:applicationId/lifecycle/observations`                          | Record an evidence-linked observation                    |
| `POST` | `/api/applications/:applicationId/lifecycle/opportunities`                         | Record an observation-linked opportunity                 |
| `POST` | `/api/applications/:applicationId/lifecycle/hypotheses`                            | Record an opportunity-linked hypothesis                  |
| `POST` | `/api/applications/:applicationId/lifecycle/experiments`                           | Create a draft experiment                                |
| `POST` | `/api/applications/:applicationId/lifecycle/experiments/:experimentId/transitions` | Apply an idempotent state transition or measured outcome |

Validation failures return `400`; missing lifecycle records return `404`; and
invalid references, illegal transitions, or conflicting idempotency reuse
return `409`.

## Verification matrix

| Behavior                             | Executable evidence                        | Independent failure signal                                                  |
| ------------------------------------ | ------------------------------------------ | --------------------------------------------------------------------------- |
| Cross-application links are rejected | Real PostgreSQL lifecycle integration test | Reference an evidence UUID stored only for another application              |
| State transitions are enforced       | Lifecycle integration and HTTP tests       | Attempt `draft → running` instead of the allowed `draft → approved`         |
| Replays are idempotent               | Real PostgreSQL lifecycle integration test | Repeat the same request ID and assert no additional event                   |
| Conflicting replay fails closed      | Real PostgreSQL lifecycle integration test | Reuse a completed request ID for another target status                      |
| Outcomes are evidence-backed         | Contract, HTTP, and PostgreSQL tests       | Omit result/learning/evidence or cite cross-application evidence            |
| Operators remain attributable        | HTTP route tests and audit projection      | Assert the exact session user and request ID passed to the store/audit path |

## Deliberate limits and next work

- This slice is a registry and policy boundary, not an automatic research
  scheduler.
- GA4, PostHog, store reviews, GSC, and other collectors still need adapters
  that create evidence before observations.
- Model agents now propose observations, opportunities, and hypotheses through
  the canonical result contract. The worker resolves local keys to deterministic
  IDs and atomically validates them through this same store. See
  [agent-lifecycle-materialization-plan.md](./agent-lifecycle-materialization-plan.md).
- Payload initially presents lifecycle health and recent learning; richer graph
  exploration and operator authoring can use Lantern commands in a later slice.
- Evidence expiration and hypothesis invalidation need a scheduled reevaluation
  policy.
- Reusable learning can be promoted into persistent memory only through the
  existing evidence-aware memory policy; Hindsight remains a derived index.
