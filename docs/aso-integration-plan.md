# ASO capability integration plan

## Decision

Lantern owns the ASO reasoning and learning loop. External projects supply
replaceable knowledge, sensors, or actuators.

| Component      | Lantern role                                             | Authority                                 | Adoption                                                             |
| -------------- | -------------------------------------------------------- | ----------------------------------------- | -------------------------------------------------------------------- |
| ASO Skills     | Strategy knowledge and operating procedures              | No runtime state or provider authority    | Import a reviewed subset from the pinned submodule                   |
| app-market-mcp | Public Apple market-intelligence sensor                  | Read-only source claims                   | Adopt now through a pinned MCP adapter                               |
| ASO Connect    | Apple listing/rank sensor and App Store Connect actuator | Read access plus narrowly approved writes | Adopt through separate read and write grants                         |
| AppTweak       | Complementary paid keyword metrics                       | Read-only source claims                   | Keep the implemented bounded adapter                                 |
| ASO Copilot    | Algorithm donor or temporary read-only aid               | Never authoritative                       | Mine selectively; retire any temporary deployment as Lantern matures |
| AppAgent       | Product and implementation reference                     | None                                      | Do not deploy as a core Lantern component                            |

The supplied research described ASO Connect as MIT in one table. Its current
upstream repository declares AGPL-3.0. Lantern must therefore keep it behind a
process/MCP boundary and must not copy its implementation without a separate
licensing decision. app-market-mcp, ASO Copilot, and ASO Skills currently
declare MIT; AppAgent declares AGPL-3.0.

## Keep one ASO authority

Lantern PostgreSQL remains authoritative for:

- application store identities;
- immutable provider evidence and normalized observations;
- historical keyword, competitor, studio, chart, and listing snapshots;
- opportunities, hypotheses, decisions, experiments, and approvals;
- exact listing proposals and resulting-state reconciliation;
- attributable outcomes, learnings, and subsequent decisions.

External history is disposable. Do not depend on app-market-mcp JSON
watchlists, ASO Connect SQLite state, or an ASO Copilot PostgreSQL database.
Normalize their outputs into application-scoped Lantern contracts before
production code consumes them.

```mermaid
flowchart LR
    skills[ASO Skills<br/>how to reason] --> agents[Research and ASO agents]
    market[app-market-mcp<br/>public Apple market] --> normalize[Lantern normalization]
    paid[AppTweak<br/>paid keyword metrics] --> normalize
    connect[ASO Connect<br/>Apple reads and writes] --> normalize
    normalize --> evidence[(Evidence and observations<br/>Lantern PostgreSQL)]
    evidence --> agents
    agents --> decision[Opportunity -> Hypothesis -> Decision]
    decision --> approval[Exact-diff approval]
    approval -->|approved mutation only| connect
    connect --> reconcile[Resulting-state snapshot]
    reconcile --> outcome[Store metrics + PostHog + experiments]
    outcome --> learning[Outcome -> Learning -> next decision]
    learning --> agents
```

## Treat provider output honestly

app-market-mcp currently uses Apple's public Search/Lookup and Marketing Tools
RSS endpoints. Its market primitives are useful but bounded:

- it is Apple-only today; Google Play is a roadmap item;
- search-derived ranks cover at most the first 200 results;
- storefront is part of every observation's identity;
- paced public endpoints make multi-keyword matrices relatively slow;
- `not_observed` means absent from the bounded result set, not absent globally;
- screenshot results are URL provenance, not retained artifact bytes;
- market concentration and studio summaries are derived source claims.

Google Play continues through Lantern's pinned Google Play MCP and native
comparison adapters. Review text is privacy-sensitive input and must be
redacted or transformed before durable evidence or memory retention.

## Normalize market evidence

Add strict, versioned content contracts instead of promoting raw MCP responses
into the domain.

