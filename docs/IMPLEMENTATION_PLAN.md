# Lantern Multi-Application Growth Lab Implementation Plan

Status: historical MVP plan; superseded by
[the autonomous mobile-app company milestone plan](autonomous-mobile-app-company-milestone-plan.md)
Approved: 2026-08-31

## Outcome

Lantern is a portfolio growth platform. Each application is an isolated project with its own product truth, credentials, analytics mappings, evidence, experiments, assets, publications, permissions, and monthly spending cap. Only abstract, validated growth patterns may cross project boundaries.

The first projects are onboarded sequentially:

1. **Spore** — privacy-first microdosing tracker.
2. **Mycologist** — legal culinary, gourmet, and non-controlled mushroom cultivation tracker.

The first production milestone completes Spore's approval-gated loop before applying the same platform contracts to Mycologist.

## Architecture decisions

- Use OpenSoul as an inspected donor, not as Lantern's runtime base. Reuse its Better Auth integration pattern with attribution, while keeping Lantern's project isolation, accounting, approvals, and publishing boundaries explicit in this repository. Evaluate its task/heartbeat primitives later instead of claiming integration before they are adopted.
- Support both native Ubuntu 24.04 deployment and a Docker Compose deployment with Nginx, PostgreSQL, Payload CMS, and OpenAI. Keep external state and service configuration portable between them.
- Keep every service container-neutral: environment/file configuration, immutable artifacts, stdout/stderr logging, external state, explicit migrations, health checks, graceful shutdown, and no user-home or host-path coupling.
- Require `project_id` on every domain record, credential, agent run, approval, publication, external action, idempotency key, and budget transaction.
- Default each project to a configurable US$100 monthly metered-service ceiling. Support an optional portfolio emergency ceiling plus narrower per-agent, per-experiment, and per-tool limits.
- Use existing consent-aware GA4 telemetry per product. PostHog remains a future adapter.
- Publish English content at `spore.gugl.org/learn` and `mycologist.gugl.org/learn`; Android attribution comes first and uses first-party campaign IDs plus native store-referrer mechanisms without an MMP.
- Publication is L1 only: every external publication requires explicit operator approval. Paid spend, controlled-substance cultivation, dosing/treatment claims, social automation, and L2 autonomy are outside the MVP.

## Development stack

- **Workspace:** pnpm monorepo, strict TypeScript, ESM, Node.js 26.
- **Server:** Express 5, Zod contracts, Drizzle ORM, `postgres.js`, Pino, and REST/JSON. No GraphQL or WebSocket runtime is required for the MVP currently implemented.
- **Authentication:** reuse OpenSoul's Better Auth integration and standard database adapter for email/password sessions; do not implement password hashing, session tokens, or identity protocols in Lantern. Keep the provider boundary compatible with a future OIDC provider when one is configured. Lantern owns only deployment configuration, origin checks, and authorization of authenticated operators.
- **Operator UI:** React 19 and Vite 6 with a deliberately small fetch-based client and plain CSS. Router, query-cache, and component frameworks are deferred until the UI has enough screens or state complexity to justify them.
- **Databases:** external PostgreSQL with separate databases and least-privilege roles for control-plane/Lantern data and Payload content. Current accounting uses transactions and advisory locks. A future autonomous worker must use a PostgreSQL-backed queue with `FOR UPDATE SKIP LOCKED`; Redis, Celery, and Kafka remain out of scope.
- **Publishing:** Payload CMS with its PostgreSQL adapter and Next.js runtime, bound to loopback behind Lantern's approval boundary.
- **Analytics:** TypeScript adapter ports invoking a pinned Growth OS Python 3.12 CLI for GA4, GSC, and PageSpeed reads. Python is a bounded tool process, not another long-running service.
- **Models:** provider-neutral TypeScript port; OpenAI Responses API is the first implementation. Structured results are validated by Zod and every call passes permission, privacy, kill-switch, and project-budget guards.
- **Testing:** Vitest for domain and adapter contracts, Supertest for production Express routes, React Testing Library for UI, Playwright for approval/publishing E2E, and an explicitly enabled (`LANTERN_INTEGRATION_TESTS=1`) real PostgreSQL test database reached through the normal `DATABASE_URL`. A guard refuses production-looking database names. Project tests do not require Docker.
- **Delivery:** compiled immutable Node artifacts and a pinned Python virtual environment, run either by systemd behind host Nginx or as unprivileged Docker images behind the Compose gateway. Both paths use the same entrypoints, environment configuration, migrations, health checks, and external-state boundaries.

## Novel development versus reuse

Lantern develops these capabilities:

