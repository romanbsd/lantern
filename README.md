# Lantern

Lantern is an open-source, multi-application **autonomous growth lab**: a shared
operating system for a small portfolio of products. It connects evidence
collection, measurement, experiment decisions, content and store operations,
lifecycle delivery, support intelligence, paid-media planning, and bounded
engineering work behind one application-scoped control plane.

The core rule is simple: **models propose and interpret; deterministic code
enforces scope, policy, budgets, approvals, accounting, and idempotency.**
Consequential external effects are approval-gated, attributable, and reconciled
instead of being blindly retried.

- License: **AGPL-3.0-only** — see [LICENSE](LICENSE)
- Status: active development, pre-1.0; interfaces may change
- Security reports: [SECURITY.md](SECURITY.md)
- Contributing: [CONTRIBUTING.md](CONTRIBUTING.md)

## Why Lantern

Most growth tools optimize one funnel inside one product. Lantern is built for a
portfolio: every record, run, credential, budget, artifact, memory operation, and
external action is scoped to an explicit application or company. Cross-project
memory can carry only validated abstract patterns, never raw facts or analytics.

The design keeps four authorities separate:

| Authority              | Owns                                                                |
| ---------------------- | ------------------------------------------------------------------- |
| PostgreSQL             | Canonical operational state, scope, evidence, approvals, accounting |
| Deterministic services | Policy, authorization, budgets, statistics, idempotency             |
| Agents and models      | Proposals, interpretation, drafting, bounded tool use               |
| Derived memory         | Rebuildable recall, never the system of record                      |

## Current capabilities

### Portfolio control plane

- Applications and companies with their own configuration, product pack, and
  monthly spending ceiling.
- Operator dashboard for portfolio attention, runs, budgets, approvals, external
  actions, evidence, events, audit, fleet health, and capability reliability.
- Customer account portal at `/account`, separate from the Payload staff
  dashboard. Public registration is closed by default.
- One canonical command path: authenticated UI and HTTP routes delegate to
  domain services; the CMS relays commands and never becomes a second mutation
  authority.

### Durable execution

- Application-scoped runs, durable schedules, leases, bounded batch sizes,
  retries, dead-letter states, cancellation, and recovery.
- PostgreSQL remains authoritative; the worker owns queued work and external
  adapters. The HTTP process never invokes agent work inline.
- Idempotency keys, exact-digest approvals, ambiguous-outcome reconciliation, and
  additive corrections instead of silent rewrites.

### Evidence and measurement

- Immutable evidence records with provenance, sensitivity, and canonical
  references.
- Raw artifacts inline in PostgreSQL or in an S3-compatible content-addressed
  tier, with digest and size verification on read.
- Collectors for GA4, Search Console, Google Play, App Store Connect, PageSpeed,
  PostHog aggregate observations, GrowthBook experiment results, customer voice,
  Mastodon mentions, support investigation, and GitHub repository CI evidence.
- Contract-managed analytics: event contracts, catalog coverage, per-event firing
  coverage, funnels, and bounded day-N retention aggregates.

### Growth and learning loop

- Opportunities, hypotheses, experiments, and measured outcomes tied to
  application-scoped evidence.
- Experiment decision ledger with immutable plans, revisions, admissions, and
  snapshots.
- Deterministic holdout evaluation (`inconclusive`, `continue`, `stop-harm`,
  `candidate-win`) and operator accept/reject/defer decisions.
- Learning promotion and scheduled invalidation: accepted learnings can become
  canonical memory, then be superseded when their evidence window expires.
- Roadmap items and goal commitments with evidence-cited propose/commit/reject
  policy and supersession history.
- Approval-gated GrowthBook experiment mutations (create, targeting, stop,
  rollback) using a separate write credential, exact request binding, and
  provider-readback reconciliation. Accepted decisions never execute provider
  writes themselves.

### Content, campaigns, and social

- Application-scoped campaigns, reusable templates, deliverables, and
  calendar-oriented edits.
- Typed content drafts, versioned review policy, asset review lineage, and
  model-assisted critique that never replaces the deterministic policy path.
- Deterministic social export packages with approved reviews, locale matches,
  destination checks, and conflict-free schedules.
- Approval-gated Mastodon publication with exact request binding and
  reconciliation; not autonomous provider publishing.

### Store and release operations

- Apple App Store Connect and Google Play listing snapshots, immutable revisions,
  exact deterministic diffs, and stale-base proposal refusal.