| Evidence kind               | Required normalized content                                                                                                         | Main consumers                             |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------ |
| `app_store_market_map`      | Storefront, query/category, result limit, apps, studios, concentration, free/paid mix, median age, observed time, source revision   | Product Research, Market/Growth Analyst    |
| `app_store_keyword_matrix`  | Storefront, keywords, focal and competitor store IDs, observed rank or `not_observed`, result limit, observed time, source revision | Market/Growth Analyst, ASO Release Manager |
| `app_store_studio_activity` | Storefront, studio identity, portfolio snapshot, releases/updates, observation window, source revision                              | Product Research                           |
| `app_store_rank_snapshot`   | Storefront, keyword, store ID, rank or `not_observed`, coverage limit, listing revision, observed time                              | ASO measurement and outcome attribution    |
| `app_store_public_profile`  | Store identity, public metadata, ratings, screenshot URLs, version/source metadata, observed time                                   | Research and listing comparison            |

Every record includes immutable provenance, collection parameters,
adapter/upstream revision, and explicit application scope. Corrections create
new evidence. Provider-local watchlist IDs never become canonical identifiers.

Example keyword-matrix evidence:

```json
{
  "kind": "app_store_keyword_matrix",
  "schemaVersion": "1.0.0",
  "epistemicStatus": "source_claim",
  "applicationId": "018f0cc7-87c9-7e4a-b68d-169e0ae1bf13",
  "storefront": "US",
  "coverageLimit": 200,
  "keywords": ["mushroom growing", "grow mushrooms"],
  "apps": ["6449703684", "1234567890"],
  "cells": [
    {
      "keyword": "mushroom growing",
      "storeId": "6449703684",
      "rank": 14,
      "status": "observed"
    }
  ],
  "observedAt": "2026-09-08T00:00:00Z"
}
```

## Run recurring market jobs

Use application-scoped Lantern run templates, not hidden cron state inside an
MCP tool.

| Run template                    | Suggested cadence                         | Output                                      |
| ------------------------------- | ----------------------------------------- | ------------------------------------------- |
| `weekly_market_scan`            | Weekly                                    | Market-map and concentration evidence       |
| `competitor_set_refresh`        | Monthly or after material change          | Proposed competitor-set revision            |
| `keyword_landscape_scan`        | Weekly                                    | Keyword matrix and share-of-search evidence |
| `studio_activity_scan`          | Weekly                                    | Publisher portfolio and release evidence    |
| `market_concentration_scan`     | Monthly                                   | Category/query concentration trend          |
| `pre_release_keyword_snapshot`  | Before an approved listing/release change | Declared baseline checkpoint                |
| `post_release_keyword_snapshot` | At declared post-change intervals         | Comparable outcome checkpoints              |

Schedules, last success, coverage, failures, and retry state live in Lantern
PostgreSQL. Jobs call bounded MCP tools through workers. Retry only idempotent
reads; persist an explicit failed observation when collection is exhausted.

## Use ASO Connect as the actuator

Lantern decides what should change. ASO Connect determines how to read,
validate, and safely apply an approved Apple mutation.

Split capabilities into separate grants:

- `store_listing.read.apple_aso_connect` for current metadata, localizations,
  ranks, charts, and validation inputs;
- `store_listing.validate.apple_aso_connect` for constraint checks and previews
  without external mutation;
- `store_listing.write.apple_aso_connect` for exact approved metadata changes;
- later release/submission methods get distinct higher-risk grants.

Do not expose a broad autonomous optimization command in production. The write
path preserves this chain:

```text
decision and evidence
-> proposed listing revision
-> deterministic validation
-> exact method/input digest
-> human or policy approval
-> one idempotent external request
-> raw response artifact
-> authoritative App Store Connect reread
-> resulting-state snapshot
-> experiment checkpoints and outcome
```

ASO Connect's history, monitoring, and hysteresis are useful behavior
references. Lantern implements churn prevention deterministically over its own
evidence: minimum observation window, checkpoint count, materiality threshold,
cooldown, explicit failure condition, and audited override.

## Import ASO Skills safely

ASO Skills is already pinned under `vendor/aso-skills`. Do not install its full
catalog into every agent. Import a reviewed subset into Lantern's skill registry
with source commit, content hash, license, owning role, required tools, data
sensitivity, provider assumptions, output schema, and evaluation score.

Initial candidates are keyword and competitor research, metadata optimization,
localization, screenshot briefs, Android ASO, review management, seasonality,
market monitoring, and store-listing experiments. Replace Appeeky-specific or
other provider-specific assumptions with Lantern capability contracts. Skills
may propose; deterministic policy authorizes and executes.

