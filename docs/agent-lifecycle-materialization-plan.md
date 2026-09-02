# Agent lifecycle materialization slice

This slice connects structured agent research to Lantern's authoritative
evidence-to-learning registry. The model may propose a bounded causal chain;
Lantern validates, identifies, and persists it. The model still cannot create
an experiment, approve work, or declare an outcome.

## Delivered scope

1. Extend the canonical `AgentResult` schema with observation, opportunity, and
   hypothesis candidates linked by stable local keys.
2. Resolve those keys to deterministic run-scoped UUIDs in the worker.
3. Reject duplicate keys, broken references, invalid records, and evidence IDs
   outside the run's application before retaining memory or proposing actions.
4. Claim each run's lifecycle materialization once and write the complete
   causal chain in one PostgreSQL transaction.
5. Persist the result digest, OpenAI response ID, model, run ID, and exact
   materialized IDs as provenance and replay evidence.
6. Emit run-linked company events for each materialized record.
7. Return materialized counts in the existing durable run progress stream.

## Authority flow

```mermaid
sequenceDiagram
  participant M as Structured model
  participant W as Lantern worker
  participant P as Deterministic processor
  participant D as PostgreSQL
  participant O as Payload operator

  M-->>W: AgentResult with local-key candidates
  W->>P: Validate canonical schema
  P->>P: Resolve keys to run-scoped UUIDs
  P->>D: Claim run + verify evidence + write chain
  D-->>P: Materialized IDs or exact replay
  P->>D: Retain governed memory + propose governed actions
  W->>D: Persist progress counts and completed run output
  O->>D: Read lifecycle through Payload projection
```

The database claim and all observation/opportunity/hypothesis writes share one
transaction. Missing evidence therefore rolls back both the records and the
claim. A retry with the same digest returns the stored report; a different
digest for the same run fails closed.

## Contract shape

Candidates use short local keys so a model never invents authoritative UUID
relationships. Lantern derives the IDs from `run ID + entity kind + key`.

```json
{
  "lifecycleCandidates": {
    "observations": [
      {
        "key": "activation_decline",
        "sourceType": "ga4",
        "statement": "Activation declined in the measured cohort.",
        "evidenceIds": ["55555555-5555-4555-8555-555555555555"],
        "confidence": 0.91
      }
    ],
    "opportunities": [
      {
        "key": "onboarding_clarity",
        "observationKeys": ["activation_decline"],
        "audience": "new users",
        "topic": "onboarding clarity",
        "whyNow": "Activation is below target.",
        "productConnection": "The first-run flow controls activation.",
        "suggestedHypothesis": "A shorter flow improves activation.",
        "estimatedHalfLifeDays": 30,
        "confidence": 0.82,
        "risk": "low"
      }
    ],
    "hypotheses": []
  }
}
```

Empty arrays are valid. A partial chain may end after observations or
opportunities, but every supplied child must reference a parent in the same
result.

## Verification matrix

| Behavior                                         | Executable evidence                   | Discriminating failure                                                       |
| ------------------------------------------------ | ------------------------------------- | ---------------------------------------------------------------------------- |
| Local keys become one causal chain               | Agent result processor unit test      | Reference an unknown observation key and assert zero side effects            |
| Evidence and application scope are authoritative | PostgreSQL lifecycle integration test | Cite a missing evidence UUID and assert the claim and records both roll back |
| Replays converge                                 | PostgreSQL lifecycle integration test | Submit the same run and digest twice and assert one claim and three events   |
| Conflicting output fails closed                  | PostgreSQL lifecycle integration test | Change the digest for an already materialized run                            |
| The model has no outcome authority               | Canonical `AgentResult` schema        | No experiment or outcome candidate exists in the model boundary              |

## Next work

- Add GA4, GSC, PostHog, store-review, and web collectors that create
  authoritative evidence before research runs.
- Add operator commands for accepting or editing a hypothesis into a draft
  experiment; this must remain a Lantern policy decision.
- Add scheduled evidence-expiration and hypothesis-reevaluation jobs.
- Add measurement collectors that propose evidence-backed terminal experiment
  transitions without allowing model prose to stand in for measurements.
