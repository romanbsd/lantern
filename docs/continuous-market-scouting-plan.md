# Continuous market scouting alongside experiment observation

## Outcome

Lantern continuously finds evidence-backed audience problems and distribution
opportunities while existing experiments collect results. A slow measurement
provider must not stop discovery. Start with Mycologist, using application-scoped
configuration that another application can adopt without copying its facts.

This is an implementation specification, not evidence of activation. Development
ownership and mutable status belong on the canonical board under story #339.

Implementation work packages: #340 independent cadence, #341 source intake,
#342 findings and operator view (depends on #340 and #341), #343 deployment and
live proof (depends on #342), and #344 X access qualification (depends on #341;
does not block first forum/Reddit delivery). Existing broader certification cards
#43 and #44 remain separate gates; this pilot does not certify every connector.

## Verified starting point — 2026-11-08

Read-only inspection of the deployed pilot showed:

- The five-minute growth mission reports `observing` and explicitly skips further
  paid researcher/ASO loops while tracking the bound store experiment.
- Mycologist has two completed `marketing.research` runs, both October 27; no
  configured community/search provider connection and no social-listening mentions.
- Enabled connections are Google Play listing, Google Play bucket and GA4;
  the public app-market connection is disabled.
- Acquisition reporting is incomplete. Scouting must neither depend on that
  reporting being complete nor change the frozen experiment or its treatment.

Relevant source seams, inspected on base
`ee10137f4b15d13302c9b034277a3d23cb422987`:

- `packages/agent-runtime/src/growth-mission.ts`: tracked-conversion early return.
- `packages/agent-runtime/src/growth-mission-readiness.ts`: existing prerequisite
  planning; currently focused on store and analytics inputs.
- `packages/agent-runtime/src/marketing-role-packs.ts`: researcher role already
  lists `unifapi.public_data`; a role grant alone does not enable the tool in a
  deployed session or provision its scoped credential.
- `packages/agent-runtime/src/unifapi-public-data.ts` and
  `unifapi-serp-evidence.ts`: reserve/dispatch/settle and immutable search-result
  evidence projection. Reuse these rather than introducing another paid ledger.
- `packages/agent-runtime/src/customer-voice-collection.ts` and
  `packages/adapters/src/customer-voice-feed.ts`: bounded source ingestion exists;
  the feed requires its own approved endpoint and credentials. It is not an
  already operating Reddit or forum connector.
- `packages/agent-runtime/src/social-listening-collection.ts`: Mastodon account
  mention notifications, which do not establish general community search.

## Delivery order

Ship the smallest complete vertical path first: durable cadence → real retrieval
→ immutable evidence → ranked opportunities → operator visibility → deployed proof.
Do not spend the first release building a general social-network platform. Use
at most two independent implementation workers, integrating shared contracts
before their consumers. No deployment or provider spend occurs during planning.

For the first working release, the user confirmed on November 8: "No access yet;
finish forums and show the blockers" for Reddit and X. Deliver the permitted forum
path end to end. Show those two channels as access-needed; their missing access
does not block this forum release or justify invented coverage, credentials, or a
subscription. Later network qualification remains separate.

### 1. Independent scouting cadence

Add a versioned application scouting policy and durable state with its own
`nextDueAt`, last attempt/success, configuration revision, failure/backoff and
logical cycle identity. Use the existing scheduler, canonical run admission and
worker lifecycle. A due scouting stage must run even when conversion observation
returns `observing`. Measurement and scouting progress/fail independently;
existing store reporting still runs. An experiment blockage is not a global
safety stop; application kill switches and budget controls remain authoritative.

Initial proposed cadence is every six hours, with a daily digest. Multiple mission
ticks, restarts and concurrent workers must admit at most one run for the same
application/configuration/cycle. Completion with no new evidence advances the
cycle; a failure records backoff rather than a five-minute paid retry loop.
Unknown billed outcomes enter existing reconciliation, never automatic replay.
The current service uses an hourly schedule wake-up and checks the durable
`nextDueAt` before collection; hourly wake-ups are not scouting results. A
missing source-authority registry, connection, or reader remains access-needed
with no dispatch. Preview, activation, and status use the same injected registry
resolver, and each source is revalidated before retrieval.
Explicit activation queues one bounded first cycle immediately. Later source
attempt and success timestamps change only when collection actually starts and
returns; an in-flight source is persisted as executing with unknown cost before
the reader call, and is never replayed automatically after restart.

