# PostHog aggregate observation adapter (M10-S01d/e)

Status: implemented and fixture-tested. A credentialed PostHog canary has not yet been run.

Lantern uses PostHog as a **read-only behavioral sensor**. This first slice reads one configured event's daily total-count trend; it does not fetch persons, event rows, sessions, replays, or experiment statistics. GrowthBook remains the experiment-results provider and Lantern remains the authority for evidence, decisions, and learning.

```mermaid
sequenceDiagram
    participant Operator
    participant Run as Lantern run queue
    participant Worker
    participant PH as PostHog Query API
    participant DB as Lantern PostgreSQL
    Operator->>Run: Queue measurement.collect.posthog
    Run->>Worker: Application-scoped run
    Worker->>DB: Validate application connection and read grants
    Worker->>PH: GET /api/projects/{id}/ (verify UTC timezone)
    Worker->>PH: POST /api/projects/{id}/query/ (TrendsQuery, force_blocking)
    PH-->>Worker: Daily aggregate buckets
    Worker->>DB: Atomic aggregate artifact, series, observations, cursor
    Worker-->>Run: Artifact and observation count
```

## Configuration

Create an enabled **application-scoped** integration connection with:

- provider `posthog`, numeric `accountIdentity` (PostHog project ID), capability `measurement.collect.posthog`, and granted scopes `query:read` and `project:read`;
- a secret reference resolving to JSON `{"baseUrl":"https://us.posthog.com","apiKey":"<personal API key>"}`. Use the appropriate regional/self-hosted HTTPS base URL. Keep the key outside the repository.

Queue an application run with capability `measurement.collect.posthog` and input such as:

```json
{
  "connectionId": "<connection UUID>",
  "stream": "activation",
  "event": "onboarding_completed",
  "metric": "onboarding_completions",
  "lookbackDays": 28,
  "freshnessHours": 48,
  "consentCaveat": "Only opted-in product events are counted.",
  "coverageCaveat": "Anonymous or offline events may be missing."
}
```

The generic application run API and run schedules can dispatch this capability. Each run verifies the project ID and UTC reporting timezone before querying the latest _closed UTC days_ using a bounded lookback. Non-UTC projects fail closed until a timezone-aware adapter exists. Recurring schedules re-read recent history as late events arrive. The collector asks PostHog to calculate synchronously (`force_blocking`); it refuses incomplete, multi-series, malformed, duplicate-day, or out-of-window responses. A 512 KiB query response limit and timeout bound the read.

Only a normalized aggregate projection is retained as the artifact. Person/session data, provider SQL, and arbitrary response metadata are discarded. Observations have `identityCoverage=0` and `attributionConfidence=0`: daily event totals are descriptive product signals, **not** causal experiment outcomes. An empty set of buckets leaves the cursor stale with `posthog.no_data`, never a healthy zero. Failed reads record a failed cursor; no observation is ingested.

## D1 retention (M10-S01e)

The same `measurement.collect.posthog` capability also accepts `"returningEvent": "session_started"`. Here `event` is the first-time cohort event and `metric` names the retained-user count, for example `d1_retained_users`. Set `lookbackDays` to at least 2. The query uses PostHog's `RetentionQuery` with a one-day return interval, first-time cohorts, no breakdown, and the same UTC project verification and bounded response. Lantern retains only two counts for each mature cohort day: `<metric>_cohort_size` and `<metric>` (D1 retained). The final cohort day is excluded because its return window has not closed. If no mature cohorts remain, the cursor is stale `posthog.no_data`, never a healthy zero.