## Implementation slices

Each slice is independently reviewable and leaves one production-shaped seam.

### M08-S01e — app-market-mcp market evidence

Status: **implemented, PostgreSQL-tested, and real-service tested** on
2026-09-09. The reviewed MIT upstream is pinned as a submodule at
`1ba0b15b2177228d0c86d1a330653316f2b1b50c`. The production adapter allows only
`app_profile`, `market_map`, `keyword_matrix`, `share_of_search`, and
`studio_releases`, and does not import provider-local watchlist state.

Contracts and the worker normalize all five operations into immutable,
application-scoped `source_claim` evidence plus a linked observation. Health
checks and operator commands require a credential-free, healthy connection
with the exact reviewed revision, capability, read scope, and application
identity. Payload exposes the first market-map control; the typed command also
supports the remaining operations for API and future schedule callers.

Verification covers adapter/contract/worker refusals, ambiguous-retry UI
idempotency, operator revision refusal, a real PostgreSQL replay/isolation test,
and a harmless US `habit tracker` market-map query through the production stdio
path. The smoke utility prints only a payload digest.

The upstream lock currently resolves stale transitive packages beneath the MCP
SDK. Lantern therefore builds the pinned upstream source against its own root
dependency graph. Exact, range-compatible patched versions of
`@hono/node-server`, `hono`, `fast-uri`, `ip-address`, and `qs` are enforced by
pnpm workspace overrides. This keeps third-party submodule history pristine and
avoids a second production dependency tree. Remove the overrides only after a
reviewed upstream lock contains the fixes.

Original acceptance statement:

Pin the latest reviewed upstream revision and license. Add a bounded stdio MCP
adapter with an explicit tool allowlist, response/time/result bounds, safe error
taxonomy, structured logging, and source revision. Add contracts and worker
handlers for public profile, market map, keyword matrix, share of search, and
studio activity. Persist immutable application-scoped evidence and linked
observations; ignore provider-local watchlist persistence. Add Payload controls
and real-PostgreSQL idempotency/isolation tests. Exercise one harmless public
query before calling the slice real-service tested.

### M08-S01f — native rank history and recurring scans

Status (2026-09-09): **implemented and PostgreSQL-tested.**

Add canonical rank checkpoints or typed evidence projections, the seven durable
run templates above, batched dashboard reads, and operator-visible freshness.
Compute movement from Lantern snapshots, including `not_observed` semantics and
storefront separation. Test restart recovery, idempotency, stale snapshots,
top-200 ambiguity, and cross-application refusal.

Delivered in M08-S01f1: app-market keyword matrices, market maps, and
share-of-search results project into `app_market_rank_checkpoints` linked to the
immutable evidence and originating run. The projection is replay-idempotent and
application/storefront/keyword/app scoped. A missing matrix rank is stored as
`not_observed` with the provider coverage limit; it is never converted to rank 201. Deterministic movement distinguishes baseline, gained, lost, unchanged,
newly observed, and not observed. Real PostgreSQL tests cover replay and
cross-application isolation.

Delivered in M08-S01f2: one application-scoped operator command validates the
pinned public-market connection and idempotently installs five recurring scans
plus disabled pre/post-release keyword-checkpoint templates through the existing
schedule authority. Existing schedules are preflighted before mutation, so a
same-name configuration conflict fails before a partial install. Payload's
listing dashboard reads every market schedule, latest attempt and retry count,
last successful evidence, freshness, failure, and rank coverage in one SQL
query. The real-PostgreSQL test follows a scheduled run through immutable
evidence and rank projection into that operator read model.

The release-checkpoint templates are deliberately disabled at installation;
the operator must configure/enable them at the declared release boundary. No
synthetic annual scan is treated as a release event.

### M08-S01g — evidence-derived ASO opportunities

Status (2026-09-09): **implemented and PostgreSQL-tested for public Apple
keyword visibility gaps.**

Derive candidate opportunities from market maps, keyword matrices, studio
activity, AppTweak metrics, reviews, and current listing snapshots. Record
falsifiable predictions, target metrics, failure conditions, confidence, and
attribution limitations before proposing changes. Deterministic code validates
evidence citations, freshness, scope, cooldowns, and duplicate suppression.

