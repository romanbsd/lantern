# Parallel implementation plan: M09-S03a lifecycle holdout measurement

Status: **implemented and locally tested; credentialed provider read pending**.

## Reconciled implementation

The merged slice now includes versioned contracts, deterministic admissibility
and decision policy, a provider-neutral aggregate-results port and HTTP adapter,
PostgreSQL plan/request/snapshot persistence, immutable evidence, scheduled
worker collection, application-scoped commands and routes, golden fixtures, and
real-PostgreSQL integration coverage.

Lantern does not assign recipients or calculate experiment significance. The
configured provider owns assignment and statistical results; Lantern validates
their precommitted identity, windows, aggregate shape, citations, freshness,
sample-ratio health, and allowed downstream use. A `candidate_win` remains
evidence and cannot independently transition an experiment or promote memory.

The capability is not real-service tested until a credentialed provider result
is collected, stored, and independently reconciled.

## Outcome and ownership

Measure lifecycle interventions against an explicit holdout without importing
recipient-level identities into Lantern. Own new `lifecycle-measurement` files
in contracts, core, DB, agent runtime, server routes, and tests. Reserve
migration `0040_lifecycle_holdout_measurement.sql`.

Do not edit social, support, release-train, or attribution-confidence files.
Do not add a home-grown significance engine: ingest normalized aggregate results
from the configured experiment or analytics provider and apply only Lantern's
deterministic admissibility and decision policy.

## Implement the slice

1. Define a versioned measurement plan with application, journey revision,
   eligible-population digest, allocation/holdout percentages, assignment
   method, exposure and conversion windows, primary metric, guardrails, minimum
   sample, data-latency allowance, and stop rule.
2. Persist immutable plan revisions and aggregate snapshots. Store only counts,
   rates, provider calculation/version metadata, time bounds, source evidence
   IDs, and digests; reject user IDs and delivery addresses at the schema edge.
3. Add deterministic validation for scope, current journey revision, allocation
   totals, metric identity, window closure, freshness, coverage, sample-ratio
   mismatch, contradictory sources, and supersession.
4. Produce `inconclusive`, `continue`, `stop_harm`, or `candidate_win` decisions.
   A candidate win must never transition an experiment or promote learning by
   itself; it becomes evidence for the existing experiment decision service.
5. Add an application-scoped read endpoint and a command that ingests one
   provider result through a capability-scoped connection.

## Acceptance evidence

- Golden fixtures reproduce decisions from independent expected results.
- Missing telemetry, late data, SRM, insufficient sample, stale provider
  results, and conflicting snapshots are inconclusive, never wins.
- Cross-application plans, evidence, metrics, and connections are rejected.
- Same request replay is stable; changed payload under the same key conflicts.
- PostgreSQL tests prove concurrent snapshot admission and immutable
  supersession. Logs, evidence, and Mnemon contain no recipient-level data.

Run focused tests, the serialized PostgreSQL suite, production build, and
`./scripts/quality.sh`. Do not claim causal lift until a real provider result is
ingested and independently reconciled.