Retention has its own `.retention-d1.` cursor stream and normalization revision. Counts remain descriptive (`identityCoverage=0`, `attributionConfidence=0`), not experiment lift. Configure stable event semantics and consent coverage per application; definition changes warrant a new stream. This has fixture and PostgreSQL-path tests, but no credentialed live PostHog canary yet. [PostHog's retention query guidance](https://github.com/PostHog/posthog/blob/master/services/mcp/definitions/prompts/query-retention.md) documents the two event entities and daily cohort intervals.

## Configurable day-N retention (M10-S01f)

Set `retentionDays` to an integer from 1 through 14 alongside `returningEvent` to measure the corresponding closed daily return interval; omitting it keeps D1. `lookbackDays` must exceed `retentionDays`. Lantern requests N+1 cohort values, retains only the initial cohort size and day-N returned count, and discards cohorts whose day-N window is not closed. Each interval has its own `.retention-dN.` stream, metric dimensions, retained role, normalization revision, and cursor watermark. An empty mature set remains `posthog.no_data`, not zero retention. These are aggregate descriptive counts, not attributable lift; validate event semantics and consent per application before scheduling.

## Event-catalog coverage audit (M14-S02b)

If the connection also grants `event_definition:read`, each collection reads bounded,
paginated PostHog event definitions and compares names with the application's
versioned event contract. The aggregate artifact and run output record declared
names that are catalogued and those unseen after a complete catalog read. Only
declared names are retained; unrelated event definitions and person-level data
are discarded. A 20-page cap marks the audit `incomplete` and does not assert
unseen names. Missing scope is `not_authorized`; a failed catalog read is
`unavailable` and is logged without invalidating an otherwise valid trend or
retention measurement. These statuses must not be interpreted as healthy zero.

Catalog presence is not proof that an event fired in the measured window, and
catalog absence is not proof of broken instrumentation: consent, traffic,
pipeline delays, or a newly deployed event may explain it. This is an
instrumentation signal for follow-up, not a causal metric or a funnel.

## Per-event firing coverage (M14-S02c)

Each ordinary trend collection now includes `eventFiring` in its run result and
bounded aggregate artifact. It counts positive buckets and total events for the
declared event and the requested closed UTC day window. An event is `observed`
when any returned bucket is positive, even if other days are missing. It is
`not_observed` only when every expected day has a returned zero bucket. A
partial all-zero response is `incomplete`, and no buckets is `no_data` with a
null total; neither is a healthy zero. `windowComplete`, `measuredDays`, and
`expectedDays` make this distinction inspectable. Retention collection leaves
`eventFiring` null because its cohort counts are not daily event totals.
The existing cursor health still describes whether aggregate buckets were
ingested; `eventFiring.windowComplete` is the separate whole-window signal.

This is descriptive evidence for one configured event per trend run, not proof
that the entire application schema is instrumented or that identity linkage is
adequate. Catalog coverage and firing coverage are independent signals. Neither
is an experiment outcome or funnel conversion rate. Whole-contract audits
still need separate work; [PostHog's current funnel response
type](https://github.com/PostHog/posthog/blob/master/frontend/src/queries/schema/schema-general.ts)
is intentionally loose, so Lantern still needs a real-service response fixture.

## Ordered funnel measurement (M14-S02d)

The same capability accepts `funnelSteps` with one to four additional,
distinct events (two to five ordered steps including `event`). Every step must
be declared in the application's PostHog event schema. Funnel and retention
inputs are mutually exclusive. The worker uses a separate `.funnel-d1` stream
per connection, queries a bounded range of closed UTC cohort days ending two
days before collection, and requests PostHog's one-day ordered `FunnelsQuery`
without breakdowns. The two-day lag allows the final cohort's conversion
window to close; this assumption needs verification in a live canary.

Only a flat, complete, event-identity-matched, nonincreasing step-count
response is accepted. The adapter strips provider person lists and other
unrecognized fields before storing an aggregate artifact. Each step becomes
its own count series and window observation, with event-contract provenance.
An empty/zero first-step cohort stores the artifact and a stale
`posthog.no_cohort` cursor but no zero-valued observations. Identity coverage
and attribution confidence remain zero. This is descriptive conversion
evidence, not causal attribution or a GrowthBook experiment result. The
response shape is fixture-tested, not yet credentialed-service tested.

## Whole-contract instrumentation view (M14-S02e)

`GET /api/applications/:applicationId/posthog-contract-coverage` is an
authenticated, read-only operator view. It compares the application's current
versioned event contract with completed PostHog collection runs for that same
application and exact contract hash. Each event reports catalog presence and
recent full-window firing separately; missing, stale, partial, no-data, and
unmeasured states stay distinct. A catalog-missing/firing-observed contradiction
is flagged instead of silently choosing one signal. A bounded scan of 500
runs reports `truncated` and cannot claim complete coverage when truncated.

The view performs no provider calls. M14-S02f provides an explicit operator
activation path for missing measurements, described below.
Only runs created after this slice include the contract hash in their output,
so older runs cannot prove the current contract. A `covered` result means
recent evidence exists for every declared event, not that every user was
identified or that instrumentation is perfectly complete. A credentialed
PostHog canary remains future work.

## Contract-driven collection schedules (M14-S02f)

The operator Schedules panel can preview and apply managed daily collection
schedules for every event in the application's current PostHog event contract.
Choose an enabled, application-scoped PostHog connection with the collection
capability and `query:read`, `project:read`, and `event_definition:read` grants;
provide a bounded lookback, freshness target, and honest consent and coverage
caveats. Preview lists schedules to create, update, leave unchanged, or disable.
Apply requires explicit confirmation and the preview's desired-plan hash. A
changed contract or collection setting invalidates the preview rather than
silently applying a different desired plan. Concurrent edits to Lantern-managed
schedules are reconciled to the same previewed desired plan; custom schedules
are never changed. The UI retains one request ID across ambiguous retries.

Lantern reconciles only schedules marked as its own PostHog-contract schedules.
It never deletes an operator schedule. Removing an event from the contract
disables its managed schedule; adding an event creates one. Each daily UTC run
revalidates the event contract and connection, reads only aggregate counts, and
uses the existing durable schedule/run path. Credentials remain in the
connection's secret reference, never in the schedule template. Reconciliation
and resulting schedule IDs are audited. The coverage view selects the latest
completed run per contract event (plus the newest catalog audit), so frequent
runs for one event cannot hide another event behind a global limit. These are
fixture and PostgreSQL-path guarantees, not a live PostHog canary.

### Ordered-funnel schedules (M14-S02g)

The optional `funnels` array in the versioned application PostHog event contract declares named ordered funnels. Each funnel has a stable key and two to five distinct steps, all of which must appear in `events`. For example:

```json
{
  "version": "spore-events-v2",
  "events": ["onboarding_started", "onboarding_completed"],
  "funnels": [
    {
      "key": "onboarding",
      "steps": ["onboarding_started", "onboarding_completed"]
    }
  ]
}
```

The same operator preview/confirmation reconciles one daily managed schedule per event and per declared funnel. Removed funnels are disabled, never deleted; custom schedules remain untouched. Each funnel run reloads the current contract and refuses a removed or reordered definition before any provider call. Funnel observations use their own stream and remain aggregate descriptive signals with zero identity coverage and attribution confidence. This does not establish user-level journey coverage or a causal experiment outcome. Tested with fixtures and PostgreSQL; a credentialed funnel canary remains pending.

## Application event contract (M14-S02a)

Before scheduling `measurement.collect.posthog`, set `configuration.analytics.posthogEventSchema` for the application, for example:

```json
{
  "version": "spore-events-v1",
  "events": ["onboarding_completed", "session_started"]
}
```

The collector reloads the application configuration for each run and refuses an unconfigured or undeclared `event`, `returningEvent`, or any `funnelSteps` before calling PostHog. This is an application-scoped authorization and provenance contract, not proof that the events are actually instrumented: zero rows remain `posthog.no_data`. The saved aggregate and cursor include the version and canonical SHA-256 of the event contract, so edits under a reused version remain distinguishable. The legacy YAML analytics policies govern source-event privacy and normalization; the application configuration controls which provider event names this collection capability may query. Keep them aligned when onboarding an application. Credentialed funnel response validation and actual instrumentation-coverage evidence remain separate work.

## Remaining work

- Credentialed real-service canary for cloud and self-hosted PostHog, including a missing-data window and API rate-limit behavior.
- Broader configurable aggregate funnels/cohorts, measured instrumentation coverage, and a product-analytics dashboard (M14-S02). Keep individual identities and raw health data outside prompts and memory.
- Dedicated PostHog timeout/rate-limit controls if portfolio scale warrants them. This first slice shares the worker's bounded analytics timeout.

Provider API references: [PostHog product analytics query API](https://posthog.com/docs/product-analytics/surfaces/api) and [private API/authentication](https://posthog.com/docs/api).