Delivered in the first M08-S01g rule: app-market collection resolves the
application's authoritative configured Apple app ID before provider access,
records explicit `not_observed` rank checkpoints when that app is absent from a
bounded result, and compares it only with observed competitors. A deterministic
rule creates a canonical low-risk opportunity when the app is outside the top
10 while a competitor is inside it. The opportunity links through its
observation to immutable evidence and includes a 28-day, falsifiable top-10
prediction with explicit failure conditions and coverage limitations.

The lifecycle store serializes candidate creation per application. A typed
derivation key, rule revision, and cooldown prevent repeated scans and
concurrent workers from creating duplicate candidates; after cooldown, new
evidence may create a new opportunity. Payload sees these records through the
existing opportunity-planning projection. No provider-local recommendation or
history store is authoritative.

AppTweak, review, current-listing conversion, market-concentration, and studio
activity rules remain future extensions of the same deterministic seam; source
claims alone do not trigger speculative opportunities.

M08-S02a completed 2026-09-09. ASO Connect is pinned at
`7ecb8d977694e71e9cbd548415e78cf89307a946` as an AGPL-isolated submodule and
stdio process. The application-scoped operator/worker path permits only
`validate_metadata` and `asc_get_current_metadata`, rechecks current proposal
and configured bundle/store identity before invocation, normalizes exact-locale
results, and stores immutable internal evidence. Validation and App Store
metadata reads have separate grants; only the latter may resolve credentials.
Provider fallback locale content is discarded when the requested locale is
absent. Tests assert canonical field parity with Lantern's official collector.

No ASO Connect SQLite record is imported. Its rank/chart/history tools are not
exposed because Lantern already owns PostgreSQL rank checkpoints and public
market sensing; adopting provider-local history would create a second
authority. The pinned upstream revision locks `better-sqlite3` 12.9.0, whose
declared engine range excludes Node 26. Lantern replaces only that install
artifact with pinned `better-sqlite3` 13.0.3, allowing the isolated adapter to
share Lantern's Node 26 runtime without modifying the submodule.
Credential-free validation is subprocess-exercised; a production-credential
current-metadata read remains an operational proof, not a prerequisite for the
read-only seam. Running the upstream concrete `test/repos.test.js` file passes
all 33 upstream tests.

M08-S02b completed 2026-09-09 for existing Apple text localizations. Payload
stages the exact current proposal as a risk-class-2 external action, displays
its deterministic field diff, and approves or rejects the request SHA-256
already enforced by the shared external-action ledger. The worker rehydrates
the current proposal, application controls, store identity, connection grants,
and worker-only credential immediately before execution. It validates every
locale before dispatch, invokes only `asc_update_app_info_localization` and
`asc_update_version_localization`, skips fields already equal to the approved
value, then reads every locale back and atomically persists immutable evidence
and a new Lantern-owned listing snapshot. A failure after dispatch or an
unconfirmed readback becomes `reconciling`; it is never blindly retried.

The deliberately narrow first write boundary refuses stale proposals, changed
digests, disabled publishing, cross-application connections, missing editable
version localizations, new locales, field clearing, screenshots, and other
unsupported diffs before any mutation. ASO Connect's SQLite history remains
non-authoritative. The capability is fixture-tested and packaged-tool verified;
no production App Store mutation was made during development.

M08-S02d explicit Apple locale creation is delivered below.

### M08-S02a — ASO Connect read and validation adapter

Status: **implemented and fixture-tested; credential-free subprocess exercised,
production App Store Connect credential parity pending**.

Pin a reviewed ASO Connect revision. Add an application/store/worker-scoped MCP
transport, explicit read/validation allowlist, and metadata/localization/rank/
chart normalization. Add parity tests against Lantern's official App Store
Connect collector. Import no SQLite state. Exercise credential-free tools first,
then a credentialed read without mutation.

### M08-S02b — approval-gated Apple metadata writes

Status: **implemented and fixture-tested for existing text localizations;
production mutation proof pending**.

