# Parallel implementation plan: M15-S04a release rollback state machine

## Outcome and ownership

Implement a provider-neutral, deterministic release-train and rollback decision model. Own new release-train contracts/core/store/route files and narrowly extend the release application service. Do not edit lifecycle, social, or support modules; consume delivery-gate evidence read-only.

```mermaid
stateDiagram-v2
  [*] --> Draft
  Draft --> Eligible: artifact + gate + approval
  Eligible --> RollingOut
  RollingOut --> Paused: guardrail breach or uncertainty
  RollingOut --> Completed: reconciled target reached
  Paused --> RollingBack: approved rollback
  RollingBack --> RolledBack: remote state reconciled
```

## Slice

- Define immutable train intent linking application, release artifact, store submission, delivery-gate evidence, rollout stages, guardrails, owner, and rollback criteria.
- Persist versioned state transitions with compare-and-set semantics and one command service.
- Treat stale, missing, expired, cross-application, or non-passing gate evidence as ineligible.
- Model pause and rollback intent now; provider mutation remains behind existing approved external-action adapters.
- Preserve every observation and decision without rewriting earlier evidence.
- Capture guardrail metrics through the train's own guardrail-sample command,
  which refuses a metric the train does not guard and records an attributed,
  untrusted sample. The sources the decision model reads as authorization —
  the delivery gate, the provider lifecycle observation, and the guardrail
  sample — are reserved: the generic evidence endpoint refuses them, so each is
  only ever written by its own producer.
- The guardrail sample's producer is that command, so a cited sample is what
  confirms a guardrail. The record stays honest about itself — the reporter's
  identity, the method they named, and a `human` provenance entry rather than a
  tool revision no tool produced — and every citation is re-checked against the
  record: the application, the train that captured it, the train's artifact,
  the stage's track, the delivered version code, the metric, the value,
  freshness, and the newest sample of that release. A transition re-reads the
  samples its decision cited, so a sample captured since — a breach included —
  supersedes them before the rollout advances or completes. Every cited record
  is judged against the train's freshness window in that same transaction, and
  the clock is read from the database after the rows it locked, so a command
  that queued behind another cannot authorize an advance or a completion on a
  sample, or a provider record, that aged out while it waited. This is how the
  delivery gate already authorizes
  eligibility: a reserved source, written by its own command, read as the
  authorization it records. Attribution is the control, so nobody can report a
  number anonymously, and a number that breaches a guardrail stops the rollout
  whether or not a tool measured it.
- Deferred with the provider mutation: proving each stage's planned rollout
  percentage. The Play submission adapter publishes one release per track and
  reports no rollout fraction, so a stage advance is proven by that release's
  attested provider state plus evidenced guardrails, and the percentage is
  intent. Binding a percentage change to its own approved action needs the
  staged-rollout adapter slice.
- Rollback completion waits on a lifecycle collection this slice must not widen:
  `finish_rollback` reconciles a post-transition observation, the only writer of
  the reserved release-lifecycle record is the Google Play collector, and that
  collector refuses a non-active application (`authorize()` in
  `packages/agent-runtime/src/google-play-release-lifecycle.ts` and
  `observeGooglePlayReleaseLifecycle` in the operator command service). The kill
  switch enforced here stops a transition into `rolling_out` and a stage advance
  within it, so a rollback may be started and recorded while the application is
  paused and then wait.
  Admitting a paused application to lifecycle collection is a lifecycle-slice
  decision; this slice does not weaken the attested-evidence requirement for
  `finish_rollback` to work around it.

## Tests and done

Prove legal/illegal transitions, stale observations, concurrent commands, idempotent retry, cross-application references, cancellation, ambiguous provider state, kill switch, and rollback audit lineage. Run migrations serially, real PostgreSQL concurrency tests, build, and quality. Do not deploy or alter a live store track in this slice.