- ASO keyword intelligence (AppTweak), owned-review ingestion, rank history, and
  evidence-derived opportunity candidates.
- Release staging, artifact validation, gated Google Play open testing, and
  read-only release lifecycle observation.
- Apple/Google metadata and binary submissions remain approval-gated and bound to
  exact artifacts. Live storefront mutation is behind the G2 production-proof
  gate.

### Lifecycle delivery

- Provider-neutral delivery boundary with application-scoped readiness,
  scheduling, delivery gates, and holdout measurement.
- Consequential delivery is bound to approved state, records evidence, and
  reconciles ambiguous outcomes; read-only observations stay separate from
  publishing actions.
- Global claim stop and per-capability kill switches.

### Support and customer voice

- In-house product-feedback intake with no customer identity fields.
- Deterministic redaction of direct identifiers and sensitive health terms before
  immutable customer-voice evidence is stored.
- Read-only Chatwoot support-theme collection and support investigation with
  immutable conversation/message evidence.
- Operator-validated support signals and clusters materialized into canonical
  product feedback with exact provenance.
- Approval-gated Chatwoot human-assist actions (private notes, Lantern-owned
  labels, assignment, status, handoff) that are not customer-visible.

### Paid-media planning

- Read-only paid-media spend reconciliation and application-scoped account and
  campaign bindings.
- Provider-neutral local drafts with immutable revisions and deterministic
  worst-case spend simulation.
- Preview, create, revise, withdraw, and list drafts through the canonical
  command path.
- Deliberately **planning-only** today: no provider writes, ad activation, or
  spend reservation.

### Engineering workflow

- Durable coding jobs bound to an exact application, repository, base commit, and
  immutable sandbox policy.
- Daytona-isolated execution with bounded resources, no volumes or SSH, and
  block-all network by default.
- Validated patch, manifest, and transcript artifacts stored through the shared
  artifact backend; the job verifies cleanup.
- Approval-gated GitHub issue creation from explicitly committed roadmap items,
  plus read-only repository CI evidence for issues, pull requests, reviews, and
  check runs.
- The coding workflow does **not** push changes, open pull requests, merge, or
  publish.

### Agent fleet and memory

- Eve role fleet for director, researcher, growth analyst, ASO/release manager,
  content strategist, creative producer, quality/compliance editor, and lifecycle
  manager.
- RunWisp process lifecycle and generated fleet configuration; desired state lives
  in PostgreSQL.
- XMPP agent tool protocol for discovery, manifests, task delegation, progress,
  and results.
- Mnemon-derived memory with application/company scoping, canonical hydration,
  citation checks, and a documented namespace. Derived memory is rebuildable from
  PostgreSQL.
- Privacy-safe recall telemetry, stale/superseded classification against
  canonical state, and aggregate retrieval-quality rates for operators.

### Operations and deployment

- Local Docker Compose stack, native Ubuntu + systemd deployment, and a
  commit-addressed Git-push release receiver with guarded migrations, atomic
  activation, health checks, rollback, and backup boundaries.
- Structured logging, durable audit events, OpenTelemetry, readiness endpoints,
  backup/recovery drills, and an operator emergency stop.
- Product packs under `products/` keep product facts, terminology, claims, and
  safety policy versioned outside prompts.

## Architecture at a glance

Lantern is a pnpm monorepo. A typical request flows:

```text
operator UI / API
  -> packages/server command and domain services
  -> PostgreSQL (canonical state, evidence, audit)
  -> packages/agent-runtime worker and durable schedule
  -> packages/adapters provider/artifact boundary
  -> evidence + measurements + resulting state
  -> dashboard read model / derived memory projection
```

| Component                                                                                   | Responsibility                                                     |
| ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| `apps/cms`                                                                                  | Next.js + Payload operator dashboard, account portal, content site |
| `packages/server`                                                                           | Express HTTP control plane and command dispatcher                  |
| `packages/agent-runtime`                                                                    | Worker, collectors, capabilities, schedules, safety projectors     |
| `packages/db`                                                                               | PostgreSQL schema, migrations, stores, integration boundaries      |
| `packages/contracts`                                                                        | Shared Zod schemas and API/feature contracts                       |
| `packages/core`                                                                             | Domain policy and deterministic evaluators                         |
| `packages/company-model`                                                                    | Canonical company-data schema, generated types, validation         |
| `packages/adapters`                                                                         | Provider clients and artifact storage                              |
| `packages/publishing`                                                                       | Content, social export, and publication coordination               |
| `packages/memory`                                                                           | Canonical memory integration and derived recall boundary           |
| `packages/eve-fleet`, `packages/runwisp`                                                    | Eve fleet recovery CLI and process reconciliation                  |
| `apps/eve-marketing-team`                                                                   | Eve role-agent definitions                                         |
| `packages/observability`, `packages/config`, `packages/models`, `packages/product-policies` | Logging/audit, configuration, model integration, product policy    |
| `deploy/`                                                                                   | Docker, systemd, Nginx, and Git-push deployment assets             |

