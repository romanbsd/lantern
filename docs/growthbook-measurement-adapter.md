# M10-S01c — Native GrowthBook measurement adapter

## Outcome

Lantern can read the latest undimensioned result for a two-arm GrowthBook
experiment through GrowthBook's official REST API and feed it through the
existing lifecycle-measurement evidence, admission, decision, and
materialization path. GrowthBook remains the statistics authority. Lantern
normalizes the result and enforces the plan it committed before the look.

```mermaid
sequenceDiagram
  participant W as Lantern worker
  participant G as GrowthBook REST API
  participant E as Evidence + measurement admission
  participant D as Decision ledger

  W->>G: GET /api/v1/experiments/{id}/results
  G-->>W: Experiment config + pinned result snapshot
  W->>W: Validate experiment, phase, arms, metrics, windows, SRM
  W->>E: Normalized provider export + readout attestation
  E->>E: Apply Lantern freshness, sample, guardrail, look policy
  E-->>D: Admissible snapshot available for stop/continue/scale
```

The adapter does not evaluate flags at request time, run warehouse queries,
change GrowthBook configuration, or replace Lantern's deterministic decision
policy.

## Connection

Create an application-scoped integration connection with:

- `provider`: `growthbook`
- `capabilities`: `lifecycle.measurement.result`
- `grantedScopes`: `lifecycle.measurement.write`
- `accountIdentity`: GrowthBook's internal experiment ID, not its display name
  or tracking key
- `manifestRevision`: `growthbook@2026.09.20`
- `secretRef`: an application-specific environment/file secret

The resolved secret is JSON:

```json
{
  "baseUrl": "https://api.growthbook.io",
  "apiKey": "replace-me",
  "holdoutVariationId": "var_control",
  "treatmentVariationId": "var_treatment",
  "metricMappings": {
    "purchase_rate": "met_purchase",
    "refund_rate": "met_refund"
  },
  "calculationVersion": "5.0.1",
  "confidenceLevel": 0.95,
  "srmThreshold": 0.001,
  "frequentistMethod": "two_proportion_z_test"
}
```

`calculationVersion` is the deployed GrowthBook version that produced the
statistics, not Lantern's adapter version. `confidenceLevel` must match both
GrowthBook's project/organization setting and Lantern's committed plan; the
official result response does not repeat that setting. `srmThreshold` likewise
pins GrowthBook's project/organization SRM setting (`0.001`–`0.01`) so a
provider warning cannot be silently reinterpreted under an adapter default. Use
`welch_t_test` for continuous metrics and `two_proportion_z_test` only when the
GrowthBook metric is a proportion. The API key needs read access to the
experiment's project only.

## Admission boundary

The adapter fails closed unless all of the following hold:

- the returned experiment ID, snapshot experiment ID, and tracking key agree;
- the snapshot covers exactly the precommitted exposure window;
- the primary metric declares an explicit conversion window equal to the
  precommitted plan;
- the result is undimensioned and contains exactly the configured treatment and
  holdout arms;
- phase traffic weights cover those two arms, total one, and match the
  precommitted treatment/holdout allocation;
- every primary and guardrail metric has one successful analysis for the
  configured statistics engine;
- GrowthBook's SRM p-value is at least the pinned threshold;
- frequentist p-value and interval significance agree; and
- relative results have a non-zero holdout baseline so their interval can be
  converted into Lantern's absolute-effect units.

GrowthBook exposes analyzed users but not a separate pre-exposure assignment
count in this endpoint. Lantern therefore records `assigned == exposed` and
does not claim assignment telemetry it did not receive. A native provider stop
rule is also unavailable, so `stopRuleSatisfied` is retained as `null`; it has
no decision authority in Lantern.

The assignment digest is derived from GrowthBook's experiment ID, tracking
key, hashing configuration, variation identities, phase seed, allocation,
namespace, targeting, prerequisites, and saved-group targeting. Plan creation
must use the same exported `growthBookAssignmentConfigurationSha256` helper so
any provider-side change causes admission to fail rather than silently
measuring a different assignment.

## Verification and remaining work

Adapter tests cover successful normalization, authorization request shape,
period mismatch, SRM refusal, contradictory frequentist statistics, malformed
credentials, and response-size limits. Existing lifecycle collection tests
cover evidence/attestation creation and deterministic admission.

This slice does not yet provide a UI/command that imports GrowthBook assignment
configuration into a new plan. It also does not implement GrowthBook flag
mutations or PostHog funnel/retention/session observations. Those are separate
M10 slices so provider mutation authority and observation ownership remain
explicit.