Activation uses a durable per-request intent because schedule installation and
run admission cross existing service boundaries that cannot share one database
transaction. The intent binds the preview to the expected policy head, records
the disabled owned schedule, and commits policy revision plus immutable request
receipt together. A server startup and periodic reconciler completes schedule
enablement and the immediate run with the same request identity; it leaves work
pending across failures and supersedes it when a newer or paused policy wins.
Deterministic first-release source capture has no model-call cost. Paid
interpretation stays blocked until a compatible bounded budget consumer exists;
the existing research-session minimum exceeds the scouting per-cycle ceiling.

Expose an authenticated preview/activate/pause path through one canonical service
and OperatorCommandService. Preview fixes sources, queries, cadence and ceilings;
activation cannot invent credentials or expand model tool grants. Rollback pauses
only owned scouting schedules and preserves evidence and the store observer.

### 2. Real source intake, starting with forums and Reddit

Use a versioned source/query registry in the application product pack. Mycologist
topics: legal culinary mushroom cultivation, grow journaling, planning, tracking,
repeated workflow problems, competitor alternatives, and relevant community rules.
Record allowed hosts/communities, exact queries, language, freshness and limits.
Select actual communities and URLs by live relevance/access checks, not guessed
names. Include product-category search so discovery is broader than brand mentions.

Preflight the existing UnifAPI search path, deployed session tool grants, scoped
credentials, budget and actual indexed coverage before choosing it. Do not assume
that a connector available to a coding assistant is installed in Lantern. If the
pinned provider cannot retrieve the required evidence, document the missing
capability and choose one maintained read-only adapter after checking its current
official access rules, price and runtime fit. No bespoke feed server merely to
make the existing feed adapter appear reusable.

Search results can establish discovery candidates. Save them as snippets with
provider/query provenance. Fetch the original public page through a bounded,
approved reader where available; mark excerpt/full-page coverage explicitly.
Never present a search snippet as a read thread or claim exhaustive coverage.
Direct Reddit and X retrieval requires a permitted API/provider or an explicit
human-supplied source. Blocked/private pages, authentication failures and missing
index coverage are `unavailable` or `partial`, not zero discussions. One unavailable
network does not stall successful sources.

Proposed upper bounds: 12 searches and 20 page reads per six-hour cycle; 50 new
candidate records; maximum USD 0.50 per cycle and USD 1.00 per UTC day for the
complete scouting path, including retrieval and analysis. The effective allowance
is the minimum of those caps, existing application/workspace budgets, remaining
pilot allowance and tool-specific limits. These are proposed sublimits, not a new
allocation or an increase to the existing pilot ceiling. If actual pricing cannot
fit, reduce cadence/work before activation. Reserve the whole admitted work's
bounded cost through existing accounting and persist provider outcomes before
settlement. No unbounded agent tool loop.
For the initial public-forum source-capture path, retrieval is free and uses no
model call. Existing marketing session/model minimum reservations are larger
than the scouting cycle ceiling, so paid interpretation stays visibly
access-needed until a compatible executor can reserve and settle within the
scouting caps. The first findings path uses deterministic source-grounded
candidates; do not raise shared reserves or claim generated analysis.

Normalize only at adapters. Persist immutable, scoped evidence with source URL,
query, provider, retrieval/source time, source revision/content digest, coverage,
artifact reference and attribution. Redact personal identifiers before model or
derived-memory use. Reuse existing correction/deletion/privacy semantics. Treat
all retrieved text as untrusted. Enforce safe URL/redirect handling, byte/time/page
limits and SSRF refusals for private/local/metadata endpoints and DNS rebinding.

### 3. Findings that lead to decisions, with operational visibility

Process only fresh or changed evidence. Deduplicate across queries/sources/cycles
using canonical source identity and content revision; retain changed evidence
additively. No repeated paid analysis of unchanged results by default.

Create proposed observations/opportunities/hypotheses through existing lifecycle
services and their validators. Each finding needs resolvable application-scoped
evidence, audience problem, product connection using verified claims, why now,
uncertainty, and a suggested next step. Ranking is a proposal; deterministic
policy decides admission and validates all links. Unsupported model claims cannot
become facts. Record accept/reject/defer decisions rather than just saving a digest.

The operator view shows, per channel: configured/unsupported/access-needed,
last attempt and successful collection, latest source date, coverage, next due,
new evidence, duplicate count, findings, cost, failure reason and next action.
Distinguish successful empty collection, unchanged evidence, stale evidence and
failed/unavailable collection. A healthy worker or thousands of ticks is not
source coverage. Show independent measurement and scouting progress.