## Quick start

Requirements: Node.js 24–26, pnpm 12.6.0, Docker with Compose v2. PostgreSQL
with pgvector is required for integration tests.

```sh
git clone --recurse-submodules https://github.com/romanbsd/lantern.git
cd lantern
./scripts/docker-local.sh
```

The first run creates `.env.compose` from `.env.compose.example`, builds the
images, starts the databases and services, waits for health checks, and serves
the operator shell at <http://localhost:8080/>. Unauthenticated visits go to
Payload login at `/admin`; Payload asks you to create the first operator on an
empty database. The customer portal is `/account`; local service and fleet health
is `/operations`.

For native development:

```sh
corepack enable
pnpm install --frozen-lockfile
pnpm build
pnpm typecheck
pnpm test
```

Configuration lives in `.env.example` and `.env.compose.example`. Every runtime
secret accepts either `NAME` or `NAME_FILE`, never both; `_FILE` references are
preferred on a VPS. See the [local operations runbook](docs/operations-runbook.md)
for Docker details, provider fixtures, and the full configuration surface.

## Operating boundaries and current status

Lantern is intentionally conservative about external effects:

- **Public registration, billing, and teams** are deferred; a local rehearsal is
  not public-production acceptance.
- **Store mutations** are not enabled before the G2 production-proof gate.
  Listing reads, staging, and gated open-testing paths are implemented; live
  storefront proof is separate.
- **Paid media** is planning and reconciliation only; drafts do not reserve spend
  or contact providers.
- **Coding jobs** produce reviewable patches and stop there; they do not push,
  open pull requests, merge, or publish.
- **Support writes** are limited to exact-approval, non-customer-visible human
  assist actions.
- Many adapters are read-only; live provider paths require credentials and are
  exercised by smoke tests. Passing local tests is not production proof.

## Possible future directions

These are directions under consideration, not commitments or a roadmap promise:

- **Deeper autonomous-company operation**: transport-neutral durable agent
  contracts, a company-wide operating model, and additional departments beyond
  the current growth/marketing roles.
- **Broader provider write coverage**: paid-media activation and spend
  reservation, more social publishing targets, broader support automation,
  GitHub pull-request creation, and coding-sandbox pull requests.
- **Production proof**: the G2 live gate, real-service smoke coverage for each
  adapter, and end-to-end proof of live store, release, and lifecycle paths.
- **Deeper analytics and learning**: broader funnel and instrumentation-gap
  remediation, cross-project abstract-pattern learning, and richer experiment
  readouts beyond the current bounded aggregates.
- **SaaS maturation**: billing, teams, public onboarding, and retention controls.
- **More portfolio coverage**: additional product packs and application types on
  the same scoped control plane.

## Documentation

- [Documentation index](docs/README.md)
- [Local operations runbook](docs/operations-runbook.md)
- [Architecture](docs/architecture.md)
- [Native Ubuntu deployment](docs/VPS_DEPLOYMENT.md)
- [Git-push deployment](docs/git-push-deployment.md)
- [SaaS operations](docs/saas-operations.md)
- [Eve fleet operations](docs/eve-fleet-operations.md)
- [Capability autonomy](docs/capability-autonomy-operations.md)
- [Paid-media planning](docs/paid-media-planning-operations.md)
- [Platform emergency stop](docs/platform-emergency-stop-operations.md)
- [Development seams](docs/development-seams.md)

## Contributing, security, and license

- [CONTRIBUTING.md](CONTRIBUTING.md) — development setup, tests, and pull requests
- [SECURITY.md](SECURITY.md) — private vulnerability reporting
- [THIRD_PARTY.md](THIRD_PARTY.md) — vendored submodules, licenses, and notices
- [LICENSE](LICENSE) — GNU Affero General Public License v3.0

Lantern is licensed under **AGPL-3.0-only**. If you run a modified version as a
network service, the AGPL requires you to offer its corresponding source under
the same license.
