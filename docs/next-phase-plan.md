# Lantern autonomous app-company platform

> Historical plan: implementation status and sequencing are superseded by
> [the autonomous mobile-app company milestone plan](autonomous-mobile-app-company-milestone-plan.md).
> Current decisions use in-house Mnemon, latest-reviewed pinned Eve agents, an
> operator Google Play MCP behind bounded method grants, and an XMPP bridge only
> later. Retain this document as design provenance, not an execution checklist.

## Summary

Transform Lantern into a Linux-VPS-deployable control and execution platform for multiple applications. OpenSoul becomes the human-facing company
workspace; each application—including Spore and Mycologist—is an OpenSoul project. Lantern supplies the novel lifecycle engine: durable work, app-
scoped policies, budgets, evidence, integrations, approvals, and side-effect enforcement.

The first operational department is a complete marketing team covering research, positioning, content, ASO, store releases, lifecycle messaging,
analytics, experiments, reviews, and social export packages. The same department/capability model later adds engineering, code review, QA, support,
operations, finance, and other company functions.

## Stack and upstream decisions

Project Decision
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━ ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
OpenSoul (https://github.com/iamevandrake/opensoul) Use a Lantern-maintained fork as the pinned vendor/opensoul Git
submodule. Its Node/Express/PostgreSQL backend and React/Vite UI become
Lantern’s company control plane.
───────────────────────────────────────────────────────────────────────── ──────────────────────────────────────────────────────────────────────────
BrandCrew (https://github.com/E-mmanuelM/brandcrew) Use its MIT-licensed role sequence as a pinned, reference-only
submodule. Normalize selected roles into Lantern-owned versioned role
packs; do not run its Claude/Supabase/Telegram runtime.
───────────────────────────────────────────────────────────────────────── ──────────────────────────────────────────────────────────────────────────
Pulse CMO (https://github.com/aruntemme/pulse-cmo) Use as a pinned, reference-only submodule for product-brain, research,
positioning, SEO/GEO, and planning patterns. Do not adopt its separate
FastAPI/SQLite scheduler or UI.
───────────────────────────────────────────────────────────────────────── ──────────────────────────────────────────────────────────────────────────
ASO Skills (https://github.com/Eronred/aso-skills) Use as a pinned source-pack submodule. Import only reviewed, provider-
independent skills into Lantern manifests with source revision and
content hashes.
───────────────────────────────────────────────────────────────────────── ──────────────────────────────────────────────────────────────────────────
ASO Connect (https://github.com/szlaskidaniel/aso-connect) Use through a pinned adapter for narrowly granted App Store reads and
writes. Lantern owns preview/diff, approval, audit, reconciliation, and history.
───────────────────────────────────────────────────────────────────────── ──────────────────────────────────────────────────────────────────────────
app-market-mcp (https://github.com/EYamanS/app-market-mcp) Preferred read-only public App Store market-intelligence MCP. Normalize
snapshots into Lantern Evidence; do not rely on its local JSON watchlists.
───────────────────────────────────────────────────────────────────────── ──────────────────────────────────────────────────────────────────────────
ASO Copilot (https://github.com/Aero25x/ASO-Copilot) Borrow its MIT-licensed longitudinal ASO ideas or run it temporarily
read-only. Its PostgreSQL database is never a second source of truth.
───────────────────────────────────────────────────────────────────────── ──────────────────────────────────────────────────────────────────────────
AppAgent (https://github.com/ngo275/app-agent) Exclude from the core deployment; its broad AGPL application duplicates
Lantern's dashboard, persistence, AI orchestration, and release workflow.
───────────────────────────────────────────────────────────────────────── ──────────────────────────────────────────────────────────────────────────
Instagram AI Agent (https://github.com/alsk1992/instagram-ai-agent) Exclude private-API authentication, evasion, and automated publishing.
Reuse only safe, independently implemented content-quality ideas.
───────────────────────────────────────────────────────────────────────── ──────────────────────────────────────────────────────────────────────────
Meshpilot AI Social Agent (https://github.com/Meshpilot-AGI/ai-social- Use multi-brand pacing and human-review concepts only; do not depend on
agent) its external cockpit or thin runtime.
───────────────────────────────────────────────────────────────────────── ──────────────────────────────────────────────────────────────────────────
Fastlane (https://github.com/fastlane/fastlane) Pin through a Gemfile/container layer rather than a submodule. Use it
for Apple and Google metadata, localization, artifact upload, and
approval-gated release submission.
───────────────────────────────────────────────────────────────────────── ──────────────────────────────────────────────────────────────────────────
Dittofeed (https://github.com/dittofeed/dittofeed) Optional API connector for lifecycle email/push journeys; not required
in the default VPS Compose profile.
───────────────────────────────────────────────────────────────────────── ──────────────────────────────────────────────────────────────────────────
PostHog (https://github.com/PostHog/posthog) Optional analytics/experimentation adapter. Lantern remains capable of
receiving normalized events without running PostHog.
───────────────────────────────────────────────────────────────────────── ──────────────────────────────────────────────────────────────────────────
Fider (https://github.com/getfider/fider) and Chatwoot (https:// Later feedback and support connectors, not embedded services.
github.com/chatwoot/chatwoot)
───────────────────────────────────────────────────────────────────────── ──────────────────────────────────────────────────────────────────────────
Adport (https://github.com/ynnickw/adport) Later approval-gated paid-media connector. Paid-media writes are outside
the first release.

Only OpenSoul is executable directly from a submodule. Reference submodules are never imported dynamically or copied into production images; a
reviewed build-time importer produces Lantern-owned, typed role-pack manifests.

## Architecture

flowchart LR
operator[Operator] --> opensoul[OpenSoul control plane]
opensoul -->|signed run request| api[Lantern API]
api --> queue[(pg-boss)]
queue --> worker[Lantern worker]

    worker --> openai[OpenAI API]
    worker --> payload[Payload CMS]
    worker --> stores[Apple and Google stores]
    worker --> lifecycle[Lifecycle connector]
    worker --> analytics[Analytics connectors]
    worker --> exports[Social export packages]

    api --> lantern_db[(Lantern PostgreSQL)]
    opensoul --> opensoul_db[(OpenSoul PostgreSQL)]
    payload --> payload_db[(Payload PostgreSQL)]

    worker -->|status, evidence, cost| api
    api -->|run and task updates| opensoul
    opensoul -->|approval decision| api

The OpenSoul HTTP process does not execute Growth OS, Fastlane, or model work. It creates a Lantern run through the signed adapter and waits
asynchronously for its terminal result. The Lantern worker is the only process that invokes model providers, bounded Python tools, store tooling, CMS
writes, or lifecycle connectors.

Use one PostgreSQL server on the MVP VPS, with separate OpenSoul, Lantern, and Payload databases and database users. pg-boss uses Lantern’s database
so job creation and domain-state transitions can share transactions.

## Implementation changes

### Control plane and application tenancy

- Replace the current Lantern operator UI and login with the OpenSoul fork. Use OpenSoul’s maintained authentication facilities: configured OIDC when
  available, otherwise its built-in user/password support. Do not implement another authentication system.

- Model one OpenSoul company as the portfolio and each Lantern application as an OpenSoul project. Seed Spore and Mycologist through the normal
  application-creation path.

- Add a small OpenSoul lantern_worker adapter that submits idempotent jobs, streams or polls status and logs, supports cancellation, and reports
  structured result, usage, cost, and evidence.

- Every cross-service request carries company, OpenSoul project, Lantern application, agent, role, run, expiry, and nonce claims in a short-lived
  signed service token.

- Preserve current application IDs, configurations, policies, budgets, assets, experiments, and approval history. Store reciprocal OpenSoul project
  IDs and run a reconciliation job until cutover is verified; then retire the duplicate Lantern auth/UI routes.

### Durable lifecycle engine

- Add separate API and worker entrypoints. The API validates, records, and queues work; one or more workers claim pg-boss jobs and perform it.
- Define durable job types for research, model generation, tool execution, content production, publishing, store synchronization, release submission,
  analytics ingestion, experiment evaluation, lifecycle journeys, and reconciliation.

- Give every job an application ID, capability, policy version, role-pack version, budget reservation, idempotency key, retry policy, and trace ID.
- Maintain an authoritative external-action ledger. Before any public write, Lantern stores the exact normalized request and digest, obtains an
  OpenSoul approval for that digest, revalidates budget and policy, and then executes once. Expired or mismatched approvals cannot authorize modified
  work.

- Keep project spending ceilings authoritative in Lantern. Make currency, period, hard ceiling, warning thresholds, and per-capability sublimits
  configurable. Mirror summaries into OpenSoul for visibility without introducing a second enforcement point.

- Use OPENAI_API_KEY only from the worker environment. Never persist it in project configuration, OpenSoul task payloads, logs, or the database.
- Continue invoking Growth OS as a bounded child process, but only inside a worker job with timeout, output limits, cancellation, sanitized
  environment, evidence capture, and retry classification.

### Dynamic application and integration model

Introduce these stable domain interfaces:

- Application: portfolio project binding, names, repositories, stores, locales, policy-pack versions, enabled capabilities, lifecycle state, and
  configurable budget.

- RolePack: versioned department/role definitions, permitted tools, input/output schemas, escalation rules, quality gates, and provenance.
- IntegrationConnection: provider, capability scopes, application binding, health state, and an external secret reference—never plaintext
  credentials.

- Run: requested outcome, role, application, status, usage, cost, evidence, OpenSoul issue/run IDs, and terminal result.
- ExternalAction: immutable request digest, risk class, approval, idempotency key, provider result, and audit events.
- ReleaseArtifact: platform, version/build, checksum, CI provenance, store association, and approval state.

Expose versioned endpoints for application CRUD, integration configuration and health checks, run creation/status/events/cancellation, OpenSoul
approval callbacks, CI artifact registration, and provider webhooks. Require application scope on every domain query and mutation.

Adding another app must require configuration rather than source edits: create the application, connect its OpenSoul project, select role and policy
packs, register stores/repositories/analytics, configure its ceiling, validate connections, and activate capabilities.

### Complete marketing department

Ship versioned Lantern-owned roles:

- Marketing director: goals, prioritization, campaign brief, delegation, and final synthesis.
- Product and market researcher: product brain, audience, competitor, community, and voice-of-customer evidence.
- Growth analyst: measurement plans, funnel analysis, experiment design, evaluation, and pattern promotion.
- ASO and release manager: keywords, metadata, localization, reviews, release notes, artifacts, and store submission.
- Content strategist: channel strategy, content clusters, editorial calendar, SEO/GEO, and reuse plans.
- Writer and creative producer: web, email, push, store, and social deliverables.
- Quality and compliance editor: factual support, brand voice, product safety policies, platform constraints, and revision loops.
- Lifecycle manager: segments, onboarding, activation, retention, win-back, and journey measurement.

Research, analysis, and drafts may run automatically. Public CMS changes, customer messages, store writes, release submission, spending, and later
social or advertising actions require approval. Autonomy can later be granted per application and capability based on successful audited history.

First-release write capabilities are:

- Payload CMS content and updates.
- Apple and Google metadata, localization, artifact association, and release submission using pinned Fastlane and official APIs.
- Lifecycle email/push through a configured connector.
- Social platform-specific content packages with text, assets, schedule, alt text, and operator checklist—but no automatic social publishing.

### Evidence and learning loop

- Require outputs to cite collected evidence records rather than placing unverifiable claims directly into prompts or content.
- Record input evidence, policy and role-pack versions, model/tool versions, actions, cost, approvals, results, and downstream measurements for every
  run.

- Feed normalized analytics, store performance, reviews, lifecycle outcomes, and content results back into experiment evaluation.
- Promote reusable patterns only when their evidence and project-scope rules pass the existing promotion policy; never silently generalize sensitive
  Spore claims to Mycologist or future apps.

### Deployment, utilities, and documentation

- Extend Docker Compose with reverse proxy, OpenSoul, Lantern API, Lantern worker, PostgreSQL, and Payload. Keep Dittofeed, PostHog, Fider, and
  Chatwoot in optional profiles or external connectors.

- Use multi-stage images, non-root runtime users, health checks, restart policies, migration jobs, persistent volumes, resource limits, and graceful
  worker shutdown.

- Update the local Docker script to initialize submodules, validate environment variables, build, migrate all databases, start services, wait for
  health, and print the OpenSoul URL.

- Add focused utility scripts for setup, migrations, worker execution, role-pack validation/import, application seeding, connector checks, backups/
  restores, logs, health, test/coverage, and VPS release verification.

- Replace docs/IMPLEMENTATION_PLAN.md with this finalized plan; update docs/architecture.md, docs/upstream-assessment.md, THIRD_PARTY.md, README, and
  VPS documentation with Mermaid component, run-sequence, approval, and deployment diagrams.

- Record the approved architecture and upstream decisions in Hindsight immediately before implementation begins.

## Test plan and acceptance criteria

- Unit-test application scoping, role-pack validation, request canonicalization/digests, policy decisions, budget reservations, retry classification,
  capability grants, and secret redaction.

- Integration-test transactional job creation, worker retries, dead-letter handling, cancellation, idempotent provider actions, restart recovery,
  approval expiry/mismatch, and concurrent spending near a project ceiling.

- Contract-test the OpenSoul adapter, approval callback, application API, CI artifact webhook, Payload connector, normalized analytics input,
  lifecycle adapter, and fake Apple/Google/Fastlane boundaries.

- Verify Spore and Mycologist cannot read, spend, publish, approve, or reuse unsafe evidence across application boundaries.
- Verify an OpenSoul task produces a queued run rather than executing work in its HTTP process, and that logs, status, cost, evidence, and
  cancellation propagate in both directions.

- Exercise the complete approved path: research → strategy → draft → quality revision → approval → CMS/store/lifecycle action → analytics ingestion →
  experiment result.

- Test partial failure after a provider accepts a write; reconciliation must discover the remote result and prevent duplication.
- Run typecheck, lint, unit/integration tests, coverage thresholds, production builds, Docker image builds, Compose health checks, migration tests,
  backup/restore, secret scans, and git diff --check.

- Accept the VPS release only when a clean checkout with initialized submodules can start through the documented Docker script, authenticate through
  OpenSoul, create a third application without code changes, complete a mocked lifecycle run, and recover queued work after a worker restart.

## Future company expansion

Keep departments, roles, capabilities, tools, approvals, and external actions generic so future additions do not change the orchestration core:

- Engineering: repository workspaces, issue decomposition, coding agents, dependency updates, and pull requests.
- Review and QA: independent code review, static analysis, test generation, device/browser testing, release qualification, and regression triage.
- Product and support: feedback synthesis, roadmap proposals, Fider/Chatwoot connections, incident response, and documentation.
- Operations, finance, and legal: infrastructure changes, cost forecasting, invoice workflows, policy review, and higher-risk multi-party approvals.

OpenSoul’s existing local Codex/Claude-style adapters can be enabled for the engineering department later. Marketing continues through the Lantern
worker so budgets, evidence, policies, and public side effects remain centrally enforced.

## Assumptions and defaults

- Node 26, TypeScript, pnpm, Express, React/Vite, PostgreSQL, Payload, Vitest, pg-boss, Python only for bounded tools, and Docker Compose remain the
  development and VPS stack.

- One OpenSoul company contains all applications as projects; project-scoped authorization and Lantern application IDs provide isolation.
- Existing MVP data is migrated and reconciled before the current Lantern UI/auth shell is removed.
- OpenSoul, BrandCrew, Pulse CMO, and ASO Skills submodules are pinned to reviewed commits. Updates occur only through an explicit review script and
  lockfile/provenance change.

- Only OpenSoul executes from a submodule. Reference submodules are development inputs and are excluded from production images.
- Store binaries originate in existing application CI. CI registers immutable artifact URLs and checksums; Lantern does not build mobile binaries in
  the first release.

- Unconfigured connectors disable only their capabilities; they do not prevent Lantern from starting.
- Social publishing and paid-media writes remain disabled until official-account integrations and capability-specific policies are implemented.