Expose only reviewed ASO Connect write methods. Convert an approved Lantern
listing proposal into an exact-digest external action, fail closed on ambiguous
responses, and reconcile by rereading App Store Connect. Test changed-revision
refusal, replay, partial-locale failure, uncertain transport, kill switch, and
unauthorized-method rejection before a canary write.

### M08-S02c — approval-gated Google Play metadata publication

Status: **implemented and fixture-tested; production mutation proof pending**.

Google Play MCP now has a bounded edit transaction that patches existing text
locales, creates missing locales, validates before commit, commits with
`changesNotSentForReview: true`, verifies exact resulting text through a fresh
edit, and deletes partial edits before a definitive retry. Commit or readback
uncertainty moves the action to reconciliation and is never blindly retried.

Payload stages only the exact current Google Play proposal as a digest-bound,
risk-class-2 external action. The server and worker independently recheck
application controls, package identity, provider revision, healthy credentialed
connection, publication capability, publisher grant, listing-write grant, and
commit grant. The worker resolves credentials only at dispatch, persists
immutable publication evidence, and records a new Lantern-owned canonical
listing snapshot after readback.

The adapter rejects screenshots, default-locale changes, rating/review changes,
Apple-only fields, incomplete MCP tool surfaces, stale proposals, or identity
drift before mutation. Provider transaction, runtime authority, health policy,
operator command, and dashboard routing have behavior tests. No production
Google Play mutation was made during development.

### M08-S02d — explicit Apple locale creation

Status: **implemented and fixture-tested; production App Store Connect mutation
proof pending**.

Delivered: missing app-info and editable-version locales are preflighted with
all other targets, then created by a Lantern-owned client through Apple's
official API using only canonical fields explicit in the approved proposal.
The unsafe upstream primary-locale support/marketing URL fallback is never
invoked. Exact readback and post-dispatch reconciliation remain part of the
existing approval-bound publication transaction.

The ASO Connect adapter now has an exact create-localization operation whose
request contains every field Lantern intends to write. It does not use the
upstream fallback that silently copies primary-locale support or marketing URL
values absent from the approved proposal. It verifies each created locale by
exact readback and preserves partial-locale reconciliation. Screenshots and
binary release orchestration remain in their dedicated slices.

### ASO-R03 — review intelligence and cross-store parity

This is an ASO follow-up sequence, not the company milestone M08-S03. The
company roadmap reserves M08-S03 for release artifact orchestration.

Use official owned-app Apple and Google review APIs where available. Selectively
port MIT ASO Copilot ideas for Google Play public ranking, review themes,
keyword gaps, health scoring, storefront scans, and retry behavior. Do not put
raw review text into Mnemon. Correlate aggregate ASO checkpoints with existing
PostHog and store metrics without claiming causation from temporal coincidence.

### M08-S04 — ASO skills and policy evaluation

Promote the first reviewed ASO Skills subset through Lantern's skill registry.
Add versioned fixtures and evaluations for evidence citation, provider
independence, prompt-injection refusal, platform-policy compliance,
localization quality, and no-action decisions. Implement deterministic
hysteresis/cooldown policy and measure whether subsequent decisions improve.

## Acceptance boundary

The ASO stack is not complete merely because MCP calls succeed. It is complete
when Lantern can answer, for each application:

> What market evidence changed, what did we believe, which exact listing change
> did we approve, what happened at declared checkpoints, what uncertainty
> remains, what did we learn, and did the next decision improve?

Proof requires provider-revision pinning, application isolation, immutable
evidence, restart-safe scheduling, exact-digest approvals, resulting-state
reconciliation, attribution-aware outcomes, and negative/refusal tests.

## Sources

- [app-market-mcp](https://github.com/EYamanS/app-market-mcp)
- [ASO Connect](https://github.com/szlaskidaniel/aso-connect)
- [ASO Copilot](https://github.com/Aero25x/ASO-Copilot)
- [AppAgent](https://github.com/ngo275/app-agent)
- [ASO Skills](https://github.com/Eronred/aso-skills)
- [Autonomous-company integration architecture](autonomous-company-integration-architecture.md)
- [Autonomous mobile-app company milestone plan](autonomous-mobile-app-company-milestone-plan.md)
