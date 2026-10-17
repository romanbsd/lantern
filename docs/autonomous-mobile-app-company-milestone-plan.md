# Autonomous mobile-app company milestone plan

Status: approved direction; delivery/readiness reconciled 2026-10-12 after `9edd240`

Delivery and operational authority are tracked separately in the
[current progress ledger](project-progress.md). The unsupported overall 83%
estimate is retired. Local implementations now extend through store metadata/
release actions, lifecycle, experiments, social, paid drafts, product and sandbox
engineering. Their existence does not close the cumulative release gates.
G2 live proof remains an immediate operational prerequisite; store-write code
is present, but its live certification/enablement is not inferred from code or tests.

This is the execution roadmap from Lantern's current foundation to autonomous
promotion and lifecycle management for any number of mobile applications.
Spore and Mycologist are the first production applications, but neither is
special-cased in the target design.

This roadmap supersedes the Hindsight runtime-memory choice in older plans.
Commit `7f169c4` adopted the extracted TypeScript
[Mnemon core package](https://github.com/romanbsd/mnemon-eve/tree/main/packages/core)
as its derived retrieval engine. The extraction replaced `packages/mnemon`,
retains Lantern's PostgreSQL pool, and adds a tenant-scoped `mnemon_lantern`
schema requiring pgvector. This is merged code; its real-service and VPS
behavior must still be verified before claiming production proof. Earlier
milestones below describe the original in-repo implementation and remain as
project history.
Hindsight may still be used by development tools, but it is not a
Lantern service, dependency, or source of product truth.

The [operational pilot launch plan](operational-pilot-launch-plan.md) is the
near-term use path. L00-S01 fixed Payload schema/bootstrap readiness, and the
latest L00-S02b evidence records a signed-in local pilot closeout. The earlier
missing `users` failure and pending browser checks are historical, not current
delivery status. Re-prove operator login on each new deployment. A supervised Mycologist
market scan and
evidence-backed opportunity can then begin before all provider integrations
or future company agents are deployed. Public VPS operation still requires
reviewed Payload migrations, secrets, backups, authenticated access, and a real
restart/restore drill. G2's approved publish-and-compensate drill remains the
live evidence gate before store mutation work.

Recent merges sharpen two other boundaries. Commit `341298e` completed the
application-profile contract and deterministic readiness checks within
M03-S01; it did not prove a live third-app activation. Commit `ee1bad2`
implemented approval-gated GrowthBook experiment mutations for M14-S03a;
recorded provider replay and a disposable-project canary remain pending. The
dependency updates in `77b18d8` and `725306a` do not change these capability
claim levels.

**Paperclip is the intended company control-plane product.** The
`vendor/opensoul` pin is a dated Paperclip marketing-distribution snapshot and
Lantern-side signed-task boundary reference, not a second organization model.
Payload remains the deployed operator dashboard until a reviewed Paperclip
fork is production-deployed.

## Ultimate outcome

An operator can add an application through configuration, connect its official
data and distribution channels, set policy and spending ceilings, and let a
durable team of agents run this loop:

```mermaid
flowchart LR
  goals[Portfolio and app goals] --> observe[Collect evidence]
  observe --> decide[Find and rank opportunities]
  decide --> produce[Produce campaign or product work]
  produce --> approve{Policy and approval}
  approve -->|allowed| act[Execute exact external action]
  approve -->|revise| produce
  act --> measure[Measure independent outcome]
  measure --> learn[Retain evidence-backed learning]
  learn --> decide
```

At the goal line:

- a third application is added without source changes or a deployment;
- every run, memory, cost, action, and measurement is application-scoped and
  causally traceable;
- a complete marketing team covers research, positioning, creative, owned
  content, ASO, lifecycle messaging, social, community, and paid acquisition;
- store releases and product-lifecycle signals feed the same learning loop;
- safe actions earn bounded autonomy per application and capability;
- every public write, customer contact, store submission, and spend is exact,
  idempotent, reconcilable, and killable;
- Payload is the operational dashboard, Paperclip (via the OpenSoul pin /
  reviewed fork) is the eventual organization and delegation workspace, and
  Lantern remains the sole policy, execution, budget, and audit authority;
- organizational agents are authored and executed with the latest reviewed,
  pinned release of the lowercase `eve` framework; their tools and connections
  are capability-scoped rather than inferred from prompts;
- remote peer-agent exposure is added later through the transport-neutral Eve
  export and XMPP Agent Gateway bridge, without putting XMPP concepts in agent
  business logic;
- the system survives process restarts, rebuilds derived memory, and explains
  why an action occurred.

## Current baseline

Already implemented and to be extended:

- canonical company/application contracts and generated TypeScript/Python
  types;
- generic application creation, with Spore and Mycologist seeded normally;
- PostgreSQL-authoritative runs, messages, evidence, lifecycle records,
  external actions, approvals, budgets, audit events, and memory records;
- tenant-safe Mnemon projection and scoped recall behind `CompanyMemory`;
- pg-boss delivery, separate workers, retry, cancellation, recovery, and dead
  letters;
- Eve-role `OPENAI_API_KEY`, configurable model/pricing ceilings, and
  per-application spending caps;
- secrets resolution, DB role separation, OpenTelemetry, alerts, and
  encrypted backup/restore drills (Compose local; systemd VPS path);
- dynamic application onboarding, integration connections, and the signed
  OpenSoul/Paperclip task bridge (fork deployment still outstanding);
- unified measurement contracts plus GA4, Search Console, App Store Connect,
  Google Play Reporting, and Play Cloud Storage collectors (several still
  fixture-tested only);
- durable schedules, customer-voice intake, market claims, opportunity
  ranking, and weekly marketing-director cadence;
- Eve runtime foundation, eight marketing role packs, RunWisp fleet control
  plane, review/compliance workflow, and campaign/template/calendar domain;
- Payload draft/preview and approval-gated publishing (simulated provider
  paths; not yet real-service exercised);
- audience/consent contracts, provider-neutral lifecycle delivery with the
  Dittofeed canary adapter, and holdout-based lifecycle measurement;
- social export packages and the approval-gated Mastodon canary publisher;
- independent CI/security evidence gates and the PostgreSQL-backed release
  train, guardrail, pause, rollback-authorization, and reconciliation state
  machine;
- passive Chatwoot webhook evidence and exact read-only support investigation;
- Docker/Compose development support and a Linux VPS deployment path.

This baseline does **not** claim that Paperclip/OpenSoul is production-
deployed, that store writes, lifecycle, social, or ad adapters are live, that
Eve mid-turn restart or credentialed role turns are production-proven, or that
G2's independently measured owned-content loop has been live-exercised.

## Historical independent implementation wave (merged)

The slices below and the preceding M09-S03a/M11-S02a/M15-S03a/M15-S04a/M16-S01b
wave are merged. This table preserves ownership/migration history; it is not
a list of new assignments. In particular, attribution, listening, repository/CI
bindings and the Daytona patch-artifact foundation already have production
callers and tests. New parallel plans must target their missing operator exits,
not replay these foundations. Current targets are in [project progress](project-progress.md).

| Slice                                                                   | Independent responsibility                        | Reserved migration |
| ----------------------------------------------------------------------- | ------------------------------------------------- | ------------------ |
| [M10-S02a](parallel-slice-m10-s02a-attribution-confidence-evaluator.md) | Attribution evidence grading, without causal math | `0042`             |
| [M11-S03a](parallel-slice-m11-s03a-social-listening-evidence.md)        | Read-only public mention/reply evidence           | `0050`             |
| [M15-S01a](parallel-slice-m15-s01a-repository-ci-evidence.md)           | Read-only repository and CI evidence              | `0051`             |
| [M15-S01b](parallel-slice-m15-s01b-operator-repository-bindings.md)     | Operator-managed repository bindings              | `0055`             |
| [M15-S02a](parallel-slice-m15-s02a-daytona-coding-sandbox.md)           | Daytona-isolated coding jobs and patch artifacts  | `0058`             |

## Invariants and component boundaries

M10-S02a, M11-S03a, and M15-S01a are complete at the fixture/PostgreSQL-tested
foundation level; the rows above retain the wave's final migration allocation.

```mermaid
flowchart TB
  operator[Operator] --> payload[Payload operational dashboard]
  operator -. organization .-> paperclip[Paperclip future control plane]
  payload --> api[Lantern API and command service]
  paperclip -. signed scoped requests .-> api
  api --> db[(Lantern PostgreSQL authoritative)]
  api --> queue[pg-boss]
  queue --> worker[Lantern workers]
  worker --> eve[eve organizational agents]
  eve --> models[Model providers]
  eve --> adapters[Versioned bounded adapters]
  adapters --> mcp[MCP tool providers]
  mcp --> googlePlayMcp[Operator Google Play MCP]
  adapters --> channels[Analytics, CMS, stores, messaging, social, ads]
  worker --> db
  db --> outbox[memory_outbox]
  outbox --> mnemon[Mnemon derived index]
  mnemon --> hydrate[Scoped ID recall and hydration]
  hydrate --> worker
  db --> hydrate
  eve -. later transport-neutral exports .-> xmpp[XMPP Agent Gateway bridge]
```

The HTTP process validates, records, and queues. Workers invoke models, tools,
Mnemon embeddings, and external providers. PostgreSQL is authoritative;
provider state and Mnemon are reconciled projections.

| Component   | Owns                                                                  | Must not own                                           |
| ----------- | --------------------------------------------------------------------- | ------------------------------------------------------ |
| Lantern     | policy, budgets, runs, evidence, approvals, actions, lifecycle, audit | human-auth UI or provider-specific business models     |
| Payload     | operational dashboard, human commands, authored CMS content           | execution truth, budget settlement, policy enforcement |
| Paperclip   | organization, roles, goals, delegation, collaboration                 | provider execution or authoritative ledgers            |
| pg-boss     | durable local work delivery                                           | domain state or decisions                              |
| eve         | agent authoring, tools, connections, sessions, schedules, and evals   | Lantern policy, budgets, evidence, approvals, or truth |
| Mnemon      | rebuildable ranked recall and graph retrieval                         | facts, retention policy, or tenant authorization       |
| Adapters    | bounded translation and remote reconciliation                         | cross-provider orchestration or hidden policy          |
| MCP         | typed access to maintained external capabilities                      | implicit authority or provider objects in core models  |
| XMPP bridge | later cross-host agent discovery and task-lifecycle transport         | agent business logic or Lantern operational state      |

The OpenSoul pin remains the inspected Paperclip distribution reference for the
signed task adapter (M03-S03). Do not introduce a second org model.

### Agent and tool framework decisions

New organizational agents use the maintained lowercase
[`eve`](https://github.com/vercel/eve) framework. At implementation time the
current published release is resolved, reviewed, and pinned exactly; `eve@latest`
is a discovery/bootstrap instruction, not a reproducible production dependency.
The reviewed baseline on 2026-09-04 is `eve` `0.51.1` (Node 24 or newer), which
is compatible with Lantern's Node 26 runtime. Because eve is beta, upgrades
require its build/eval suite, Lantern contract tests, and a recorded revision.

Eve owns the agent filesystem surface (`instructions`, `skills`, `tools`,
`connections`, `schedules`, `subagents`, and evals) and durable reasoning
sessions. Lantern still creates the authoritative `Run`, supplies bounded
context, grants tools, reserves cost, records evidence/actions, and decides
whether an effect may execute. Eve session and turn identifiers are external
references on that run, never replacement primary keys.

The operator-provided Google Play MCP exposes the public Google Play API
surface and is the preferred agent/tool integration for future Play reads and
writes. Lantern registers it through a pinned connection manifest and grants an
explicit method allowlist per capability. A server exposing every public method
does not grant every agent every method. Read-only measurement may move from the
current native adapter after fixture and live parity tests; writes remain exact-
digest, approval-gated external actions with post-call reconciliation. The
separate Cloud Storage export collector remains a bounded native adapter unless
the MCP later exposes the same generation-pinned export semantics.

The future bridge follows the
[`Eve ↔ XMPP Agent Gateway` export boundary](https://github.com/romanbsd/xmpp-agent-gateway/blob/master/bridge/README.md):
agents first expose versioned, schema-hashed, transport-neutral Eve operations;
the adapter later translates invocation, progress, input, cancellation,
idempotency, persistence, and recovery to XMPP. No current slice depends on an
XMPP server.

### Mnemon replaces Hindsight, but not PostgreSQL memory

```mermaid
sequenceDiagram
  participant W as Worker
  participant P as Memory policy
  participant DB as PostgreSQL memory_records
  participant O as memory_outbox
  participant M as Mnemon

  W->>P: evidence-linked candidate
  P->>P: sensitivity, scope, provenance checks
  P->>DB: retain/supersede/invalidate
  DB->>O: transactional projection item
  O-->>M: idempotent scoped projection
  W->>M: recall(query, tenant namespace)
  M-->>W: ranked canonical memory IDs
  W->>DB: authorize and hydrate current records
  DB-->>W: permitted prompt context
```

Upstream Mnemon's free-form `source` filter is not a security boundary. Before
activation, Lantern will add a required namespace representing company and
application scope. Content hashes, duplicate detection, edges, graph walks,
recall, search, list, get, forget, and operation logs must all be constrained by
that namespace. Recall returns canonical IDs; Lantern re-authorizes and hydrates
the current `memory_records`. Company-wide knowledge has a distinct namespace
and is populated only by explicit evidence-backed promotion policy.

## Slice envelope

Each slice below is the largest intended unit that still fits one implementation
context and one reviewable commit:

- one end-to-end operator or worker outcome;
- at most one schema migration, one external provider, and one new dashboard
  workflow;
- normally no more than three primary production packages, plus tests/docs;
- contract, failure, idempotency, and application-isolation tests;
- an independently deployable or demonstrable exit gate.

Split a slice if it needs unrelated providers, independent migrations, two UI
workflows, or cannot be stated as one acceptance scenario. Combine adjacent
slices only when the first has no useful outcome by itself.

Every slice ends with unit and relevant real-PostgreSQL tests, type/lint/format
checks, replay/failure tests for durable work, dashboard/operations visibility,
and a Spore/Mycologist/generated-third-app isolation test where scope is
material. Secrets, raw health data, access tokens, and unrestricted provider
payloads never enter prompts, logs, or Mnemon.

## Dependency map

```mermaid
flowchart LR
  M01[01 Mnemon] --> M04[04 Measurement]
  M02[02 Production platform] --> M03[03 Portfolio and integrations]
  M03 --> M04
  M03 --> M05[05 Scheduling and intake]
  M04 --> M04S05[M04-S05 object storage]
  M04 --> M06[06 eve marketing team]
  M05 --> M06
  M06 --> M07[07 Owned content]
  M07 --> G2S00[G2-S00 production proofing]
  M04S05 --> G2S00
  G2S00 --> M08[08 ASO and stores]
  M04S05 --> M08
  M04 --> M09[09 Lifecycle messaging]
  M07 --> M10[10 Experiments and learning]
  M08 --> M10
  M09 --> M10
  M10 --> M11[11 Social and community]
  M04S05 --> M11
  M10 --> M12[12 Paid acquisition]
  M11 --> M13[13 Earned autonomy]
  M12 --> M13
  M13 --> M14[14 Product lifecycle]
  M14 --> M15[15 Engineering and release]
  M15 --> M16[16 Complete company]
```

M01, M02, and the domain-only part of M03 can proceed independently. Live
provider credentials wait for M02's secrets, recovery, and telemetry gates.
M04-S05 feeds large artifacts into M07 media, M08 screenshots, M11 social
packages, and oversized store exports. G2-S00 blocks approval-gated store
writes until the owned-content loop is live-proven.

## Named first adapters

Every remaining write or intelligence slice names a first third-party product.
Lantern owns policy, digest, approval, budget, reconciliation, and evidence.
The product is a pinned adapter; provider objects never enter domain models.
Alternatives are fallbacks when an application already runs them, not an
invitation to rebuild the capability in-house.

| Slice / capability            | First adapter (preferred)                                                       | Acceptable fallbacks                                  | Do not build / reject                                                                  |
| ----------------------------- | ------------------------------------------------------------------------------- | ----------------------------------------------------- | -------------------------------------------------------------------------------------- |
| M04-S05 large artifacts       | Garage (self-host) or hosted S3/B2/Wasabi via S3 API                            | Existing `LANTERN_BACKUP_S3_URI` bucket               | Archived MinIO as a new dependency                                                     |
| M07-S03 draft translation     | DeepL API (proposal tool only)                                                  | Google Cloud Translation                              | Crowdin/Phrase/Lokalise/Tolgee as review SoT                                           |
| M08 store writes              | Official ASC API + Google Play MCP; ASO Connect behind Lantern approval adapter | Pinned Fastlane where needed                          | AppAgent runtime or direct ungoverned MCP writes                                       |
| M08 ASO intelligence          | app-market-mcp public observations + AppTweak `source_claim` metrics            | Temporary ASO Copilot; DataForSEO                     | External ASO history SoT, private APIs, or estimates promoted to facts                 |
| M08 / M11 review ops          | Official Play/ASC reviews; AppFollow for inbox/reply if needed                  | —                                                     | Treating third-party ranks as facts                                                    |
| M09 lifecycle journeys        | Dittofeed (MIT, optional Compose profile)                                       | Customer.io / OneSignal / Braze if already used       | Novu for marketing journeys; recipient PII in Mnemon                                   |
| M10 experiment statistics     | GrowthBook (flags + stats)                                                      | Statsig / Eppo if already paid                        | In-house A/B statistics engine                                                         |
| M10 / M14 product observation | PostHog                                                                         | App's existing analytics                              | Dual SoT between PostHog and GrowthBook                                                |
| M11 social multi-network      | Postiz (self-host; license review before default image)                         | Ayrshare or Late.dev (hosted)                         | Per-network OAuth for 8 platforms first                                                |
| M11 social canary             | One official platform API                                                       | —                                                     | Private/login-evasion social agents                                                    |
| M12 paid media                | adport (preview-first CLI/MCP) + official Meta/Google Ads MCPs                  | Pipeboard only if already in use                      | Unified in-house ads API                                                               |
| M05 / M16 product feedback    | In-house Lantern feedback intake (contracts + Payload + evidence)               | Configured first-party feed if an app already has one | Fider integration (rejected: not worth the adapter cost; needs Lantern-shaped changes) |
| M16 support / incidents       | Chatwoot (support)                                                              | App's existing support tool via adapter               | Embedding a full support CRM in Lantern                                                |
| M05 researcher public web     | UnifAPI Agents as `source_claim` sensors                                        | Manual market-claim path already shipped              | Unverified scrape as fact                                                              |
| M15 coding sandbox            | Eve worktrees + E2B or Daytona isolate                                          | —                                                     | Unbounded host-network coding agents                                                   |
| M15 security gates            | Semgrep / CodeQL / OSV                                                          | Existing CI checks                                    | LLM-only security claims                                                               |
| M16 subscription revenue      | RevenueCat or Adapty (read-only)                                                | Store proceeds already collected                      | Payments product inside Lantern                                                        |

Control plane: Paperclip is the product; the OpenSoul pin is the dated
inspection/distribution snapshot for the signed task boundary.

## M01 — Tenant-safe Mnemon memory

Goal: production semantic recall without changing the authoritative memory
contract.

### M01-S01 — Import, own, and prove the baseline

Implemented: the copied source is an in-house `packages/mnemon` workspace
package; its recorded origin revision and retained license establish provenance,
not update authority. `scripts/mnemon.sh` provides focused build, typecheck,
unit, PostgreSQL integration, parity, and fail-closed origin checks. Root build,
typecheck, lint, formatting, and test gates include the owned source, while it
remains outside production images until explicitly enabled.

Exit met: a clean checkout reproduces the build and tests and contains no
copied dependencies, caches, generated `dist`, standalone Compose stack, or
second lockfile. The PostgreSQL suite passes against an isolated pgvector
database; embedding-provider parity remains an explicit optional gate.

### M01-S02 — Add hard namespaces to in-house Mnemon

Implemented: every Mnemon instance requires one validated opaque `namespace`.
Settings, insights, edges, and operation logs store it; uniqueness and ordered
indexes include it; every duplicate candidate, entity lookup, recall signal,
graph traversal, read, mutation, count, and log query binds it. Composite
PostgreSQL foreign keys require both edge endpoints to exist in the edge's
namespace. Namespace values remain case-sensitive and are never derived from
agent output.

Exit met: real-PostgreSQL tests store identical content and entities in three
namespaces and prove recall, search, list, related traversal, logs, reads,
forget, embedding settings, and entity dictionaries cannot cross scope. A raw
cross-namespace edge insert fails with foreign-key violation `23503`.

### M01-S03 — Implement `MnemonDerivedMemoryBackend`

Implemented: `@lantern/memory` owns a configurable Mnemon adapter backed by
canonical managed upserts. Namespaces are derived only from lowercase company
and application UUIDs. Projection carries memory class, sensitivity,
confidence, evidence IDs, provenance, validity, and trace metadata. Supersede
removes the prior projection; invalidate loads the canonical record to select
the correct namespace; rebuild excludes invalidated and superseded history.
Schema, connection/query/embedding timeouts, embedding protocol/model/
dimensions/key, and fail-versus-keyword degradation are configurable. Keyword,
entity, and graph retrieval require no embedding service.

Exit met: real-PostgreSQL tests cover retain, supersede, invalidate, duplicate
rebuild requests, embedding degradation, and replay of every outbox item. Each
canonical UUID has one Mnemon row and only current memory remains active.

### M01-S04 — Scoped recall and operations

Build: recall Mnemon IDs before agent work, hydrate only current authorized
PostgreSQL records, bound prompt context, and fall back to PostgreSQL recall on
failure; add Payload projection lag/dead letters/latency/index size/last rebuild
and retry, rebuild, and consistency-check commands; remove active Hindsight
runtime documentation/configuration.

Exit: dropping the Mnemon schema and rebuilding restores equivalent scoped
recall; a Mnemon outage degrades ranking but loses no work or facts.

Implemented: marketing runs now send a bounded task-derived query to Mnemon,
then hydrate ranked IDs through current PostgreSQL company/application,
sensitivity, validity, invalidation, and supersession policy. Failures are
logged and fall back to PostgreSQL recall. The worker continuously projects the
transactional outbox. Mnemon uses the in-house llama.cpp-compatible
`nomic-embed-text` endpoint by default with keyword fallback, and all endpoint,
model, protocol, dimension, timeout, and failure-mode settings remain
overridable.

Payload commands expose per-application status/consistency (lag, dead letters,
latency, index size, last rebuild, missing/stale IDs), dead-letter retry, and
rebuild operations. Each command is authenticated and audit recorded.

## M02 — Production platform certification

Goal: make live provider integration safe on a Linux VPS.

### M02-S01 — Secrets and service identities

Build: formalize external secret references; support environment/file-backed
resolution first; separate migration/API/worker/Payload database roles; support
service-credential rotation; use maintained OIDC from Payload/OpenSoul where
available and their maintained password fallback otherwise—never new auth code.

Exit: log/serialization tests cover every resolver path and services fail closed
with useful health state when a secret or scope is absent.

Implemented: `@lantern/config` provides redacting environment/file-backed
secret resolution and startup failure diagnostics. Migration, API, worker,
Payload, and read-only dashboard database identities are separate; an
idempotent provisioner rotates runtime database passwords and maintains grants.
Payload commands require a named service identity and a bounded current/previous
credential window. Human authentication remains in maintained Payload and
Better Auth implementations; future OpenSoul federation must use an
upstream-maintained OIDC integration or its maintained password fallback.

Exit met: unit/API tests cover environment, file, ambiguity, permission,
content, serialization, named-identity, and rotation paths. A clean PostgreSQL
18 acceptance run proved migrations, one-shot queue initialization, runtime
role provisioning and password rotation, restricted API/worker queue startup,
and dashboard write denial. Missing required material terminates startup with a
named, redacted diagnostic, leaving the orchestrator health check failed.

### M02-S02 — Telemetry and actionable alerts

Build: add OpenTelemetry across API, queue, worker, model, memory, and adapters;
measure queue age, dead letters, provider errors/latency, spend, reconciliation
gaps, and projection lag; ship structured stdout through a replaceable
collector while retaining bounded rotation/journald; link alerts to Payload.

Exit: controlled model, poisoned-job, projector, and budget failures each yield
correlated logs, metrics, dashboard state, and one non-duplicated alert.

Implemented: the API and worker initialize OpenTelemetry with private
Prometheus listeners and an optional OTLP/HTTP trace exporter. HTTP, pg-boss,
agent runs, model execution, memory projection, and external actions report
correlated spans and bounded-cardinality metrics. Stable fingerprints upsert
terminal run failures, external-action reconciliation gaps, and projection
failures into searchable PostgreSQL alert state; Payload shows open/critical
totals and actionable run/application context without replacing the audit log.

Exit met: focused unit and real-PostgreSQL-gated tests cover configuration,
error preservation, failure-path alert production, fingerprint deduplication,
occurrence counts, dashboard mapping, and alert rendering. Structured stdout
remains the canonical log stream with Docker/journald rotation; collector and
paging products remain replaceable deployment choices.

### M02-S03 — Backup, restore, and crash recovery

Build: automate encrypted PostgreSQL backup/validation/isolated restore; verify
Payload/Lantern recovery order, pg-boss leases/dead-letter replay, and external
action reconciliation after worker termination; back up Mnemon as an integral
Lantern schema and reconcile it from canonical records after restore; add
systemd units and VPS verification while keeping Compose for local/optional
deployment.

Exit: a scripted disaster drill restores authoritative state, rebuilds Mnemon,
and resumes work without repeating a recorded remote side effect.

Implemented: backup now produces a validated age-encrypted bundle containing
the Lantern dump (including Mnemon), the Payload custom-format dump, and an
explicit recovery-order manifest. Restore is restricted to isolated database
names, verifies encrypted and plaintext digests, restores Lantern before
Payload, reconciles expired external-action leases, and reconciles Mnemon
namespaces from canonical memory. Worker-crash redelivery accepts a persisted
`running` run as a new attempt, while dead-letter replay changes pg-boss and the
authoritative run atomically. Native systemd has nightly backup and explicit
operator-run recovery-drill units; Compose remains unchanged for local use.

Exit automated: focused tests exercise encrypted-bundle contents, restore
ordering and target refusal, exact Mnemon replacement, run resumption,
transactional dead-letter replay, and the no-repeat reconciliation state. A
real disposable PostgreSQL drill and a clean Ubuntu/systemd drill are required
before production launch and must be recorded as deployment evidence.

## M03 — Dynamic portfolio and integrations

Goal: make application onboarding and provider configuration complete operator
workflows.

### M03-S01 — Complete application onboarding

Implemented: application profiles include platforms, native identifiers,
locales, primary/additional hosts, repositories, stores, analytics identity,
lifecycle stage, goals, and versioned product-policy and marketing-role packs.
`valid` is derived from the activation checklist rather than persisted, and
`archived` is the operator name for the terminal `retired` operational status.
PostgreSQL locks each transition, rejects invalid state changes, returns stable
ordered readiness issues, and serializes activation by hostname so two active
applications cannot claim the same public route.

Payload now displays each application's readiness checklist and provides
explicit activate, pause, and archive commands through Lantern's audited
command boundary. Public content routing reads active application hosts from
the same Lantern PostgreSQL profiles used by workers; the Spore/Mycologist and
generic environment host maps have been removed.

Exit automated: unit and HTTP tests prove transition policy and exact readiness
failures; real-PostgreSQL coverage creates and activates a generated
`forest-guide` application and resolves its public host without source or
deployment-map changes. The existing generic PageSpeed capability loads that
same stored host and requires the application to be active. A live provider
call remains an environment-dependent smoke test.

### M03-S02 — `IntegrationConnection` and health

Status: **delivered**.

Build: persist provider, capabilities, app scope, secret ref, granted scopes,
account identity, manifest revision, health, and last check; add Payload CRUD,
disable, and worker-run checks; normalize auth/rate-limit/scope/config/outage
failures; disallow shared connections unless explicitly portfolio-scoped.

Exit: fake providers demonstrate healthy, expired, under-scoped, rate-limited,
and unavailable states without exposing credentials.

Delivered: the canonical connection contract and PostgreSQL store distinguish
adapter code from an installed provider account. Connections bind to one
application by default; company-wide visibility requires an explicit portfolio
scope. Payload and operator APIs create, edit, reversibly disable, inspect, and
queue health checks. The worker owns credential resolution and provider I/O and
normalizes successful, expired, under-scoped, rate-limited, misconfigured, and
unavailable outcomes. The dashboard exposes only opaque environment-variable
references, never credential values. Unit coverage uses fake providers for
every normalized outcome; PostgreSQL coverage proves isolation and explicit
portfolio sharing.

### M03-S03 — OpenSoul organizational adapter

Build: pin a reviewed Lantern fork; bind OpenSoul company/project/agent/task IDs
to Lantern IDs; sign expiring nonce-protected requests/callbacks; reconcile
progress, result, cost, evidence, and cancellation; implement exact-digest
approval in the fork or leave approval solely in Payload until supported.

Exit: an OpenSoul task creates queued Lantern work, survives restarts, and never
executes a model/provider in either HTTP process.

Delivered with one explicit deployment deviation: Lantern pins upstream
OpenSoul at `32c1d1cbcb84bffbca39068367ef1ec33daa33c2` as the current inspection
reference because upstream is now a Paperclip distribution; a production
Lantern-maintained fork does not yet exist. The stable Lantern-side bridge binds
company/project/agent/task identities, authenticates canonical requests with
short-lived HMAC signatures and durable nonces, persists a recoverable intent,
queues only through the atomic run/message/pg-boss path, and reconciles ordered
progress, terminal result, cost, evidence references, and cancellation. Startup
recovers unattached intents. Exact-digest approval remains solely in Payload and
is explicitly identified in every snapshot. The fork adapter and deployment are
tracked in [the adapter guide](opensoul-organizational-adapter.md).

## M04 — Unified measurement

Goal: drive decisions with independent normalized product and marketing data.

### M04-S01 — Metric and raw-artifact contracts

Implemented: the shared company schema defines content-addressed raw artifacts,
metric series and dimensions, exact decimal observations and windows, units,
identity coverage, attribution confidence, normalization revisions, freshness,
and versioned collection cursors. PostgreSQL stores bounded raw bytes and
append-only observations. One transaction writes or reuses the artifact and
series, appends observations, advances a locked cursor by exactly one version,
and emits the durable event; a failure records explicit error state without
silently inventing data. Payload shows per-application collection freshness and
portfolio stale/failed totals from Lantern's read projection.

Exit met: a real-PostgreSQL fixture re-normalizes the same artifact with v1 and
v2 normalizers and proves the source artifact, v1 observation, linked evidence,
and existing experiment decision remain unchanged. Separate cases prove
cross-application rejection, digest validation, cursor conflict rollback, and
failed-collection watermark retention.

### M04-S02 — GA4 read-only collector

Implemented: the worker uses the official GA4 Data API `runReport` endpoint and
Google's maintained service-account authentication library. Application-scoped
connections bind a property, least-privilege read-only grant, and worker-only
secret reference. Payload queues bounded traffic or conversion definitions;
the worker injects closed-day ordering and incremental overlapping windows,
stores the exact response artifact, emits deterministic normalized observations,
and advances a versioned cursor. Metrics, dimensions, streams, conversion
events, lookback, overlap, and row cardinality are all bounded. Consent,
coverage, identity-coverage, and attribution-confidence caveats remain explicit.

Exit met: adapter and runtime fixtures prove exact request construction,
missing-value behavior, rate-limit classification and recovery, retry overlap,
checkpoint preservation, deterministic duplicate reuse, and cross-application
rejection. A real-PostgreSQL integration test proves two overlapping runs retain
both exact artifacts and a revised metric value while advancing the cursor. An
empty or absent GA4 value creates no observation and is never silently zero.

### M04-S03 — Search Console collector

Implemented: an official read-only Search Analytics adapter collects bounded
clicks, impressions, CTR, and average position reports over explicit query,
page, country, and device dimensions. The connection, product pack, configured
host, and live Google property response must bind to the same exact URL-prefix
or `sc-domain:` property. Query-level reports have a stricter row ceiling and
confidential artifact classification. Finalized Pacific-date windows re-read a
delayed overlap, retain the exact provider response, and feed the shared
measurement freshness projection.

Exit met: adapter and runtime fixtures prove exact property verification,
least-privilege scope, bounded requests, missing-as-unknown behavior, classified
retries, checkpoint preservation, Pacific-day normalization, duplicate reuse,
conflicting-duplicate rejection, and cross-application refusal. A
real-PostgreSQL integration test proves overlapping revised rows remain
immutable and the cursor advances only after an atomic successful write. This
slice is not yet real-service tested with a live Google property.

### M04-S04a — Apple App Store Connect reports

Implemented: a provider-neutral, bounded store-report command contract and
collector registry plus the Apple read-only Analytics Reports adapter. The
worker uses a pre-created ongoing report request, verifies its exact app
binding, checks every segment's declared size and MD5 checksum, retains the
original compressed bytes with exact API metadata responses, and maps columns
by name. Downloads, discovery/engagement, purchases, sales, proceeds, and
paying-user observations flow through the shared immutable measurement ledger.
Purchases evidence is confidential; privacy and coverage caveats remain on the
cursor. `jose` owns ES256 JWT mechanics and `csv-parse` owns TSV mechanics;
Lantern owns authorization, bounds, provenance, and normalization.

Exit met at implemented + fixture-tested: contracts, JWT claims, pagination,
multi-segment preservation, checksum and URL rejection, cross-app refusal,
failed-cursor preservation, Payload queueing, health checking, and dashboard
controls are covered. Real-service App Store Connect testing remains pending.
The current 512 KiB PostgreSQL artifact ceiling deliberately rejects larger
reports; an object-storage artifact tier is future work rather than truncating
evidence. The 1,250-row ceiling also guarantees that the widest supported
purchase mapping cannot exceed the ledger's 5,000-observation transaction
limit.

### M04-S04b — Google Play reporting and remaining store signals

Implemented: Google Play now uses the shared store-report contract and registry
with an exact `applications/<package>` binding. The read-only worker path uses
the Play Developer Reporting API for daily crash and ANR metrics and the
Android Publisher reviews list endpoint for confidential raw review evidence.
It normalizes only daily star-count buckets from reviews, avoiding personal
identifiers and unbounded per-review metric series. Missing provider values are
unknown, not zero. Service-account credentials remain worker-only; both
provider scopes, application ownership, product-pack package identity, page,
row, byte, date, and metric schemas fail closed.

Exit met at implemented + fixture-tested for the API-backed quality and ratings
sources: the provider-neutral ledger accepts both Apple and Google revisions,
while provider tests cover exact requests, raw provenance, missing values,
application mismatch, pagination bounds, retry classification, worker health,
Payload queueing, and operator controls. Real-service Google Play testing is
pending.

### M04-S04c — Store export reports and remaining Apple signals

Implemented at fixture-tested level: a distinct
`google-play-cloud-storage` adapter binds one `pubsite_prod_rev_*` bucket and
one package in the connection identity and accepts only the provider's storage
read-only scope. It collects country-breakdown installs, Store Performance
acquisition, ratings history, and account-wide earnings ZIPs; earnings rows are
filtered to the selected package and retain merchant-currency dimensions.
Exact object generations, update times, ETags, checksums, listing responses,
and original bytes form immutable raw evidence. Generation-pinned downloads,
UTF-16 CSV parsing, ZIP expansion, rows, pages, objects, and bytes all fail
closed at bounded limits. Current and prior report months are re-read so a
corrected generation becomes new evidence; missing reports remain unknown.

Automated exit evidence covers all four normalizers, exact bucket/package and
scope enforcement in command/runtime/health paths, account-wide finance
filtering, correction generations, missing-as-unknown behavior, checksum
failure, and retry of a disappeared pinned generation. A real-service bucket
smoke test is still pending, so this integration is not claimed end-to-end or
production proven. Apple ratings/reviews and quality remain deferred: this
slice found no need to broaden the proven Apple Analytics Reports read path
without a separately reviewed privacy-safe official contract.

### M04-S05 — S3-compatible object-storage artifact tier

Status: **implemented and locally tested; credentialed Garage/S3 execution
pending**. The production-adapter smoke path is available as
`pnpm smoke:artifact-s3` and documented in
`docs/artifact-s3-live-smoke.md`; its presence is not a live result.

Build: content-addressed artifact backend behind the existing `RawArtifact`
contract; store digests, sensitivity, and provenance in PostgreSQL; put bytes
larger than the 512 KiB PostgreSQL ceiling in an S3-compatible bucket; reuse
the deployment pattern already used by `LANTERN_BACKUP_S3_URI`. Prefer Garage
on a small VPS or a hosted S3/B2/Wasabi bucket. Do not adopt archived MinIO as
a new dependency. Authorization, application scope, and evidence immutability
remain in Lantern; the bucket is a blob backend, not a second evidence store.

Exit: a store-export ZIP or screenshot over 512 KiB retains the same digest
contract as small PostgreSQL artifacts; restore/rebuild never requires the
bucket to be authoritative for policy; missing objects fail closed rather than
truncating evidence.

Delivered: `RawArtifact` remains the ingest/read contract while PostgreSQL now
records exactly one byte location. Inline bytes retain the 512 KiB ceiling;
larger bounded payloads use an application-keyed, content-addressed
`ArtifactBlobStore` implemented with the current AWS S3 SDK. Worker configuration
supports Garage and hosted S3-compatible endpoints, path-style addressing,
server-side encryption, KMS, standard credential variables and private `_FILE`
credentials. Reads rehydrate and verify size plus SHA-256, and missing/corrupt or
cross-application objects fail closed. Unit tests cover S3 request scoping and
integrity behavior; disposable-PostgreSQL coverage proves external placement and
rehydration. A credentialed bucket smoke test remains outstanding, so this is
not real-service tested or production proven.

## M05 — Scheduling and intelligence intake

Goal: continuously turn fresh evidence into bounded work.

### M05-S01 — Durable schedules and run templates

Status: **delivered and real-PostgreSQL tested**.

Build: app-scoped cadence/timezone/jitter/capability/input/policy/idempotency;
singleton scheduler lease that creates normal runs/jobs; explicit missed-window
and catch-up limits; Payload CRUD, next/last run, pause, and run-now; onboarding
seeds schedules as data.

Exit: concurrent schedulers produce exactly one run per window across restart
and daylight-saving boundaries.

Delivered: canonical schedules persist an application-scoped run template,
five-field cron cadence, IANA timezone, deterministic jitter, misfire policy,
grace interval, and bounded catch-up. PostgreSQL materializes each logical
occurrence under a composite unique key and leases it with `SKIP LOCKED`; the
worker reconciles the deterministic run idempotency key before enqueueing, so
a crash between queueing and marking the occurrence cannot create another run.
Paused or retired applications are excluded from new claims. An occurrence
already leased at the instant of a lifecycle transition may still enqueue and
remains auditable; lifecycle pause does not cancel claimed work. The worker
uses a non-overlapping poll loop with logged failures and graceful shutdown.

Authenticated REST and Payload command boundaries support create, optimistic
update, pause/resume, and idempotent run-now. Payload shows each schedule's
next run and exposes pause/resume and run-now controls. Unit tests cover
timezone/DST behavior, deterministic jitter, skip/latest/catch-up, unknown
capability refusal, lease release, and crash reconciliation. A disposable real
PostgreSQL test proved two concurrent scheduler owners claim one occurrence and
that an expired lease is recovered once while the next cadence window remains
independent. Onboarding seed templates remain product-pack work rather than a
hard-coded core default.

### M05-S02 — Voice-of-customer and market evidence

Status: **in progress; generic foundation, Google Play app reviews, configured
first-party feedback/support feeds, read-only Chatwoot support themes, typed
competitor source claims, UnifAPI SERP sensing, operator privacy suppression,
and in-house product-feedback intake implemented**.

Build: generic paginated sensor port with official/terms constraints, cursors,
quality, and provenance; ingest app reviews first, then configured feedback or
support summaries; represent competitor claims as observations; redact
personal/health data before prompts or memory.

Exit: malicious text stays inert, deletion/redaction is honored, and customer
identity never reaches company memory.

Delivered so far: `evidence.collect.customer_voice` runs through the normal
application-scoped queue and a provider registry with an explicit official-API
and terms-reference contract. The first adapter reads bounded Google Play
`reviews.list` pages. It never returns or logs author names. Stable provider
identifiers are one-way hashed, and deterministic redaction removes direct
identifiers, built-in health terms, and schedule-configured sensitive terms
before immutable evidence is written.

The mutable current-item index points at immutable evidence versions.
Corrections require a newer provider timestamp; equal-timestamp conflicts fail
closed; explicit deletions create content-free tombstones. Marketing prompt
queries return only current active versions, strip the correlation hash, and
retain an explicit untrusted-data marker. The shared collection cursor records
freshness and resumes bounded pagination. Fixture tests cover malicious text,
PII/health redaction, cross-application refusal, cursor cycles, pagination,
corrections, stale versions, and tombstones; real PostgreSQL proves migration,
version selection, deletion filtering, and cursor persistence.

The configured `customer-voice-feed` adapter now binds one application-scoped
connection to an exact allowlisted HTTPS endpoint and worker-only bearer
secret. It requires the narrow `customer_voice.feed.read` scope, rejects
redirects and endpoint aliases, enforces a streamed 512 KiB/100-item page
ceiling, and accepts only `feedback` or `support_summary` records in the
Lantern-owned versioned schema. Provider timestamps and explicit tombstones
feed the existing immutable correction lifecycle; a credential-free HTTPS
terms reference is retained as provenance. Unit and command/UI tests cover the
happy path, project/provider/scope/secret mismatches, unsafe URLs, malformed or
oversized responses, timeout and retry classification, and redaction before
persistence. Real-service verification remains pending.

A provider-neutral live smoke verifier and `pnpm smoke:customer-voice` now run
the production Google Play review, first-party feed, or Chatwoot sensor with the
same secret-reference and timeout conventions as the worker. It validates exact
account/provider binding, shared response schema, page bounds, and HTTPS terms
provenance while emitting only aggregate counts and hashes. Credentialed runs
remain pending and the smoke does not claim scheduled ingestion persistence.

The first source-side support adapter reads Chatwoot's official paginated
conversations endpoint using an application-scoped, worker-only API token. It
never projects messages, contacts, senders, attachments, or arbitrary provider
labels. Operators explicitly allow a bounded lowercase label taxonomy; only
those labels plus conversation status, priority, and timestamps become
`support_summary` evidence. Exact HTTPS account binding, host allowlisting,
offset-safe pagination, retry classification, and the existing privacy and
immutable-version lifecycle are enforced. Fixture, worker-handler,
command-boundary, and Payload tests are complete; live Chatwoot verification is
pending.

This is deliberately only a privacy-minimized theme sensor. It does not satisfy
the broader [Chatwoot integration specification](lantern-chatwoot-integration-spec.md):
there is no inbound webhook edge, case-level conversation capability, private
note or handoff action, AgentBot participation, or support-to-product learning
projector yet. Those capabilities are sequenced under M16-S01 after the passive
sensor receives credentialed verification.

`evidence.record.market_claim` now records manually or agent-researched public
competitor statements without promoting them to facts. Its strict contract
requires a clean credential-free HTTPS source URL, capture and optional
publication timestamps, explicit confidence, and a bounded freshness period.
The immutable Evidence content is typed `market_claim`, marked
`epistemicStatus: source_claim` and `untrusted: true`, and linked to a lifecycle
Observation whose wording remains explicitly a source claim. Deterministic IDs
and a content-addressed queue key make retries and duplicate submissions
idempotent. The worker verifies the run's company/application binding before
persistence. Unit, command-boundary, Payload UI, and disposable PostgreSQL
tests cover unsafe provenance, future timestamps, project mismatch, partial
failure recovery, replay, and application isolation. This path stores the
submitted claim and reference only; it does not fetch, archive, or independently
verify the source page.

Authenticated Payload operators can submit an idempotent redact or delete
request against a current customer-voice evidence ID. The deterministic path
appends a content-free privacy tombstone, atomically removes the item from
model selection, records actor and intent, invalidates same-company memories
linked to any version of the item, and sends those invalidations to
Mnemon through the existing outbox. The durable request also blocks later
collector runs from recreating evidence for the suppressed provider item.
Tests cover request validation, actor propagation without logging the reason,
replay, tombstone selection, linked-memory invalidation, Mnemon outbox work,
and non-resurrection. This is operational suppression over sanitized immutable
evidence, not a claim of physical erasure; hard-erasure/crypto-shredding policy
remains future work.

Lantern's in-house product-feedback intake is now delivered without Fider. Its
strict contract deliberately accepts no customer identity fields. Payload can
record application-scoped feedback and triage it with optimistic versions,
audited status/priority transitions, and redacted reasons. Submission text is
deterministically redacted before one atomic transaction appends immutable
customer-voice evidence and the mutable workflow row. It reuses the same
privacy tombstones, model filtering, and Mnemon invalidation path as collected
reviews. Request IDs make both submission and triage replay-safe; conflicting
reuse and cross-application access fail closed. The dashboard exposes current
sanitized text, evidence linkage, lifecycle, and triage state. Unit, command/UI,
migration, and disposable-PostgreSQL tests cover strict identity rejection,
PII/health redaction, audit minimization, replay conflicts, stale versions,
project isolation, and deletion tombstones.

Still pending in this slice: credentialed Google Play/feed/Chatwoot smoke tests
and broader UnifAPI public-data operations. The first researcher sensor now
normalizes UnifAPI SERP rows to `market_claim` / `source_claim`; its live
provider contract is captured as a sanitized, offline Nock Back recording and
replayed through both adapter and billed-tool integration tests.
optional page
archives belong in the M04-S05 object-storage tier. Google Play does not emit
reliable review-deletion tombstones, so absence is never treated as deletion.
Apple ratings/reviews remain deferred to the official ASC contract in M08-S01.

The billed-tool accounting prerequisite for the remaining researcher sensors is
implemented. An Eve invocation is bound to one active run, exact tool grant, and
exact application-scoped integration connection before Lantern reserves that
application's budget. Lantern persists only the request digest, records the
provider-dispatch boundary, stages a bounded result or failure before settling
actual cost, and replays terminal results idempotently. A call whose provider
effect is uncertain becomes `ambiguous`, retains its reservation, and cannot be
automatically replayed. Contract, policy, recovery, HTTP-boundary, and real
PostgreSQL state-transition tests are present. The researcher now receives only
enabled application-scoped UnifAPI connection IDs in its durable run binding.
Its Eve tool invokes version-pinned direct HTTP `POST /seo/serp` with bounded
input/output, stable call id, timeout, no redirects, and explicit
definitive-versus-ambiguous failure handling. Actual credits settle the
application reservation. Successful terminal results replay without provider
redispatch and deterministically project safe HTTPS rows into immutable source
claims and Observations. The provider secret stays in the researcher process;
Lantern HTTP receives only its authorized environment-reference name.
Credentialed provider proof remains pending.

### M05-S03 — Opportunity ranking and planning cadence

Status: **complete; deterministic ranking, weekly marketing-director cadence,
audited operator disposition, and authorized memory provenance delivered**.

Build: configurable scoring of evidence quality, impact, confidence, effort,
fit, risk, and freshness; marketing-director weekly proposals; audited
accept/reject/defer reasons; Mnemon recall of authorized prior patterns.

Exit: recommendations cite authoritative records and operator decisions become
traceable evidence rather than hidden prompt history.

Delivered so far: each application owns a versioned ranking policy. The pure
scorer derives evidence quality from cited observation confidence, confidence
and risk from the immutable opportunity, and freshness from exponential
half-life decay; explicit normalized impact, effort, and product-fit
assessments complete the calculation. Effort and risk contribute inversely.
Every append-only evaluation freezes the exact policy, dimensions, score,
observation IDs, underlying evidence IDs, and evaluator identity, making later
policy changes safe and prior recommendations reproducible.

The authenticated planning API returns opportunities ordered by their latest
evaluation and appends accept/reject/defer dispositions with operator identity,
mandatory reason, timestamp, and idempotent request ID. Reuse with changed
intent fails closed, composite references enforce application isolation, and a
prohibited-risk opportunity cannot be accepted. Company events and searchable
audit events preserve the action trail. Focused unit and route tests plus a
disposable PostgreSQL suite prove scoring, half-life behavior, citations,
policy versioning, replay conflicts, project isolation, and refusal behavior.

Payload now batch-loads each application's policy, complete opportunity
specification, latest evaluation, citations, and latest disposition through its
SELECT-only Lantern connection. Authenticated operators can configure weights,
evaluate impact/effort/fit, and record accept/reject/defer decisions. These
writes cross the private signed command boundary and reuse the same operator
service, validation schemas, planning store, idempotency IDs, and audit path as
the public operator API; Payload contains no scoring or persistence authority.

Payload can idempotently install a standard Monday 09:00 application-timezone
opportunity review. The dedicated `marketing.opportunity_review` capability
uses the large-model tier and produces evidence-backed weekly priorities while
remaining unable to create experiments or promise budget. The scheduler does
not lease marketing work while the application's model-action control is off.

Marketing recall is application-scoped and limited to public/internal records.
Mnemon remains an advisory ranker over authoritative PostgreSQL records. Model
outputs may cite only IDs actually returned by the authorized recall; unknown
IDs fail permanently before any lifecycle, memory, or action materialization.
Accepted citations are preserved in the idempotent lifecycle report and events,
so recommendations retain inspectable memory provenance without making memory
authoritative.

## M06 — Complete marketing organization

Goal: turn generic capabilities into a coordinated, versioned team.

### M06-S01a — eve agent runtime foundation

Status: **complete at framework-foundation level; production role agents and
tool facades deliberately begin in M06-S01b**.

Build: pin the latest reviewed `eve` package and upstream revision; add one
Lantern Eve host with a transport-neutral invocation facade; map one Lantern
run to an Eve session/turn; expose only Lantern-owned typed tools and configured
MCP connections; propagate cancellation, deadlines, trace IDs, model class,
cost, and structured results; keep Eve persistence non-authoritative and
restart-reconcilable. Do not add XMPP yet.

Exit: one fixture agent completes, waits for input, cancels, resumes after host
restart, and cannot call an ungranted tool or cross application scope. The same
fixture passes Eve evals and Lantern run/ledger integration tests.

Delivered: reviewed `eve@^0.66.1` range with exact `0.66.3` lockfile
artifact/integrity and completed the 0.63/0.64 background-tool, task-delivery,
sandbox, and subagent-lifecycle migration audit plus the 0.65/0.66 audit that
deleted the two tool slots which had only disabled a former default (`todo`,
removed upstream in 0.65, and the now opt-in `ask_question`) and confirmed no
use of the removed skill, sandbox, channel-forwarder, or schema APIs;
a self-hostable Node Eve
fixture with deterministic framework eval; a transport-neutral `EveHost` and
public-client adapter; application-scoped durable run/session correlation;
cursor-based restart continuation; structured output and usage/cost capture;
deadline/cancellation propagation; fail-closed ambiguous creation; registry-
owned tool and connection grants; ungranted-tool cancellation; and a worker
waiting disposition that records an input-request lifecycle message. Unit,
framework, migration, and real-PostgreSQL tests cover these boundaries. No
production marketing capability has been moved to Eve yet; that is the first
work of M06-S01b, preventing a fixture from being mistaken for autonomy.

### M06-S01b — Role packs and durable delegation

Status: **implemented and locally compiled; a credentialed real-OpenAI turn and
clean-VPS restart exercise remain before this milestone is production proven**.

Build: Eve agents/role packs for director, researcher, growth analyst,
ASO/release manager, content strategist, writer/creative producer,
quality/compliance editor, and lifecycle manager; import reviewed
BrandCrew/Pulse CMO/Marketing Agent OS/ASO ideas with revision hashes; type tool
and MCP-method grants, schemas, escalation, model tier, and delegation depth;
every accountable handoff becomes a Lantern child run even when Eve uses a
local subagent internally.

Exit: a strategy request creates a restart-safe task graph whose nodes carry app
scope, budget, role revision, evidence, and terminal status.

Delivered: eight immutable role packs; exact source
revisions; typed Lantern tool grants and empty-by-default MCP method grants;
model tiers, escalation rules, role ownership, and bounded delegation; canonical
delegation candidates; deterministic evidence validation; role-revision-pinned
child runs with inherited trace/correlation and application scope; replay-safe
handoff keys; and application-scoped child queries. The production Eve
workspace defines one direct-OpenAI host per role with bounded token, cost,
context, and session limits and disables side-effecting framework tools. The
worker defaults to role-aware Eve HTTP routing, persists the authoritative
run/session binding, accounts through the application budget ledger,
materializes structured results through the existing deterministic policy
pipeline.
Local Eve build and manifest inspection pass for every role. No credentialed
model turn or clean Linux restart has been exercised yet, so this is not
production-proven autonomy.

### M06-S01c — Eve fleet control plane (RunWisp + Payload)

Status: **implemented in code and focused tests; credentialed Eve mid-turn
restart and clean-VPS cutover remain before production proven**.

Build: platform-scoped `eve_fleet_agents` desired state in Lantern PostgreSQL;
deterministic RunWisp TOML + agent-hosts/endpoints JSON; Unix-socket RunWisp
adapter; advisory-locked reconcile; OperatorCommandService `agent.*` commands;
Payload Agents list/detail/logs UI as view + command relay only; `eve-fleet`
recovery CLI; single `lantern-runwisp.service` (no per-role Eve systemd).

Exit: operator can inspect and start/stop/restart the eight marketing roles
through Payload; failed validate leaves live config untouched; worker reads
generated hosts JSON; recovery CLI works when Payload is down.

Delivered: contracts + migration seed for the eight marketing roles
(`20200`–`20207`); `@lantern/runwisp` was initially pinned to `^1.0.1`
(current dependency `^1.5.0`); server reconcile path;
Payload Agents views; deploy unit + ops docs. Mid-turn Workflow lock release
after restart is **not** production-proven — see
[eve-self-hosting-notes.md](eve-self-hosting-notes.md).

### M06-S02 — Review and compliance workflow

Status: **implemented and PostgreSQL-tested; real-model and production exercise
remain**.

Build: configurable brand voice, prohibited claims, disclaimers, citations,
locale and platform constraints; deterministic checks before model critique;
asset revision/issue lineage; independent reviewers by risk; stricter Spore
health policy through configuration, not forked code.

Exit: unsupported claims cannot become approvable, and policy revision explains
different decisions on the same draft.

Delivered in M06-S02a: application-configured brand phrases, prohibited claims,
claim-sensitive evidence requirements, triggered disclaimers, locale/channel
limits, and reviewer thresholds; deterministic evaluation before any model
critique; RFC 8785 canonical policy revisions; immutable asset snapshots and
linked review history; application-scoped citation validation; author/reviewer
separation; idempotent review requests; and an approval transaction that counts
only each distinct reviewer's latest passing verdict for the asset's exact
current content digest and current policy revision. Prohibited-risk assets fail closed. Unit, HTTP, schema,
and real-PostgreSQL tests cover these boundaries.

Delivered in M06-S02b: an authenticated queue endpoint creates an exact
asset/content/policy/locale-bound `marketing.quality` run only after the
deterministic evaluator passes; cited application evidence is explicitly
hydrated into the bounded Eve prompt; the generated `AgentResult` contract owns
a typed quality/compliance critique; and the worker rejects missing revisions,
binding drift, invented evidence, contradictory pass/error output, and any
side-effect proposal. Application-known evidence is separately filtered through
the model-readable sensitivity and lifecycle boundary. Completion re-reads
current state and re-runs the
deterministic evaluator before appending a model review with run, response,
model, role-revision, and critique provenance. Escalation is stored as failure.
`modelReviewRequiredFor` configures the risk levels that require a latest
passing model verdict in addition to the distinct-reviewer threshold. Payload
shows the review timeline, stale/current content and policy markers, findings,
and exact reviewed/current policy snapshots. Unit, HTTP, UI, schema, migration,
and disposable PostgreSQL tests cover these boundaries. No credentialed Eve
turn or production approval has been exercised.

### M06-S03 — Campaign and content-plan domain

Status: **complete; M06-S03a campaign coordination and M06-S03b reusable
templates/calendar editing implemented and PostgreSQL-tested**.

Build: campaign, brief, audience, content item, asset revision, distribution
plan, target metric, calendar, and links to opportunities/hypotheses/runs/actions;
allow public templates but not cross-app private facts.

Exit: one campaign coordinates web, store, lifecycle, and social deliverables,
each independently approvable and reconcilable.

Delivered in M06-S03a: canonical campaign, brief, target metric, distribution,
and deliverable contracts; application-scoped PostgreSQL campaign/reference/
deliverable/mutation records; connected opportunity → hypothesis → experiment
validation; exact asset-revision, Eve-run, and external-action provenance;
optimistic status/link mutations with canonical request-digest replay safety;
and derived readiness that never duplicates approval, asset, run, or action
authority. Completion fails until every deliverable is independently
distributed. The authenticated API exposes snapshot, create, transition, and
deliverable-link operations, while Payload shows all channel deliverables and
their current readiness. Disposable PostgreSQL coverage proves a single
campaign can coordinate web, store, lifecycle, and social items with different
readiness, detects asset drift without changing siblings, refuses cross-project
links without partial mutation, and preserves isolation even when two
applications reuse campaign and deliverable UUIDs.

Delivered in M06-S03b: immutable parameterized template blueprints; physically
separate company-shared public and application-private template tables; public
storage with neither application identifiers nor default values; application
templates with private typed defaults; application/company-scoped template
queries; deterministic instantiation into ordinary campaigns with exact source
scope/version/digest provenance; and one atomic optimistic calendar mutation
covering the campaign window plus selected deliverable due and distribution
times. The public blueprint is an AST of declared typed parameter references,
channel/risk/format structure, and bounded relative-day offsets rather than
free-form product copy. Disposable PostgreSQL tests prove shared-template reuse,
private-template non-disclosure and cross-application refusal, deterministic
date materialization, replay safety, template provenance, and rollback of the
whole calendar edit when one deliverable version is stale. Payload exposes the
template inventory and campaign calendar/provenance projection. No provider
write or credentialed Eve execution is part of this slice.

## M07 — Owned content

Goal: close the first promotion loop on directly controlled channels.

### M07-S01 — Payload draft and preview adapter

Build: typed create/update/archive requests and digests; drafts, media, SEO,
locales, previews; remote Lantern idempotency key; reconcile ambiguous success;
capture remote revision and preview evidence; show exact approval diff.

Exit: timeout after remote acceptance creates no duplicate, and any body change
needs a new digest.

Delivered: Lantern now derives an exact, application-scoped Payload draft
intent from the current provider projection and stores it as a risk-class-1
external action pending approval. The worker-only adapter creates, updates, or
soft-archives `_status: draft` documents, writes the stable Lantern document
key and action key into Payload, rejects stale remote revisions, and performs
an independent read after an ambiguous response. A confirmed projection and
immutable `payload:content_preview` evidence record are committed together in
Lantern PostgreSQL. Payload has authenticated previews, media references, SEO
and locale fields, and dashboard views for the exact approval diff and current
remote revision. Unit/API/UI tests cover digest drift, duplicate prevention,
stale/manual-edit rejection, archive behavior, loopback-only configuration,
and identity drift; a disposable PostgreSQL test covers the atomic projection,
evidence, and cross-application isolation. Provider behavior is simulated, so
this slice is tested but not yet real-service tested.

### M07-S02 — Approval-gated publishing

Build: publish/unpublish/schedule actions; remote revision recheck; stale
approval/manual-edit rejection; post-publication PageSpeed/search/delivery
evidence; recorded compensating unpublish/restore action.

Exit: research → draft → review → approval → publish → measurement → learning
survives a worker restart with one public mutation.

Delivered: Lantern now creates risk-class-2, exact-digest actions for publish,
unpublish, restore, and future-scheduled publication. The approved request
binds the application, draft/document key, target content digest, last observed
Payload revision, target public state, canonical URL, schedule, exact status
diff, and optional compensating action. Only an active draft backed by an
approved asset can publish or restore, application publishing controls are
rechecked by the worker, and a partial unique index prevents two unresolved
public mutations for the same document.

The worker fetches Payload again before PATCH, rejects manual revision drift,
writes a stable action key, and reconciles a lost provider response before any
retry. On restart, expired leases are requeued only for currently registered
reconciliation-safe capabilities; unknown capabilities remain stopped for
manual reconciliation. The public URL is then fetched to capture delivery, body digest,
canonical and robots metadata, and derived indexability; configured PageSpeed
is captured as a provider observation. That immutable evidence and an
application-scoped publication/compensation event are committed together.
The action queue's durable `next_attempt_at` is also the publication schedule,
so process restart does not lose approved future work. Payload's dashboard and
operator API expose publication history and compensation lineage.

Unit, API, UI, migration, and disposable-PostgreSQL tests exercise the safety
properties. Payload and PageSpeed are simulated, and the entire
research-to-learning exit has not been real-service or end-to-end exercised;
Search Console outcome attribution remains a later measurement/learning step,
not something inferred from immediate indexability.

### M07-S03 — Localization and creative variants

Build: translation/transcreation/market-claim distinction; source revision,
locale, reviewer, terminology, and fallback; text/Unicode/link/media/alt-text
validation; separate delivery and outcomes per variant. Keep Lantern as SoT for
variant lineage, stale-on-source-edit, review, market-claim evidence, and
publish eligibility. Do not adopt Crowdin, Phrase, Lokalise, or Tolgee as the
review or publish authority. Optional later proposal tool: DeepL (preferred) or
Google Cloud Translation for first-draft `translation` mode only; Eve still
owns transcreation, and deterministic checks still gate publish. Large media
bytes use M04-S05 rather than PostgreSQL.

Exit: source edits make dependent variants stale and only reviewed current
variants can publish.

Delivered: Lantern now owns application-scoped localized variant lineage for
each source asset and locale. The typed contract distinguishes literal
translation, transcreation, and evidence-backed market claims; records the
exact source revision and both canonical variant and Payload content digests;
and validates locale agreement, NFC/well-formed Unicode, HTTP(S) links, media
alt text, terminology, and reviewed fallbacks. Market claims can reference only
immutable evidence from the same application.

Each edit appends an immutable variant revision and resets review state. Review
identity comes from the authenticated operator session; neither the source
author nor the variant author can self-review. A database trigger marks every
dependent variant stale when its source asset digest changes. Payload publish
and restore proposals fail unless the matching localized variant is reviewed,
bound to the current source digest, and byte-for-byte represented by the active
Payload draft digest; the worker transaction repeats the check before recording
delivery. Publication events carry the variant ID and immutable measured
outcomes bind variant, publication, experiment, and evidence inside one
application. The Payload dashboard shows review state and per-variant outcomes.

Contracts, publication policy, HTTP routes, dashboard rendering, migrations,
and disposable-PostgreSQL behavior are tested. No machine-translation provider
was added: DeepL remains an optional future proposal tool, and no localized
variant has yet been delivered against a real Payload service.

## M08 — ASO, stores, and release promotion

Goal: manage storefront lifecycle through official interfaces.

Prerequisite: G2-S00 production-proofing and M04-S05 object storage for
screenshot and large-asset bytes. Do not start approval-gated store writes
while G2's owned-content loop remains only fixture-tested.

### M08-S01 — Store snapshot and ASO workspace

Update (2026-09-09): **M08-S01e app-market-mcp market evidence is implemented,
PostgreSQL-tested, and real-service tested. M08-S01f native rank history,
application-configured recurring templates, and batched Payload freshness are
implemented and PostgreSQL-tested. M08-S01g deterministic, evidence-derived
Apple keyword visibility opportunities are implemented and PostgreSQL-tested.
M08-S02a ASO Connect read validation is implemented and fixture-tested, with
credential-free subprocess validation exercised. Production-credential read
proof remains pending. M08-S02b approval-gated Apple metadata writes is the
next planned slice in that checkpoint. M08-S02c approval-gated Google Play
metadata publication is now implemented and fixture-tested. M08-S02d explicit
Apple locale creation is the next planned store-write slice.**

Status: **in progress; M08-S01a provider-neutral snapshot/proposal foundation,
M08-S01b Google Play MCP textual ingestion, M08-S01c official App Store Connect
textual ingestion, and M08-S01d AppTweak keyword source-claim ingestion are
implemented and PostgreSQL-backed; screenshot assets, live provider parity,
and additional ASO opportunity rule families remain pending. M08-S01e
app-market-mcp market evidence is now complete; see the dated update above**.

The [ASO capability integration plan](aso-integration-plan.md) defines provider
authority, normalized evidence kinds, recurring jobs, licensing boundaries, and
the M08-S01e through M08-S04 implementation sequence.

Build: version Apple/Google listings, localizations, screenshots, ratings,
reviews, and competitor evidence; create evidence-linked keyword/conversion
opportunities and exact listing diffs; Payload listing/readiness views.
Public competitor sets, share of search, keyword matrices, screenshots, and
rank movement come from app-market-mcp. AppTweak supplies complementary paid
volume/difficulty metrics, with DataForSEO as a fallback. Every provider result
is a `source_claim` observation—never a fact. Owned-app reviews stay on official Play/ASC APIs;
AppFollow is optional for inbox/reply operations later. Use ASO Connect only
behind separate Lantern read/write grants and the consequential-action approval
workflow. Do not run
AppAgent as a core component. ASO Copilot may be a temporary read-only history
aid or an implementation reference, never an authoritative database.
Screenshot composition uses Fastlane
snapshot/frameit or a screenshot SaaS; store bytes in M04-S05.

Exit: proposals cite current snapshots and refuse a listing revision changed
after analysis.

Google Play snapshots should use the operator-provided Google Play MCP through
Lantern's pinned MCP adapter and explicit read-method allowlist. The existing
native API collectors remain the comparison oracle until MCP parity is proven.

Delivered in M08-S01a: strict shared Apple/Google listing contracts cover
localizations, screenshot artifact references, aggregate ratings, and bounded
author-free review content. PostgreSQL stores immutable application-scoped
snapshot versions with evidence links, provider revisions, and canonical
digests. Evidence, opportunity, and screenshot references must resolve inside
the same application; screenshot digests must match immutable raw artifacts.
Proposal creation locks the application, binds the latest snapshot revision,
calculates a deterministic exact diff, rejects no-op or stale-base proposals,
and derives `current` versus `stale` whenever read. Authenticated API routes and
the Payload dashboard expose snapshots, exact diffs, citations, and readiness.
M08-S01a includes no provider invocation. Delivered in M08-S01b:

- the in-house Google Play MCP is pinned as a submodule and built into the
  worker image, with a native build helper for Linux VPS deployment;
- an application-scoped queued capability binds package identity, service
  account secret reference, OAuth scope, and exact MCP manifest revision before
  provider access;
- the adapter permits only the four Android Publisher edit methods needed for a
  temporary read session, never validates or commits the edit, and fails closed
  on ambiguous cleanup;
- bounded provider output becomes normalized textual localizations, immutable
  evidence, and a versioned snapshot in one PostgreSQL transaction.

Delivered in M08-S01c: a separate app-only App Store Connect connection and
health check bind the exact product-pack app ID, metadata-read grant,
application scope, and worker-only JWT credential. Bounded official pagination
selects the editable requested-platform version when available, rejects
cross-origin pagination, merges app-level and version-level localized text,
then atomically persists immutable evidence and a canonical snapshot.

Delivered in M08-S01d: an application-scoped AppTweak connection and zero-cost
credential health check bind an exact account label, keyword-metrics capability,
read grant, worker-only secret, and explicit per-request credit ceiling. The
bounded official current-metrics adapter records volume, difficulty, Apple
search popularity where supported, and result counts without converting null
to zero. One immutable structured `source_claim` Evidence record and linked
expiring Observations preserve provider-reported actual/maximum credits.
Payload retains one idempotency key across ambiguous queue retries. This slice
does not derive Opportunities or create listing proposals.

Screenshot bytes, deterministic ASO opportunity derivation, a cumulative
per-application provider-credit ledger, and live provider parity remain
explicit M08-S01 follow-up work. Until the credit ledger exists, AppTweak
collection remains operator-initiated and bounded per request rather than
autonomously scheduled. No store API publication mutation is part of M08-S01.

### M08-S02 — Approval-gated metadata writes

Update (2026-09-09): **M08-S02d explicit Apple locale creation is implemented
and fixture-tested; production mutation proof remains pending.** Missing
app-info and editable-version locales use a Lantern-owned official App Store
Connect API writer that sends only canonical fields explicit in the approved
proposal. It does not invoke ASO Connect's primary-locale URL fallback. All
locales are preflighted before dispatch; exact readback and partial-operation
reconciliation reuse the existing approval-bound publication transaction.

Build: official Apple adapter and the operator Google Play MCP adapter, with
pinned Fastlane only where it is the maintained official boundary for metadata,
screenshots, and IPA upload; stage/validate text and images; exact
method/input digests; per-method grants; partial-locale reconciliation;
post-write snapshots; no private APIs. Treat MCP output as untrusted provider
data and normalize it at the adapter boundary.

Exit: replay finds the existing edit and partial success never resubmits a
successful locale. Split providers if needed by the slice envelope.

Delivered in M08-S02a/M08-S02b: the pinned ASO Connect process first supplied
credential-free validation and scoped current-metadata reads, then an
application-scoped Apple text publication action. Payload stages the immutable
current listing proposal and exact diff behind risk-class-2 digest approval.
The worker rechecks current proposal, content digest, active controls, bundle
and store IDs, pinned revision, read/write grants, health, and worker-only
credential; preflights all existing locales; applies only drift; reads back the
result; and atomically stores publication evidence plus a new canonical
snapshot. Unsupported/new locales, field clearing, screenshots, and ambiguous
post-dispatch outcomes fail closed, with the latter entering reconciliation.
M08-S02c adds the in-house, pinned Google Play MCP as a bounded actuator for
approved text listings. Payload creates a risk-class-2,
proposal-and-diff-digest-bound action; the worker rechecks the current proposal,
application controls, package identity, exact capabilities/scopes, health, and
credentials. One Google Play edit patches existing locales or creates missing
ones, validates, commits without sending changes for review, and verifies exact
readback in a fresh edit. Definitive pre-commit failures clean up and may retry;
post-commit uncertainty enters reconciliation. Successful readback creates
immutable evidence and a new canonical snapshot in Lantern PostgreSQL.

Production Apple/Google mutation proof remains open. Explicit Apple locale
creation is M08-S02d because the current ASO Connect helper may inherit
provider-local primary-locale URL fields that were not present in approved
Lantern intent. Screenshots and binary release orchestration remain separate.

### M08-S03 — Release artifact orchestration

Status: **M08-S03d implemented and locally tested; production-credential
submission proof and rollout execution remain pending**. Lantern now registers
externally built IPA/AAB artifacts against exactly one application and release
campaign with platform, version, build, HTTPS URL, checksum, byte size, CI run,
source commit, workflow,
and ref provenance. Registration is idempotent and remains `unverified` until a
separate optimistic-concurrency operation hydrates application-scoped immutable
artifact-attestation and test-result evidence. Lantern derives the observed
checksum, size, URL, commit, and all-passing test gate from those records;
mismatch becomes a final `rejected` artifact rather than an exception that can
be retried into readiness. Payload shows the artifacts beside their campaign.
The M08-S03b readiness seam binds each exact artifact revision and checksum to
the active campaign and configured store target. Submission readiness fails
closed on disabled controls, inactive scope, unverified artifacts,
missing/mismatched store identity, and unready store work. Promotion readiness
separately reports unapproved or unscheduled store, web, lifecycle, and social
deliverables. Payload shows those blockers beside each artifact. This slice does
not build/download binaries, submit releases, or claim CI attestation is
independent byte-storage verification. It deliberately creates no approvable
action until the corresponding provider executor and reconciliation path exist.

M08-S03c closes the provider-runtime prerequisite in the owned
`vendor/mcp-factory` submodule. Google Discovery media methods are now generated
instead of skipped, including `edits_bundles_upload`. The generic runtime
streams a relative `mediaFile` only from an explicitly configured
`MCP_FACTORY_MEDIA_ROOT`, canonicalizes the root and file, rejects traversal,
symlink escape, non-files, oversize content, and unsupported MIME types, and
keeps media bytes out of MCP JSON and process memory. The generated Google Play
surface is now 170 low-level methods plus four high-level reports.

M08-S03d adds the Lantern-side Google Play submission path. Payload exposes an
approval-staging command only for a submission-ready verified AAB and a healthy
application-scoped Google Play MCP connection. The risk-class-3 action binds the
complete current artifact, campaign, readiness calculation, package, track, and
draft release name to one canonical digest. The worker reloads and re-hashes
every authoritative object and repeats controls, package identity, connection
revision, capability, scope, credential, and artifact-host checks.

The worker downloads with redirects disabled, streams into a mode-restricted
isolated MCP media root, independently verifies byte size and SHA-256, and
removes the bytes after the provider session. One Google edit uploads the AAB,
writes an `internal` draft track release, validates, and commits without
submitting for review. A fresh edit then verifies bundle and track state.
Pre-commit failures delete the edit and may retry; commit or readback uncertainty
enters reconciliation instead of uploading again. Successful readback becomes
immutable application-scoped evidence linked to the artifact. This slice does
not perform a production rollout.

### M08-S03e — Approval-gated Google Play open testing

Status: **implemented and locally tested; production-credential proof and
tester-visible lifecycle monitoring pending**.

Promote an already verified, reconciled AAB to a configured Google Play
open-testing track. The reviewed procedure lives in the repo-owned
`skills/google-play-open-testing-release/SKILL.md`, but deterministic Lantern
code owns the production transaction.

Add a version-code collision preflight over all existing bundles. Bind
localized, user-facing release notes and the exact target track/status to a new
risk-class-3 approval digest. Re-read the track before validation. Commit with
`changesInReviewBehavior=ERROR_IF_IN_REVIEW` unless a separate approval
explicitly authorizes replacing changes already in review. Verify the committed
lifecycle through a fresh provider read.

The already implemented source-submission action owns ambiguous upload
reconciliation. Promotion reconciles an ambiguous commit through a fresh edit
before any retry. Persist the request, response, and resulting `IN_REVIEW` state
as immutable evidence. Do not claim a release is published merely because the
edit commit succeeded.

Exit: a fully approved artifact can reach open testing without bypassing
application scope, artifact verification, release policy, or evidence capture;
version mismatches and existing in-review changes fail closed; tests cover
missing source submissions, missing bundles, ambiguous commit, and readback
mismatch.

### M08-S03f — Google Play release lifecycle observation

Status: **implemented and locally tested; production-credential proof and
provider rejection-detail enrichment pending**.

Poll the official provider state after a reconciled open-testing submission and
record additive evidence for transitions such as `IN_REVIEW`, available to
testers, rejected, or superseded. Link every observation to the promotion
action, artifact, campaign, track, and version code. Empty or delayed provider
results remain unknown rather than healthy. Payload shows the last observation,
freshness, rejection reason, and whether the release is actually tester-visible.

Implemented: `release.lifecycle.collect.google_play` invokes only the official
`applications_tracks_releases_list` method for the exact package and configured
open-testing track. Each run is bound to the succeeded promotion action and its
canonical request digest. The worker revalidates the application, connection,
provider identity, manifest revision, scopes, package, action, version code, and
provider reference before reading Google Play. Missing versions are explicit
lower-confidence `no_data`; only `PUBLISHED` is tester-visible.

Every poll creates immutable application-scoped evidence linked to the exact
promotion and artifact. Newer observations add `supersedesEvidenceId`; stale or
out-of-order observations remain auditable with `currentAtCapture=false` and
cannot supersede newer evidence. Payload selects the newest valid observation
per promotion and the capability can also use existing durable schedules. The
official list response exposes rejection state but not a rejection explanation,
so Lantern records `rejected` without inventing a reason.

Exit: Lantern can prove availability independently of the write response and
tests cover delayed publication, rejection, stale observations, supersession,
idempotency, and provider failure classification. Live production proof remains
required before calling the capability production proven.

Build: register platform/version/build/checksum/URL/CI provenance/test evidence;
validate without building binaries in Lantern; coordinate release notes, store
assets, content, lifecycle, and social calendar; separate submission and phased
rollout approvals; reconcile store status.

Exit: unverified/mismatched artifacts cannot submit and all promotion traces to
one release and campaign.

## M09 — Lifecycle engagement

Goal: improve activation, retention, and win-back with consent safety.

### M09-S01 — Audience, consent, and journey contracts

Parallel handoff: [M09-S01 implementation plan](parallel-slice-m09-s01-audience-consent-journey-contracts.md).

Build: aggregate segment criteria, purpose, suppression, frequency cap, locale,
channel, and measurement; user membership stays in delivery provider; only
aggregates become evidence; test audience/dry run; deletion reconciliation.

Exit: unconsented/suppressed identities cannot be messaged in contract tests and
recipient data never enters Lantern logs, prompts, or Mnemon.

### M09-S02 — First lifecycle delivery adapter

Parallel handoff: [M09-S02a implementation plan](parallel-slice-m09-s02a-lifecycle-delivery-port.md).

Status: **implemented and fixture-tested; real Dittofeed canary pending**.

Build: pin Dittofeed as the default first adapter when no ESP already exists
(MIT, self-hostable journeys across email/push/SMS; optional Compose profile,
not default VPS). If an application already runs Customer.io, OneSignal, or
Braze, implement the same port against that provider. Use Novu only for
transactional notification routing, not marketing journeys. Exact
create/update/pause journey actions; template/test-send/schedule validation;
accepted/delivered/failed/unsubscribed/paused reconciliation. Recipient
membership and device tokens stay in the delivery provider; only aggregates
become Lantern evidence.

Exit: test then small approved cohort completes idempotently with suppression
and delivery evidence.

### M09-S03 — Holdout-based lifecycle measurement

Parallel handoff: [M09-S03a implementation plan](parallel-slice-m09-s03a-lifecycle-holdout-measurement.md).

Status: **implemented and locally/PostgreSQL tested; credentialed aggregate
results provider proof pending**.

Build: eligible population, random holdout, exposure window, conversion,
guardrails, and stop rule; aggregate assignment/outcome ingestion; sample-ratio
mismatch detection; independent experiment transition and learning.

Exit: fixtures reproduce lift/confidence; bad assignment or missing telemetry is
inconclusive, never won.

## M10 — Experiments and closed-loop learning

Goal: make channel outcomes defensible decisions and future context.

Do **not** implement an in-house A/B statistics engine. Research architecture
already forbids rebuilding experiment math that GrowthBook and similar
products provide.

### M10-S01 — Experiment provider adapters and decision ledger

Status: **decision ledger, accepted-decision materialization, authenticated
operator bind/decide/materialize controls, native GrowthBook result ingestion,
and PostHog daily event totals and bounded D1–D14 retention implemented;
credentialed provider and closed-loop proof
remain**. See
[M10-S01a experiment decision ledger](experiment-decision-ledger-plan.md) and
[M10-S01b accepted decision materialization](experiment-decision-materialization-plan.md).

[M10-S01c native GrowthBook result ingestion](growthbook-measurement-adapter.md).

[M10-S01d PostHog aggregate observation adapter](posthog-aggregate-observation-adapter.md).

[Scheduled precommitted evaluations](slice-m10-s01-scheduled-evaluation.md)
compose durable schedules with provider collection, canonical readout admission
and explicit stop/continue/scale ledger decisions. Jobs pin a plan revision and
look, reject early/stale/unsafe readouts, and preserve prior decisions. Applying a
decision or mutating GrowthBook flags remains a separate authorized workflow;
this is not a credentialed or production evaluation certificate.

M10-S01e extends that adapter with complete D1 cohort retention counts; a
credentialed PostHog canary is still pending.
M10-S01f makes the daily return interval configurable from D1 through D14,
with interval-specific identities and mature-cohort watermarks. A credentialed
PostHog canary remains pending.

Build: GrowthBook adapter for flags, allocation, and frequentist/Bayesian
results (official MCP allowed behind method grants); PostHog adapter for
funnels, retention, session evidence, and product events used as observation
inputs. Prefer PostHog for observation and GrowthBook for experiment decision;
do not run both as overlapping systems of record. Statsig or Eppo only if an
application already pays for them. Lantern owns the experiment contract,
exposure references, metric/guardrail/stop rules as policy inputs, scheduled
idempotent evaluation jobs that ingest provider results, calculation evidence
digests, and explicit stop/continue/scale decisions. Peeking and stale-data
guards remain deterministic Lantern policy over provider timestamps.

Exit: golden fixtures reproduce Lantern stop/continue/scale decisions from
pinned provider result artifacts; peeking or stale provider windows cannot
silently win; Lantern never becomes the runtime flag evaluator.

The Payload Learning workspace now reads an application-scoped decision
workspace and relays measurement binding, `stop`/`continue`/`scale` decision
recording, and explicitly confirmed accepted-decision materialization to the
existing authoritative services. This closes the human operator seam; it does
not make provider evaluation autonomous or establish credentialed/browser E2E
or production proof.

### M10-S02 — Attribution and causal confidence

Parallel handoff: [M10-S02a implementation plan](parallel-slice-m10-s02a-attribution-confidence-evaluator.md).

Status: **implemented and locally verified**. Lantern now hydrates immutable,
application-scoped normalized attribution observations and deterministically
persists explainable `unusable` / `weak` / `moderate` / `strong` assessments.
The grade only declares maximum uses; it never authorizes spend, an external
action, learning promotion, or an autonomy increase. Provider observation
adapters and production evidence remain future work.

Build: attribution models/windows, identity coverage, contamination, and grades;
reconcile action exposure with outcomes; preserve conflicting sources and
missing coverage; block weak attribution from autonomy/spend promotion.

Exit: alternate attribution models explain different results without rewriting
source evidence.

### M10-S03 — Learning promotion and memory quality

Status: **promotion, scheduled invalidation, and retrieval-quality measurement
implemented and PostgreSQL-tested; automatic contradiction candidates remain**.
See
[learning promotion and memory quality](learning-promotion-memory-quality-plan.md).

Recall telemetry stores privacy-safe query digests, classifies stale,
superseded, and policy-filtered Mnemon candidates against canonical PostgreSQL
rows, and accepts explicit evidence-backed relevance/contradiction assessments.
Payload exposes rolling rates and assessment coverage. Automated evaluator
sampling and temporal regression suites remain future work.

Build: structured learnings with evidence, confidence, applicability, expiry,
and supersession; evaluate relevance, contradiction, staleness, and leakage;
explicit promotion to company memory; scheduled invalidation and Mnemon
consistency checks.

Exit: contradicted learning is superseded and absent from hydrated recall while
its audit lineage remains.

## M11 — Social and community

Goal: expand from owned channels to public conversations safely.

### M11-S01 — Social export packages

Parallel handoff: [M11-S01 implementation plan](parallel-slice-m11-s01-social-export-packages.md).

Build: platform-specific copy, media, alt text, URLs/UTMs, account, schedule,
thread, and checklist; versioned constraints; campaign calendars; deterministic
manual-publication archive and remote URL evidence.

Exit: complete enabled-channel packages require no credential or automatic
write.

### M11-S02 — First official publishing adapter

Parallel handoff: [M11-S02a implementation plan](parallel-slice-m11-s02a-official-social-publisher.md).

Status: **implemented and fixture-tested with Mastodon; real canary pending**.

Build: choose one platform by business/API viability as the canary; least-
privilege OAuth and account binding; staged media/preview; exact publish and
ambiguous-result reconciliation; engagement evidence; per-account
rate/frequency policy. After the canary, use Postiz as the self-hosted
multi-network execution layer (API + MCP; re-check license before embedding in
the default image). Hosted fallbacks: Ayrshare or Late.dev if ops cost
dominates. Creative and campaign records remain Lantern SoT; Postiz is
distribution only. Do not build per-network OAuth/media/scheduling for eight
platforms before the canary and Postiz path are proven. Large media uses
M04-S05.

Exit: dry run, approval, schedule, cancellation, timeout, duplicate prevention,
and canary account all pass.

### M11-S03 — Listening and response workflow

Parallel foundation handoff: [M11-S03a implementation plan](parallel-slice-m11-s03a-social-listening-evidence.md).

Status: **M11-S03a read-only Mastodon public mention/reply collection is wired
into the worker and application-scoped API and fixture/PostgreSQL-tested;
credentialed provider canary and response workflow remain**.

Build: official mention/comment/review ingestion; AppFollow optional for
review-inbox reply workflows; uncertain urgency/topic/sentiment
classification; product/support opportunity routing; approved replies until
earned autonomy; no private login, evasion, or unsolicited outreach.

Exit: crisis terms escalate, hostile content stays inert, and replies cite exact
conversation evidence.

## M12 — Paid acquisition

Goal: introduce spend only after non-paid measurement and reconciliation work.

Status: **M12-S01 read-only reconciliation, M12-S02a local draft simulation,
M12-S02b0 provider handoff assessment, M12-S02b1 guarded provider shell
preview, M12-S02b2 operator preview handoff, M12-S02b3 durable preview
evidence, M12-S02b4 Payload preview-history inspection, M12-S02b5
in-flight preview freshness, and M12-S02b6 withdrawn-draft history inspection
are implemented and locally
tested.** Payload operators can bind
accounts, queue collection, inspect reports/findings, and preview, create,
revise, or withdraw local drafts through Lantern's command service. A guided
composer now uses application-scoped campaign, approved-creative, metric,
conversion, and destination options; the resulting spec remains editable.
The preview now exposes exactly which fields pinned adport create tools can
represent, while blocking all incomplete remote drafts. The optional
application API and Payload dashboard can invoke adport's validation-only
first step for a current saved paused shell without returning its apply token.
The UI shows whether validation reached the provider server and never offers
an apply action. Successful provider previews are now retained as immutable,
application-scoped evidence tied to their exact saved revision, with a bounded
read API and Payload history view for operators, including read-only withdrawn
drafts. Earlier revisions remain
historical; neither the view nor a preview authorizes any mutation. This is not a complete
remote draft; provider-backed canaries, approval-gated full draft creation,
spend reservation, and activation remain open. No paid campaign can deliver
from Lantern yet.

### M12-S01 — Read-only ad reconciliation

Build: adport as the normalized paid-media control plane (Apache-2.0 CLI/MCP,
preview-first writes, operator-owned credentials) plus official Meta Ads MCP
and Google Ads MCP behind the same allowlist pattern as Play MCP. Start with
providers adport has live-exercised (prefer Google/Apple/Microsoft before
less-mature Meta/TikTok paths). Bind accounts/campaigns to apps; reconcile
spend/delivery/conversion with Lantern ledgers and normalized analytics; alert
unknown campaigns, currency, lag, and ceiling risk; preserve provider-vs-
Lantern attribution. Agents never call Ads MCPs except through a Lantern
`ExternalAction`. Skip Triple Whale / Pipeboard unless an app already lives
there. Do not build a unified ads API.

Exit: sandbox/fixture corrections and partial days reconcile without write
scopes.

### M12-S02 — Drafts and spend simulation

Build: audience, creative, objective, bid/budget, dates, tracking, and validation;
worst-case cap simulation; measurement/creative readiness; remote non-delivering
draft where safe; exact diff, assumptions, and kill conditions.

Exit: over-cap or unmeasurable proposals fail and draft creation cannot deliver.

### M12-S03 — Gated activation and automatic stop

Build: separate activate/budget/pause/archive actions; reserve maximum spend;
frequent actual reconciliation; stop on cap, anomaly, tracking, expiry, or kill
switch; renew approval for material changes.

Exit: sandbox/canary proves cap enforcement, kill latency, ambiguous-response
reconciliation, and no post-cancellation reactivation.

## M13 — Earned autonomy and allocation

Goal: let reliable capabilities act only within explicit reversible bounds.

### M13-S01 — Per-capability autonomy levels

Build: observe/propose/draft/low-risk-execute/bounded-spend levels; bind action
types, impact, spend, audience, hours, and evidence; exact stored-action policy;
expiry/downgrade and global/app/capability kill switches; Payload/OpenSoul view.

Exit: policy matrices prove lower levels cannot authorize broader effects and
emergency stop blocks new effects.

### M13-S02 — Reliability scorecards

Parallel foundation handoff: [M13-S02a implementation plan](parallel-slice-m13-s02a-capability-reliability-scorecards.md)
— deterministic scorecards, recommendation-only promotion, and automatic
capability kill on attributed critical incidents (PostgreSQL-tested). M13-S02b
adds an application-scoped, read-only Payload reliability overview of active
configs, latest scorecards, coverage, and capability kill state. M13-S02c adds
audited Payload configuration and recompute controls, without granting
authority. M13-S02d adds human scorecard-decision review and an explicit accepted-downgrade
capability-kill option in Payload; decisions remain append-only and promotion
never raises autonomy. M13-S02e measures app-scoped evidence sufficiency for
Apple/Google listing and Mastodon publication requests using their pinned
evidence IDs. M13-S02f extends that measurement to Google Play draft submission
and open-testing promotion through the verified artifact's pinned attestation
and test-result evidence. M13-S02g makes the PostgreSQL external-action claim
honor a committed application-scoped capability kill: previously approved work
stays queued until human re-enable, while the separately registered
shutdown-safe pause path remains claimable. Billed-tool-to-action cost linkage
and full autonomy-policy checks at dispatch remain open. M13-S01b adds a durable
global emergency-stop state, audited
idempotent operator CLI, fail-closed preview source, and PostgreSQL claim gate;
M13-S01c mounts the policy API and adds the Payload policy/history and reviewed
pause/resume workspace, including stale-incident compare-and-set on resume.
M13-S01d adds guided draft authoring with reviewed idempotent recording and
read-only current-active-policy previews through the canonical command relay.
M13-S01e adds reviewed draft activation and active-policy retirement, immutable
before/after review, human-authority increase disclosure, stale-state checks and
correlated stable-request recovery. M13-S01f adds read-only saved-draft/current-policy
comparison through the canonical service, authenticated API and Payload relay,
with pinned digests, one server clock, unchanged stop gates and explicit
hypothetical-evidence/rolling-spend limitations. M13-S01g adds fail-closed
rolling-ceiling evaluation: scope-, policy- and clock-bound accounting inputs,
integer-micro settled/reserved/proposed totals, and hard denials for missing,
invalid or over-ceiling accounting. Production previews/simulations refuse
incomplete accounting; other action-kind ledger-to-action sourcing and
atomic dispatch integration remain open. See the
[slice boundary and next steps](slice-m13-s01g-rolling-spend-evaluation.md).
M13-S01h adds an immutable, application-scoped billed-tool call/reservation
identity, written atomically by the production service and re-read before
execution authority. Matching call/run/tool/estimate checks, identity protections
and durable-outcome settlement guards preserve attribution through recovery,
cancellation, overruns and ambiguity. Historical costs remain unattributed, not
zero. See [the cost-link slice](slice-m13-s01h-billed-tool-cost-attribution.md).
M13-S01i consumes exact billed-tool cost links in authoritative rolling previews
and saved-draft simulations, reading policy, controls and ledger in one
repeatable-read transaction. Settled window costs and all outstanding exposure
are included; unclassified exposure and unsupported action kinds refuse rather
than becoming zero. Each draft uses its own policy-bound snapshot, and simulation
reports actual accounting coverage without granting dispatch permission.
M13-S01j adds canonical Eve model-cost classification, written atomically with
new reservations and consumed by billed-tool rolling reads. Verified model costs
remain in monthly budgets but no longer poison billed-tool snapshots; historical,
manual and otherwise unknown exposure remains a refusal. Immutable scoped links,
cross-kind fund exclusion and mismatched/retroactive-label guards are PostgreSQL-tested.
See [model-cost classification](slice-m13-s01j-model-cost-classification.md).
M13-S01k adds atomic admission for the existing UnifAPI billed public-read tool:
current policy, controls, canonical run/connection and verified held reservation
are checked with rolling accounting; the call's own reservation is counted once.
Immutable allow/refuse decisions persist with the executing transition, and SQL
requires a fresh same-transaction proof. Refusals keep the call unexecuted and
funds held; unknown tool profiles refuse. See
[billed-tool dispatch admission](slice-m13-s01k-billed-tool-dispatch-admission.md).
M13-S01l exposes scoped admission diagnostics through the authenticated API and
Payload Autonomy workspace: bounded keyset history, decision/guard/accounting
provenance and separate current call/reservation state. Both surfaces use one
read-only PostgreSQL store and omit provider payloads, secrets and sessions.
Historical decisions never become replay authority. See
[operator admission diagnostics](slice-m13-s01l-admission-diagnostics.md).
M13-S01m adds human recovery of canonical authorized, unexecuted billed-tool
reservations through the Payload command relay: current-state preview, explicit
reason/confirmation, stale-snapshot refusal, dispatch-compatible locking and an
atomic outcome/accounting/immutable receipt transaction. Exact actor-scoped
request replay recovers unknown responses. Executing/ambiguous calls, legacy
attribution and other tool profiles remain ineligible; no provider dispatch or
policy authority is added. See
[unused reservation recovery](slice-m13-s01m-unexecuted-billed-tool-recovery.md).
M13-S01n adds an authenticated, application-scoped held-call recovery queue shared
by API and Payload, including calls with no admissions and unattached preparing
holds. Bounded oldest-first pagination preserves exact database timestamps;
current-state eligibility reuses the existing deterministic recovery evaluator.
Eligible rows prefill the existing fresh-preview workflow without dispatching a
command. Ambiguous/executing/settling/preparing, legacy and unsupported calls
remain read-only. See [held-call discovery](slice-m13-s01n-held-billed-tool-recovery-queue.md).
M13-S01o adds shared API/Payload immutable recovery-receipt history with exact
request/call readback filters, scoped newest-first pagination, safe audit-text
rendering and explicit missing/error distinctions. Historical accounting receipts
do not prove current provider state or grant dispatch/release authority; existing
mutation identity and confirmation are unchanged. See
[receipt readback](slice-m13-s01o-recovery-receipt-history.md).
M13-S01p adds shared read-only API/Payload billed-call diagnostic checkpoints:
safe current call/accounting metadata, independent attached/attributed reservation
references, outcome presence/kind/digest, bounded historical admissions and exact
recovery receipt links. Missing evidence never proves no execution or authorizes
replay/release; this is not a complete state-transition history. See
[call checkpoints](slice-m13-s01p-billed-call-diagnostic-checkpoints.md).
M13-S01q makes ledger-producer incompleteness actionable in previews and draft
simulations: the existing accounting query reports bounded reservation IDs/reasons,
full blocker counts, truncation and overflow diagnostics pinned to each policy.
Automatic Eve/model and billed-tool writers already classify new costs; manual
and historical exposure remains unknown without guessed backfill. Diagnostic
completeness cannot replace a spend snapshot or authorize execution. See
[ledger blockers](slice-m13-s01q-rolling-spend-completeness-diagnostics.md).
M13-S01r adds immutable cost-to-evidence receipts for the existing UnifAPI
public-read producer: one settled cost per complete projected batch, canonical
paired evidence/observation links and digests, strict replay/scope checks, and
shared API/Payload diagnostic consumption. Zero usable results retain cost;
absence is unknown, not permission to replay. Real-path testing also corrects
non-run evidence causation and concurrent projection writes. See
[research receipts](slice-m13-s01r-billed-research-evidence-receipts.md).
M13-S01s replaces preview/simulation evidence descriptors with canonical UUIDs,
hydrated from public records in the same scoped policy/control/accounting
transaction. Scope/company, server-clock eligibility, expiry and content digest
are enforced before evaluation; unavailable references hard-deny and raw content
never enters the diagnostics. Payload verifies and displays the same snapshot.
This is read-only policy tooling, not semantic relevance or new dispatch
authority. See [canonical evidence](slice-m13-s01s-canonical-autonomy-evidence.md).
M13-S01t adds action-bound Mastodon policy previews: the service verifies a
persisted request and exact immutable export revision, derives a versioned
highest-risk/public/irreversible profile and canonical evidence IDs, and exposes
the same read-only evaluation through API, signed Payload commands and a bounded
dashboard picker. No descriptors are caller-authored and no content/account
identity is returned. This is not publisher readiness or dispatch admission. See
[action-bound preview](slice-m13-s01t-action-bound-mastodon-policy-preview.md).
M13-S01u adds approval-bound admission immediately before each existing Mastodon
publisher write, including its bounded definite-429 retry. Shared canonical
profile/evidence evaluation, current policy/controls, exact approval and execution
lease are checked transactionally, with immutable scoped allow/refuse receipts.
Denials cannot be overridden by an approval, and historical receipts cannot
authorize replay. Existing provider guards and ambiguity reconciliation remain.
This is fixture-tested dispatch enforcement, not live-service or production proof.
See [Mastodon admission](slice-m13-s01u-mastodon-dispatch-admission.md).

Remaining ledger-producer classifications, action-kind links, dispatch profiles
and action-specific external-mutation policy/evidence admission remain open. See
[rolling-spend previews](slice-m13-s01i-billed-tool-rolling-spend.md).
M13-S01v exposes immutable Mastodon admission history through the authenticated
operator API and Payload. Scoped keyset pagination, policy/evidence/guard
provenance and safe current action metadata distinguish historical decisions from
provider outcomes; no publishing or replay controls are added. See
[Mastodon history](slice-m13-s01v-mastodon-admission-history.md).

M13-S01w adds bounded per-action Mastodon refusal triage in the existing operator
API and Payload history page. Safe current metadata and current-attempt receipts
support an explicitly advisory classification; old attempts, unknown error text
and missing admissions cannot manufacture provider activity or replay authority.
See [refusal triage](slice-m13-s01w-mastodon-refusal-triage.md).

M13-S01x adds immutable Mastodon dispatch intents and safe provider-result
checkpoints around the actual publication calls. Replayed intent is never fresh
dispatch authority; the sole bounded retry requires a durable definite 429 and
fresh admission. Current-attempt checkpoints feed triage and incomplete/uncertain
dispatches block account reuse. See [dispatch checkpoints](slice-m13-s01x-mastodon-dispatch-checkpoints.md).

M13-S01y records immutable read-only recovery observations linked to the exact
uncertain Mastodon dispatch. Only a unique, account/text/time-bound candidate
from a non-full valid response can reach canonical publication materialization,
and only after the observation commits. Current-attempt observations feed the
existing API/Payload triage without granting retry authority or rewriting
uncertainty. See [recovery observations](slice-m13-s01y-mastodon-reconciliation-observations.md).

M13-S01z adds operator-requested recovery reads through the existing queue and
deterministic worker, for current reconciling Mastodon attempts with recorded
uncertain results. Run-bound observations are replay-safe and never materialize
success or authorize publishing. See [operator recovery reads](slice-m13-s01z-mastodon-operator-recovery-reads.md).

M13-S01aa records an explicit operator attribution judgment for an immutable
unique current-attempt candidate as canonical evidence, with digest-bound
preview, stable request identity and trusted actor. It does not materialize
publication success or clear the account guard. See
[recovery attribution](slice-m13-s01aa-mastodon-recovery-attribution.md).

M13-S01ab adds explicit digest-bound human acceptance, fresh bounded account/status
GET verification, and atomic official-publication evidence, immutable acceptance
receipt, action success and events. Replays confirm receipts without provider I/O;
no POST or new dispatch authority is granted. See
[verified publication acceptance](slice-m13-s01ab-mastodon-verified-publication-acceptance.md).

M13-S01ac adds explicit expired unanswered-intent quarantine with immutable local
gap provenance, transactional action/event persistence, replay-safe operator
command and bounded triage history. It does not fabricate a provider result or
grant replay authority. See [dispatch-gap quarantine](slice-m13-s01ac-mastodon-dispatch-gap-quarantine.md).

M13-S01ad extends queued GET-only recovery to explicit immutable gap provenance.
Versioned observations, scoped SQL constraints and Payload triage preserve
uncertainty; gap candidates cannot enter the existing attribution/acceptance
workflow. Publishing, account-guard release and held-fund recovery remain
unauthorized. See [gap-bound investigations](slice-m13-s01ad-gap-bound-recovery-reads.md).

M13-S01ae adds explicit, source-bound human attribution of a unique diagnostic gap
candidate. Its receipt preserves the local-gap source and null provider result;
it does not accept publication, release held funds or clear account quarantine.
See [diagnostic gap attribution](slice-m13-s01ae-diagnostic-gap-attribution.md).

M13-S01af preserves a distinct, immutable local-invocation settlement checkpoint
when an invocation actually finishes but its provider result cannot be confirmed.
Bounded triage exposes it without remote-outcome or acceptance claims. It does not
close writer quiescence, clear quarantine or authorize publication. See
[local invocation settlement](slice-m13-s01af-local-invocation-settlement.md).

Full per-action policy dispatch remains open outside the billed public-read and
approval-bound Mastodon profiles. Gap-bound investigation is implemented; gap-bound
human attribution is available as a diagnostic judgment; verified acceptance
remains next and requires a separately reviewed stopped/terminal-writer proof.
Existing acceptance still
requires recorded uncertain results. See
[autonomy operations](capability-autonomy-operations.md) and
[operator guidance](capability-reliability-operations.md).

Build: score schema/evidence/reviewer edits/action success/reconciliation/
incidents/outcome confidence/cost predictability; minimum sample/window;
human-approved promotion initially and immediate automatic downgrade; version
formula and inputs; exclude unmeasured results.

Exit: synthetic histories reproduce promote/hold/downgrade, and one serious
incident revokes relevant authority.

### M13-S03 — Portfolio goal and budget allocator

M13-S03a implements a [read-only planning preview](slice-m13-s03a-portfolio-budget-planning.md)
from the existing authenticated portfolio snapshot, explicit manual priorities
and a hypothetical pot. It uses lossless capped allocation, does not change
ceilings or reserve funds, and explicitly does not evaluate all ledger limits.
Goal/evidence/expected-value ranking, durable proposals, approval and actual
ledger admission remain separate work; do not call the full allocator complete.

Build: portfolio goals, app priorities, reserves, risk appetite, and exploration
budget; rank expected value/uncertainty/cost/fit; reserve through existing
ledgers; recommend first, then only earned low-risk execution; prevent sensitive
feature leakage.

Exit: simulations exceed no app/portfolio bound and explain choices with
versioned evidence.

## M14 — Product lifecycle

Goal: connect promotion results to product discovery and prioritization.

### M14-S01 — Goals, roadmap, and feedback synthesis

Parallel foundation handoff: [M14-S01a implementation plan](parallel-slice-m14-s01a-product-roadmap-decisions.md).

Feedback/goal bridge handoff: [Feedback-backed roadmap proposals](slice-m14-s01-feedback-roadmap-bridge.md).
It reuses the canonical decision ledger for a human-operated proposal/commit
workflow; agent submission and external task synchronization remain separate.

Build: product goal/problem/roadmap item/decision/dependency/success metric;
evidence-linked feedback clusters; product-role priority and acceptance
proposals; human commitment initially; selected Paperclip/OpenSoul task sync.
nanopm remains a skill/process source, not an authoritative wiki.

Exit: every item traces to evidence and goal; rejection/supersession remains
available to later planning.

### M14-S02 — Product analytics and funnels

Status: **M14-S02a versioned PostHog event contract, M14-S02b bounded
event-catalog audit, M14-S02c per-event trend firing coverage, M14-S02d
bounded ordered event funnels, M14-S02e read-only whole-contract coverage
view, M14-S02f operator-activated daily event collection, and M14-S02g
contract-managed daily ordered-funnel collection implemented and
fixture/PostgreSQL-tested; credentialed funnel canary and identity
coverage remain**.
See [PostHog aggregate observation adapter](posthog-aggregate-observation-adapter.md).

Build: configurable funnels/cohorts and privacy-safe aggregate queries; PostHog
as the preferred product-analytics adapter (or current app analytics) behind a
normalized port; event-schema versions and instrumentation gaps; observations
rather than causal claims; acquisition-to-quality linkage only with adequate
identity coverage. Align with M10: PostHog observes; GrowthBook decides
experiments.

Exit: fixtures reproduce funnels, missing events are explicit, and raw health
or person-level events never reach prompts/memory.

### M14-S03 — Feature flags and product experiments

Parallel handoff: [M14-S03a GrowthBook experiment actions](parallel-slice-m14-s03a-growthbook-experiment-actions.md).

Status: **approval-gated create, allocation, targeting, stop, and feature
rollback are implemented and covered by local policy, adapter, and proposal
tests. Recorded GrowthBook replay and a disposable-project canary were not
run. This is not production-proven rollout safety.**

Build: flag/variant/allocation/targeting/rollback contracts; GrowthBook as the
preferred flag/experiment adapter (PostHog or existing provider only when
already the app's runtime); exact create/change/stop actions; M10 outcome
ingestion; mandatory rollback owner and criteria.

Exit: a canary creates, measures, stops, and reconciles without Lantern becoming
the runtime flag evaluator.

## M15 — Engineering, QA, and release

Goal: extend governed work from growth into mobile product delivery.

### M15-S01 — Repository and issue adapters

Parallel foundation handoff: [M15-S01a implementation plan](parallel-slice-m15-s01a-repository-ci-evidence.md),
[M15-S01b operator bindings](parallel-slice-m15-s01b-operator-repository-bindings.md).

Status: **M15-S01a read-only GitHub repository/CI evidence collection is wired
into the worker and application-scoped API and fixture/PostgreSQL-tested.
M15-S01b operator-managed repository bindings (create, policy edit,
enable/disable, bounded manual collection via Payload Setup) are implemented
and locally unit/PostgreSQL tested only; credentialed GitHub canary and
end-to-end operator exercise remain**.

Build: bind repositories, branches, issue projects, CI, and owners to apps;
least-privilege GitHub issue/PR/status adapters (official API/MCP); immutable
commit/diff/review/check/artifact evidence; Paperclip/OpenSoul mapping;
tightly scoped credentials. No second issue tracker.

Exit: a roadmap item creates and tracks an issue without code-write authority.

### M15-S02 — Sandboxed coding agents

Parallel foundation handoff: [M15-S02a Daytona coding sandbox](parallel-slice-m15-s02a-daytona-coding-sandbox.md)
(migration `0058`). Status: **M15-S02a Daytona-isolated coding jobs producing
reviewable patch artifacts (no push/PR) are implemented and unit/PostgreSQL
tested with a fake provider and a synthetic `@daytona/sdk` 0.217.0 replay
only. No real Daytona recording, credentialed canary, deployed worker run,
Eve invocation, or planner/reviewer orchestration exists yet**.

Build: Eve worktrees plus an existing isolate (E2B or Daytona) with explicit
tools/network/repository policy; branch-only edits, diff/size/secret/time/model
limits, transcripts/artifacts; separate planner/implementer/reviewer; untrusted
repo instructions; approval before external PRs until earned. Do not invent a
bespoke sandbox platform.

Exit: escape/network/secret tests fail closed, cancellation preserves audit, and
a fixture produces a reviewable PR artifact.

### M15-S03 — Independent review/test/security gates

Parallel foundation handoff: [M15-S03a implementation plan](parallel-slice-m15-s03a-ci-security-evidence-gates.md).

Status: **implemented and locally/PostgreSQL tested; credentialed repository
and CI-provider proof remains pending**.

Build: CI, coverage, static analysis (Semgrep/CodeQL/OSV), dependencies, mobile
tests, and findings as evidence; independent review roles; deterministic
required checks; targeted and full suites by risk; no unexplained baseline
refresh; recurring-defect learning. LLM output alone is never a security pass.

Exit: seeded defects and failing checks block promotion; flaky/infrastructure
failures are classified and never called passes.

### M15-S04 — Release and rollback

Parallel handoff: [M15-S04a implementation plan](parallel-slice-m15-s04a-release-rollback-state-machine.md).

Status: **state machine implemented and PostgreSQL concurrency-tested;
staged-rollout provider actuator pending**.

Build: environments, trains, gates, phased rollout, monitoring, rollback;
signed/checksummed CI artifacts; M08 store submission and M06 promotion
coordination; provider reconciliation and guardrail stop; production action-time
approval until a bounded class earns autonomy.

Exit: simulated release survives restart, pauses on regression, rolls back where
supported, and retains a complete timeline.

## M16 — Complete-company operations

Goal: add remaining departments without isolated models or agent silos.

### M16-S01 — Support and incident intake

Status: **in progress; M16-S01a, M16-S01b, M16-S01c-a non-customer-visible
human-assist actions, and M16-S01e-a validated signal materialization are
implemented and locally tested. Credentialed Chatwoot proof, customer-visible
replies, M16-S01d, and the rest of M16-S01e remain**.

Build: in-house product-feedback intake is already the M05 path (no Fider).
For support conversations, prefer Chatwoot or an existing support adapter
rather than embedding a full CRM; redacted themes/incidents/severity/evidence;
drafted replies/remediation with approval; links to roadmap/lifecycle/release;
deletion and retention policy.

Exit: a support incident starts a cross-department response without raw
conversation data in shared memory.

The [Chatwoot integration specification](lantern-chatwoot-integration-spec.md)
expands this milestone into five bounded slices. Chatwoot may replace Fider as a
conversational feedback intake channel, but not as Lantern's canonical
product-feedback or prioritization system. If public suggestion discovery and
voting become validated requirements, evaluate that surface separately rather
than treating labels or message counts as votes.

**M16-S01a — Passive webhook evidence.**

Parallel handoff: [M16-S01a implementation plan](parallel-slice-m16-s01a-chatwoot-passive-webhook-evidence.md).

Add a thin native webhook adapter for
explicitly subscribed account events. Reuse `IntegrationConnection` as the
application-owned provider binding and add explicit account/inbox endpoint
mapping when one connection serves multiple inboxes. Resolve scope before
content processing, deduplicate provider event/message fingerprints, persist
provenance, and enqueue normalized support events before acknowledging. Unknown
or ambiguous inboxes go to quarantine and never broaden scope. No LLM runs in
the request path. Raw payloads, customer identities, and attachment bytes use
restricted short retention when operationally required; only redacted,
policy-authorized content enters canonical evidence and none enters Mnemon.

Exit: duplicate delivery creates one application-scoped event and evidence
lineage; unknown inboxes, bad credentials, oversized bodies, and malformed
events create no customer-voice evidence.

**M16-S01b — Read-only support investigation.**

Parallel handoff: [M16-S01b implementation plan](parallel-slice-m16-s01b-support-investigation.md).

Status: **implemented and locally/PostgreSQL tested; credentialed Chatwoot
proof pending**.

Introduce the provider-neutral
read side of `SupportProvider`: get/list/search conversations and retrieve the
minimum customer context. Bind every reference to the resolved support endpoint
and application before provider access. Correlate authorized cases with release,
crash, analytics, incident, GitHub issue, product-document, and prior-resolution
evidence through Lantern services rather than labels or fuzzy identity.

Exit: an authorized agent can investigate one case without mutation or
cross-application disclosure; every citation rehydrates through policy.

**M16-S01c — Human-assist actions.**

Parallel handoff: [M16-S01c-a implementation plan](parallel-slice-m16-s01c-chatwoot-human-assist-actions.md).

Status: **M16-S01c-a implemented and locally/PostgreSQL tested; credentialed
Chatwoot proof pending. Customer-visible replies and AgentBot participation
remain.**

Add private-note, namespaced-label, assignment, status, and handoff operations
through `OperatorCommandService` and the existing `ExternalAction` lifecycle.
Lantern owns exact input digests, approval, idempotency, audit, and
ambiguous-write reconciliation. A bounded Chatwoot write adapter performs one
REST operation. Labels and private notes remain projections. Customer-visible
replies require a later slice.

Exit: Chatwoot agents receive concise evidence-backed notes and handoffs, while
retries cannot duplicate visible effects.

**M16-S01d — Controlled AgentBot participation.** Enable AgentBot only for
explicitly authorized inboxes; passive observation never implies reply
authority. Permit autonomous replies only for versioned, evaluated low-risk
classes such as established FAQs, known troubleshooting, and documented
workarounds. Refunds, promises, destructive actions, sensitive complaints,
suspected privacy/security incidents, ambiguity, anger, and repeated failure
require approval or handoff. Reconcile uncertain writes before retry.

Exit: tests prove low-risk resolution, mandatory handoff, immediate human
takeover, kill-switch behavior, and no duplicate customer-visible message.

**M16-S01e — Support-to-product learning.** Derive application-scoped bug,
feature, pain, language, satisfaction, and release-regression signals from
redacted source evidence. Preserve extractor identity, confidence, corrections,
and source links; aggregate before Mnemon promotion. Connect validated signals
to opportunities, hypotheses, decisions, releases, and outcomes without treating
support volume as causal proof.

Parallel handoff: [M16-S01e-a implementation plan](parallel-slice-m16-s01e-support-product-signals.md).

Status: **M16-S01e-a validated signal ledger and product-feedback
materialization are implemented and locally/PostgreSQL tested. Automated
extraction, opportunity/roadmap/release links, outcome measurement, and Mnemon
promotion remain. Credentialed Chatwoot proof remains pending.**

Exit: a recurring support pattern starts an evidence-backed cross-department
response and later shows whether the change improved the declared outcome,
without raw conversation data in shared memory.

### M16-S02 — Finance and unit economics

Build: read-only revenue/billing inputs; store proceeds already collected plus
RevenueCat or Adapty when subscriptions are the revenue SoT; separate
accounting facts from growth estimates; reconcile model, messaging,
infrastructure, store, and ad costs; approval thresholds and segregation for
future monetary actions; confidence caveats. No payments product inside
Lantern.

Exit: reports reconcile to source totals and this slice cannot move money.

First bounded implementation: [W07a application economics workspace](slice-w07a-application-economics.md)
defines a read-only app-scoped comparison of collected store proceeds and recorded
automation costs. Daily observed coverage is not source-total completeness. Full
finance acceptance still requires source-total certification, subscription revenue
authority where relevant, and reconciliation of advertising/infrastructure and
other costs; W07a must not be described as profit, CAC, or LTV reporting.

[W07b advertising economics](slice-w07b-advertising-economics.md) adds an explicit
single-binding advertising comparison from existing immutable paid-media reports,
with closed UTC-day coverage, correction/conflict and currency checks. It does not
certify all campaigns/accounts, provider invoices, or full business profitability.

[W07c1 earnings snapshot audit](slice-w07c1-earnings-source-audit.md) adds Google
raw-row totals and partition counts, atomically linked to immutable collection
artifacts. Economics compares the latest collected snapshot with the ledger and
withholds comparisons on mismatches or ambiguous revisions. Snapshot integrity
is not source finality: W07c still needs provider-backed coverage guarantees,
Apple source reconciliation, and independent report-total certification.

[W07c2 current earnings snapshots](slice-w07c2-current-earnings-snapshots.md)
defines explicit application-scoped Google source selection and a coherent
latest-batch projection. Corrections replace removed partitions while preserving
excluded evidence; empty/missing current rows remain unknown. This is the next
bounded step under W07c, not provider completeness or closure of W07.

### M16-S03 — Governed self-improvement

Build: department evaluation datasets/scorecards; proposed role/prompt/policy/
tool changes as versioned deployment candidates; historical simulation, canary,
approval for permission expansion, regression rollback, and evidence-backed
company-memory promotion.

Exit: no agent edits its live instructions or privileges; improvement follows
propose → evaluate → approve → canary → promote/rollback with provenance.

## J01 — Optional Jev semantic judgments

Goal: use TypeSafe's Jev model for narrow semantic judgments where literal
rules are weak, while Lantern keeps domain state, policy, accounting, and
external mutations deterministic. This is an enhancement to the existing
marketing and product loops, not a prerequisite for the first supervised pilot
or VPS launch. The ranked seams and evidence are in
[TypeSafe judgment opportunities](typesafe-judgment-opportunities.md).

### J01-S01 — Citation judgment in shadow mode

Hydrate authorized evidence for a reviewed content claim. Ask Jev whether the
passage contains a verifiable claim and whether each cited source supports,
contradicts, or says nothing about it. Persist a versioned judgment with source
IDs, state digest, model, probability distribution, latency, cost, and routing
decision. Compare against labeled human reviews without changing the current
verdict. Include source claims, inference, negation, missing evidence, and
Spore-sensitive health claims in the evaluation set.

Exit: a labeled report gives false-pass and false-rejection rates by
application and claim type, and the operator can disable Jev immediately.

### J01-S02 — Bounded canary and fallback

Canary citation routing on one low-risk application only after thresholds are
calibrated. Keep current deterministic checks active. On Jev timeout, service
error, invalid answer, confidence outside the calibrated range, or a suspected
conflict with canonical evidence, use the existing bounded LLM critique plus
human review. If that path also fails, hold the asset for manual review. A
fallback result cannot approve publication. Add timeout, budget, circuit
breaker, kill switch, provider outcome, and fallback-reason telemetry; test
outage, malformed, confidently wrong, and recovered responses.

Exit: Jev failure does not stop low-risk drafting or manual review, and cannot
remove an existing policy or safety block. Every routing decision remains
reproducible from persisted inputs and provider outcomes.

### J01-S03 — Other judgment seams

After J01-S02 is measured, evaluate redacted support-signal proposals,
opportunity impact/effort/fit estimates, and social-listening escalation in
that order. Manual structured inputs remain available for support and
opportunities. Keyword safety flags remain active for social listening and Jev
may only add escalation. Market-claim verification and cross-project pattern
abstraction follow only after those paths have production callers and labeled
evaluation sets. Use a bounded LLM fallback where it improves reviewed
quality; otherwise retain heuristics and human disposition. Never use Jev or
an LLM as authorization, evidence provenance, budget accounting, or a mutation
executor.

## Milestone release gates

| Gate             | Demonstrated capability                                         | Maximum authority unlocked                 |
| ---------------- | --------------------------------------------------------------- | ------------------------------------------ |
| G1 after M01–M03 | safe memory, recoverable VPS, dynamic apps, healthy connections | observation and drafts                     |
| G2 after M04–M07 | independently measured owned-content loop                       | low-risk owned drafts; publishing approved |
| G3 after M08–M10 | stores/lifecycle and reproducible learning                      | selected reversible actions after history  |
| G4 after M11–M12 | social and paid reconciliation                                  | tiny app/capability canaries               |
| G5 after M13–M14 | earned autonomy and product loop                                | explicitly bounded actions                 |
| G6 after M15–M16 | engineering/release and full-company loops                      | capability-specific; never universal       |

Gate advancement requires a clean VPS rehearsal, restore drill, hostile scope
tests, concurrent budget-boundary tests, reconciliation drills, and operator
sign-off. Later gates never remove global, application, or capability stops.

### G2-S00 — Production-proofing before store writes

Status: **required; blocks live M08 operational certification and G2 closure**. The
application-scoped PostgreSQL verifier and operator runbook are implemented in
`scripts/g2-production-proof.mjs` and `docs/g2-production-proofing.md`; no live
drill has passed yet.

Build: a dedicated live drill, not a footnote. Until every exit below passes,
do not certify/enable live store metadata writes or claim G2. The already-present
write adapters are locally implemented capabilities, not evidence of gate closure.

Exit:

- one credentialed Eve marketing-role turn records cost and evidence on a real
  Lantern run;
- clean VPS / mid-turn RunWisp restart recovers without duplicating side
  effects (see M06-S01c and eve-self-hosting notes);
- live Payload draft → exact-digest approval → publish → public-URL evidence →
  compensating unpublish;
- at least one live measurement collector (GA4 or Search Console) writes the
  shared ledger;
- ASC and Play collectors remain explicitly fixture-only when live credentials
  are absent—G2 must not pretend they are production-proven.

### Production-proofing backlog

G2 cannot close while any of these remain open. Track claim level honestly:
designed → implemented → tested → real-service tested → end-to-end exercised →
production proven.

| Item                                          | Current claim level (as of 2026-09-06) | Blocks        |
| --------------------------------------------- | -------------------------------------- | ------------- |
| Credentialed Eve role turn with cost/evidence | implemented / locally compiled         | G2-S00, M08   |
| Eve mid-turn / clean-VPS RunWisp restart      | implemented / focused tests            | G2-S00, M08   |
| Live Payload publish + compensation           | fixture-tested                         | G2-S00, G2    |
| Live GA4 or GSC collection into ledger        | GSC fixture-only; GA4 fixture-tested   | G2-S00, G2    |
| ASC Analytics Reports live smoke              | fixture-tested                         | G3 honesty    |
| Google Play Reporting / reviews live smoke    | executable smoke; live result pending  | G3 honesty    |
| Play Cloud Storage export live smoke          | fixture-tested                         | G3 honesty    |
| M04-S05 object-storage artifact tier          | implemented / local integration tests  | live proof    |
| Paperclip/OpenSoul production fork deployment | adapter only; pin is inspection ref    | org workspace |
| M07-S03 localized creative variants           | implemented / local tests              | G2 live proof |

## Accumulating end-to-end tests

1. **Third-app isolation:** the generated app cannot read, recall, spend,
   approve, publish, message, change stores, or reuse Spore/Mycologist
   connections.
2. **Crash after acceptance:** kill the worker after each provider-acceptance
   boundary; reconciliation discovers the result and prevents duplicates.
3. **Exact approval:** change one byte of an approved request; execution requires
   a new digest and decision.
4. **Ceiling concurrency:** race reservations/settlements near every cap; total
   authority is never exceeded.
5. **Memory rebuild:** drop Mnemon, rebuild from PostgreSQL, compare expected
   scoped recall, and find no foreign-app result.
6. **Stale evidence:** delayed/revised reports preserve old decisions while a
   new evaluation may supersede them.
7. **Hostile evidence:** injected instructions, secrets, personal/health data,
   and malformed content are bounded and inert.
8. **Control-plane outage:** workers complete durable jobs while Payload or
   Paperclip/OpenSoul is down; dashboards later reconcile from Lantern.
9. **Kill propagation:** global, app, and capability stops prevent any new
   external effect from queued or active work.
10. **Full loop:** evidence → opportunity → campaign/experiment → reviewed asset
    → approved action → measurement → decision → scoped learning → next plan.

## Explicitly deferred or excluded

- Hindsight as a Lantern runtime service;
- another queue/event system before remote peer agents need more than pg-boss;
- XMPP until cross-host discovery/recovery provides a concrete benefit; when
  adopted, expose transport-neutral Eve exports through the reviewed bridge and
  keep Lantern's run store authoritative;
- private or reverse-engineered social/store APIs, login evasion, purchased
  accounts, unsolicited outreach, or provider-terms violations;
- building mobile binaries inside Lantern before the CI artifact boundary;
- raw personal, health, support, or recipient data in Mnemon;
- a global fully-autonomous switch. Authority is always scoped, limited,
  observable, expiring, and reversible;
- rebuilding social, ads, or experiment-statistics engines that Postiz,
  adport, and GrowthBook already cover;
- adopting Crowdin/Phrase/Lokalise/Tolgee as localization SoT, archived MinIO
  as a new object-store dependency, AppAgent as a core runtime, or any external
  ASO database as Lantern's history/decision SoT;
- Fider as a feedback product: integrate nothing; implement Lantern-owned
  product-feedback intake instead (adapter cost not justified; required UX and
  evidence shape differ).

## Immediate order

1. **L00-S01** is implemented in `1e24039`; **L00-S02b** closed the signed-in
   local Mycologist pilot in `4fede2e`. Its
   [pilot evidence](pilot-evidence/l00-s02-supervised-mycologist-pilot.md)
   is a local-stack result, not VPS proof.
2. Complete the remaining **G2-S00** production-proofing: VPS/mid-turn
   restart, live Payload publish/unpublish, and at least one live GA4 or GSC
   collector write. The read-only native VPS preflight is available via
   `pnpm preflight:g2`; it does not close G2 while these remain fixture-only.
3. Run `pnpm smoke:artifact-s3` for **M04-S05** against the selected Garage or
   hosted S3-compatible bucket; implementation, the smoke utility, and local
   PostgreSQL integration are complete, but credentialed evidence is pending.
4. **M08** official snapshots, intelligence, approval-gated metadata and release
   adapters are locally implemented. After G2, credentialedly certify their
   exact scope/readback and platform behavior before live enablement; do not
   reopen their implemented foundation as if it were future code work.
5. Run the M05-S02 Google Play/feed/Chatwoot/UnifAPI smoke against credentialed
   providers. The UnifAPI SERP adapter, per-application billed-tool path, and
   immutable evidence projection are implemented; live proof and broader
   public-data operations remain.
6. **M09–M11** have locally tested delivery/measurement/learning/social paths;
   pursue their missing credentialed end-to-end exits, not another duplicate
   foundation. **M12** paid activation/automatic stop, **M13** full allocation,
   **M15** governed patch-to-release and **M16** finance remain major code gaps.
   Use the fixed next-wave outcomes in [project progress](project-progress.md)
   to choose work; a diagnostic micro-slice does not advance a production gate.

The production Paperclip/OpenSoul fork deviation remains documented in
M03-S03. XMPP remains a later bridge, not a prerequisite. At every gate, mark
delivered slices, record deviations and evidence, remove obsolete work instead
of retaining compatibility layers, and choose the next largest slice that still
obeys the envelope.