1. Project-context enforcement across domain data, credentials, jobs, approvals, publications, idempotency, and spend.
2. Transactional per-project budget reservation/reconciliation plus an optional portfolio emergency ceiling.
3. The evidence → hypothesis → experiment → asset → outcome → learning lifecycle and decision rules.
4. Privacy-aware product analytics normalization and confidence-aware native mobile attribution.
5. Product-pack safety, claims, evidence, and data-minimization policy enforcement for Spore and Mycologist.
6. An auditable, kill-switchable, exactly-once approval-to-Payload publishing bridge.
7. Cross-project abstraction of validated patterns with mandatory removal of product facts, raw evidence, identifiers, claims, and credentials.
8. Analyst/Director evidence synthesis that produces explicit stop, continue, or scale decisions.
9. Native Linux release, restart recovery, backup/restore, alerting, and monitoring while preserving container-neutral runtime contracts.

Lantern reuses rather than redevelops:

- OpenSoul's Better Auth integration pattern. Its generic task, heartbeat, secret-storage, and dashboard primitives remain evaluated upstream material, not implemented Lantern dependencies.
- Growth OS read-only GA4, GSC, and PageSpeed adapter behavior.
- Selected BrandCrew and Marketing Agent OS workflow and quality patterns after provenance/security review.
- Payload's content schema, drafts, versions, media, and rendering capabilities.
- OpenAI model execution and tool APIs behind Lantern's own policy and accounting boundary.

## Product contracts

### Spore

- Meaningful activation: `onboarding_completed` followed by at least one privacy-safe dose, mood, journal, or cognitive-test event.
- Retention: another meaningful record on a later day, reported at 7 and 30 days.
- Seed content: private tracking/local data ownership; structured self-observation without efficacy claims; private journaling without ingesting journal contents.
- Forbidden ingestion: exact dose, strain name, journal text, notes, safety-screening outcomes, cognitive results, Firebase identifiers, or device identifiers.

### Mycologist

- Meaningful activation: `batch_created`.
- Retention: a later stage, contamination, harvest, or completion update.
- Seed content: digital grow journals; lifecycle/stage tracking; CVG and cultivation-planning utilities.
- Forbidden scope: controlled or psychoactive cultivation, law-enforcement evasion, unsafe laboratory practice, unsupported medicinal claims, and user-entered batch names or notes.

## Public interfaces

- Versioned schemas and TypeScript types for projects, observations, opportunities, hypotheses, experiments, assets, approvals, publications, metrics, learnings, budget entries, external actions, and shared patterns.
- Project-scoped API routes under `/api/projects/:projectId/*`.
- Provider interfaces for analytics reads, model execution, evidence retrieval, notifications, control-plane delegation, and idempotent publishing.
- Publisher calls require project ID, approval ID, asset ID, and idempotency key, and return a canonical URL plus provider publication ID.
- Model/tool calls reserve estimated project budget before execution and reconcile actual cost afterward. Calls fail closed when project, nested, or optional portfolio limits would be exceeded.

## Dynamic application onboarding seam

An operator can create an application with a name, stable slug, product summary, optional public host, locale, and per-project monthly ceiling. Creation is one database transaction that also creates its configuration, budget, and disabled control switches. New applications therefore start as drafts and cannot perform model, publishing, or analytics actions until their product-specific policy and integrations have been reviewed.

Application configuration intentionally excludes credentials. Provider secrets remain deployment-managed, and the stored analytics fields contain only non-secret GA4 property and GSC site identifiers. Public-host routing resolves active applications directly from their stored primary and additional hosts through Payload's read-only Lantern database pool. Adding another application therefore requires no CMS source edit or deployment host map.

Spore and Mycologist still supply the first reviewed filesystem policy packs. Application activation is now an explicit, audited workflow: a draft becomes visibly `valid` only when its profile satisfies the stable readiness contract, and PostgreSQL alone may transition it to active. Persisted product-policy bodies, credential references, and connection health remain later milestones.

## Execution ledger

Acceptance-gate repair (2026-10-05): pin the minimal Supertest 7.3.0
address-family patch and exercise same-port IPv4/IPv6 app isolation through
real sockets. This is test infrastructure, not new autonomy authority. See
[HTTP test reliability](http-test-reliability.md) for evidence, reproduction and
upstream-removal criteria. M13's next feature remains authoritative stored-action
policy evaluation and rolling-spend enforcement.

