# Reconciled autonomous-company implementation plan

Status: foundation implemented; external integrations phased

## Purpose

This plan reconciles Lantern's growth-lab implementation with the broader
autonomous-company research. Lantern is the governed execution plane; OpenSoul
is the intended company control plane; all departments share contracts, durable
communication, and persistent memory.

## Decisions

| Concern         | Decision                                                                  | Reason                                                                  |
| --------------- | ------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| Domain model    | Canonical JSON Schema with generated TypeScript and Python types          | Adapters and future agents can agree without importing one runtime      |
| Work execution  | Separate TypeScript worker with pg-boss and PostgreSQL                    | Durable jobs and atomic enqueue fit the existing VPS stack              |
| Agent framework | Latest reviewed, exactly pinned lowercase `eve`                           | Reuse durable agent authoring, tools, connections, schedules, and evals |
| Company control | OpenSoul adapter/fork; Lantern authoritative for execution                | Reuse organization/auth UX without duplicating policy or ledgers        |
| Authentication  | Maintained OIDC when supplied; otherwise maintained user/password         | Avoid writing authentication code                                       |
| Memory          | PostgreSQL authoritative, in-house Mnemon as derived index                | Auditability and rebuildability precede semantic convenience            |
| Models          | `gpt-6-luna` normally; `gpt-6.1-sol` for complicated reasoning by default | Economical routine work with an explicit larger-model tier              |
| Integrations    | Versioned manifests and bounded adapters, including MCP                   | Subprojects can evolve without leaking their models into Lantern        |
| Applications    | Generic records; Spore and Mycologist seeded first                        | New applications should be configuration, not source branches           |

Both model names and each tier's reviewed token prices are environment/config
values. `OPENAI_API_KEY` exists only in RunWisp/Eve role-host environments,
not in the Lantern HTTP server or queue worker.

## Phase 1 — shared foundation

Implemented:

- canonical schemas for company, application, evidence, runs, messages,
  results, actions, memory, and adapters;
- deterministic TypeScript/Python generation checked during builds;
- company/application scope, tracing, provenance, schema hashes, and
  idempotency fields;
- database migration for companies, runs, messages, memory/outbox, adapter
  manifests, OpenSoul bindings, and external-action digest metadata.

Acceptance: invalid or unscoped cross-boundary entities are rejected and
generated artifacts are reproducible.

## Phase 2 — durable communication and marketing worker

Implemented:

- transport-neutral `AgentTransport` and pg-boss implementation;
- run, initial command, and job inserted in one DB transaction;
- persisted lifecycle messages, retries/dead letters, cancellation, recovery,
  and health;
- application-scoped run create/read/cancel HTTP endpoints;
- research, strategy, content, quality, ASO, lifecycle, and analytics worker
  capabilities;
- application budget reserve/settle around every OpenAI call;
- worker-only OpenAI key and separate default/large model routing.

Acceptance: an API restart does not own or lose job state; work is queryable
from the authoritative run record.

## Phase 3 — persistent memory

Implemented foundation:

- policy-enforced PostgreSQL retain, recall, reflect, supersede, invalidate,
  and rebuild operations;
- evidence requirements for semantic/decision memory;
- restricted/raw personal and health data rejection;
- explicit opt-in for company-wide recall;
- a derived-memory backend seam and transactional outbox.
- production worker recall plus policy-enforced materialization of model memory
  candidates linked to authoritative evidence records.

The in-house Mnemon package now has hard company/application namespaces,
canonical managed upserts, and an outbox-backed derived adapter. Real
PostgreSQL tests prove retain, supersede, invalidate, rebuild, and full queue
replay without projection duplicates. Remaining: hydrate ranked IDs through
authoritative PostgreSQL policy, expose operations, and verify recovery after
dropping the entire index. See the
[milestone roadmap](autonomous-mobile-app-company-milestone-plan.md).

## Phase 4 — OpenSoul, Eve, and role-pack adapters

Implemented foundation:

- bounded client for the inspected OpenSoul project API;
- validated adapter manifests, stable hashes, application override resolution,
  and ambiguity rejection;
- guarded, revision-aware skill-source importer;
- Growth OS retained behind a bounded process adapter.

Remaining external work:

1. Select a Lantern OpenSoul fork, pin it as a submodule, and add a
   `lantern_worker` adapter with signed service identity, run events/polling,
   cancellation, cost/evidence reporting, and exact-action-digest approval.
