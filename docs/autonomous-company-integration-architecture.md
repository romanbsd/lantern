# Autonomous Company & Growth System

## Integration Architecture, Shared Domain Model, Agent Fabric, Memory, Adapters, and Implementation Plan

**Status:** Research architecture; see the reconciled implementation plan\
**Date:** 2026-09-02\
**Primary use case:** A self-improving autonomous company that discovers
demand, designs product changes, develops/tests/releases mobile
applications, markets them across organic and paid channels, measures
outcomes, learns, and reallocates resources.\
**Selected agent framework:** latest reviewed, exactly pinned lowercase `eve`\
**Initial run transport:** PostgreSQL + pg-boss\
**Later remote agent transport:** Eve export → XMPP Agent Gateway bridge\
**Selected company control plane:** OpenSoul, with Payload as the current
operator dashboard\
**Selected derived memory engine:** in-house TypeScript Mnemon behind the
stable `CompanyMemory` API.

> Implementation note: Lantern selected OpenSoul—not Paperclip—as its intended
> company-facing control plane, pg-boss/PostgreSQL as the first durable local
> transport, Eve as the framework for new organizational agents, and
> PostgreSQL as authoritative state. Mnemon is the derived memory engine.
> XMPP remains a later transport adapter implemented through the reviewed Eve
> export bridge. See
> [`reconciled-autonomous-company-plan.md`](reconciled-autonomous-company-plan.md).

---

## 1. Executive summary

The system should not be built as one giant multi-agent framework and
should not make any marketing repository the company runtime. Existing
projects already provide good implementations of most departmental
capabilities. The missing work is chiefly integration, shared semantics,
lifecycle policy, and the closed-loop company intelligence layer.

The reconciled architecture has six planes:

1.  **Company/control plane --- OpenSoul.** Owns companies, goals,
    organization, assignments, budgets, approvals, heartbeats,
    auditability, and agent lifecycle.
2.  **Agent runtime --- Eve.** Owns filesystem-authored instructions,
    skills, typed tools, MCP connections, schedules, subagents, durable
    reasoning sessions, and evals. It does not own Lantern policy or ledgers.
3.  **Initial durable delivery --- PostgreSQL + pg-boss.** Delivers
    authoritative Lantern runs locally and survives process restarts.
4.  **Later remote fabric --- Eve export + XMPP Agent Gateway.** Exposes
    versioned transport-neutral operations through XMPP discovery and task
    lifecycle translation only when cross-host peer agents need it.
5.  **Capability/tool plane --- MCP/REST/native APIs.** Existing systems
    such as the operator Google Play MCP, PostHog, GrowthBook, UnifAPI, adport,
    Postiz, and App Store integrations remain tools/services rather than being
    unnecessarily converted into peer agents.
6.  **Company data, memory, and intelligence plane.** An immutable evidence/event store
    and operational database hold authoritative facts. A self-organizing
    Mnemon index derives semantic/episodic knowledge without becoming the
    system of record. The company intelligence loop connects evidence →
    opportunities → hypotheses → decisions → execution → outcomes → learning
    → resource allocation.

Three rules keep the system coherent:

> **All departments share the same basic domain models and
> identifiers.**

> **Evidence is immutable; derived knowledge is disposable and
> rebuildable.**

> **LLMs propose and interpret. Deterministic systems validate, measure,
> enforce policy, calculate statistics, and move money.**

---

## 2. Goals and non-goals

### Goals

The complete loop is:

```text
market/user signals → demand discovery → opportunity ranking
→ hypothesis + expected outcome → product/marketing/pricing decision
→ design → implementation → testing → release
→ promotion/paid acquisition/ASO → measurement + attribution
→ statistical evaluation → learning → memory consolidation
→ portfolio/resource reallocation → repeat
```

The architecture must support multiple apps, later multiple companies,
and replacement of individual components without rewriting the whole
organization.

### Non-goals

Do not initially: - invent another general-purpose agent framework; -
implement an A/B statistics engine; - implement social integrations
already covered by Postiz; - implement a multi-network ads API already
covered by adport; - use an LLM as a ledger, metric calculator,
statistician, or budget-policy engine; - treat memory as authoritative
operational state; - let agents silently rewrite shared schemas; -
permit self-modification directly in production without
evaluation/promotion gates.

---

## 3. Component roles

### Implemented selection versus research candidates

The following Paperclip and Hindsight sections record useful research, not the
current Lantern selection. OpenSoul is the intended company-facing control
plane, Payload is the deployed operator UI, and in-house Mnemon is the derived
memory engine. New organizational agents use Eve. PostgreSQL and pg-boss remain
the initial authoritative local run and delivery path.

### Eve --- organizational agent framework