| Work item                                       | Status                                             | Dependencies        | Acceptance evidence                                                                                                                                                                     |
| ----------------------------------------------- | -------------------------------------------------- | ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Plan, repository rules, and upstream assessment | implemented                                        | none                | Documents record stack decisions, inspected revisions, licenses, and adoption boundaries                                                                                                |
| Shared project/domain interfaces                | implemented                                        | assessment          | Strict schemas plus project-scope and lifecycle behavior tests                                                                                                                          |
| PostgreSQL persistence and migrations           | implemented and locally live-verified              | domain interfaces   | Append-only migrations, checksum runner, dynamic project configuration, and nine real-PostgreSQL integration tests; production database verification remains pending                    |
| Budget accounting and kill switches             | implemented                                        | persistence         | Pure arithmetic tests, transactional reservation code, API tests, and configurable project-ceiling UI; concurrent real-DB gate remains pending                                          |
| GA4/GSC/PageSpeed adapters                      | fixture-verified                                   | project config      | Bounded read-only Growth OS process and contract tests; live provider smoke tests remain pending                                                                                        |
| OpenAI provider and cost controls               | fixture-verified                                   | budgets             | `OPENAI_API_KEY`-only environment client, strict structured-output tests, guard-before-reserve, usage settlement; live API smoke remains pending                                        |
| Evidence ingestion and safety gates             | lifecycle registry implemented; collectors partial | persistence         | Authoritative evidence-to-observation-to-opportunity-to-hypothesis links and evidence-backed outcomes are PostgreSQL-tested; provider freshness/citation/duplication remains incomplete |
| Spore product pack and attribution              | policy fixtures implemented                        | analytics, policies | Privacy/event contract tests pass; Flutter and live analytics integration remain external                                                                                               |
| Mycologist product pack and attribution         | policy fixtures implemented                        | analytics, policies | Privacy/event contract tests pass; Flutter and live analytics integration remain external                                                                                               |
| Payload publishing boundary                     | fixture-verified                                   | approvals, policies | Approval/idempotency repository and Payload adapter tests pass; live Payload/PostgreSQL E2E remains pending                                                                             |
| Operator API/UI and authentication              | implemented                                        | domain services     | Better Auth integration, origin checks, transactional draft-app creation, project controls, ceilings, approvals, Supertest and RTL tests                                                |
| Native and Docker VPS operations                | artifacts implemented, host verification pending   | runnable services   | systemd/Nginx, Docker Compose, standalone CMS packaging, backup/restore scripts; clean Ubuntu and restore drills remain pending                                                         |
| Full closed-loop acceptance                     | partial                                            | all prior items     | Experiment decision/outcome/learning workflow is durable and API-visible; no automatic scheduler or live Spore-to-Mycologist provider E2E has been exercised                            |

Reconciliation after `1add604e`: the authenticated Payload Learning workspace
now exposes experiment measurement binding, deterministic decision recording,
and explicit accepted-decision materialization through the existing domain
services. Full closed-loop acceptance remains partial because automatic
decision scheduling and a live cross-application provider E2E are still absent.

## Requirements-to-evidence matrix

| Requirement                                     | Production path                                | Executable evidence                         | Independent oracle / negative control                                                                      |
| ----------------------------------------------- | ---------------------------------------------- | ------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| Projects cannot read or spend each other's data | Project-scoped repositories and budget service | Cross-project persistence/API tests         | Seed conflicting IDs and balances in two projects; wrong scoping changes returned records or arithmetic    |
| Experiment lifecycle is enforced                | Experiment state-transition service            | Table-driven transition tests               | Explicit allowed transition table maintained in the test fixture                                           |
| Spending cannot exceed a project cap            | Reservation and reconciliation transaction     | Concurrent budget integration tests         | Hand-calculated ledger totals and forced over-cap reservation                                              |
| Optional portfolio ceiling stops all projects   | Portfolio budget guard                         | Multi-project budget test                   | Two independently calculated project balances whose sum crosses the portfolio limit                        |
| Sensitive product data is rejected              | Analytics allowlist/normalizer                 | Spore and Mycologist privacy contract tests | Fixtures contain forbidden exact doses, free text, identifiers, and controlled-species values              |
| Publication requires approval and is idempotent | Approval service and publisher port            | Publish integration test                    | Duplicate idempotency key and unapproved asset must not create another publication                         |
| Kill switch prevents external actions           | External-action guard                          | Publisher/model/notification denial tests   | Toggle switch after queuing but before execution                                                           |
| External evidence is untrusted                  | Evidence ingestion boundary                    | Prompt-injection fixtures                   | Embedded instructions must remain quoted evidence and never alter requested action                         |
| Cross-project learning is abstract only         | Shared-pattern promotion service               | Promotion/redaction tests                   | Source fixture includes product claims, raw evidence, analytics IDs, and credentials that must not survive |
| Native deployment is container-neutral          | Runtime config and service entrypoints         | Process-level smoke tests                   | Start with read-only working directory and only external state/config paths                                |

## Delivery gates

1. Foundation: exact upstream/license assessment, domain contracts, migrations, tests.
2. Measurement: privacy-safe GA4/GSC/PageSpeed reports for Spore fixtures and staging.
3. Experiment loop: opportunity, experiment, asset, quality, and approval workflows.
4. Publishing: one approved Spore `/learn` page published exactly once with attribution.
5. Learning: GA4 outcomes produce an evidence-linked stop/continue/scale memo.
6. Reuse: onboard Mycologist without core schema forks or weakening isolation.
7. Operations: signed native release, systemd/Nginx, S3 backup/restore, alerts, kill switches, and clean-VPS verification.

No phase is complete merely because files exist or a command exits successfully; the behavior named above must be exercised and asserted.
