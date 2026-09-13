# Parallel implementation plan: M10-S02a attribution confidence evaluator

Status: **ready for parallel implementation**.

## Outcome and ownership

Add a provider-neutral, deterministic evaluator that grades whether an action
and outcome are sufficiently attributable for decisions, learning promotion,
or increased autonomy. Own new `attribution-confidence` contracts, core, store,
route, and test files. Reserve migration
`0042_attribution_confidence_assessments.sql`.

Do not edit lifecycle measurement, social listening, repository adapters,
budgets, or autonomy policy. This slice emits an assessment; later services
consume it.

## Implement the slice

1. Define versioned inputs for action/exposure evidence, outcome evidence,
   attribution window, identity/measurement coverage, baseline, contamination,
   competing interventions, data freshness, and provider methodology.
2. Preserve multiple conflicting source claims. Never coerce `no_data`, unknown
   coverage, unsupported joins, or observed zero into equivalent states.
3. Compute a deterministic grade (`unusable`, `weak`, `moderate`, `strong`)
   plus machine-readable reasons and maximum authorized uses. Do not estimate a
   causal effect or replace GrowthBook/provider statistics.
4. Persist immutable, application-scoped assessments with evaluator version,
   canonical input digest, cited evidence IDs, and supersession links.
5. Expose read and evaluate commands without wiring the grade into spend or
   autonomy yet. Shared exports and route registration remain an integration
   pass responsibility.

## Acceptance evidence

- Golden fixtures cover clean randomized exposure, weak identity coverage,
  overlapping campaigns, delayed outcomes, contradictory providers, and
  missing data.
- Every citation rehydrates to a current policy-authorized record in the same
  application; raw identifiers are rejected.
- Weak or unusable assessments cannot authorize promotion in the contract.
- Retries are idempotent and changed requests conflict; concurrent assessments
  retain a deterministic current record without deleting history.
- PostgreSQL scope tests and prompt/log leakage tests pass.

Run focused tests, serialized PostgreSQL tests, production build, and
`./scripts/quality.sh`.