Use the maintained lowercase [`eve`](https://github.com/vercel/eve) framework
for new agent implementations. Its filesystem contract supplies instructions,
skills, typed tools, MCP connections, channels, schedules, subagents, durable
sessions, and evals without requiring Lantern to invent an agent framework.

The first reviewed baseline is package `eve` `0.51.1`, requiring Node 24 or
newer and therefore compatible with Lantern's Node 26 runtime. Resolve the
latest release when the implementation slice starts, then pin the exact package
and source revision. Eve is beta; never float `latest` in production.

**Owns:** agent authoring, reasoning-session execution, tool wiring, agent-local
workflow, and eval harnesses.

**Does not own:** application authorization, budgets, evidence, approval,
external-action state, company memory policy, or the canonical Lantern run.

### Google Play MCP --- official API tool provider

The operator supplies an MCP server exposing the public Google Play API
methods. Register it as a pinned provider connection behind a Lantern adapter.
Grant explicit methods per application and capability; never pass its full tool
catalog to every agent. Normalize all responses into canonical domain/evidence
contracts and treat returned content as untrusted.

Read operations may replace native Google Play calls only after contract and
live parity checks. Write operations must start from an exact Lantern
`ExternalAction`, pass policy and approval, execute the digest-bound method and
arguments, and reconcile resulting provider state. The Cloud Storage export
collector remains separate unless the MCP proves the same generation and
checksum semantics.

### Paperclip --- company control plane

Paperclip models a company as a first-order object and supplies
organization, goals, task hierarchy, budgets/governance, coordination,
heartbeats, approvals and multiple execution adapters. Its heartbeat is
intentionally a protocol rather than an agent runtime.

**Owns:** company/org structure, goals, issues, schedules, approvals,
budgets/costs, audit, human supervision, agent lifecycle.

**Does not own:** semantic memory, peer capability discovery, analytics,
experiment statistics, channel APIs.

**Required extension:** an `xmpp_gateway` Paperclip adapter.

Source: https://github.com/PaperclipAI/paperclip

### XMPP Agent Gateway --- agent fabric

The existing ProtoXEP gives agents stable identities, discovery,
immutable/version-pinned manifests, JSON Schema discovery, invocation,
task IDs, lifecycle events, cancellation, interactive input, and
authoritative result recovery.

Canonical caller flow:

```text
discover gateway → list endpoints → inspect endpoint
→ pin manifest version/hash → list tools → retrieve schema
→ validate locally → invoke → persist task ID
→ consume lifecycle events → recover authoritative result
```

**Recommendation:** keep this as the later canonical remote peer-agent protocol,
but do not make it a prerequisite for authoring or locally running Eve agents.
First expose transport-neutral versioned Eve exports, then use the reviewed
bridge adapter to translate lifecycle semantics into XMPP. Do not force every
MCP server through XMPP: XMPP is for organizational actors; MCP/REST is for
capabilities used by those actors.

Source:
https://raw.githubusercontent.com/romanbsd/xmpp-agent-gateway/refs/heads/master/docs/xmpp-client-guide.md

### Hindsight --- initial memory engine

Hindsight provides `retain`, `recall`, `reflect`, entity/fact
extraction, temporal/graph retrieval, and mental models. It is a strong
initial self-organizing memory choice.

Use it for episodic/semantic memory, reflections, mental models and
relevant-context retrieval. Do not use it as the evidence store,
operational DB, metric ledger, budget source, or experiment ledger.

Crucially, hide it behind `CompanyMemory`; no business entity should
contain Hindsight-native identifiers except optional provenance
metadata.

Sources: - https://github.com/vectorize-io/hindsight -
https://github.com/vectorize-io/hindsight/blob/main/hindsight-docs/blog/2026-03-04-mcp-agent-memory.md

### Cognee / Graphiti --- memory alternatives

Cognee exposes `remember`, `recall`, `forget`, and `improve`, with
graph/vector knowledge and an explicit self-improvement direction.
Graphiti is particularly attractive for temporal truth. Keep both viable
by stabilizing our own memory interface.

Source: https://github.com/topoteretes/cognee

### nanopm --- product process

nanopm supplies typed product-management state, a maintained wiki,
adversarial gates, discovery, opportunity ranking, objectives, strategy,
roadmap, solution comparison, PRDs and delivery handoffs.

Import its skills/process rules into Product agents, but normalize
outputs to the shared domain model rather than making `.nanopm/wiki`
authoritative.

Source: https://github.com/nmrtn/nanopm

### PostHog --- behavioral observation

Use PostHog for events, funnels, activation/retention, session evidence,
surveys, errors and cohorts. Normalize useful observations into
`Evidence` and `MetricObservation`.

Source: https://github.com/PostHog/mcp

### GrowthBook --- experimentation

Use GrowthBook for feature flags, targeting, rollouts and rigorous
experiment statistics. Its official MCP keeps competence in skills while
exposing a generic API capability.

Sources: - https://github.com/growthbook/growthbook -
https://github.com/growthbook/growthbook-mcp

### UnifAPI Agents --- market sensors

Read-only public-data research for SEO, AI visibility, social listening,
influencers, competitors, customer language and content opportunities.
Normalize results to evidence/demand models.

Source: https://github.com/unifapi-agent/agents

### Marketing Agent OS + ASO Skills --- skill libraries

Treat these as versioned skill packs, not services. Maintain a Skill
Registry recording source commit, license, approved version, owning
department, eval score and permissions.

Sources: - https://github.com/iamwaqargulzar/Marketing-Agent-OS -
https://github.com/Eronred/aso-skills

### Postiz --- social execution

Use Postiz as execution infrastructure.
`Campaign + Creative + Publication` maps through a Postiz adapter to
platform-specific posts.

Sources: - https://github.com/gitroomhq/postiz-app -
https://github.com/gitroomhq/postiz-docs

### adport --- paid media execution

Use adport as the normalized paid-media control plane. It covers Google,
Meta, TikTok, Apple, Microsoft and Reddit and uses preview-first
policy-guarded writes.

Source: https://github.com/ynnickw/adport

### Focused store MCPs --- execution, ASO and market intelligence

Use orthogonal MCP adapters instead of deploying another autonomous ASO
application. ASO Connect supplies bounded App Store metadata validation,
keyword/rank operations and metadata readback. The in-house App Store Connect
MCP executes Lantern's exact approved metadata updates and locale creates;
Lantern's existing publication workflow owns validation, planning and outcome
reconciliation. Its shared MCP factory build also supplies Google Play and GA4.
app-market-mcp supplies credential-free public-market observations such as
competitor sets, share of search, keyword matrices, studio activity, charts,
screenshots, and rank movement. Lantern remains the only owner of historical
evidence, hypotheses, listing proposals, decisions, outcomes, and learning.
Its current implementation is Apple-only, caps search-derived visibility at the
top 200, and uses paced public endpoints; `unranked` must retain that bounded
meaning. Google Play continues through Lantern's separately pinned Google Play
MCP/native adapters rather than waiting for app-market-mcp's roadmap.

Neither ASO Connect's local history nor app-market-mcp's JSON watchlists are
authoritative. Adapters import immutable, application-scoped snapshots with
source revision, storefront, collection time, coverage limits, and provenance.
All store mutations must still use Lantern's intent -> preview/diff ->
approval -> request -> response -> resulting-state workflow.

ASO Copilot is an MIT-licensed transitional reference for rank-history,
competitor, health-score, and PostHog-overlay ideas. It may run temporarily
while Lantern's own longitudinal ASO views are thin, but its PostgreSQL database
must remain disposable and non-authoritative. AppAgent is not a Lantern core
component: its broader AGPL SaaS-shaped runtime duplicates the control plane,
dashboard, persistence, AI orchestration, and release workflow Lantern owns.

Sources:

- https://github.com/szlaskidaniel/aso-connect
- https://github.com/EYamanS/app-market-mcp
- https://github.com/Aero25x/ASO-Copilot
- https://github.com/ngo275/app-agent

See the [ASO capability integration plan](aso-integration-plan.md) for the
normalized evidence contracts, capability grants, recurring jobs, licensing
boundaries, and context-sized delivery slices.

```mermaid
flowchart LR
  market[app-market-mcp<br/>public market reads] -->|source claims| lantern[Lantern ASO application service]
  apptweak[AppTweak<br/>optional paid metrics] -->|source claims| lantern
  aso[ASO Connect<br/>focused MCP operations] -->|listing and rank snapshots| lantern
  lantern -->|approved exact-digest mutation| aso
  copilot[ASO Copilot<br/>temporary/reference only] -.->|advisory history and ideas| lantern
  lantern --> postgres[(Lantern PostgreSQL<br/>evidence, decisions, outcomes, learning)]
```

### BrandCrew --- creative process source

Mine niche research, direction, ideation, writing, quality scoring,
design, repurposing and performance-feedback patterns. Do not use its
filesystem as company memory.

Source: https://github.com/E-mmanuelM/brandcrew

---

## 4. Overall target architecture

```mermaid
flowchart TB
  board[Human board<br/>mission, limits, approvals, policy] --> payload[Payload dashboard]
  board -. organization .-> opensoul[OpenSoul control plane]
  payload --> lantern[Lantern control and execution plane]
  opensoul --> lantern
  lantern --> queue[(PostgreSQL + pg-boss)]
  queue --> eve[eve organizational agents]
  eve --> roles[CEO / Product / Marketing / Engineering / QA]
  roles --> facade[Lantern typed tool and MCP facade]
  facade --> mcp[Google Play MCP / PostHog / GrowthBook / social / ads / GitHub]
  facade --> native[Native and REST adapters]
  mcp --> normalize[Normalization and reconciliation]
  native --> normalize
  normalize --> domain[(Company domain + immutable evidence)]
  domain --> memory[CompanyMemory + Mnemon derived index]
  memory --> eve
  domain --> intelligence[Attribution, learning, evaluation, allocation]
  intelligence --> lantern
  eve -. later versioned exports .-> bridge[Eve XMPP bridge]
  bridge -. remote discovery and lifecycle .-> xmpp[XMPP Agent Gateway]
```

---

## 5. Control plane ↔ Eve ↔ later XMPP

### Why both?

OpenSoul answers organizational questions: **who, why, ownership,
collaboration, and wake-up**. Lantern remains authoritative for budget,
approval, execution, and audit.

Eve answers agent-runtime questions: **instructions, skills, tools,
connections, sessions, schedules, subagents, and evals**.

XMPP later answers remote capability/RPC questions: **what tools, exact
schema/version, invocation, task lifecycle, cancellation, authoritative
result**.

The original Paperclip research answered organizational questions: **who, why, budget,
ownership, approval, wake-up**.

These concerns are complementary but do not need to be deployed at once.

### Historical `xmpp_gateway` Paperclip adapter sketch

The following sketch is retained as research input. Lantern's selected path is
an OpenSoul adapter plus transport-neutral Eve exports and the later
`@eve-bridge/xmpp-adapter`; do not implement this Paperclip-specific YAML unless
that control-plane decision changes.

Implement a Paperclip adapter/plugin whose config contains:

```yaml
adapterType: xmpp_gateway
gatewayJid: agents.example
agentJid: cmo@agents.example
tool: heartbeat.run
requiredApiVersion: "^1.0.0"
timeoutSec: 900
cancelOnPaperclipCancel: true
```

On Paperclip heartbeat:

1.  resolve/configure endpoint JID;
2.  `disco#info` endpoint;
3.  retrieve active manifest;
4.  pin `(endpoint JID, version, manifest hash)`;
5.  resolve `heartbeat.run`;
6.  fetch/verify input schema if cache miss;
7.  construct `AgentHeartbeatContext`;
8.  validate locally;
9.  invoke using a cryptographically random request ID;
10. persist XMPP task ID against Paperclip run ID;
11. translate progress to Paperclip run events/comments where useful;
12. on terminal result, validate output and translate to Paperclip run
    result;
13. on lost notifications, recover authoritative task state via IQ;
14. map Paperclip cancel → XMPP task cancellation.

### Canonical heartbeat tool

Every organizational agent should expose:

```json
{
  "name": "heartbeat.run",
  "input": {
    "run_id": "string",
    "company_id": "string",
    "agent_id": "string",
    "wake_reason": "scheduled|task|comment|approval|manual|event",
    "paperclip_task_id": "string|null",
    "deadline": "date-time|null",
    "trace_id": "string"
  }
}
```

Output:

```json
{
  "status": "completed|blocked|delegated|waiting",
  "summary": "string",
  "artifacts": [{ "artifact_id": "...", "type": "...", "uri": "..." }],
  "created_refs": [
    { "type": "opportunity|decision|campaign|feature|...", "id": "..." }
  ],
  "paperclip_updates_applied": true,
  "followups": []
}
```

The heartbeat is only the wake mechanism. The agent should use
Paperclip's API to retrieve its actual assignments and update them,
matching Paperclip's normal heartbeat semantics.

### Agent-to-agent invocation

Agents discover and call one another directly over XMPP for typed
capabilities, e.g.:

```text
cpo@agents.example
  → research@agents.example::demand.research
  → analyst@agents.example::experiment.evaluate
  → ux@agents.example::prototype.request
```

Do not tunnel these through Paperclip issues unless the interaction is
itself accountable work that should appear in the company work graph.

**Rule:** Paperclip is the work ledger; XMPP is the RPC fabric.

---

## 6. Shared Company Domain Model

This is the most important custom package in the architecture.

Create a versioned repository/package, tentatively:

```text
company-model/
  schemas/
  typescript/
  python/
  dart/
  fixtures/
  migrations/
  compatibility/
```

JSON Schema 2020-12 is canonical. Generate TypeScript/Python/Dart
models. Every schema has `schema_version`; breaking changes require a
major version.

### 6.1 Common envelope

Every cross-boundary object uses:

```json
{
  "id": "01K...",
  "type": "evidence",
  "schema_version": "1.0.0",
  "company_id": "01K...",
  "product_id": "01K... or null",
  "created_at": "2026-09-02T10:00:00Z",
  "created_by": {
    "kind": "agent|human|service",
    "id": "cmo@agents.example"
  },
  "trace_id": "01K...",
  "causation_id": "01K... or null",
  "correlation_id": "01K... or null",
  "provenance": []
}
```

Use ULIDs by default: sortable, globally generatable, transport-neutral.

### 6.2 Core entities

#### Company

```text
Company
- id
- name
- mission
- status
- base_currency
- risk_policy_id
- capital_policy_id
- paperclip_company_id
```

#### Product

```text
Product
- id
- company_id
- name
- kind: mobile_app|web|service|other
- lifecycle: idea|validation|beta|live|sunset
- platforms[]
- repository_refs[]
- store_refs[]
- analytics_refs[]
- strategic_objectives[]
```

#### Evidence

The universal observation primitive.

```text
Evidence
- id
- product_id?
- source_type
- source_ref
- observed_at
- ingested_at
- subject_refs[]
- content
- structured_payload
- artifact_refs[]
- reliability
- freshness_class
- immutable_hash
```

Examples: App Store review, Reddit thread, PostHog funnel result,
session replay reference, competitor price, ad report, support
transcript, interview, crash cluster.

**Evidence is immutable.** Corrections append new evidence linked by
`corrects`.

#### DemandSignal

```text
DemandSignal
- id
- evidence_ids[]
- audience
- problem
- intensity
- frequency
- trend
- willingness_to_pay_signal?
- geography?
- confidence
```

#### Opportunity

```text
Opportunity
- id
- title
- problem_statement
- audience
- evidence_ids[]
- demand_signal_ids[]
- objective_ids[]
- impact_estimate
- confidence
- urgency
- strategic_fit
- status
- competing_opportunity_ids[]
```

This is the canonical bridge from marketing/research to Product.

#### Hypothesis

```text
Hypothesis
- id
- opportunity_id?
- statement
- mechanism
- expected_effect
- metric_id
- target_delta
- falsification_condition
- prior_confidence
- assumptions[]
- status
```

Every meaningful initiative should have a falsifiable hypothesis unless
explicitly marked operational/mandatory.

#### Decision

```text
Decision
- id
- decision_type
- question
- alternatives[]
- selected_alternative
- evidence_ids[]
- hypothesis_ids[]
- rationale
- expected_outcomes[]
- decision_maker
- approved_by[]
- reversible
- review_at?
- supersedes_decision_id?
```

This becomes the backbone of company learning.

#### Experiment

```text
Experiment
- id
- hypothesis_id
- kind: product_ab|campaign|aso|pricing|channel|creative|process
- external_refs[]
- variants[]
- population
- primary_metric_id
- guardrail_metric_ids[]
- start_at
- end_at?
- status
- statistical_method
- stopping_rule
```

#### MetricDefinition

```text
MetricDefinition
- id
- name
- semantic_definition
- unit
- aggregation
- window
- source
- source_query_ref
- direction: higher_better|lower_better|target
```

Definitions are versioned. Never let two departments use "conversion"
with different denominators under the same metric ID.

#### MetricObservation

```text
MetricObservation
- id
- metric_definition_id
- subject_ref
- period
- value
- sample_size?
- uncertainty?
- dimensions
- source_ref
- evidence_id
```

#### Outcome

```text
Outcome
- id
- experiment_id?
- decision_id?
- initiative_ref
- metric_observation_ids[]
- expected_vs_actual[]
- verdict
- confidence
- side_effects[]
```

#### Learning

```text
Learning
- id
- statement
- scope
- evidence_ids[]
- decision_ids[]
- experiment_ids[]
- confidence
- valid_from
- valid_to?
- supersedes_learning_id?
- applicability_conditions[]
- memory_ref?
```

This is the bridge into semantic memory.

#### Feature

```text
Feature
- id
- product_id
- opportunity_ids[]
- hypothesis_ids[]
- title
- outcome_target
- spec_artifact_id
- status
- github_refs[]
- flag_ref?
```

#### Release

```text
Release
- id
- product_id
- version
- feature_ids[]
- commit_sha
- build_refs[]
- test_run_refs[]
- store_submission_refs[]
- released_at?
- rollout_state
```

#### Creative

```text
Creative
- id
- product_id
- concept
- audience
- hook
- message
- format
- artifact_refs[]
- parent_creative_id?
- generation
- quality_scores
- rights/provenance
```

#### Campaign

```text
Campaign
- id
- product_id
- objective
- audience
- hypothesis_id?
- channel
- creative_ids[]
- budget_id?
- experiment_id?
- start/end
- external_refs[]
- status
```

#### Publication

```text
Publication
- id
- campaign_id
- creative_id
- channel
- account_ref
- scheduled_at
- published_at?
- external_post_ref?
- status
```

#### Budget / Allocation

```text
Budget
- id
- scope_ref
- period
- currency
- authorized_amount
- spent
- reserved
- policy_id

AllocationDecision
- id
- budget_id
- alternatives[]
- selected_allocations[]
- expected_marginal_returns[]
- constraints[]
- model_version
- decision_id
```

#### AgentEvaluation

```text
AgentEvaluation
- id
- agent_id
- task_ref
- prediction_refs[]
- outcome_refs[]
- rubric_version
- scores
- cost
- latency
- policy_violations[]
- evaluator
```

### 6.3 Relationship vocabulary

Use a constrained, versioned relation vocabulary:

```text
SUPPORTED_BY
CONTRADICTS
DERIVED_FROM
CORRECTS
SUPERSEDES
ADDRESSES
TESTS
CAUSED_BY
CONTRIBUTED_TO
PRODUCED
SHIPPED_AS
PROMOTED_BY
TARGETS
MEASURED_BY
ALLOCATED_TO
OWNED_BY
DEPENDS_ON
BLOCKED_BY
```

Do not let agents invent arbitrary graph edge names. Unknown relations
can be proposed but require schema review.

---

## 7. Authoritative state vs memory

A self-improving company needs several different persistence classes.

### 7.1 Immutable evidence store

Store raw source payloads and artifacts: - API responses; -
reviews/posts; - screenshots; - audio/transcripts; - experiment
exports; - ad reports; - generated creatives; - build/test reports.

Use content hashes and source metadata. Object storage is appropriate
for large artifacts; relational rows index them.

### 7.2 Operational database

Holds current authoritative state: - products; - opportunities; -
hypotheses; - decisions; - experiments; - campaigns; - releases; -
metric definitions; - budgets; - mappings to external systems.

PostgreSQL is sufficient initially.

### 7.3 Memory engine

Memory stores what agents should _remember_, not what the company must
_prove_.

Memory classes:

```text
EPISODIC    what happened
SEMANTIC    what we currently believe
PROCEDURAL  how we do things
DECISION    what we chose and why
DIRECTIVE   durable constraints/policies
```

### 7.4 Self-organization policy

Every retained memory carries: - source entity/evidence refs; - temporal
scope; - confidence; - memory class; - product/company scope; -
sensitivity; - supersession links where known.

Run asynchronous maintenance:

```text
new evidence
  → extraction
  → dedup/entity resolution
  → episodic memory
  → pattern detection
  → semantic consolidation
  → contradiction/reconciliation
  → reinforcement/decay
  → mental-model refresh
```

Never delete immutable evidence as part of memory decay.

### 7.5 Hindsight bank topology

Recommended initial topology:

```text
company:{company_id}                 shared company memory
product:{product_id}                 product-specific memory
department:{company_id}:marketing    reusable department lessons
department:{company_id}:product
agent:{agent_id}                     optional private working memory
```

Avoid one bank per tiny task; it fragments learning. Avoid one global
bank for everything; it pollutes retrieval.

Create a `MemoryRouter` that decides: - which banks to recall; - which
banks receive a learning; - which facts are company-wide vs
product-local; - which memory classes can propagate upward.

### 7.6 CompanyMemory interface

```text
retain(memory_input) -> MemoryRef
recall(query, scope, temporal_context, filters, limit) -> MemoryResult[]
reflect(question, scope, evidence_refs?) -> Reflection
supersede(old_ref, new_memory) -> MemoryRef
invalidate(ref, reason) -> void
refresh_model(model_id) -> MentalModel
get_model(model_id) -> MentalModel
maintenance(scope, policy) -> MaintenanceReport
```

If Hindsight cannot natively implement an operation, the adapter
implements it using tags/metadata/tombstones and retrieval filtering.
This is deliberately stronger than the backend's native API.

### 7.7 Mental models

Maintain a small set of explicit, regenerated company models rather than
thousands of free-form summaries:

- `company.strategy`
- `company.capital_allocation`
- `company.failure_patterns`
- `product.{id}.audiences`
- `product.{id}.positioning`
- `product.{id}.retention_drivers`
- `product.{id}.acquisition_learnings`
- `product.{id}.pricing_learnings`
- `marketing.channel_playbook`
- `engineering.architecture`
- `engineering.release_risks`

Mental models are derived caches. They are never evidence.

---

## 8. Event/evidence bus

Use an internal event bus so integrations do not call departments
directly.

Canonical event envelope:

```json
{
  "event_id": "01K...",
  "event_type": "metric.observed",
  "event_version": "1.0.0",
  "occurred_at": "...",
  "emitted_at": "...",
  "company_id": "...",
  "product_id": "...",
  "producer": "posthog-adapter",
  "trace_id": "...",
  "causation_id": "...",
  "payload": {}
}
```

Initial event families:

```text
evidence.ingested
demand.signal_detected
opportunity.created|updated|ranked
hypothesis.created|invalidated
decision.made|superseded
experiment.started|stopped|evaluated
metric.observed
feature.planned|implemented|released
release.started|completed|failed
creative.created|approved
campaign.created|launched|paused|completed
publication.published|failed
budget.allocated|spent|threshold_reached
learning.created|superseded
agent.evaluated
policy.violation
```

Kafka is unnecessary initially. PostgreSQL outbox + a worker or
NATS/Redis Streams is enough. The semantic contract matters more than
the broker.

---

## 9. Department architecture

### 9.1 Executive layer

**CEO agent** - turns mission/board constraints into objectives; -
resolves cross-department conflicts; - approves strategy within
delegated authority; - reviews portfolio outcomes; - delegates
resource-allocation analysis.

**CFO/Capital agent** - reads actual cash/cost/revenue from
authoritative systems; - runs deterministic allocation optimizer; -
produces allocation alternatives; - never fabricates financial state; -
requires approval above policy thresholds.

**Company Analyst** - joins evidence across products/departments; -
attributes outcomes; - creates `Outcome`, `Learning`, and
`AgentEvaluation`; - maintains prediction-vs-actual history.

### 9.2 Product department

Suggested agents: - CPO/Product Director; - Demand Researcher; - Product
Analyst; - PM; - UX/Product Designer.

Flow:

```text
UnifAPI + reviews + support + PostHog
→ Evidence/DemandSignal
→ Product Research
→ Opportunity
→ adversarial challenge
→ Hypothesis
→ solution comparison
→ Decision
→ Feature/PRD
→ Engineering handoff
```

nanopm skills should drive the method, while Company Domain objects
drive persistence.

### 9.3 Marketing department

Suggested roles: - CMO/Growth Director; - Market Intelligence; -
Brand/Positioning; - Content Strategist; - Creative Producer; - Social
Channel Manager; - ASO Manager; - Paid Acquisition Manager; -
Lifecycle/CRM Manager; - Growth Analyst.

Do not create an agent merely because a skill exists. Prefer a small
number of durable roles with dynamically loaded skills.

### 9.4 Engineering

Engineering agents can be Codex/other coding runtimes, but
organizationally they are XMPP endpoints and Paperclip employees.

Expose tools such as:

```text
implementation.plan
implementation.execute
code.review
test.generate
test.run
bug.investigate
release.prepare
```

GitHub remains authoritative for commits/PRs/issues where appropriate.
Company entities reference GitHub objects; they do not duplicate source
control.

### 9.5 QA and Release

QA consumes Feature + PR/build artifacts and produces TestRun evidence
and release recommendation.

Release agent: - checks required gates; - verifies version/build; -
performs staged rollout; - updates store metadata through ASO/store
adapters; - emits `release.completed`; - triggers launch campaign tasks.

---

## 10. External adapters and seams

Every external adapter follows:

```text
native external schema
       ↓
adapter
       ↓
Company Domain Model
       ↓
event/evidence bus
```

and for writes:

```text
Company intent object
       ↓
policy validation
       ↓
adapter
       ↓
preview/diff
       ↓
approval if required
       ↓
external mutation
       ↓
external reference + evidence
```

### PostHog adapter

**Reads:** events, insights, funnels, cohorts, survey/session/error
references.\
**Writes:** generally avoid agent-created analytics mutations except
managed definitions.

Outputs: - `MetricObservation` - `Evidence` - anomaly events.

Maintain a mapping table from Company `MetricDefinition.id` to PostHog
query/insight refs.

### GrowthBook adapter

Maps: - Company `Hypothesis` ↔ GrowthBook experiment hypothesis; -
Company `Experiment` ↔ GrowthBook experiment; - Company `Feature` ↔
GrowthBook feature flag; - `MetricDefinition` ↔ GrowthBook metric.

GrowthBook is authoritative for statistical result; Company `Outcome`
stores the normalized result and source ref.

### UnifAPI adapter

Read-only. Store raw result as Evidence artifact, then create normalized
signals. Include query parameters, observation timestamp, source
platform and confidence.

Current implementation: the researcher Eve role owns the external call through
the Lantern-authorized `unifapi.public_data` tool. The first pinned operation is
direct HTTP `POST /seo/serp`; its bounded terminal result is retained with the
billed-tool record, and safe HTTPS rows are deterministically materialized as
immutable `market_claim` / `source_claim` Evidence and linked Observations.
Connection grants are resolved per application and frozen into the run binding;
the API-key value stays in the researcher process. Full raw page archival and
additional UnifAPI operations remain future adapter work.

### Postiz adapter

Maps Company `Publication` to Postiz scheduling request. Store returned
integration/post IDs in `ExternalRef`.

Do not use Postiz's content as the canonical creative. Creative
artifacts live in company artifact storage; Postiz is distribution.

### adport adapter

Maps Company `Campaign`, `Budget`, `Creative`, audience/targeting and
optimization intent to adport.

Mandatory safeguards: - preview required; - daily/weekly spend caps; -
max percent budget increase; - allowed accounts; - allowed countries; -
prohibited content; - automatic pause thresholds; - idempotency keys; -
immutable audit record of preview + approved mutation.

### App Store adapter

Combine ASO Connect's focused App Store operations with app-market-mcp's public
market observations. Keep separate adapter manifests and grants because the
former can perform consequential writes while the latter is read-only market
intelligence. AppTweak remains an optional paid `source_claim` sensor for
metrics unavailable from public endpoints. Borrow selected longitudinal ideas
from ASO Copilot until Lantern's native history is complete; do not make its
database a source of truth. Do not deploy AppAgent as a core component.

Normalize: - app/store IDs; - locales; - metadata versions; - keyword
sets; - rankings; - submissions; - release status.

Every metadata change should be a `Decision` or approved experiment when
it is optimization-driven, with before/after snapshot stored as
evidence.

### Skill adapters

Skills are code/instructions, not company state. Build a skill loader
that: - pins source commit; - checks license; - runs static
validation; - declares required tools/permissions; - declares expected
input/output entity types; - records eval score; - makes only approved
versions visible to production agents.

---

## 11. Complete closed loops

### Demand → feature → release → marketing → learning

```text
signals → Evidence/DemandSignal → Opportunity → Hypothesis
→ solution comparison → Decision → Feature → Paperclip engineering work
→ implementation/GitHub → QA evidence → Release
→ GrowthBook experiment → PostHog metrics → Outcome → Learning
→ CompanyMemory consolidation → launch/positioning implication
→ Campaign/ASO/Paid execution → acquisition/retention/revenue observations
→ combined Outcome → capital reallocation
```

Every arrow carries stable IDs. No agent should infer from prose that a
campaign belonged to a release.

### Organic content

```text
demand evidence → content Hypothesis → Creative → quality gate
→ Campaign → Publication → Postiz → channel metrics
→ MetricObservations → Outcome → Learning → performance mental model
→ next hypothesis
```

### Paid acquisition

```text
audience/opportunity → acquisition Hypothesis → variants/creatives
→ deterministic budget policy → adport preview → approval if needed
→ launch → spend/click/install data → downstream retention/revenue
→ Outcome → marginal-return estimate → pause/scale/iterate Decision
```

Do not optimize only CPI; use paid conversion, retention and
contribution margin when available.

### ASO

```text
rank/competitor evidence → keyword Opportunity → ASO Hypothesis
→ metadata variant → store adapter → before/after evidence
→ ranking/store-conversion observations → Outcome → Learning
```

### Agent self-improvement

Production agents never directly rewrite themselves:

```text
action/prediction → AgentEvaluation → pattern
→ improvement proposal → candidate prompt/skill/policy
→ offline eval → shadow/canary → comparison → approval → promotion
```

---

## 12. Company Intelligence Loop

This is the principal custom subsystem.

**Inputs:** opportunities, hypotheses, decisions, outcomes, metrics,
costs, revenue, agent evaluations, memory/mental models, portfolio
constraints.

**Outputs:** ranked actions, objective-change proposals, allocations,
experiments, stop/continue/scale decisions, learnings, agent-improvement
proposals.

```text
OBSERVE authoritative outcomes
→ ATTRIBUTE to initiatives/decisions
→ LEARN scoped Learning objects
→ ESTIMATE expected marginal value + uncertainty
→ ALLOCATE with deterministic constrained optimizer
→ DECIDE among feasible alternatives
→ PLAN through Paperclip
→ EXECUTE through departments
```

The optimizer enforces total cash, channel min/max, maximum spend-rate
changes, exploration budget, engineering capacity, risk, runway and
approval thresholds. LLMs propose candidate actions and interpret
context; deterministic code performs allocation math.

---

## 13. Agent runtime contract

Every new organizational agent is an Eve agent hosted behind a Lantern-owned
runtime facade. Eve's filesystem is the authoring surface; Lantern contracts
and PostgreSQL remain the authority boundary.

### Startup

1.  load an exactly pinned Eve build and inspect its compiled artifacts;
2.  bind the canonical Lantern application, run, trace, deadline, and role;
3.  initialize the Lantern Company Domain and CompanyMemory facades;
4.  expose only the role's approved Lantern tools and MCP method grants;
5.  restore or create the correlated Eve session/turn;
6.  publish readiness to the Lantern worker;
7.  later, register versioned transport-neutral exports with the XMPP bridge.

### Heartbeat

```text
read OpenSoul identity/assignment plus Lantern budget/approval
→ recall relevant memory
→ load current authoritative domain state
→ select approved skills
→ perform work
→ create accountable Lantern child runs for delegated judgment
→ call MCP/native tools for infrastructure
→ persist domain objects/evidence
→ update OpenSoul when configured
→ retain only durable learning
→ return heartbeat result
```

Context precedence is: **task/goal/policy → authoritative domain objects
→ current observations → memory → skills → working conversation**.
Authoritative state wins over conflicting memory.

### Peer calls vs tools

Initially, use Lantern child runs when another organizational actor must
exercise judgment or own accountable work. Use MCP/native APIs for
deterministic/external infrastructure. When remote peer-agent deployment is
needed, expose the same accountable operations as versioned Eve exports through
the XMPP bridge; do not rewrite agent logic around XMPP.

---

## 14. XMPP tool taxonomy

Use stable names such as:

```text
heartbeat.run
research.demand
research.competitors
product.opportunity.evaluate
product.solution.propose
product.prd.create
growth.experiment.propose
growth.experiment.evaluate
creative.concept.generate
creative.asset.produce
creative.quality.evaluate
engineering.plan
engineering.implement
engineering.review
qa.test.plan
qa.test.execute
qa.release.evaluate
release.prepare
release.execute
finance.allocation.propose
finance.risk.evaluate
```

Input/output schemas reference shared Company Domain schemas. XMPP pins
the API surface; Company Model versions pin object semantics.

---

## 15. Security, governance and autonomy

Each agent gets only required XMPP visibility, MCP servers, scoped
credentials, tenant/product scope and spend/publish permissions.

Action classes:

```text
0 read-only observation
1 internal reversible write
2 external reversible write
3 financial/public-impact write
4 irreversible/high-risk action
```

Policy maps action class + agent + product + amount + environment to
autonomous/approval/forbidden.

Every mutating operation uses an idempotency key derived from the
company intent ID. Material actions record initiator, Paperclip
task/goal, decision/hypothesis, exact tool/schema version, preview/diff,
approval, request/response hash, external ref, cost and trace ID.

---

## 16. Observability and memory quality

Use OpenTelemetry across Paperclip adapter, XMPP calls, agent runtime,
MCP calls, adapters, domain writes and memory operations. Propagate
`trace_id`.

Operational metrics include heartbeat success, XMPP latency/failure,
schema mismatch, external API failures, ingestion lag, experiment
evaluation lag, cost per task/goal, policy rejections and duplicate
mutation prevention.

Because memory deterioration is a first-class risk, additionally
track: - episodic count; - semantic compression ratio; - duplicate and
contradiction rates; - superseded-memory retrieval rate; - current-truth
and historical-truth accuracy; - irrelevant retrieval rate; - retrieval
tokens/latency; - mental-model freshness; - maintenance cost/backlog; -
graph/entity growth.

Maintain a permanent temporal memory regression suite and run it against
Hindsight, Cognee and Graphiti before hard-coupling.

---

## 17. Schema governance

Create `company-model` with canonical JSON Schema 2020-12 and generated
TypeScript/Python/Dart types.

Rules: 1. globally unique schema `$id`; 2. every persisted object has
`schema_version`; 3. additive changes are minor; semantic breaks are
major; 4. unsupported major versions are rejected; 5. contract tests use
shared fixtures; 6. agents may propose but not merge schema changes; 7.
metric definitions and relation vocabulary are governed; 8. external IDs
use `ExternalRef`, never primary IDs.

`ExternalRef`:

```json
{
  "system": "posthog|growthbook|postiz|adport|appstore|github|paperclip|...",
  "kind": "experiment|post|campaign|issue|...",
  "external_id": "...",
  "url": null,
  "metadata": {}
}
```

---

## 18. Adapter layout and rules

Suggested layout:

```text
company-integrations/
  paperclip-xmpp/
  posthog/
  growthbook/
  unifapi/
  postiz/
  adport/
  appstore/
  github/
  hindsight/
  cognee/
  graphiti/
```

Every adapter has a capability manifest, auth config, native↔company
mappings, policy hooks, idempotency, contract tests, fixtures, health
check, rate-limit/retry and dead-letter behavior.

No adapter contains strategy. "Should Meta spend increase?" belongs in
Company Intelligence. "How do we safely change Meta spend?" belongs in
adport/adapter.

---

## 19. Artifact model

Large content is stored once and referenced:

```text
Artifact
- id
- type
- media_type
- storage_uri
- sha256
- size
- created_by
- source_refs[]
- rights/license?
- metadata
```

PRDs, screenshots, videos, creatives, transcripts, reports, release
notes and test output travel as Artifact refs, not blobs copied through
XMPP, Paperclip and memory.

---

## 20. Failure behavior

- **Agent unavailable:** Lantern retains the run; pg-boss retries or dead-letters,
  and OpenSoul may later reassign accountable work.
- **Eve session unavailable:** reconcile from the Lantern run and recorded Eve
  external references; never infer completion from a lost stream.
- **XMPP lifecycle notification lost:** recover authoritative
  state/result through IQ.
- **External write timeout:** query external state/idempotency before
  retrying.
- **Memory unavailable:** continue from authoritative state; memory is
  not operational truth.
- **Memory contradiction:** current authoritative state wins;
  reconciliation work is emitted.
- **Experiment service unavailable:** evaluation remains pending; no
  LLM substitute.
- **Budget service unavailable:** fail closed for spend increases.

---

## 21. Reuse vs custom work

| Area             | Reuse                                        | Lantern-owned extension                                        |
| ---------------- | -------------------------------------------- | -------------------------------------------------------------- |
| Company control  | OpenSoul and Payload                         | signed adapter, canonical refs, policy authority               |
| Agent runtime    | latest reviewed Eve                          | run/session facade, scoped tool grants, result materialization |
| Remote agent RPC | Eve XMPP bridge and XMPP Agent Gateway later | export registry bindings and authoritative run reconciliation  |
| Memory           | in-house Mnemon                              | `CompanyMemory` policy, projection, authorization, hydration   |
| Product process  | nanopm concepts                              | domain normalization                                           |
| Analytics        | PostHog and existing official APIs           | metric/evidence adapters                                       |
| Experiments      | GrowthBook                                   | domain mapping                                                 |
| Market sensing   | UnifAPI                                      | evidence normalization                                         |
| Social           | Postiz                                       | `Publication` adapter                                          |
| Paid ads         | adport                                       | policy and attribution                                         |
| Google Play      | operator Google Play MCP                     | method grants, domain mapping, approval and reconciliation     |
| Apple store      | official API/Fastlane where maintained       | common store capabilities                                      |
| Marketing skills | Marketing Agent OS                           | Eve skills, provenance, registry, evals                        |
| ASO skills       | ASO Skills                                   | Eve skills, provenance, registry, evals                        |
| Creative         | BrandCrew patterns                           | `Creative`/`Campaign` workflow                                 |
| Development      | Codex/GitHub                                 | organization, QA, and release seams                            |

Intelligence existing algorithms **Company Intelligence
Loop**

Semantics --- **Company Domain
Model**

Evidence --- **Evidence Store +
Bus**
-----------------------------------------------------------------------

The three bold custom areas are the strategic core.

---

## 22. Implementation sequence

### Phase 0 --- foundations

1.  Create `company-model`.
2.  Define IDs, envelopes, ExternalRef and Artifact.
3.  Implement Evidence, Opportunity, Hypothesis, Decision, Experiment,
    MetricDefinition/Observation, Outcome, Learning, Feature, Release,
    Creative, Campaign and Budget.
4.  Generate TS/Python/Dart clients.
5.  Set up Postgres + object storage + outbox/event worker.
6.  Add OpenTelemetry conventions.

**Exit:** two dummy services exchange versioned Company objects and pass
contract tests.

### Phase 1 --- Paperclip + agent fabric

1.  Deploy Paperclip and XMPP Agent Gateway.
2.  Build organizational agent SDK.
3.  Implement `heartbeat.run`.
4.  Implement Paperclip `xmpp_gateway` adapter.
5.  Implement run/task/cancel/progress mapping.
6.  Test lost-notification recovery.
7.  Create CEO/CPO/CMO/Engineer dummy agents.

**Exit:** Paperclip assigns work to an XMPP agent; it calls a peer
agent; result/audit return correctly.

### Phase 2 --- memory

1.  Implement CompanyMemory.
2.  Add Hindsight adapter and bank topology.
3.  Add recall-on-task-start and durable-learning retention.
4.  Add mental models and supersession/tombstone layer.
5.  Build temporal memory regression harness.
6.  Run Hindsight/Cognee/Graphiti bake-off before large-scale ingestion.

**Exit:** historical changes do not pollute current-truth probes.

### Phase 3 --- observation/product discovery

1.  PostHog adapter.
2.  UnifAPI adapter.
3.  App review/support ingestion, including the staged native
    [Chatwoot integration](lantern-chatwoot-integration-spec.md): passive
    application-scoped evidence first, then read-only investigation,
    human-assist actions, controlled AgentBot participation, and learning.
4.  Evidence/DemandSignal normalization.
5.  Adapt nanopm discovery/opportunity/strategy skills.
6.  Create Product Research/CPO agents.

**Exit:** real signals automatically produce evidence-backed ranked
opportunities; feature work requires a falsifiable hypothesis/decision.

### Phase 4 --- engineering/QA/release

1.  GitHub integration.
2.  Codex engineering agents.
3.  Feature→implementation handoff.
4.  QA agent/test evidence.
5.  release gates.
6.  App Store adapter.
7.  staged release.

**Exit:** approved Feature flows through PR, QA and beta/release with
preserved links.

### Phase 5 --- experimentation

1.  GrowthBook adapter.
2.  metric registry.
3.  product experiment lifecycle.
4.  Outcome/Learning generation.
5.  PostHog/GrowthBook reconciliation.

**Exit:** shipped feature automatically yields statistically grounded
Outcome and Learning.

### Phase 6 --- organic growth

1.  Import selected Marketing Agent OS and ASO skills.
2.  Adapt BrandCrew creative workflow.
3.  Postiz adapter.
4.  content experiments.
5.  social metrics ingestion.

**Exit:** evidence → content hypothesis → publish → measured outcome →
learning is automatic.

### Phase 7 --- paid acquisition

1.  adport integration.
2.  spend policies.
3.  campaign/creative mapping.
4.  attribution.
5.  constrained optimizer.
6.  approval tiers.
7.  canary budgets.

**Exit:** system autonomously runs a bounded paid experiment and
physically cannot exceed policy.

### Phase 8 --- company intelligence

1.  cross-domain attribution.
2.  prediction-vs-actual evaluation.
3.  AgentEvaluation.
4.  marginal-value estimates.
5.  portfolio allocation.
6.  objective revision proposals.
7.  self-improvement candidate/eval pipeline.

**Exit:** company reallocates a bounded budget from a losing initiative
to a stronger one based on authoritative outcomes and records why.

---

## 23. Recommended initial organization

Start smaller than the final conceptual org:

```text
CEO
├── CPO
│   ├── Product Research/Analyst
│   └── PM/UX
├── CTO
│   ├── Engineer
│   └── QA/Release
├── CMO
│   ├── Market/Growth Analyst
│   ├── Creative/Content
│   └── Channel Manager
└── CFO/Capital Analyst
```

Agents dynamically load skills. Do not create 100 permanent micro-agents
merely because CompanyOS/Marketing Agent OS contains 100 roles/skills.

---

## 24. Key design decisions to lock early

### Decision A --- Eve first, XMPP bridge later

Use Eve now for agent authoring and execution, with Lantern runs delivered by
pg-boss. The gateway's discovery, immutable manifest pinning, schema
verification, task IDs, cancellation, and authoritative recovery remain
valuable when agents become distributed.

At that point use **OpenSoul → Lantern → Eve exports → XMPP bridge** for
accountable peer work, while Eve agents reach **MCP/native tools** through
Lantern's governed facade. The bridge must not move XMPP identities into agent
business logic or make XMPP the operational database.

### Decision B --- shared domain model is mandatory

No direct PostHog object should be passed to Product, no Postiz object
to Analytics, no GrowthBook object to CEO. Normalize at seams.

### Decision C --- Mnemon is derived and replaceable

Use the in-house TypeScript Mnemon engine only through `CompanyMemory`.
PostgreSQL remains authoritative, so the backend can be rebuilt or replaced
without changing agents or losing facts.

### Decision D --- evidence is immutable

Memory consolidation, decay and self-organization are safe only because
source evidence remains reconstructable.

### Decision E --- every initiative is traceable

A material action should trace:

```text
Company Goal
→ Opportunity
→ Hypothesis
→ Decision
→ Initiative/Feature/Campaign
→ Experiment
→ MetricObservations
→ Outcome
→ Learning
→ next Decision
```

### Decision F --- self-improvement is evaluated deployment

Agents can propose new skills/prompts/policies; a separate pipeline
evaluates and promotes them. No uncontrolled recursive production
rewriting.

### Decision G --- Lantern owns the ASO loop; MCP tools stay orthogonal

Use ASO Connect for ASO validation/readback, the in-house Apple MCP for exact
approved writes, and app-market-mcp
for public market intelligence. Lantern persists normalized evidence and owns
history, proposals, approvals, experiments, attribution, outcomes, and
learning. ASO Copilot is temporary/reference-only; AppAgent is excluded from
the core deployment. This avoids a second autonomous product, database, and
policy plane while retaining replaceable upstream capabilities.

---

## 25. Open questions / research items

These should be answered during implementation rather than guessed now:

1.  **Mnemon retrieval quality:** continuously evaluate recall, contradiction,
    staleness, and cross-application refusal against versioned corpora.
2.  **PostHog + GrowthBook overlap:** start with both only if
    GrowthBook's statistical/flag capabilities materially improve the
    desired experiment workflow.
3.  **ASO adapter hardening:** pin and review ASO Connect and app-market-mcp;
    record tool schemas, public-source limits, rate behavior, and source
    revisions; split read and write grants; prove post-write reconciliation.
    AppAgent is explicitly not a core runtime.
4.  **Postiz licensing/deployment:** review the current license and
    desired modification/deployment model before coupling internal code.
5.  **Attribution:** define a pragmatic mobile attribution approach and
    canonical install/revenue identity before autonomous spend scales.
6.  **Google Play MCP parity:** record its source/revision, authentication,
    tool schemas, pagination, error behavior, and method catalog; compare its
    read results with the existing native collectors before switching, then
    approve writes method by method.
7.  **Creative generation:** select concrete image/video generation
    providers separately from the creative-agent process.
8.  **Lifecycle messaging:** add email/push/in-app execution providers
    when a product has enough active users to justify them.
9.  **Accounting:** later connect the company budget/cost layer to the
    existing accounting engine rather than letting Paperclip become the
    financial ledger.
10. **Secrets:** select a secret manager and implement
    short-lived/scoped credentials where providers permit it.

---

## 26. Testing strategy

### Contract tests

Every adapter must pass shared model fixtures and schema-version tests.

### Golden workflow tests

Maintain deterministic scenarios: - demand signal becomes feature; -
feature experiment loses; - feature experiment wins; - social campaign
wins views but loses paid conversion; - paid campaign exceeds CPA
guardrail and pauses; - ASO change deteriorates rank and rolls back; -
stale memory conflicts with current product state; - external mutation
times out but actually succeeded; - XMPP progress notification is
lost; - agent attempts action above authority.

### Simulation

Before granting real spend/publication authority, run weeks of simulated
company time against synthetic external adapters.

### Canary autonomy

Increase authority gradually:

```text
read-only
→ draft-only
→ execute with approval
→ autonomous tiny budget
→ autonomous bounded budget
→ broader autonomy after demonstrated reliability
```

---

## 27. Suggested repositories

```text
company-model                 canonical schemas/generated types
company-core                  DB, evidence, event bus, policy, intelligence
company-agent-sdk             XMPP + Paperclip + memory + skill runtime
company-integrations          external adapters
company-memory                CompanyMemory facade + backend adapters
company-skills                curated/pinned approved skill packs
company-evals                 agent + memory + workflow evaluation suites
company-infra                 deployment/observability/secrets
```

Avoid a monorepo containing forks of every upstream project. Integrate
upstream services at stable boundaries.

---

## 28. Minimal vertical slice

The first useful end-to-end proof should be one real mobile app and one
narrow loop:

```text
UnifAPI/app reviews
→ Evidence
→ Product Research
→ Opportunity
→ CPO Decision
→ Paperclip Feature task
→ Codex Engineer
→ QA
→ beta/release
→ PostHog
→ Outcome/Learning
→ Hindsight
→ CMO
→ one Postiz campaign
→ measured acquisition
```

Do **not** start with paid ads. Add adport after the
evidence/decision/outcome chain is trustworthy.

Success means you can click any final metric and walk backward through
the exact campaign/release/feature/decision/hypothesis/evidence that
caused the company to act.

---

## 29. Definition of "self-improving"

The system is not self-improving merely because agents remember things
or rewrite prompts.

It is self-improving when:

1.  it makes explicit predictions before actions;
2.  outcomes are measured independently;
3.  predictions are compared with reality;
4.  reusable learnings are consolidated with scope/conditions;
5.  obsolete beliefs are superseded;
6.  future decisions retrieve applicable learnings;
7.  agent/skill versions are evaluated on repeated outcomes;
8.  resources move toward higher expected marginal value;
9.  the system preserves exploration rather than greedily exploiting one
    local optimum;
10. performance remains stable or improves as memory volume and company
    age increase.

---

## 30. Final recommendation

Build around **three custom contracts**, not around one giant custom
platform:

1.  **Company Domain Model** --- shared semantics across every
    department and adapter.
2.  **CompanyMemory** --- stable self-organizing memory contract with
    Hindsight as the first backend, but replaceable.
3.  **Company Intelligence Loop** --- evidence/outcome attribution,
    learning, evaluation and resource allocation.

Use **Paperclip** as the organizational control plane and **XMPP Agent
Gateway** as the agent-to-agent fabric. This is preferable to replacing
XMPP with Paperclip HTTP or MCP because the layers have different
responsibilities.

Use existing operational systems as tools: - PostHog for behavior; -
GrowthBook for experiments; - UnifAPI for external intelligence; -
Postiz for social execution; - adport for paid media; - ASO Connect for
approval-gated App Store operations; - app-market-mcp for public App Store
market intelligence; - GitHub/Codex
for engineering; - Hindsight initially for memory.

Use existing repositories such as nanopm, Marketing Agent OS, ASO Skills
and BrandCrew primarily as **process/skill sources**, with their outputs
translated into shared domain entities.

The resulting system is not a "crew of marketing bots." It is an
event-driven autonomous company in which every actor shares the same
concepts, every important action is causally traceable, external systems
remain replaceable, and memory can reorganize itself without becoming
the source of truth.

---

## 31. Primary source index

- XMPP Agent Gateway client guide:
  https://raw.githubusercontent.com/romanbsd/xmpp-agent-gateway/refs/heads/master/docs/xmpp-client-guide.md
- Paperclip: https://github.com/PaperclipAI/paperclip
- Paperclip adapters:
  https://github.com/paperclipai/paperclip/blob/master/docs/adapters/overview.md
- Paperclip heartbeat protocol:
  https://github.com/paperclipai/paperclip/blob/master/docs/guides/agent-developer/heartbeat-protocol.md
- Hindsight: https://github.com/vectorize-io/hindsight
- Hindsight MCP/memory overview:
  https://github.com/vectorize-io/hindsight/blob/main/hindsight-docs/blog/2026-03-04-mcp-agent-memory.md
- Cognee: https://github.com/topoteretes/cognee
- nanopm: https://github.com/nmrtn/nanopm
- PostHog MCP: https://github.com/PostHog/mcp
- GrowthBook: https://github.com/growthbook/growthbook
- GrowthBook MCP: https://github.com/growthbook/growthbook-mcp
- UnifAPI Agents: https://github.com/unifapi-agent/agents
- Marketing Agent OS:
  https://github.com/iamwaqargulzar/Marketing-Agent-OS
- ASO Skills: https://github.com/Eronred/aso-skills
- Postiz: https://github.com/gitroomhq/postiz-app
- Postiz docs/API: https://github.com/gitroomhq/postiz-docs
- adport: https://github.com/ynnickw/adport
- AppAgent: https://github.com/ngo275/app-agent
- ASO Connect: https://github.com/szlaskidaniel/aso-connect
- app-market-mcp: https://github.com/EYamanS/app-market-mcp
- ASO Copilot: https://github.com/Aero25x/ASO-Copilot
- BrandCrew: https://github.com/E-mmanuelM/brandcrew