2. Resolve the latest maintained Eve release, then pin its exact package and
   source revision. Build one fixture Eve agent behind a Lantern run/session
   facade before migrating role packs. Eve session state never replaces the
   Lantern run, budget, evidence, approval, or action ledgers.
3. Curate BrandCrew, Pulse CMO, ASO, and other source repositories into
   Lantern-owned versioned Eve agents/skills. Reference submodules are
   permitted, but production consumes only reviewed manifests.
4. Register the operator's Google Play MCP behind a Lantern adapter with exact
   application/account binding and per-capability method grants. Prove read
   parity before replacing native collectors; keep writes approval-gated.
5. Add transport-neutral Eve exports and the XMPP Agent Gateway bridge when
   independent cross-host agents require discovery/version pinning. pg-boss
   remains the local durable executor and PostgreSQL remains authoritative.

Acceptance: OpenSoul creates a queued Lantern run and never runs model/provider
work in its HTTP process; no source repository can grant itself capabilities.

## Phase 5 — governed external actions

Partially implemented: proposed actions are deterministically normalized and
persisted, non-zero-risk actions receive exact-request-digest approvals, and
operators can list/resolve them through application-scoped APIs. Payload
publication already uses approval and idempotent claim/complete behavior.

Remaining:

- reject expired, mismatched, cross-application, or policy-invalid approval;
- recheck budget, controls, and policy immediately before execution;
- reconcile ambiguous provider outcomes before retrying;
- add Payload, Fastlane/store, lifecycle, and social-export adapters;
- keep paid media and automatic social publishing disabled until separately
  reviewed.

Execution substrate update: the worker now provides lease-safe claims,
capability registration, bounded retries, attempt ceilings, and reconciliation
for unknown provider outcomes. Application status, external-action control, and
the exact approved digest are rechecked atomically when work is claimed. No
public-write adapter is registered by default.

## Phase 6 — complete company

Implemented foundation: the application-scoped evidence-to-learning registry
now persists observations, opportunities, hypotheses, experiments, decisions,
measured outcomes, and learnings with causal foreign keys, state-machine
enforcement, idempotent transitions, authenticated APIs, audit events, and
Payload visibility.

Implemented worker connection: canonical agent results now carry local-key
observation, opportunity, and hypothesis candidates. The deterministic worker
processor resolves run-scoped IDs, rejects broken or cross-scope evidence
chains, and atomically materializes them with digest/model/response provenance.
Experiments and outcomes remain outside the model result contract.

Add engineering, independent review, QA/testing, release, support, operations,
finance, and legal as role packs/capabilities—not a parallel orchestration
system. Each uses the same application scope, run/message lifecycle, evidence,
memory, budget, approval, and external-action protocols.

```mermaid
flowchart LR
  evidence[Evidence] --> opportunity[Opportunity]
  opportunity --> decision[Decision / hypothesis]
  decision --> run[Durable run]
  run --> artifact[Draft / code / campaign / release]
  artifact --> review[Independent quality and policy review]
  review --> approval[Exact-action approval]
  approval --> outcome[Execution and measured outcome]
  outcome --> evidence
  outcome --> memory[Evidence-backed memory]
```

## Deployment and utilities

The Dockerfile has separate server and worker targets. Compose starts the
worker with health checks, read-only filesystem, dropped capabilities, and only
worker-side OpenAI configuration. Common entrypoints are:

- `scripts/docker-local.sh` — build/start/status/logs/stop local Compose;
- `scripts/worker-local.sh` — run the worker against configured local services;
- `scripts/generate-company-model.sh` — regenerate or verify shared types;
- existing migration, quality, coverage, backup/restore, and VPS scripts.

## Verification gates

- generated schema artifacts match source;
- typecheck, lint, tests, coverage, build, and diff check pass;
- real PostgreSQL tests cover migrations, atomic enqueue, concurrent budget
  limits, memory history, restart recovery, and dead letters;
- Compose validates and all health checks pass from a clean environment;
- Spore, Mycologist, and a configured third application cannot read, spend,
  approve, publish, or retain memory across scope;
- a mocked complete path survives worker restart and does not duplicate an
  external action.

## Explicit non-claims

This foundation does not claim that OpenSoul, Eve, the Google Play MCP, XMPP,
BrandCrew, Fastlane, lifecycle, social, or paid-media systems are deployed.
Mnemon-derived recall is implemented. The remaining safety seams are designed;
each still requires a pinned upstream, adapter, tests, and an operational
runbook.