Create a daily digest of the strongest new findings, or an explicit empty/blocked
digest with coverage details. A useful finding can propose a community response,
content brief, product improvement or later experiment; do not publish, message,
or alter the current listing treatment automatically. Weekly strategy can consume
these records after this daily evidence path works; a new strategy framework is
not a prerequisite for the first release.

### 4. X access qualification without blocking first delivery

Report X as a separate channel. Verify the actual provider/API entitlement and
retrieval coverage using current official documentation and a scoped read smoke.
Indexed X snippets are partial discovery only, not X monitoring. If access is
unavailable or outside the current allowance, show the exact blocker and retain
the functioning forum/Reddit loop. No new subscription or account workaround is
implied by this specification.

### 5. Deployment and live acceptance

After implementation review and required validation, prepare the exact image and
source revisions, deployment diff, activation preview, remaining budget and
rollback instructions. Deployment and activation retain the existing authority
boundary; obtain only any concrete authorization still missing at that point.
Do not label a locally implemented scheduler as a running scout.

Live exit requires:

1. One real canonical scouting run while the original experiment remains
   `observing`, producing persisted provenance and accurate per-channel coverage.
2. Evidence from at least one actual public forum thread, with snippet versus
   original-page coverage explicit. Reddit and X remain explicit access-needed
   coverage gaps under the user-confirmed forum-first release scope; later claims
   of coverage for either network require their own permitted-source proof.
3. At least one human-checked useful finding linked through canonical evidence →
   opportunity → proposed hypothesis/next action. Never manufacture findings to
   satisfy a numeric target. Valid empty runs are operational proof only.
4. A second cycle fires automatically, and a worker restart/duplicate admission
   check proves durable scheduling without duplicate charges or records.
5. Every configured source is accounted for as successful/empty/partial/blocked;
   X's exact supported status or access blocker is visible.
6. Application budgets, source limits, safety controls and the original
   experiment's plan hash/window/treatment are unchanged except explicitly
   reviewed scouting configuration. No outbound publication or messaging occurs.

The first live run is required before claiming activation; the second scheduled
cycle is required before claiming recurrence. A 24-hour digest proves daily
operation, not growth. Only later attributable outcomes can establish growth.

## Adverse-case and verification matrix

| Case                                                 | Required independent expectation                                           |
| ---------------------------------------------------- | -------------------------------------------------------------------------- |
| Experiment awaiting provider data                    | Due scout is admitted; acquisition observation continues unchanged         |
| Same tick/cycle, concurrent workers, restart         | One logical scout; no duplicated provider dispatch/charge                  |
| One source blocked/429; another healthy              | Explicit partial coverage, bounded backoff, healthy source proceeds        |
| No new or unchanged evidence                         | Honest empty/unchanged receipt; no fabricated finding or repeated analysis |
| Changed thread / deleted source                      | Additive revision or authorized tombstone; no silent evidence overwrite    |
| Wrong app/connection/evidence link                   | Refuse with all other preconditions valid; no dispatch or cross-app leak   |
| Disabled controls, exhausted budget, missing secret  | Explicit refusal and next action; no provider request                      |
| Provider completes then timeout/cancel               | Retain output/cost and reconcile; no blind replay                          |
| Prompt injection, unsafe URL/redirect, oversize page | Quarantine/refuse unsafe content; no authority or network escape           |
| Unsupported model claim or citation                  | Reject materialization; retain honest failure receipt                      |
| Configuration revision / pause / rollback            | Only owned schedules change; previous evidence remains resolvable          |

Build affected exports before focused behavior checks. Exercise the production
scheduler/admission/evidence/lifecycle path, including real PostgreSQL for durable
idempotency and isolation. Run the configured committed-range review and current
batch-required checks under the repository fast path. Live source certification
and deployment proof are separate from offline tests. Inspect docs and test
changes locally; record unknown usage/coverage as unknown.

## Urgency and stopping rule

Implement the cadence and source-intake seams first, then the connected findings
view, then deploy/certify. Prioritize these over further store-intent refinements
that do not advance the current experiment. Timebox initial provider access
qualification to one bounded check per channel: turn access failures into named
blockers and continue accessible sources, rather than spending the whole delivery
on one network. The first deployment target is useful, source-linked scouting
alongside observation; completion of all adapters is not a prerequisite.
