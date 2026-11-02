# Lantern architecture

Status: implemented foundation and target seams, revised 2026-09-06

Lantern is the governed execution plane for an autonomous company that operates
multiple applications. Spore and Mycologist are the initial applications. The
same records, APIs, policies, queues, and adapters are designed to accept another
application without adding application-specific orchestration code.

Execution sequencing and claim levels live in the
[autonomous mobile-app company milestone plan](autonomous-mobile-app-company-milestone-plan.md).
The [reconciled implementation plan](reconciled-autonomous-company-plan.md) is
historical sequencing provenance. The broader
[autonomous-company research](autonomous-company-integration-architecture.md)
is an input to this design, not a statement that every researched component is
already deployed.

## Architectural position

Lantern owns the invariants that must remain authoritative: application scope,
run state, model cost, per-application spending ceilings, policy, evidence,
approvals, memory provenance, and external-action records. **Paperclip** is the
intended company-facing control-plane product (organization, goals, tasks,
collaboration). The `vendor/opensoul` pin is a dated Paperclip marketing-
distribution snapshot and Lantern signed-task boundary reference—not a second
org model. Payload is the deployed operator-facing dashboard and content system
until a reviewed Paperclip fork is production-deployed. Exact-digest approval
for provider writes stays on Payload until Paperclip can represent the same
immutable digests. New organizational agents use the maintained lowercase `eve`
framework. Provider systems, MCP servers, and imported role packs are
replaceable integrations behind Lantern-owned adapters.

Three rules organize the system:

1. Every cross-boundary entity uses the canonical JSON Schema company model.
2. Agent work is durable and asynchronous; an HTTP request never becomes the
   lifetime of a model or provider operation.
3. PostgreSQL facts are authoritative. Semantic memory is derived and
   rebuildable.

Claim honesty: designed → implemented → tested → real-service tested →
end-to-end exercised → production proven. Architecture describes seams even when
a slice is only fixture-tested; it must not imply G2 or production autonomy
from fixtures alone.

## Runtime topology

```mermaid
flowchart LR
  operator[Operator] --> gateway[Nginx gateway]
  gateway --> dashboard[Operator shell]
  gateway --> api[Lantern HTTP API]
  gateway --> cms[Payload content routes]

  paperclip[Paperclip control plane<br/>future deployed fork] -->|signed run API| api
  api -->|transaction: run + command + job| pg[(Lantern PostgreSQL)]
  pg --> boss[pg-boss queue]
  boss --> worker[Lantern worker]

  worker --> eve[Eve marketing roles<br/>RunWisp-supervised]
  eve --> openai[OpenAI Responses API]
  worker --> adapters[Bounded adapters]
  eve --> adapters
  adapters --> mcp[MCP connections]
  mcp --> playmcp[Operator Google Play MCP]
  adapters --> cms
  adapters --> measure[GA4 / GSC / store collectors]
  adapters --> growth[Growth OS CLI<br/>legacy bounded]
  adapters -. named ports .-> channels[Lifecycle / social / ads / stores]
  adapters -. M04-S05 .-> blobs[S3-compatible artifact blobs]
  worker --> pg
  dashboard -->|read-only operational projection| pg
  dashboard -->|Agents UI commands| api
  api -->|reconcile| runwisp[RunWisp daemon<br/>Unix socket]
  runwisp --> eve
  dashboard --> payload
  cms --> payload[(Payload PostgreSQL)]
  eve -. transport-neutral exports later .-> xmpp[XMPP Agent Gateway bridge]
```

Eve desired state lives in Lantern PostgreSQL (`eve_fleet_agents`). One host
unit `lantern-runwisp.service` supervises the eight marketing roles; Payload
Agents views only relay operator commands. See
[eve-fleet-operations.md](eve-fleet-operations.md).

The Compose deployment runs `gateway`, `server`, `worker`, `migrate`, `cms`, and
two PostgreSQL services. Nginx serves the Lantern operator shell at `/`; Payload
keeps `/admin` for login, collections, and CMS. Payload uses its own PostgreSQL
database for users and authored content, and a separately configured
`LANTERN_DATABASE_URL` for the read-only operational projection. Eve marketing
workers receive `OPENAI_API_KEY` through RunWisp secret files. The Lantern
worker, server, and Payload have no model credential and cannot accidentally
turn a request handler into a model execution path.

### Operator dashboard

The operator product lives in the CMS `(operator)` routes. Authenticated Payload
users work at `/`, `/approvals`, `/applications`, and `/agents`. Each page reads
a bounded Lantern PostgreSQL projection (`portfolioHome`, `pendingApprovals`,
`applicationOverview`, and other page-scoped methods). Payload does not copy
these facts into collections and its database never becomes an execution ledger.
The Agents fleet views follow the same rule: they read and command Lantern
`eve_fleet_agents` / RunWisp state; they do not persist fleet desired state in
Payload collections. `/admin` remains Payload's auth and content chrome; its
custom dashboard view redirects to `/`.

```mermaid
flowchart LR
  operator[Authenticated Payload user] --> shell[Operator shell]
  shell --> query[PostgresDashboardStore]
  query --> control[(Lantern PostgreSQL<br/>authoritative)]
  shell --> relay[Payload command endpoint]
  relay -->|private bearer credential<br/>actor id + typed command| command[Lantern command service]
  command --> policy[Validation + policy + audit]
  policy --> control
  shell --> authored[Payload collections]
  authored --> payload[(Payload PostgreSQL<br/>auth + content)]
```

Production should give `LANTERN_DATABASE_URL` a login role with `CONNECT`,
`USAGE` on the Lantern schema, and `SELECT` only on the dashboard's source
tables. Dashboard mutations are explicit Lantern commands: Payload first
authenticates the human and enforces same-origin submission, then its server
relays a schema-validated command to Lantern's private
`/internal/payload/commands` endpoint. Lantern authenticates that service call,
revalidates the command, performs the mutation through the same command service
used by its operator API, and records the namespaced Payload user ID as the
human audit actor. The shared service credential never reaches browser code and
Nginx does not expose the internal route.

The first command set covers application creation, activation/pause/archive,
per-application monthly ceilings, the model/external/publishing kill switches,
asset approvals, and exact-digest external-action approvals. Application
creation is deliberately configuration-driven and creates a disabled draft;
adding another product does not require a source-code registry entry. Pending
approval details are part of the dashboard read model so decisions always name
the exact asset or external action being resolved.

Application onboarding separates authoritative operational status from derived
readiness. `draft`, `active`, `paused`, and terminal `retired` are persisted;
Payload presents a ready draft as `valid` and retired as `archived`. Activation
locks the application, evaluates the normalized profile, serializes on the
primary hostname, checks for an active owner, and only then updates status.
Publishing and external-action controls remain independently disabled until an
operator enables them.

```mermaid
stateDiagram-v2
  [*] --> Draft
  Draft --> Valid: readiness complete (derived)
  Valid --> Active: audited activate command
  Active --> Paused: audited pause command
  Paused --> Active: readiness-gated activate command
  Draft --> Archived: archive
  Valid --> Archived: archive
  Active --> Archived: archive
  Paused --> Archived: archive
```

The public CMS resolves the request hostname from active application profiles
through its existing read-only Lantern PostgreSQL pool. Workers resolve the
same stored profile before PageSpeed collection. There is no parallel
Spore/Mycologist or environment-maintained host registry.

The MVP compromise is a named Payload service identity plus a rotated
high-entropy symmetric credential. Payload sends `LANTERN_CMS_SERVICE_ID` and
`LANTERN_CMS_COMMAND_SECRET`; Lantern requires both. During rotation the server
accepts exactly the current secret and one explicit previous secret, while the
CMS emits only the current value. Removing the previous setting closes the
window. This preserves Payload's built-in human authentication without adding
a login implementation. Replace the service credential with workload OIDC or
mTLS when Lantern spans multiple trust domains. The older React console remains
source code during migration but is no longer the gateway's primary route.

```mermaid
sequenceDiagram
  actor O as Payload operator
  participant B as Browser dashboard
  participant P as Payload server
  participant L as Lantern command API
  participant D as Lantern PostgreSQL

  O->>B: Submit budget/control/approval command
  B->>P: POST /payload-api/lantern/commands + Payload session
  P->>P: Authenticate user, check Origin, validate schema
  P->>L: POST private command + service secret + payload-user:id
  L->>L: Authenticate service, revalidate, apply command policy
  L->>D: Atomic domain mutation
  L->>D: Durable audit event with human actor
  L-->>P: Result or stable policy error
  P-->>B: Preserve status and response
  B->>B: Refresh authoritative dashboard snapshot
```

### What happens when work is requested

```mermaid
sequenceDiagram
  actor O as Operator / Paperclip
  participant A as Lantern API
  participant D as PostgreSQL
  participant Q as pg-boss
  participant W as Worker
  participant M as OpenAI / adapter

  O->>A: POST application run
  A->>A: authenticate, validate scope and capability
  A->>D: begin transaction
  A->>D: insert Run + command AgentMessage
  A->>Q: insert job using same transaction
  A->>D: commit
  A-->>O: 202 queued Run
  Q-->>W: claim job
  W->>D: mark running + append progress
  W->>D: reserve application budget
  W->>M: structured request
  M-->>W: schema-constrained result and usage
  W->>D: settle budget + persist result/message
  O->>A: GET run
  A->>D: scoped read
  A-->>O: authoritative state
```

The HTTP process does **not** invoke Growth OS or OpenAI. It records and queues.
The worker owns long-running execution, retry, cancellation observation, and
dead-letter transitions. “Lantern invokes Growth OS” means a worker job will
spawn one bounded Python CLI process; the HTTP server will not.

When Eve is introduced, the same rule remains: the HTTP process creates the
authoritative Lantern run and pg-boss job; the worker invokes the Eve host. An
Eve session or turn is execution metadata correlated to that run, not a second
run ledger. Eve tools call Lantern-owned facades, which recheck project scope,
capability grants, policy, budget, and approval before any effect.

## Shared company model

`packages/company-model/schemas/company.schema.json` is the canonical
cross-language contract. It defines `Company`, `Application`, `Evidence`,
`RawArtifact`, `MetricSeries`, `MetricObservation`, `CollectionCursor`, `Run`,
`AgentMessage`, `AgentResult`, `ExternalAction`, `MemoryRecord`,
`IntegrationConnection`, and `AdapterManifest`. Every envelope carries company and application scope,
creator, timestamps, trace/causation/correlation identifiers, schema version,
and provenance.

The generator emits TypeScript and Python types deterministically. Build checks
detect hand-edited generated files or schema drift. Lantern consistently calls
managed products `Application` records in contracts, persistence, APIs, budget
scope, publishing, and the operator UI. Paperclip/OpenSoul project identifiers
remain adapter-boundary names translated into Lantern `Application` scope; they
are never a second product identity inside the domain.

## Agent communication

`AgentTransport` is transport-neutral. The first implementation uses pg-boss
because it can enqueue a job with the run and command message in one PostgreSQL
transaction. This avoids a committed run with no job or a job with no run.

Messages carry a schema URI and SHA-256 hash, idempotency key, monotonic sequence,
deadline, reply reference, and full tracing envelope. Run status is persisted,
not inferred from an in-memory worker. The transport exposes recovery,
cancellation, and health operations. An XMPP/ProtoXEP gateway can later implement
the same lifecycle; it does not replace the authoritative run store.

Eve and `AgentTransport` solve different problems. Eve is the agent authoring
and execution framework: instructions, skills, typed tools, MCP connections,
subagents, schedules, sessions, and evals. `AgentTransport` delivers Lantern
runs. Initially pg-boss delivers locally and the worker invokes Eve. Later,
versioned transport-neutral Eve exports can be exposed through the reviewed
[Eve ↔ XMPP Agent Gateway bridge](https://github.com/romanbsd/xmpp-agent-gateway/blob/master/bridge/README.md).
The bridge translates schemas, progress, cancellation, human input,
idempotency, persistence, and recovery; Eve agent code never receives a JID or
XMPP stanza.

The implemented Eve foundation pins `eve` `^0.66.1` (locked `0.66.3`) on Node
24+, which fits Lantern's Node 26 runtime. The npm artifact has no published
`gitHead` and the upstream repository has no matching version tag, so Lantern
records the exact package version and lockfile integrity rather than
fabricating a source commit.
Eve is currently beta, so upgrades are adapter changes requiring fixture-agent
evals and Lantern lifecycle tests.

### Eve host boundary and recovery

Eve runs as eight separate Node HTTP role services. The Lantern HTTP process still only
records and queues work. A pg-boss worker handles a queued Lantern run and calls
the `EveHost` facade, which uses Eve's public `eve/client` API. The facade can be
replaced by a later XMPP implementation without changing agent business logic.
The worker resolves the capability to the immutable role registry and selects
that role's configured host URL; session continuation and cancellation are
routed through the same pinned role. A mismatched persisted binding fails
closed before any host call.

```mermaid
sequenceDiagram
  participant API as Lantern HTTP
  participant DB as PostgreSQL
  participant Q as pg-boss
  participant W as Lantern worker
  participant EH as EveHost facade
  participant E as Eve Node host

  API->>DB: create scoped run and command
  API->>Q: enqueue in same transaction
  Q->>W: deliver run id
  W->>EH: invoke registered capability
  EH->>DB: reserve run to Eve binding
  EH->>E: create session and first turn
  E-->>EH: durable session id and event stream
  EH->>DB: attach session and checkpoint cursor, turn, usage, result
  EH-->>W: completed, waiting, or cancelled result
  W->>DB: authoritative Lantern run transition and lifecycle message
```

`eve_run_bindings` is application-scoped and has a composite foreign key to
the authoritative run. It stores the pinned agent revision, immutable request
digest, model class, exact tool/connection grants, Eve session and current turn,
stream cursor, provider usage/cost, and last result. It does not store
authoritative policy, budget, evidence, approval, or external-action state.
Before a new or recovered active turn contacts Eve, the facade idempotently
reserves the configured worst-case model cost through the existing PostgreSQL
budget store. A completed, failed, or cancelled turn settles reported cost into
that ledger; a human-input wait keeps the reservation open across restart and
settles cumulative session cost after resume. When Eve omits `costUsd`, Lantern
calculates the charge from provider token counts and the registered model price
instead of silently accounting zero.

If a worker restarts after the Eve session id has been attached, it reattaches
at the saved cursor and consumes the existing turn instead of submitting a new
one. A retry of a terminal binding returns its saved result. There is one
unavoidable protocol compromise: Eve assigns the session id and its create
route has no caller idempotency key. A crash after Eve accepts creation but
before Lantern records the returned id is therefore ambiguous. Lantern reserves
a `creating` row first and fails closed on that state; it never blindly creates
a second session. Until Eve adds caller-selected ids or idempotent creation,
`eve-fleet doctor` (and operator runbooks) must include an explicit
**reconcile-creating-bindings** procedure: list stuck `creating` rows, verify
whether an Eve session exists for the reserved digest, attach or fail the
Lantern binding, and never auto-create a second session. Production Eve claims
require that procedure to be documented and exercised, not left as folklore.

### Role packs and durable delegation

The marketing organization is described by immutable Lantern role packs, not
by mutable prompts or provider identities. Each pack owns capabilities, a model
tier, typed Lantern tool grants, exact MCP method grants, escalation rules,
delegation edges, a depth ceiling, schemas, and reviewed source revisions. Its
SHA-256 revision is persisted on every marketing run.

```mermaid
flowchart LR
  D[Director run] -->|validated child run| R[Researcher]
  D -->|validated child run| A[Growth analyst]
  D -->|validated child run| S[Content strategist]
  S -->|validated child run| P[Creative producer]
  P -->|validated child run| Q[Quality editor]
  DB[(Lantern PostgreSQL)] --- D
  DB --- R
  DB --- A
  DB --- S
  DB --- P
  DB --- Q
```

An agent can only return a `delegationCandidate`. Deterministic code verifies
the parent revision, declared role edge, capability ownership, depth, and every
application-scoped evidence ID before creating a child through the normal
transactional run/pg-boss path. The child inherits trace and correlation IDs,
records the parent as causation, and receives a stable handoff key. A retry with
the same handoff is idempotent; changed content under that key is a conflict.
Eve-local subagents may help within one accountable step, but they never replace
this durable graph when ownership crosses roles.

Capability grants come from the versioned Lantern registry, never the run
payload or model output. Lantern sends only scoped identifiers and grants as
turn context and correlation headers, checks emitted tool requests against the
grant set, and cancels a violating turn. Real tools remain Lantern-owned facades
and must recheck application scope, policy, approval, and idempotency when they
are added; event-stream checking is defense in depth, not the sole authorization
boundary.

### Billed agent-tool boundary

Paid provider tools use an additional Lantern-owned state machine. The active
Eve session header identifies the run but is not sufficient authority: the
service also verifies the exact tool grant, connection grant, application-owned
connection, provider capability and scope, enabled state, secret reference, and
the configured per-call estimate ceiling. Only then does the authoritative
per-application budget ledger reserve the estimate. The provider adapter must
explicitly mark `dispatch` immediately before sending the request.

```mermaid
sequenceDiagram
  participant E as Eve tool
  participant L as Lantern billed-tool service
  participant DB as PostgreSQL
  participant P as Provider adapter

  E->>L: authorize session, call, connection, estimate, request
  L->>DB: verify grants and persist request digest
  L->>DB: reserve application budget with stable key
  L-->>E: execute or replay terminal result
  E->>L: dispatch call
  L->>DB: authorized to executing
  E->>P: provider request
  alt definitive response
    P-->>E: result or failure plus actual cost
    E->>L: complete with bounded outcome
    L->>DB: persist outcome before ledger settlement
    L->>DB: settle actual cost and mark terminal
  else uncertain transport outcome
    E->>L: ambiguous with reason code
    L->>DB: retain reservation and block automatic replay
  end
```

Recovery is asymmetric by design. A crash while `preparing` may retry the
reservation with the same key. A crash in `settling` replays only ledger
settlement because the provider outcome is already durable. `executing` or
`ambiguous` means the provider may have received the call, so reconciliation or
operator resolution is required. Request and outcome bodies never enter logs;
logs carry scoped identifiers, state, reason codes, and cost only. The current
implementation provides this accounting and authorization foundation.
The first concrete provider is the version-pinned UnifAPI direct HTTP
`POST /seo/serp` adapter. Direct HTTP was chosen over the published SDK because
its package is currently `UNLICENSED`; the bounded product path also needs
explicit request, response, cost, retry, and ambiguity semantics.

The process boundary is deliberate. The researcher Eve process performs the
external HTTPS request. Lantern's HTTP process performs session policy,
budget/call transitions, and post-success evidence projection only; it returns
an authorized environment-variable name and never receives the secret value.
The Eve process resolves that name from its role-specific secret file, reports
the bounded response and billed credits, and gets back canonical evidence IDs.
On terminal replay it reprojects the persisted outcome idempotently without
calling UnifAPI. Each safe HTTPS result becomes an immutable `market_claim`
with epistemic status `source_claim` and a linked Observation. Unsafe result
URLs are counted and skipped rather than promoted.

```mermaid
sequenceDiagram
  participant R as Researcher Eve process
  participant L as Lantern internal HTTP
  participant D as PostgreSQL
  participant U as UnifAPI
  participant E as Evidence lifecycle

  R->>L: authorize(session, call, connection, bounded SERP request)
  L->>D: verify per-app grants and reserve per-app budget
  L-->>R: execute and secretRef name
  R->>L: dispatch(call)
  L->>D: mark provider boundary crossed
  R->>R: resolve secretRef from researcher secret environment
  R->>U: POST /seo/serp with stable idempotency key
  U-->>R: bounded result, request id, billed credits
  R->>L: complete(result, actual cost)
  L->>D: persist outcome then settle budget
  R->>L: project successful call
  L->>E: append deterministic source claims and observations
  L-->>R: evidence and observation IDs
```

The production role workspace has no unconstrained external tools or MCP
connections. The researcher has one Lantern-owned `unifapi.public_data` tool;
its connection IDs are resolved from current application configuration and
frozen into the durable run binding. Other roles remain bounded to scoped
evidence and memory supplied by Lantern, while proposed actions and delegations
return to deterministic Lantern consumers.

Each role imports the direct `@ai-sdk/openai` provider and reads
`OPENAI_API_KEY` from its own process environment. A configurable explicit
context-window value prevents Eve compilation from requiring AI Gateway model
metadata; no AI Gateway credential is used. Eve's local durable workflow store
is fixed at `<role-root>/.eve/.workflow-data`, so the systemd template gives
every role a private bind-mounted state directory. Lantern PostgreSQL remains
authoritative even when that derived Eve session store is recovered.

Native services use `eve start` from the source workspace. Container images run
each role's self-contained `.output/server/index.mjs` artifact from that role's
working directory instead: Eve's CLI records its build-time source root and is
therefore not relocation-safe. Both deployment forms keep the same private
`<role-root>/.eve/.workflow-data` path and expose the same workflow protocol.

```mermaid
stateDiagram-v2
  [*] --> queued
  queued --> running
  running --> completed
  running --> queued: retryable failure
  running --> failed: terminal failure
  running --> waiting: input / approval
  waiting --> queued: resume
  queued --> cancelled
  running --> cancelled
  queued --> dead_letter: retries exhausted
```

## Marketing team

The worker currently registers seven generic marketing capabilities: research, strategy,
content, quality, ASO, lifecycle, and analytics. Each runs through Eve. EveHost
checks the application budget ledger, validates `AgentResult`, then settles the
reservation.

Agent output may propose actions, memory candidates, and evidence-linked
lifecycle candidates. The worker materializes all three after the provider
call. It verifies cited evidence, applies retention policy, resolves lifecycle
local keys to deterministic run-scoped UUIDs, hashes each action request
canonically, creates an exact-digest approval for non-zero risk, and writes
durable company events. It still cannot authorize or execute a public side
effect, create an experiment, or declare an outcome. BrandCrew, Pulse CMO, ASO skills, and similar repositories
are reviewed role/process sources. Lantern-owned role packs will carry their
source revision and permissions through adapter manifests. Their filesystems
never become Lantern's database or memory.

## Evidence-to-learning lifecycle

Lantern stores the causal marketing and product lifecycle as authoritative,
application-scoped records rather than leaving it inside prompts or agent
messages. Observations reference existing evidence; opportunities reference
observations; hypotheses reference opportunities; and experiments reference a
hypothesis. Composite foreign keys include `application_id`, so an identifier
from Spore cannot be attached to a Mycologist decision even if an agent supplies
the UUID directly.

Evidence itself contains bounded canonical JSON, not only a caller-supplied
digest. `PostgresEvidenceStore` rejects content over 32 KiB and verifies the
digest before persistence. The first provider collector is PageSpeed Insights,
registered as `evidence.collect.pagespeed`. It runs in the worker after pg-boss
delivery, reads the selected application's `publicHost`, calls only Google's
fixed endpoint, normalizes the response, and persists provenance tied to the
causative run. Deterministic evidence IDs make a retry after successful
persistence provider-idempotent.

```mermaid
flowchart LR
  run[Durable collection Run] --> queue[pg-boss]
  queue --> worker[Worker capability]
  worker --> target[Application configuration]
  worker --> provider[PageSpeed Insights]
  provider --> normalize[Bound and normalize]
  normalize --> verify[Canonical hash verification]
  verify --> evidence[(evidence_records)]
  evidence --> context[Recent evidence context]
  context --> agent[Marketing agent]
```

Provider content remains untrusted even after its integrity and origin are
verified. Marketing prompts prohibit following instructions found inside
evidence. At most ten recent public/internal records are supplied; confidential
and restricted records remain outside model context. Content over the
per-record prompt limit is omitted while retaining identity and digest.

```mermaid
flowchart LR
  source[Analytics, research, operator] --> evidence[Evidence record]
  evidence --> observation[Observation]
  observation --> opportunity[Opportunity]
  opportunity --> hypothesis[Hypothesis]
  hypothesis --> experiment[Experiment]
  experiment -->|approved then running| measurement[Independent measurement]
  measurement --> outcome[Result + confidence + decision]
  outcome --> learning[Evidence-linked learning]
  learning -. policy-gated .-> memory[Company memory]
  outcome --> evidence
```

Experiment transitions run under a row lock and use the shared deterministic
state machine. The application and client-supplied request ID form the durable
idempotency boundary. Replaying the same target returns the recorded result;
reusing that request ID for a different target fails closed. A terminal `won`,
`lost`, or `inconclusive` transition requires a numeric result, confidence,
explicit stop/continue/scale decision, non-empty learning, and at least one
authoritative evidence record in the same application.

Structured agent research enters this registry through a separate deterministic
boundary. `AgentResult.lifecycleCandidates` contains local-key observations,
opportunities, and hypotheses. The worker validates the whole reference graph,
then `PostgresLifecycleStore` claims the run and writes the chain atomically.
The claim stores the result digest, provider response ID, model, and exact
materialized IDs. Exact replays return that report; digest changes fail closed.

```mermaid
flowchart LR
  result[AgentResult candidates] --> validate[Schema + local-key validation]
  validate --> claim[Run-scoped materialization claim]
  claim --> chain[Atomic observation / opportunity / hypothesis chain]
  chain --> events[Run-linked company events]
  chain -. operator decision .-> experiment[Draft experiment]
```

The dashed edge is intentional: model research can inform a draft, but only a
later operator or deterministic policy command may create the experiment.

Opportunity prioritization is a deterministic projection rather than a field
that rewrites the immutable opportunity. A versioned per-application policy
weights seven normalized dimensions. Evidence quality is the arithmetic mean
of the cited observations' confidence; confidence and risk come from the
opportunity; freshness decays exponentially so it reaches `0.5` at the stated
half-life; impact, effort, and product fit are explicit bounded planning
assessments. Effort and risk are inverse contributions. The final score is the
weighted mean, rounded to six decimal places. The evaluation stores the exact
policy version, weights, dimensions, observation IDs, evidence IDs, and
evaluator identity so it is reproducible and cannot silently follow a later
policy change.

Public Apple market collection also has one deterministic opportunity
projector. It resolves the application's configured Apple app ID, preserves
bounded absence as `not_observed`, and emits a keyword-visibility candidate
only when the app is outside the top 10 while an observed competitor is inside
it. The candidate remains a normal canonical opportunity linked to immutable
evidence through its observation. Its typed rule revision and derivation key
are serialized under an application advisory lock; a 28-day cooldown suppresses
duplicate scans without creating a second ASO recommendation store. Provider
claims never directly authorize listing changes, and operator assessment still
drives the existing deterministic ranking policy.

```mermaid
flowchart LR
  evidence[(Immutable evidence)] --> observation[Observation confidence]
  observation --> opportunity[Immutable opportunity]
  policy[Versioned app policy] --> scorer[Deterministic scorer]
  assessment[Impact / effort / fit] --> scorer
  opportunity --> scorer
  scorer --> evaluation[(Append-only ranking evaluation)]
  evaluation --> ranked[Ranked planning snapshot]
  operator[Authenticated operator] --> payload[Payload planning controls]
  payload --> signed[Signed Lantern command]
  signed --> service[Shared operator command service]
  service --> assessment
  service --> disposition[(Accepted / rejected / deferred + reason)]
  disposition --> ranked
  evaluation --> events[Company + audit events]
  disposition --> events
```

Ranking and disposition request IDs are unique within an application. Exact
replays return the original record; reuse for changed input fails closed.
Composite foreign keys prevent cross-application references. A
`prohibited`-risk opportunity can be ranked for visibility but cannot be
accepted. Each new disposition is appended, and the planning snapshot selects
the latest one without destroying earlier reasoning or events.

The authenticated HTTP API is mounted at
`/api/applications/:applicationId/lifecycle`. Payload reads lifecycle counts and
the most recent learning through its SELECT-only dashboard projection. It does
not own or duplicate these records. Company events and audit events allow future
OpenSoul, Mnemon, and notification adapters to consume the lifecycle without
becoming its source of truth. The detailed delivery and verification contract is
in [evidence-learning-lifecycle-plan.md](./evidence-learning-lifecycle-plan.md).
The adjacent authoritative planning API is mounted at
`/api/applications/:applicationId/opportunity-planning`. Payload's SELECT-only
dashboard projection batch-loads the same policy, opportunity specifications,
latest evaluations with citations, and latest dispositions. Its mutation forms
send project-scoped, idempotent commands through the private signed boundary;
both HTTP entry points converge on `OperatorCommandService`, so validation,
store mutation, and audit attribution are not duplicated in Payload. The
dashboard can install one standard weekly `marketing.opportunity_review`
schedule per application. That large-tier marketing-director run receives only
authorized application memory and public/internal evidence. A result may cite
only memory IDs present in that run's recall; deterministic validation rejects
invented or cross-scope citations before materialization, and accepted IDs are
stored with lifecycle events and the run's idempotent materialization report.

## Unified measurement

Provider measurement is stored in four layers with different mutation rules.
`RawArtifact` retains the source bytes as UTF-8 or canonical base64 plus their
SHA-256 digest, provider source identifier, media type, collection time, source
update time, sensitivity, and provenance. PostgreSQL stores bytes up to 512 KiB
inline. Provider secrets and personal identities are never artifact metadata.

### ArtifactBlobStore (M04-S05)

Bytes larger than the PostgreSQL ceiling—store-export ZIPs, screenshots, social
media, page archives—use the implemented `ArtifactBlobStore` port and AWS SDK
S3 adapter behind the same content-addressed contract. The worker uploads under
`applications/<application-id>/sha256/<digest>` before committing metadata.
A failed transaction can leave only an inert content-addressed orphan; it cannot
create authoritative evidence. Prefer Garage on a small VPS or a hosted
S3/B2/Wasabi bucket. Do not adopt archived MinIO as a new dependency.

Lantern keeps digests, sensitivity, provenance, and authorization in PostgreSQL,
whose row constraint permits exactly one location: inline content or an S3 key.
On retrieval Lantern rechecks byte size and SHA-256 before returning the original
`RawArtifact`. A missing, oversized, corrupt, cross-application, or unsupported
backend fails closed; adapters never truncate evidence to fit PostgreSQL. The
object ceiling defaults to 64 MiB and remains deployment-configurable.

The evidence-to-artifact foreign key is introduced as `NOT VALID`: PostgreSQL
enforces it for new and changed evidence immediately, while a deployment with
pre-contract, non-null legacy artifact identifiers can migrate without deleting
or rewriting that historical evidence. A later audited migration may validate
the constraint after legacy references are reconciled.

`MetricSeries` identifies one provider/stream/metric/unit/dimension tuple. Its
definition digest prevents an adapter from silently changing the meaning of an
existing series. `MetricObservation` is append-only and records an exact decimal
value, bounded identity coverage and attribution confidence, half-open time
window, freshness deadline, raw-artifact reference, and normalization revision.
Interpretations such as an opportunity, decision, or learning remain in the
lifecycle model; they are not columns that can rewrite a measurement.

```mermaid
flowchart LR
  provider[Provider response] --> artifact[(RawArtifact<br/>immutable bytes + digest)]
  artifact --> normalizeV1[Normalizer revision v1]
  artifact --> normalizeV2[Normalizer revision v2]
  series[(MetricSeries<br/>definition digest)] --> observationV1[(Observation v1)]
  series --> observationV2[(Observation v2)]
  normalizeV1 --> observationV1
  normalizeV2 --> observationV2
  artifact --> observationV1
  artifact --> observationV2
  observationV1 -. remains cited .-> decision[Existing decision]
  observationV2 -. informs new evaluation .-> decision2[Later interpretation]
```

`PostgresMeasurementStore.ingest` commits an artifact, all series and
observations, the next `CollectionCursor` version, and a company event in one
transaction. The cursor row is locked and advances by exactly one version;
replaying the identical version is idempotent, while gaps or changed state fail
closed. A failed collection is recorded separately and retains the last
successful cursor and watermark supplied by the adapter. Consequently a crash
or validation error cannot publish a cursor for data that was not stored.

```mermaid
sequenceDiagram
  participant W as Collector worker
  participant M as Measurement store
  participant D as PostgreSQL
  participant P as Payload dashboard

  W->>M: artifact + series + observations + cursor N+1
  M->>M: validate scope, bounds, digests, time windows
  M->>D: BEGIN; lock cursor N
  M->>D: insert immutable facts
  M->>D: update cursor N+1 + event; COMMIT
  P->>D: read counts and cursor deadlines
  D-->>P: healthy / stale / failed collection freshness
```

Payload derives effective staleness at query time from `fresh_until`; it also
shows failed collection errors, raw-artifact/series/observation counts, and
portfolio stale/failed totals. This is a read projection only. The current
PageSpeed evidence collector still uses the older bounded evidence path. GA4
and Search Console consume the unified measurement store; store reporting and a
later PageSpeed migration will follow in their own slices.

### GA4 collection boundary

`measurement.collect.ga4` is a worker capability, not an HTTP request handler.
Payload sends a bounded report definition to Lantern's command API, which
atomically creates an application-scoped agent run and pg-boss job. A worker
then resolves the connection and worker-only credential, calls the official GA4
Data API `runReport` endpoint, and writes the exact response plus normalized
facts to PostgreSQL. The server and Payload processes never receive Google
credentials.

```mermaid
sequenceDiagram
  participant O as Payload operator
  participant L as Lantern command API
  participant Q as PostgreSQL + pg-boss
  participant W as Lantern worker
  participant G as GA4 Data API

  O->>L: Queue bounded report definition
  L->>Q: Run measurement.collect.ga4
  Q-->>W: Deliver application-scoped run
  W->>Q: Load connection and prior cursor
  W->>G: runReport(overlapping closed-day window)
  G-->>W: Exact JSON response or classified error
  W->>Q: Artifact + series + observations + cursor + event
  Q-->>O: Freshness, run, and measurement projection
```

Connections are application-scoped and bind one `properties/<numeric-id>`
identity to the Google Analytics read-only OAuth grant. Report inputs use hard
allowlists and bounds for metrics, dimensions, data streams, conversion events,
lookback, overlap, and row cardinality. Ordering and windows are injected by
Lantern, so retries normalize deterministically.

The cursor watermark is the exclusive end of the last successful closed-day
window. Every later request deliberately re-reads a small overlap so delayed
GA4 revisions become new, immutable observations rather than overwriting old
facts. Duplicate identical observations are reused, conflicting duplicates are
rejected, and an absent metric cell or empty report produces no observation—
never an invented zero. Rate limits and outages preserve the prior checkpoint;
permanent authentication, authorization, configuration, and cardinality errors
are recorded explicitly. Every cursor retains the operator-supplied consent,
coverage, identity-coverage, and attribution-confidence caveats.

The original collector slice exposed a manual queue action. M05-S01 now adds
the shared durable schedule boundary described below, so GA4, Search Console,
store collectors, and later Eve-authored work can use the same semantics.

### Durable schedules and run templates

`run_schedules` stores an application-scoped, versioned run template and its
five-field cron cadence, IANA timezone, deterministic jitter, and bounded
misfire policy. `schedule_occurrences` is the durable handoff ledger. The
worker—not the HTTP process—advances due cursors and creates ordinary Lantern
runs through the same coordinator and pg-boss transaction boundary.

```mermaid
sequenceDiagram
  participant P as PostgreSQL schedules
  participant S1 as Scheduler worker A
  participant S2 as Scheduler worker B
  participant R as Run coordinator
  participant Q as pg-boss

  S1->>P: advisory transaction lock + due schedules
  S2->>P: try lock / SKIP LOCKED
  P-->>S1: unique leased occurrences
  S1->>P: find run by occurrence idempotency key
  alt no run yet
    S1->>R: create normal project-scoped run
    R->>Q: atomically persist command + enqueue
  else crash recovery found existing run
    P-->>S1: existing run identity
  end
  S1->>P: mark occurrence enqueued with run id
```

The occurrence key is `(application_id, schedule_id, scheduled_at)`. Lease
expiry makes worker crashes recoverable; the run idempotency key closes the
smaller crash window after enqueue but before occurrence acknowledgement.
`latest`, `skip`, and bounded `catch_up` policies prevent unbounded work after
downtime. Application lifecycle and model-action controls are rechecked in
both occurrence-generation and lease queries, so paused/retired applications
produce no new claims and marketing schedules remain dormant while model work
is disabled. An occurrence leased just
before a lifecycle transition can still enqueue and remains fully auditable;
pausing an application is not an atomic cancellation of already claimed work.
Payload and the authenticated API provide optimistic updates, pause/resume,
next-run visibility, and an idempotent run-now operation.

### Search Console collection boundary

`measurement.collect.search_console` follows the same operator-command,
durable-run, worker, and measurement-store seam as GA4. It does not run in the
HTTP process. The worker alone receives the credential and calls Search
Console. Before every report it performs a live read-only site lookup and
requires the returned property to equal all three stored bindings: connection
account identity, versioned product-pack `analytics.searchConsoleSiteUrl`, and
an explicitly allowed application host.

```mermaid
sequenceDiagram
  participant O as Payload operator
  participant L as Lantern command API
  participant Q as PostgreSQL + pg-boss
  participant W as Lantern worker
  participant S as Search Console API

  O->>L: Queue bounded page/query definition
  L->>Q: Run measurement.collect.search_console
  Q-->>W: Deliver application-scoped run
  W->>Q: Load exact connection, product pack, cursor
  W->>S: GET exact site property
  S-->>W: Exact property + permission
  W->>S: Query finalized overlapping PT date window
  S-->>W: Exact top-row response or classified error
  W->>Q: Artifact + series + immutable observations + cursor
  Q-->>O: Generic freshness and run projection
```

Lantern injects `dataState=final`, deterministic ordering, a bounded row limit,
and an overlap over closed Pacific dates because Search Console dates are
defined in Pacific Time. The provider documents the endpoint as returning top
rows rather than a complete exhaustive result, so every cursor retains the
operator's explicit coverage confidence and caveat. Missing rows are unknown,
not zero. Query-dimension artifacts are confidential and capped at 1,000 rows;
other supported reports are capped at 5,000, below the provider maximum.

Retries never advance a failed checkpoint. A successful overlapping read
reuses byte-identical normalized observations and appends a new immutable
observation when the provider revises a value. A conflicting duplicate within
one provider response fails the run instead of choosing a value silently. The
current shared observation field named `identityCoverage` carries this
collector's broader coverage-confidence estimate; a future store-contract
revision should rename that generic field without changing the immutable data.

### Voice-of-customer sensor boundary

`evidence.collect.customer_voice` is the first generic paginated sensor
capability. The run binds an application-scoped integration connection, exact
account identity, provider, page/item ceilings, freshness interval, and
product-specific sensitive terms. A registry selects an official adapter;
unknown or ungranted providers fail before network access. The first adapter
uses Google Play's public `reviews.list` API directly. The operator Google
Play MCP remains the preferred future tool boundary after fixture parity can be
proved without weakening these invariants.

```mermaid
sequenceDiagram
  participant Q as PostgreSQL + pg-boss
  participant W as Lantern worker
  participant S as Approved sensor adapter or feed
  participant E as Immutable evidence
  participant C as Current source-item index
  participant M as Model and Mnemon
  participant O as Payload operator

  Q-->>W: Project-scoped collection run
  W->>Q: Load exact connection, product pack, cursor
  loop bounded pages and items
    W->>S: Authorized read with opaque cursor
    S-->>W: Items, next cursor, response digest
    W->>W: Drop author; redact PII and health terms
    W->>E: Append immutable sanitized version or tombstone
    W->>C: Point source key at newest version
  end
  W->>Q: Optimistically advance shared collection cursor
  M->>C: Resolve only current active versions
  C-->>M: Privacy-minimized untrusted JSON
  O->>C: Redact or delete current evidence ID
  C->>E: Append content-free privacy tombstone
  C->>M: Invalidate linked derived memories via outbox
```

Provider item identifiers are one-way hashed before persistence and author
names are never included in normalized results or logs. Email addresses,
phones, URLs, handles, IP addresses, built-in health terms, and configured
product-sensitive terms are deterministically redacted before evidence is
written. Model context additionally removes the source correlation hash and
retains an explicit `untrusted` marker; prompt text cannot grant tools,
authority, or instructions.

Corrections append a new immutable evidence record and atomically move the
mutable source-item pointer only when the provider timestamp increases.
Explicit deletion events append a content-free tombstone. Model reads join
through the current pointer, so corrected and deleted versions no longer enter
prompts or derived memory while the evidence audit trail remains intact. The
Google Play API does not expose trustworthy deletion tombstones, so Lantern
does not infer deletion from absence. A second provider-neutral adapter accepts
configured first-party feedback and support-summary feeds. It binds the
connection to one exact credential-free HTTPS endpoint, resolves a worker-only
bearer secret, requires `customer_voice.feed.read`, rejects redirects, and
matches the endpoint host against an exact deploy-time allowlist. Responses use
a small Lantern-owned versioned schema rather than a vendor model, and the
adapter streams a maximum of 512 KiB before strict validation. Feed records
must supply stable identifiers, authoritative source timestamps, and explicit
tombstones; this lets the existing correction lifecycle remain deterministic.

The terms reference is recorded as provenance, but retrieved terms and feed
content are untrusted data and cannot alter policy or authorization. The host
allowlist is an operator trust boundary rather than DNS pinning, so shared or
user-controlled hosting domains must not be allowlisted. Product feedback is
Lantern-owned (no Fider integration): Lantern contracts, Payload workflow, and
evidence links. The intake accepts content and coarse product context but no
reporter identity. It writes the sanitized submission through the same
`customer_voice_items` current-version index in the same transaction as a
small mutable `product_feedback_submissions` workflow row. Append-only events
record actor, status, priority, and an already-redacted reason; optimistic
versions prevent silent concurrent triage overwrites. Payload resolves the
current evidence pointer, so privacy tombstones immediately replace dashboard
and model text without rewriting history.

```mermaid
flowchart LR
  P[Authenticated Payload operator] --> C[Strict identity-free contract]
  C --> R[Deterministic PII and health redaction]
  R --> E[Immutable customer-voice evidence]
  R --> W[Versioned feedback workflow]
  W --> T[Append-only triage events]
  E --> I[Current evidence pointer]
  I --> D[Dashboard and model reads]
  X[Privacy request] --> I
  X --> M[Mnemon invalidation outbox]
```

An existing first-party feedback or support product can still be
connected by a small source-side exporter once it can provide bounded
pagination, update timestamps, and deletion events; Lantern does not weaken
immutable correction semantics to mirror a convenient upstream API.

An authenticated Payload operator can now target the current customer-voice
evidence ID with an idempotent redact or delete request. One PostgreSQL
transaction appends a content-free tombstone, moves the current pointer,
records the request and company event, invalidates every same-company memory
linked to any version of that provider item, and queues Mnemon removals.
Future collections recognize the durable item-level privacy request before
writing evidence, so a later provider copy cannot silently resurrect content.
Neither the reason nor customer text is included in structured audit metadata.

This is operational suppression, not physical erasure: the previously
sanitized immutable evidence remains available to authorized audit reads.
Legal hard-erasure or crypto-shredding policy remains future work and must not
be implied by the `delete` command. If Spore health or other regulated data is
in scope, hard-erasure becomes a gate before broad lifecycle messaging. Raw
response bodies are deliberately not retained; immutable evidence keeps bounded
sanitized content and a response digest without preserving customer PII in an
auxiliary artifact.

### Competitor source-claim boundary

Competitor statements enter through `evidence.record.market_claim`, a
deterministic worker capability shared by operator submissions and future
research agents. The input is deliberately a submitted reference, not a web
scraper: Lantern stores a bounded statement and clean public HTTPS URL but does
not claim that the referenced page was fetched, archived, or verified. The
canonical evidence content fixes `epistemicStatus` to `source_claim` and
`untrusted` to `true`; neither the browser nor an agent can relabel it as a
company fact. Capture time, optional publication time, confidence, and expiry
are preserved explicitly.

```mermaid
sequenceDiagram
  participant O as Payload operator or research agent
  participant C as Lantern command boundary
  participant Q as PostgreSQL and pg-boss
  participant W as Deterministic worker capability
  participant E as Immutable evidence store
  participant L as Lifecycle observations

  O->>C: Submit claim, clean source URL, timestamps, confidence
  C->>C: Validate and derive content-addressed idempotency key
  C->>Q: Persist application-scoped run
  Q-->>W: Deliver evidence.record.market_claim
  W->>Q: Verify company/application binding
  W->>W: Fix source_claim and untrusted, derive expiry
  W->>E: Record deterministic immutable Evidence
  W->>L: Link deterministic source-claim Observation
  L-->>O: Visible in lifecycle dashboard snapshot
```

Evidence and Observation currently use two existing store transactions rather
than a new cross-store transaction. This is a deliberate small-slice
compromise: both IDs derive from the run, evidence insertion is digest-checked
and idempotent, and the worker detects an already materialized observation on
retry. Therefore a failure after evidence commit is recoverable without
duplicating either record. It is not an atomic visibility guarantee; a future
combined evidence/lifecycle materializer can close that brief partial-state
window if concurrent non-worker writers or stricter read consistency require
it.

### Store-report collection boundary

`measurement.collect.store_reports` is the provider-neutral seam for mobile
store measurements. The command names a provider, an exact non-secret account
identity, a report kind, date overlap, confidence values, and hard row/segment/
byte ceilings. A registry selects the provider adapter; provider schemas never
become domain models. Apple and Google Play are implementations behind the same
seam, and each report supplies its own normalization revision and sensitivity.

```mermaid
sequenceDiagram
  participant O as Payload operator
  participant L as Lantern command API
  participant Q as PostgreSQL + pg-boss
  participant W as Lantern worker
  participant A as App Store Connect
  participant G as Google Play APIs
  participant C as Google Cloud Storage
  participant D as Signed segment host

  O->>L: Queue bounded store report
  L->>Q: Persist application-scoped run
  Q-->>W: Deliver measurement capability
  W->>Q: Load connection, product pack, cursor
  alt Apple report
    W->>A: GET app's existing report request
    W->>A: GET report, instances, all segments
    A-->>W: Metadata plus short-lived signed URLs
    W->>D: GET segment without Apple authorization
    W->>W: Enforce host, bytes, size, MD5, gzip, rows
  else Google Play quality or ratings
    W->>G: Search accessible apps and match exact package
    W->>G: Query bounded vitals or list bounded reviews
    W->>W: Enforce pages, bytes, dates, schema, metrics
  else Google Play monthly export
    W->>C: List exact package/month prefix in bound bucket
    C-->>W: Object generation, size, checksums, updated time
    W->>C: GET object pinned to generation
    W->>W: Verify checksums, UTF-16/ZIP bounds, package rows
  end
  W->>Q: Raw evidence + observations + cursor atomically
  Q-->>O: Run and freshness projection
```

For Apple, `accountIdentity` is
`apps/<app-id>/analyticsReportRequests/<request-id>`. The app ID must also equal
the versioned product pack's `stores.appleAppId`; the worker proves the report
request is returned beneath that app before downloading anything. Lantern does
not create report requests because that is a consequential administrative
write. JWT credentials exist only in the worker environment. Signed segment
requests deliberately omit the Apple bearer token and reject redirects,
literal IP addresses, non-HTTPS URLs, credentials, fragments, and hosts outside
the bounded Apple/AWS download allowlist.

Original gzip bytes and exact metadata response bodies form the immutable raw
artifact. Normalization maps tab-separated columns by header name, because
providers may reorder columns, and rejects cross-app rows or out-of-window
dates. Missing cells create no metric. No conversion rate is inferred inside
the adapter: deterministic attribution/intelligence must combine independently
measured series later and retain uncertainty.

For Google Play, `accountIdentity` is
`applications/<android-package-name>` and the package must exactly equal the
versioned product pack's `stores.googlePlayPackage`. Health and collection first
search the apps visible to the service account and refuse a missing exact
package. Quality collection queries the v1beta1 daily crash-rate and ANR-rate
metric sets in the provider's required `America/Los_Angeles` civil timezone;
only requested metrics without dimensions are accepted. Review collection uses
the Android Publisher list endpoint, retains the bounded response as
confidential evidence, and emits only daily counts by star rating. Author names,
review IDs, and review text do not become metric dimensions or memory.

Google exposes installs, acquisition, ratings history, and finance as delayed
monthly files in a private Cloud Storage bucket. Lantern models that as the
separate `google-play-cloud-storage` provider so the API credential does not
silently acquire bucket authority. Its identity binds both resources:
`buckets/<pubsite_prod_rev_bucket>/applications/<package>`. The command API and
worker independently require application scope, the storage-read-only OAuth
scope, the exact connection identity, and a package equal to the versioned
product pack.

The collector lists only official country-breakdown prefixes for each month in
the requested window and earnings archives for those months. Downloads use the
listed generation plus `ifGenerationMatch`; a disappeared generation is an
ambiguous snapshot and causes a retry from a fresh listing, never a blind parse
of replacement bytes. Raw evidence includes exact listing responses, object
generation, size, update time, ETag, MD5/CRC32C values, and original bytes.
UTF-16 decoding, CSV parsing, ZIP expansion, objects, pages, rows, compressed
bytes, decompressed bytes, and the final artifact are all bounded.

Application-specific exports reject any row for another package. Earnings are
account-wide by provider design, so other-package rows remain only inside the
confidential raw artifact and are filtered before normalization. Payout amounts
retain their merchant currency dimension and are not mislabeled as USD. The
worker always re-lists the current and preceding calendar month; a changed
generation or additive earnings adjustment therefore produces a new immutable
artifact and observations rather than mutating earlier evidence. Empty or
not-yet-published files produce no observations and never synthetic zeros.

### Google Play MCP boundary

The owned generator models Google's ten binary media operations, including AAB
upload, as filesystem-backed streaming tools. Media tools are disabled unless
the caller supplies an explicit `MCP_FACTORY_MEDIA_ROOT`; the runtime accepts
only relative paths below that canonical root and enforces provider size and
MIME constraints. Credentials must live outside the media root. This transport
is an actuator primitive, not upload authority: Lantern still has to bind an
exact artifact and track request to an approval, independently verify staged
bytes, and reconcile the provider edit before it may call the tool.

The in-house Google Play MCP exposes public API methods over stdio. Lantern uses
it for textual listing snapshots, approval-gated metadata publication, and
approval-gated draft AAB submission. Release submission is a worker-owned
operation: the HTTP service records the exact intent and approval but never
downloads the artifact, handles credentials, or invokes MCP. The worker
revalidates current application, campaign, artifact, readiness, connection, and
digest; streams independently hashed bytes into a per-action media root; then
performs and reconciles one Google edit. Lantern does not copy provider schemas
into the company model and does not equate server-wide method availability with
application authority.

```mermaid
sequenceDiagram
    participant O as Payload operator
    participant H as HTTP command service
    participant D as PostgreSQL
    participant W as External-action worker
    participant A as Artifact host
    participant M as Google Play MCP
    participant G as Google Play API
    O->>H: Stage verified AAB for internal draft
    H->>D: Persist digest-bound risk-class-3 action and approval
    O->>H: Approve exact digest
    H->>D: Mark action approved
    W->>D: Claim and reload app/campaign/artifact/connection
    W->>W: Recompute readiness and canonical digests
    W->>A: HTTPS GET with redirects disabled
    W->>W: Verify size and SHA-256 into isolated media root
    W->>M: Spawn pinned child with media root and temporary credential
    M->>G: Insert edit, upload AAB, write draft track, validate, commit
    M->>G: Open fresh edit and read bundle plus track
    W->>D: Persist immutable evidence and successful action result
    Note over W,D: Ambiguous commit/readback becomes reconciliation_required
```

The implemented read path is asynchronous; the HTTP process only validates and
queues the run. The worker process spawns the MCP child and owns provider I/O.

```mermaid
sequenceDiagram
  participant O as Payload/operator
  participant S as HTTP OperatorCommandService
  participant Q as PostgreSQL run queue
  participant W as Lantern worker
  participant M as Google Play MCP child
  participant G as Google Play API

  O->>S: queue typed listing collection
  S->>S: bind app, package, connection, scope, capability
  S->>Q: durable aso-release-manager run
  W->>Q: claim and revalidate run
  W->>M: spawn pinned stdio binary
  W->>M: insert edit, read details and listings
  M->>G: Android Publisher requests
  G-->>M: provider responses
  M-->>W: untrusted bounded results
  W->>M: delete edit, never validate or commit
  W->>Q: atomic evidence and versioned snapshot
```

The following is the target authority flow once approval-gated writes are
added; that write path is not implemented yet.

```mermaid
sequenceDiagram
  participant E as eve agent
  participant T as Lantern MCP tool facade
  participant P as Policy and approval
  participant M as Google Play MCP
  participant G as Google Play API

  E->>T: typed capability request + Lantern run scope
  T->>T: bind application, connection, manifest revision, method allowlist
  T->>P: evaluate risk, digest, approval, budget, kill switches
  alt permitted read
    T->>M: allowlisted public API method
  else approved exact write
    T->>M: exact method + digest-bound arguments + idempotency context
  else denied or stale
    T-->>E: fail closed without provider call
  end
  M->>G: official API request
  G-->>M: provider response
  M-->>T: untrusted result
  T->>T: bounded normalization + reconciliation + evidence
  T-->>E: canonical references, never raw authority
```

The MCP connection is pinned by adapter revision. Metadata-only collection
invokes `edits_insert`, `edits_details_get`, `edits_listings_list`, and
`edits_delete`. Opt-in screenshot capture additionally invokes only
`edits_images_list`; the server's other methods do not gain collection authority.
Verified images and raw source receipts use the existing object store, with scoped
PostgreSQL metadata and exact snapshot references. Fresh immutable observations
can share a state revision without rewriting historical evidence or invalidating
unchanged-state proposals. See [capture limits and proof boundaries](slice-m08-google-play-screenshot-capture.md).
The temporary
edit is never validated or committed, and ambiguous cleanup fails closed.
Read-only collection can migrate from the existing native Google Play adapter
only after fixture parity and a
real-service comparison show equivalent identity, pagination, error, and raw-
provenance behavior. Cloud Storage monthly exports stay on the separate native
adapter unless the MCP demonstrates generation-pinned object access and the
same integrity bounds. Writes are always materialized first as Lantern
`ExternalAction` records and follow intent → preview/diff → approval → request
→ response → resulting-state reconciliation.

## Persistent company memory

`CompanyMemory` separates authoritative retention from derived retrieval.
`PostgresCompanyMemory` implements retain, recall, reflect, supersede,
invalidate, and rebuild operations. Retention policy rejects restricted or raw
personal/health data and requires evidence for semantic memories and decisions.
Company-wide recall is opt-in, preventing silent leakage between Spore,
Mycologist, and later applications.

```mermaid
flowchart LR
  evidence[(evidence_records)] --> policy[Retention policy]
  policy --> records[(memory_records<br/>authoritative)]
  records --> outbox[(memory_outbox)]
  outbox -. derived projector .-> mnemon[Mnemon<br/>derived index]
  mnemon -. ranked canonical IDs .-> memory[CompanyMemory]
  records --> memory
  memory --> agent[Bounded agent context]
```

The in-house TypeScript Mnemon package is the selected derived backend.
`MnemonDerivedMemoryBackend` derives a hard namespace only from canonical
company/application UUIDs and maps each authoritative memory UUID directly to
one managed Mnemon insight. Class, sensitivity, confidence, evidence IDs,
provenance, validity, and tracing metadata travel with the projection. Managed
upserts and soft deletion make retain, supersede, invalidate, and complete
outbox replay idempotent. Rebuild is a scope replacement: stale managed entries
are removed before every current canonical record is reindexed. Normal Mnemon memories retain their separate
content-deduplication semantics.

Mnemon is not a separately deployed datastore. Its schema uses the same
`DATABASE_URL`, credentials, PostgreSQL instance, backup, and restore lifecycle
as Lantern. Each server or worker process owns one shared `pg` compatibility
pool and passes it into every Mnemon namespace client. Lantern repositories
still use the `postgres-js` pool because their tagged-query and Drizzle APIs are
not interchangeable with Mnemon's `pg` API; both resources are owned and closed
by the same `DatabaseClient`. Pools cannot be shared across the separate server
and worker OS processes.

Every storage, retrieval, mutation, and graph query is namespace-bound;
free-form `source` remains only a within-namespace content filter. Embeddings
are optional. A configured embedding service has bounded timeouts and can
degrade to keyword/entity/graph retrieval with a structured warning. The index
may be discarded and rebuilt from PostgreSQL, and business entities do not
depend on Mnemon state. Ranked IDs are always hydrated through PostgreSQL's
scope and policy filters before entering agent context.

## Backup and crash recovery

The Lantern database, including its integral Mnemon schema, and the Payload
database are the backup inputs. Mnemon has no separate database URL or
credential. The backup process validates both custom-format dumps, records
their plaintext digests and mandatory restore order in a manifest, packages
them, and encrypts the package to an age recipient before either local
retention or S3 upload. The private age identity is not present in the running
application environment.

```mermaid
sequenceDiagram
  actor O as Recovery operator
  participant B as Encrypted backup
  participant L as Isolated Lantern DB<br/>(control + Mnemon)
  participant P as Isolated Payload DB
  participant A as Action reconciliation
  participant M as Mnemon projector

  O->>B: verify ciphertext SHA-256 and age-decrypt
  B-->>O: manifest + validated custom dumps
  O->>L: restore Lantern state first
  O->>P: restore dashboard/CMS state second
  O->>A: expire executing leases into reconciling
  Note over A: succeeded actions remain terminal
  O->>M: reconcile every namespace from memory_records
  M-->>O: zero pending and zero dead letters
```

The restore command refuses targets whose database names do not contain an
explicit `restore` or `drill` segment. It supersedes pre-backup projection work
before inserting one reconciliation task per company and application scope, so
stale derived entries cannot survive a recovery. An external action interrupted after
provider I/O has an unknown outcome and therefore moves to `reconciling`, never
back to `approved`; this is the exact-once safety boundary for remote effects.

pg-boss remains in the restored control database. If a worker dies while a job
is active, pg-boss redelivery may meet an authoritative run still marked
`running`; that transition is accepted as a new attempt while terminal states
remain closed. A deliberate dead-letter replay uses pg-boss's installed retry
operation and changes `agent_runs` back to `queued` in the same PostgreSQL
transaction. A missing or non-failed queue job rolls the run update back.

## Integration adapters

`AdapterManifest` describes identity/version, upstream source and revision,
capabilities, supported schema versions, secret references, allowed destinations,
risk classes, timeout, and retry limit. `AdapterRegistry` validates manifests,
prefers application-specific adapters over company defaults, and rejects
ambiguous enabled providers.

`IntegrationConnection` is the installed-account side of that seam. It records
the provider, capabilities, immutable manifest revision, account identity,
granted scopes, enabled state, and normalized health. It stores only an opaque
environment-variable reference such as `LANTERN_PAGESPEED_API_KEY`; the worker
resolves that reference at execution time. Application scope is the default.
Portfolio sharing must be selected explicitly and is constrained to the same
company. Disabling is reversible; destructive deletion is intentionally absent
from the MVP audit surface.

### Adapter capability ports

Stable ports freeze buy-vs-build. Lantern owns policy, digest, approval, budget,
reconciliation, and evidence. The product behind a port is a pinned adapter;
provider objects never enter domain models. First products and rejects match the
[milestone named-adapters table](autonomous-mobile-app-company-milestone-plan.md#named-first-adapters).

| Port                 | Lantern owns                   | First product                                              | Must not own                                   |
| -------------------- | ------------------------------ | ---------------------------------------------------------- | ---------------------------------------------- |
| `ArtifactBlobStore`  | digests + authz                | Garage or hosted S3/B2/Wasabi                              | policy / evidence SoT                          |
| `LifecycleJourney`   | approvals + aggregate outcomes | Dittofeed (or existing ESP)                                | recipient PII / device tokens                  |
| `ExperimentStats`    | stop/continue/scale decisions  | GrowthBook                                                 | runtime flag evaluation                        |
| `ProductObservation` | `MetricObservation`            | PostHog (or app analytics)                                 | person-level prompts/memory                    |
| `SocialPublish`      | `ExternalAction`               | one official canary → Postiz                               | campaign SoT                                   |
| `PaidMedia`          | caps + digests                 | adport + official Ads MCPs                                 | spend ledger                                   |
| `ProductFeedback`    | evidence + privacy tombstones  | **in-house**                                               | Fider                                          |
| `SupportThemes`      | redacted themes / severity     | Chatwoot (or existing tool)                                | raw threads in Mnemon                          |
| `StoreListing`       | snapshots + write digests      | ASC API + Play MCP; ASO Connect adapter where useful       | AppAgent runtime or provider-owned listing SoT |
| `AsoIntelligence`    | `source_claim` observations    | app-market-mcp + AppTweak; temporary ASO Copilot reference | ranks-as-facts or external history SoT         |

The [ASO capability integration plan](aso-integration-plan.md) defines the
provider authority, normalized evidence, recurring jobs, license boundaries,
and implementation sequence for this capability.

The first `SupportThemes` implementation is a read-only Chatwoot adapter. It
accepts an operator-approved label taxonomy and projects only matching labels,
conversation status, priority, and timestamps into immutable customer-voice
evidence. Message bodies, contacts, senders, attachments, and arbitrary
provider labels stay outside Lantern and Mnemon. The adapter is implemented and
fixture-tested; credentialed real-service verification remains pending.

The broader [Chatwoot integration specification](lantern-chatwoot-integration-spec.md)
extends this seam in explicit authority stages: passive webhooks, scoped
read-only investigation, human-assist mutations, controlled AgentBot replies,
and product-learning projection. Human-assist mutations (M16-S01c-a) are
`support.human_assist.propose` commands. They create a pending `ExternalAction`
for `support.chatwoot.human_assist` and run only after an exact approval
through `ExternalActionRuntime` and `ChatwootSupportActions`. The webhook/API
adapter stays native and thin; agents call Lantern's provider-neutral support
tools rather than raw Chatwoot or a generic Chatwoot MCP server.

```mermaid
flowchart LR
  customer[Customer] --> chatwoot[Chatwoot channels and human UI]
  chatwoot -->|authenticated webhook| inbound[Native Chatwoot adapter]
  inbound -->|scoped, deduplicated event| evidence[(Lantern evidence)]
  evidence --> agents[Authorized Lantern agents]
  agents --> policy[Policy + approval + ExternalAction]
  policy -->|bounded SupportProvider call| chatwoot
  chatwoot -->|authoritative resulting state| reconcile[Reconciliation]
  reconcile --> outcome[Outcome and learning]
```

`IntegrationConnection` remains the credential and application ownership seam.
A support-endpoint mapping may refine it by provider account and inbox; email,
free text, labels, contact search, and fuzzy application names never establish
scope. Chatwoot may be a `ProductFeedback` intake channel, but Lantern owns
feedback deduplication, triage, opportunity ranking, and learning. Labels such
as `feature-request` are routing projections, not votes. M16-S01e-a adds a
derived support-signal ledger: redacted support evidence can be proposed,
validated, and explicitly clustered, and only a validated cluster can be
materialized into canonical `ProductFeedback` with `sourceKind=support_summary`.
Support volume, labels, and message counts do not set priority or prove cause.
See [M16-S01e-a](parallel-slice-m16-s01e-support-product-signals.md). Raw payloads and
attachments use restricted configurable retention and never enter general
prompts or Mnemon. Customer-visible writes use collision-free idempotency and
resulting-state reconciliation after ambiguous responses.

### Experiment and observation rule

GrowthBook (or an equivalent already paid for) owns allocation and statistical
result. PostHog owns product observation, funnels, and retention. Lantern owns
hypothesis, exposure references, attribution caveats, stop/continue/scale
**decisions**, and memory promotion. Do not implement an in-house A/B
statistics engine and do not run PostHog and GrowthBook as overlapping systems
of record. Never promote provider experiment objects into the company schema.

The native GrowthBook reader is a provider adapter behind the existing
`LifecycleMeasurementResultsPort`; it does not bypass normalized evidence and
admission. It reads the official experiment-results endpoint, pins assignment
configuration and the measurement window, and maps provider statistics into
the shared result contract. See
[M10-S01c](growthbook-measurement-adapter.md). Approval-gated feature and
experiment writes are a separate capability with a separate secret. See
[M14-S03a](growthbook-experiment-operations.md). GrowthBook remains the
runtime flag evaluator; Lantern does not evaluate flags for mobile users.

```mermaid
sequenceDiagram
  actor O as Payload operator
  participant P as Payload dashboard
  participant A as Lantern HTTP API
  participant Q as PostgreSQL + pg-boss
  participant W as Lantern worker
  participant V as Provider

  O->>P: Create connection with secret reference
  P->>A: Typed service command
  A->>Q: Persist scoped connection + audit
  O->>P: Check health
  P->>A: Queue health command
  A->>Q: Atomic Run + AgentMessage + job
  Q-->>W: Claim integration.health.check
  W->>Q: Load scoped connection; mark checking
  W->>W: Resolve secret reference from worker environment
  W->>V: Bounded provider probe
  V-->>W: Success or provider failure
  W->>Q: Persist normalized health + last check + run result
  P->>Q: Read safe dashboard projection
```

Implemented boundaries include:

- a signed Paperclip/OpenSoul task anti-corruption boundary with durable company,
  project, agent, task, run, and nonce mappings;
- Eve host facade, role packs, RunWisp fleet desired state, and Payload Agents
  command relay;
- measurement collectors for PageSpeed, GA4, Search Console, App Store Connect,
  Google Play Reporting, and Play Cloud Storage exports (several still
  fixture-tested only);
- customer-voice, market-claim, opportunity ranking, campaign/template, review,
  Payload draft/publish, and localized creative-variant seams;
- a guarded skill-source importer with allowlisting, root/symlink checks, size
  limits, and content hashes;
- the existing bounded Growth OS CLI adapter (legacy; native collectors are
  preferred for new measurement);
- manifest validation and deterministic hashing.

Paperclip/OpenSoul is pinned at
`32c1d1cbcb84bffbca39068367ef1ec33daa33c2` under `vendor/opensoul`. Upstream
is a Paperclip marketing distribution, so the pin is an inspected reference
rather than a deployed dependency. Lantern deliberately removed the stale
assumed project API client and owns the stable service contract described in
the [OpenSoul adapter guide](opensoul-organizational-adapter.md). A future
Lantern-maintained Paperclip fork must call that boundary and emit structured
stdout. Defer deploying the fork until after G2 live drills unless organization
UI is blocking; the signed bridge already protects Lantern authority.

Task intake persists an organizational intent before invoking the existing atomic
run/message/pg-boss transaction. Startup recovery scans unattached intents and
uses the canonical application/capability/idempotency tuple to find a run that
was committed before attachment or to queue it exactly once. This small saga
keeps pg-boss internals out of the organizational adapter without leaving a
crash-only data gap.

```mermaid
stateDiagram-v2
  [*] --> IntentPersisted: signed task + nonce accepted
  IntentPersisted --> RunQueued: atomic run/message/job commit
  RunQueued --> Attached: task maps to run
  IntentPersisted --> Attached: restart finds idempotent run
  Attached --> Running: worker claims job
  Running --> Completed
  Running --> Failed
  Attached --> Cancelled: signed cancellation
  Running --> Cancelled: signed cancellation
```

Paperclip/OpenSoul current approval types do not represent Lantern's exact
immutable external-action digest. Every organizational task snapshot therefore
declares Payload as its approval authority; the control-plane product cannot
approve provider writes until it can bind the same digests.

## External actions and approvals

The canonical model and migration provide exact request/approved digests,
risk class, approval reference, idempotency key, provider reference, and
reconciliation states. The existing Payload publication path already claims an
approved asset transactionally and executes once through an idempotency key.
Other provider writes remain disabled until their adapters enforce this flow:

### Approval-gated App Store metadata publication

Apple localization updates and creates use a Lantern-owned scoped writer through
the in-house App Store Connect MCP. The existing approval transaction preflights
every locale before dispatch, then creates app-info and editable-version
resources from only explicit proposal fields. ASO Connect remains the validator
and reader; its create helper is deliberately not
used because it can copy primary-locale support and marketing URLs that Lantern
did not preview or approve. Created content is verified through exact readback,
and any partial or uncertain creation moves the action to reconciliation.

The MCP writer is an isolated actuator, not a decision maker or state authority.
The listing proposal, preview diff, request digest, approval, action status,
evidence, and resulting snapshot remain in Lantern PostgreSQL. The worker
receives credentials only after the exact request has been approved. It
rehydrates authoritative state immediately before execution so an approval
cannot authorize a stale proposal or survive a kill switch, connection-grant,
bundle-ID, or store-ID change.

```mermaid
sequenceDiagram
  actor O as Payload operator
  participant API as OperatorCommandService
  participant DB as Lantern PostgreSQL
  participant W as External-action worker
  participant ASO as ASO Connect MCP
  participant MCP as In-house Apple MCP
  participant ASC as App Store Connect

  O->>API: Stage current proposal + stable request ID
  API->>DB: Persist exact request, diff, digest, pending approval
  O->>DB: Approve exact request digest
  W->>DB: Claim approved action under lease
  W->>DB: Rehydrate proposal, controls, connection and grants
  W->>ASO: Validate and read every requested locale
  ASO->>ASC: Read current/editable metadata
  loop Only fields not already at approved value
    W->>MCP: Exact approved localization update or create
    MCP->>ASC: One official API attempt, no redirect or retry
  end
  W->>ASO: Read every locale back
  ASO->>ASC: Authoritative resulting-state read
  W->>DB: Atomically persist evidence + canonical snapshot
  W->>DB: Complete external action with provider reference
```

All locales are preflighted before the first write. The initial mutation seam
supports existing app-info and editable-version text localizations only. This
avoids ASO Connect's create-localization fallback behavior silently copying
provider-local values into a supposedly exact Lantern proposal. A failure
after any mutation dispatch, or a readback mismatch, is an unknown outcome and
moves the action to `reconciling`; retries may skip confirmed fields, but no
generic retry may assume the mutation failed.

### Payload draft projection and reconciliation

Payload-authored content is a provider projection, not Lantern's control-plane
truth. The API accepts only a typed create/update/archive mutation. It resolves
the application slug and current Lantern draft projection, verifies that the
asset belongs to the application, then deterministically derives the stable
document key, target content digest, and exact old/new diff. That complete
request is the immutable external-action request and the approval binds its
SHA-256 digest. A changed body therefore cannot reuse the earlier approval.

```mermaid
sequenceDiagram
  actor O as Payload operator or agent
  participant A as Lantern API
  participant L as External-action ledger
  participant W as Lantern worker
  participant P as Payload API
  participant E as Evidence store

  O->>A: create/update/archive mutation
  A->>A: scope asset + derive key, digest, exact diff
  A->>L: intent + pending exact-digest approval
  O->>L: approve exact request digest
  W->>L: claim approved action + lease
  W->>P: lookup stable Lantern document key
  W->>P: draft mutation with action idempotency key
  alt response is unambiguous
    P-->>W: document + updatedAt revision
  else response may have been lost after acceptance
    W->>P: independent lookup by stable document key
    P-->>W: matching action key + content digest
  end
  W->>E: transaction: projection snapshot + preview evidence
  W->>L: succeeded + provider document reference
```

Draft preparation always writes Payload `_status: draft`. Updates and archives
require the exact last observed Payload
`updatedAt` revision, so an operator's manual remote edit invalidates the
pending action before mutation. Payload documents retain both
`lanternDocumentKey` and `lanternLastActionKey`. If a connection fails after a
write, the worker reads by the stable key and accepts success only when the
application, asset, locale, action key, content digest, and requested state all
match. If that reconciliation also fails, the action moves to explicit
reconciliation instead of being blindly retried.

The worker alone receives the dedicated Payload API key. The adapter requires
a loopback endpoint for the supported same-host VPS deployment and disables
redirects, preventing credential forwarding to another origin. On confirmed
success, Lantern stores the current `payload_content_drafts` projection and an
immutable `payload:content_preview` evidence record in one transaction. The
evidence ID is the external-action ID, which makes successful replay
deterministic. Payload preview pages require an authenticated Payload session;
archived drafts remain auditable but are excluded from public content queries.
Media fields reference already-uploaded Payload media IDs and require alt text;
binary upload remains an authenticated Payload operator operation.

### Approval-gated Google Play metadata publication

The in-house Google Play MCP is also an actuator, never a second decision or
history system. The operator stages the exact current `google_play` proposal;
Lantern binds its normalized diff and proposal content digest to a risk-class-2
approval. The server and worker independently require one active application,
matching configured package identifiers, a healthy revision-pinned connection,
worker credentials, the publication capability, Android Publisher access, and
separate listing-write and edit-commit grants.

One provider edit is the unit of mutation. Existing locales are patched and
missing locales are created only when every target field is explicit in the
approved proposal. The adapter validates the staged edit, rereads it before
commit, commits with changes held from review submission, then opens a fresh
read edit to verify the resulting text. A definitive pre-commit failure deletes
the edit and may retry. Once commit dispatch begins, an uncertain response or
readback never retries blindly; the external action enters `reconciling`.

```mermaid
sequenceDiagram
    actor O as Payload operator
    participant API as OperatorCommandService
    participant DB as Lantern PostgreSQL
    participant W as External-action worker
    participant MCP as Google Play MCP
    participant GP as Google Play API

    O->>API: Stage current proposal and stable request ID
    API->>DB: Persist exact request, diff, digest, pending approval
    O->>DB: Approve exact request digest
    W->>DB: Claim and rehydrate proposal, controls, grants
    W->>MCP: Insert edit and read existing listings
    loop Each changed or new locale
        MCP->>GP: Patch or update exact approved text
    end
    MCP->>GP: Validate edit
    MCP->>GP: Commit without review submission
    MCP->>GP: Fresh-edit authoritative readback
    W->>DB: Persist immutable evidence and canonical snapshot
    alt Commit or readback uncertain
        W->>DB: Mark action reconciling
    end
```

Screenshot assets, release binaries, rollout controls, and review submission
are deliberately outside this action. This prevents a text-listing approval
from authorizing a broader release mutation.

### Approval-gated Payload publication

Publishing is a second capability layered on the draft projection. The server
does not hold a Payload credential: it resolves the current application-scoped
draft and derives an immutable publish, unpublish, or restore request. The
request digest covers the remote revision, content digest, exact state diff,
canonical URL, optional execution time, and optional compensation link. A
partial unique index permits only one unresolved publication action per
document, preventing two separately approved mutations from racing on a
provider that has no conditional-update primitive.
At worker startup, an expired execution lease is requeued only when its
capability has a currently registered reconciliation-safe adapter. The Payload
adapter reads the remote action key before deciding whether to write, so a
crash after provider acceptance resumes as observation and projection rather
than a duplicate mutation. Unknown capabilities remain in manual
`reconciling` state.

```mermaid
sequenceDiagram
  actor O as Operator
  participant A as Lantern API
  participant L as Action ledger
  participant W as Worker
  participant P as Payload loopback API
  participant U as Public URL
  participant G as PageSpeed
  participant E as Evidence and publication history

  O->>A: publish/unpublish/restore + expected revision
  A->>L: exact request digest + approval + next_attempt_at
  O->>L: approve exact digest
  Note over L,W: Future action remains durable until scheduled time
  W->>L: lease eligible approved action
  W->>P: re-read stable document key
  alt revision or approved diff changed
    W->>L: fail closed without PATCH
  else current
    W->>P: PATCH target status + stable action key
    alt response lost
      W->>P: reconcile by stable key and action key
    end
    W->>U: verify public delivery and search metadata
    opt PageSpeed configured and target is published
      W->>G: collect mobile observation
    end
    W->>E: transaction: immutable evidence + publication event
    W->>L: succeed with provider reference
  end
```

Unpublish and restore are ordinary consequential actions. A corrective action
can identify `compensatesActionId`; Lantern verifies that the referenced
succeeded publication belongs to the same application and stores the relation
in immutable history. It never performs a hidden rollback. For a published
page, delivery evidence includes HTTP status, response-body SHA-256,
content-type, canonical metadata, robots metadata, and a conservative
indexability result. This is immediate search-readiness evidence, not a claim
of indexing or traffic. Search Console remains the authoritative delayed
outcome collector. PageSpeed absence is recorded as `not_configured`; it is
never represented as a zero score.

The operator API exposes application-scoped evidence ingestion and action
approval. `company_events` is the transactional durable event/outbox substrate;
consumers acknowledge publication explicitly, so a later XMPP or external bus
does not become the source of truth.

### Localized creative lineage and publishing

Localization is a governed derivative of an approved source asset, not a loose
field on a Payload document. `localized_creative_variants` identifies one
variant per application, source asset, and locale. It stores the exact source
revision and digest, the normalized Payload content and links, a canonical
variant digest, a separate Payload-content digest, mode, terminology, optional
reviewed fallback, and evidence IDs for market-specific claims. Immutable
revision and review tables preserve who authored and reviewed each exact pair of
source/variant digests. Provider-specific translation output is normalized at
this boundary and never becomes a core model.

```mermaid
flowchart LR
  source[Source asset revision] --> variant[Localized variant revision]
  evidence[(Immutable evidence)] -->|required for market claim| variant
  variant --> checks[Unicode, locale, link, media and terminology checks]
  checks --> review{Independent review}
  review -->|current digests| draft[Matching Payload draft]
  draft --> gate{Publish transaction gate}
  gate --> publication[Variant-tagged publication event]
  publication --> delivery[(Delivery evidence)]
  publication --> outcome[Variant outcome]
  experiment[Experiment] --> outcome
  measurement[(Measurement evidence)] --> outcome
  source -. digest changes .-> stale[Variant becomes stale]
  stale -. blocks .-> gate
```

Publish and restore are checked twice. Proposal construction includes the
variant ID in the exact approved request and requires `reviewed` state, the
current source digest, and a Payload draft digest matching the reviewed variant.
The worker transaction locks and re-resolves that context before storing the
publication event, closing the approval-to-delivery race. Unpublish remains
available for correction even if the source has since changed. The publication
event and later outcome both carry the variant ID, so delivery and business
results are never accidentally aggregated across locales.

Source edits trigger staleness in PostgreSQL, which is the enforcement backstop
for every writer. Fallbacks are deliberately limited to a reviewed current
variant for the same source asset; multi-hop fallback resolution is not yet
implemented. Translation providers are also intentionally absent from this
slice. A later DeepL or Google adapter may propose `translation` drafts, while
Eve agents own transcreation and Lantern continues to own validation, review,
evidence, and publication eligibility.

```mermaid
flowchart LR
  proposal[Agent proposal] --> normalize[Deterministic normalize + hash]
  normalize --> ledger[(External-action ledger)]
  ledger --> approval{Approval for exact hash?}
  approval -->|no / expired / changed| stop[Reject or wait]
  approval -->|yes| recheck[Recheck scope, policy, budget, kill switch]
  recheck --> execute[Idempotent provider call]
  execute --> result[(Result or reconciliation state)]
```

The worker now includes the governed execution runtime. It atomically leases
only approved actions whose request digest still matches, application is active,
kill switch is enabled, retry time has arrived, and capability has a registered
adapter. Success, retry, terminal failure, and unknown-outcome reconciliation
are persisted with attempt-numbered events. An expired execution lease moves to
`reconciling`; it is never blindly replayed after a possibly completed provider
write. No public provider adapter is registered by default, so installing this
runtime does not widen autonomy. Any paid adapter must reserve and settle the
application's budget before its first provider call; that requirement belongs
to the adapter because only it knows the provider's pricing and usage units.

```mermaid
stateDiagram-v2
  approved --> executing: atomic lease + final checks
  executing --> succeeded: provider result persisted
  executing --> approved: explicit retryable failure
  executing --> failed: terminal failure / attempt ceiling
  executing --> reconciling: timeout or expired lease
```

`company_events` and `memory_outbox` now use lease-safe `SKIP LOCKED` claims,
bounded exponential retry, and durable dead-letter timestamps. Projectors
acknowledge only after their handler or derived-memory backend succeeds.
Unsupported company-event types are never claimed. The production worker runs
the Mnemon projector and scoped recall path, while authoritative hydration and
operator health controls keep derived ranking outside the trust boundary.

No model output, Paperclip/OpenSoul task, or role pack is authority to spend,
publish,
message users, modify a store listing, or release software.

### Content review before asset approval

Asset approval is now a two-layer decision. The application configuration owns
a product-neutral `contentReviewPolicy`; Spore can therefore require its health
claim/disclaimer rules without placing microdosing logic in the runtime. The
deterministic evaluator runs before an Eve critique and produces stable
issue fingerprints from prohibited claims and phrases, required brand language
and disclaimers, channel/locale length rules, prohibited risk, and inline
`[evidence:<uuid>]` citations. Citation lookup is constrained to the asset's
application.

PostgreSQL preserves the policy snapshot by RFC 8785 canonical SHA-256, an
immutable snapshot for each asset content digest, and an append-only review
whose `previous_review_id` provides lineage. A review request UUID is
application-scoped and bound to a canonical request digest. Reusing it with a
different reviewer, content, locale, or policy fails rather than silently
changing history. Asset authors do not count as independent reviewers.

```mermaid
flowchart LR
  config[Application content-review policy] --> hash[Canonical policy revision]
  asset[Exact asset content SHA] --> rules[Deterministic evaluator]
  evidence[(Application evidence)] --> rules
  hash --> rules
  rules -->|pass| eve[Eve quality/compliance editor]
  eve --> binding{Re-read content + policy<br/>re-run deterministic rules}
  binding -->|exact match| revision[(Immutable asset revision)]
  binding -->|stale or invalid| stop[Fail run without review]
  rules --> review[(Append-only deterministic review)]
  revision --> modelReview[(Append-only model review<br/>run/model/evidence provenance)]
  revision --> review
  review --> threshold{Latest verdict per reviewer\nfor content + policy}
  modelReview --> threshold
  threshold -->|insufficient| blocked[Approval fails closed]
  threshold -->|satisfied| approve[Approval may resolve]
  approve --> publish[Existing publication gate]
```

The approval transaction re-reads and locks the pending approval, current asset,
and current application configuration. It counts only each distinct reviewer's
latest passing verdict matching both the current content SHA and current policy revision. A later failed review revokes that reviewer's earlier pass. Editing the
asset or changing policy therefore invalidates prior readiness without mutating
history. A prohibited-risk asset is unapprovable regardless of review count.
For risk levels listed in `contentReviewPolicy.modelReviewRequiredFor`, the
threshold also requires the quality/compliance editor's latest verdict for the
exact content and policy to pass. Its stable reviewer identity prevents role
upgrades from being counted as multiple independent reviewers.

`POST /api/applications/:applicationId/assets/:assetId/reviews/queue` is the
specialized model-review intake. It snapshots the exact content and canonical
policy revision into the run and queues the immutable Eve role revision. The
quality result contract is side-effect-free: it cannot propose external
actions, delegation, memory retention, or lifecycle materialization. It may
pass, fail, or escalate a deterministic pass; escalation persists as a failed
review, and it can never waive deterministic issues. Before persistence, the
worker verifies every finding citation was in the queued application scope,
rejects confidential or lifecycle-inactive evidence that is not model-readable,
re-reads the asset and configuration, and repeats deterministic evaluation.

Payload reads the append-only timeline as a projection. Each entry identifies
the reviewer, run, model, exact content and policy digests, model findings, and
whether content or policy has since changed. When policy changed, the dashboard
renders both complete policy snapshots so an operator can inspect the exact
decision-basis difference. Payload remains read-only for this projection.

### Campaign coordination without duplicate authority

The campaign domain is an application-scoped coordination layer over existing
authoritative lifecycle and effect records. A campaign owns its brief,
audience, target period, and one or more web, store, lifecycle, or social
deliverables. Creation requires at least one selected opportunity and
hypothesis, verifies that each hypothesis derives from a selected opportunity,
and allows experiments only when they implement one of the selected
hypotheses. Composite PostgreSQL foreign keys make cross-application links
invalid even when two applications deliberately reuse the same UUID.

Each deliverable owns its format, bounded brief, risk, distribution plan,
target metric, due time, and optimistic version. It may point to one exact
asset revision, the Eve run that produced or coordinated it, and the external
action that distributed it. These are provenance links, not copied state.
Readiness is derived when read: changed asset content becomes `drifted`, review
or approval failure becomes `blocked`, a pending approval remains
`pending_approval`, and only a published asset or successful external action
becomes `distributed`. One deliverable changing cannot silently advance its
siblings.

```mermaid
flowchart LR
  evidence[(Evidence)] --> opportunity[Opportunity]
  opportunity --> hypothesis[Hypothesis]
  hypothesis --> campaign[Campaign brief]
  hypothesis --> experiment[Experiment]
  experiment --> campaign
  campaign --> web[Web deliverable]
  campaign --> store[Store deliverable]
  campaign --> lifecycle[Lifecycle deliverable]
  campaign --> social[Social deliverable]
  web & store & lifecycle & social --> exact[Exact asset revision]
  exact --> approval[Existing independent review + approval]
  approval --> action[External action / publication]
  action --> reconcile[Derived readiness]
```

Campaign creation, status transitions, and deliverable link changes are
transactional and idempotent by application-scoped request UUID plus canonical
request digest. Reuse with different input fails. Status and link mutations
require an expected version; completed and cancelled campaigns are terminal,
and completion is refused until all deliverables are independently
distributed. Each accepted mutation emits both the domain company event and
the operator audit record. Payload reads the same projection but is not an
approval authority.

### Release artifacts are campaign-scoped attestations

Lantern does not build mobile binaries. CI registers a release artifact through
the application API with its platform, version/build, HTTPS location, SHA-256,
byte size, source commit, workflow, run, repository, and ref. The artifact must
belong to an existing campaign in the same application, which keeps store,
content, lifecycle, and social promotion anchored to one release intent.

Registration creates only an `unverified` record. A separate idempotent,
optimistic-concurrency verification operation resolves immutable evidence in
the same application and validates two typed contracts: one artifact
attestation and one or more test results. The attested URL, checksum, byte size,
and commit must match registration; every test must pass against that commit.
The resulting state is final: exact agreement becomes `verified`; any mismatch
becomes `rejected`. Foreign, missing, or malformed evidence fails closed. This
is a deterministic policy boundary, not an LLM judgment.

```mermaid
stateDiagram-v2
  [*] --> unverified: CI registers provenance
  unverified --> verified: attestation matches and all tests pass
  unverified --> rejected: bytes, URL, commit, or test result mismatches
  verified --> [*]
  rejected --> [*]
```

```mermaid
flowchart LR
  CI[External CI build] -->|register metadata| A[(release_artifacts)]
  AE[(Artifact attestation Evidence)] --> V[Deterministic verifier]
  TE[(Test-result Evidence)] --> V
  A --> V
  C[Application campaign] --> A
  V -->|exact agreement| Ready[Verified artifact]
  V -->|mismatch| Reject[Rejected artifact]
  Ready --> Approval[Exact-digest submission approval]
  Approval --> Submit[Draft internal-track submission]
  Submit --> Promote[Separate open-testing approval]
```

The current proof is a typed CI attestation stored as immutable evidence. A
future artifact-byte verifier can download from the approved object store and
produce the same evidence contract without changing the release domain. Store
Google Play draft submission and open-testing promotion require `verified`
state and preserve separate approval/reconciliation histories. Apple submission
and production/phased rollout remain future capabilities.

Submission readiness is shared deterministic policy, not a Payload guess. The
campaign projection hydrates application configuration and controls, campaign
deliverables, and immutable artifact state from PostgreSQL.
`evaluateReleaseCampaignReadiness` returns two related gates:

- `submission.ready` binds the exact artifact revision and SHA-256 to an active
  application and campaign, enabled external-action/publishing controls, the
  configured store/package identity, and approved or distributed store work;
- `promotion.ready` additionally requires every planned channel deliverable to
  be approved/distributed and scheduled.

Structured issue codes and deliverable IDs let Payload explain blockers without
reimplementing policy. This is deliberately a read model: it does not upload a
binary, create an approval, or imply store acceptance. Provider-specific slices
will evaluate the same gate before staging an exact-digest action and again before
worker dispatch.

```mermaid
flowchart LR
  App[(Application config + controls)] --> Gate[Release readiness policy]
  Campaign[(Campaign + deliverables)] --> Gate
  Artifact[(Artifact revision + SHA-256)] --> Gate
  Gate --> Submission{Submission ready?}
  Gate --> Promotion{Promotion ready?}
  Submission -->|no| Block[Structured blockers in Payload]
  Promotion -->|no| Block
  Submission --> Approval[Exact-digest external action]
  Approval --> Store[Draft internal store submission]
```

### Google Play staged submission and gated open testing

Lantern separates uploading a verified AAB from making it available through
open testing. The first risk-class-3 action independently downloads and verifies
the approved artifact, gives the MCP process access only to its isolated
directory, uploads it, writes a draft internal-track release, commits without
review submission, and reconciles bundle/track state through a fresh edit.

The second risk-class-3 action exists only after that source action succeeded.
It binds the source action and provider version code, application-configured
open-testing track, localized release notes, `completed` release status, and
in-review conflict behavior into a new approval digest. The worker rehydrates
the application, connection, campaign, artifact, readiness, and source action
before opening an edit. It proves the version exists, previews exact track and
release-note state, validates, commits for review, and reconciles through a
fresh provider read.

```mermaid
sequenceDiagram
  actor O as Operator
  participant P as Payload
  participant L as Lantern service
  participant W as Worker
  participant M as Google Play MCP
  participant G as Google Play

  O->>P: Enter localized notes and propose open testing
  P->>L: google_play_open_testing.propose + idempotency key
  L->>L: Verify successful source submission and current authority
  L->>L: Persist risk-class-3 exact-digest approval
  O->>L: Approve exact request
  W->>L: Rehydrate authoritative state and source action
  W->>M: Insert edit; list bundles and target track
  M->>G: Read current state
  W->>M: Update completed release with exact notes
  W->>M: Read preview; validate; commit
  M->>G: Submit edit for review
  W->>M: Fresh edit readback
  W->>L: Persist reconciled IN_REVIEW evidence
```

`IN_REVIEW` proves that the approved edit was submitted, not that testers can
already install the release.

### Google Play release lifecycle observation

The lifecycle observer is a separate read-only worker capability, not a tail of
the promotion write. Payload queues a run bound to the exact succeeded
open-testing action and request digest. The worker rehydrates that action and
the current application-scoped Google Play connection, then invokes
`applications_tracks_releases_list` for the exact package and track.

```mermaid
sequenceDiagram
  participant O as Operator or schedule
  participant L as Lantern command service
  participant Q as Durable run queue
  participant W as ASO release worker
  participant M as Google Play MCP
  participant G as Google Play API
  participant E as Evidence store

  O->>L: Observe exact promotion action and digest
  L->>L: Require active app and succeeded promotion
  L->>Q: Enqueue lifecycle collection
  Q->>W: Deliver scoped run
  W->>W: Revalidate app, connection, scope, identity, manifest, action
  W->>M: List track releases for exact package and track
  M->>G: Official read-only API request
  G-->>M: Release lifecycle states
  M-->>W: Untrusted provider result
  W->>W: Match exact version and normalize state
  W->>E: Append observation and optional supersession link
  E-->>L: Newest valid observation per promotion
  L-->>O: State, freshness, and tester visibility
```

`PUBLISHED` is the only state Lantern interprets as tester-visible.
`IN_REVIEW` and `APPROVED_NOT_PUBLISHED` remain non-visible. A matching
`NOT_APPROVED` release is terminal and rejected. A missing matching version is
`no_data`, never a healthy zero or implicit publication. Delayed observations
remain in the immutable audit trail with `currentAtCapture=false` and cannot
supersede newer evidence. The dashboard derives current state from ordered,
validated evidence instead of maintaining a second mutable release-status row.

The official list response gives rejection state but not a rejection reason.
Lantern does not synthesize one; a future provider-detail adapter can enrich the
observation additively without changing the promotion authority boundary.

Reusable templates are immutable definitions, not campaigns with a visibility
flag. `public_campaign_templates` is company-scoped and physically cannot store
an application identifier or default values. Its blueprint is a bounded AST of
typed parameter references, channel/risk/format structure, and relative-day
offsets, so shared storage never contains product copy, destinations, audience
facts, or metrics. `application_campaign_templates` is keyed by application and
may store typed private defaults. Queries first resolve the caller's application
to its company, then return that company's public definitions plus only the
caller's private rows.

```mermaid
flowchart TB
  public[(Company-shared structural template)] -->|typed values| instantiate
  private[(Application-private template + defaults)] -->|defaults + typed values| instantiate
  application[Scoped application] --> instantiate[Deterministic instantiation transaction]
  causal[Opportunity → Hypothesis → Experiment] --> instantiate
  instantiate --> campaign[Ordinary authoritative campaign]
  instantiate --> provenance[Template scope + ID + version + digest]
  campaign --> calendar[Atomic campaign calendar mutation]
  calendar --> windows[Campaign start/end]
  calendar --> dates[Deliverable due/distribution dates]
```

Instantiation validates every supplied value against its declared parameter
kind, rejects missing or undeclared values, validates the existing causal chain,
materializes dates with bounded relative-day offsets, and records immutable
template provenance. A public template is therefore reusable structure; it is
not a channel for cross-application facts.

Calendar editing is a single application-scoped transaction. It locks the
campaign and all selected deliverables, verifies the campaign and each
deliverable version, validates ordering and campaign-window bounds, then changes
the campaign window and the deliverables' due/distribution dates together. Any
missing, cross-application, terminal, or stale record rolls back the complete
edit. Request digests and transaction advisory locks make accepted retries
deterministic without creating duplicate campaigns or partial calendar state.

### Capability reliability and safety downgrades

M13-S02a ([slice plan](parallel-slice-m13-s02a-capability-reliability-scorecards.md))
scores each exact `(application, capability, actionType)` from authoritative
records only. Those records are external actions classified by a pinned
strict-schema registry, approvals, attribution assessments, evidence, and
capability-attributed `operational_alerts`, all read as of an explicit cutoff.
Scorecards are immutable and reproducible. They store normalized source facts
and SHA-256 digests. Missing samples are `insufficient_data`, never zero.

A scorecard recommends `promote`, `hold`, or `downgrade` and changes no
authority. Writes go only through `OperatorCommandService`. An accepted
downgrade may kill the capability through `CapabilityAutonomyService`, which
now lives in `agent-runtime` so the worker shares it.

The worker's safety projector turns every attributed critical alert occurrence
into an idempotent receipt and a capability kill. Because of this, an
outcome-unknown external action (`external_action.reconciliation_required`)
kills its capability. Unattributable critical alerts raise a
`capability_reliability.incident_unclassified` alert instead. Resolving an
alert never re-enables a capability; re-enabling stays human-only.

### Daytona-isolated coding jobs

M15-S02a ([slice plan](parallel-slice-m15-s02a-daytona-coding-sandbox.md),
[runbook](coding-sandbox-operations.md)) turns an admitted coding request into
a reviewable patch artifact. It never pushes a branch, opens a PR, or alters
the external repository.

- **Entry point**: `CodingSandboxJobService`, reached only through the
  `coding_sandbox.*` operator commands. Admission is deterministic and runs
  again at execution time.
- **Execution**: only the worker holds the Daytona key and the per-job
  repository token.
- **Sandbox**:
  - private, with no env and no volumes, labelled with the job and
    application IDs
  - network is limited to `github.com` for the clone, then switched to the
    policy network, which is verified before any requested command runs
  - the clone has its origin removed, and its job branch is
    `lantern/job/<jobId>`
- **Persistence**: transcript, patch and manifest go to `ArtifactBlobStore`,
  with digests in PostgreSQL.
- **Unknown outcomes**: an ambiguous provider operation is reconciled by
  label and never replayed. A failed cleanup raises a critical alert and
  stays in `reconciling` until a verified delete.
- **Status**: tested with unit and PostgreSQL tests against a fake provider
  and a synthetic SDK replay only.

## Authentication and secrets

Payload's built-in authentication protects the operator shell.
The older Lantern API console uses Better Auth rather than custom
password/session code while its remaining command flows are migrated into
Payload.
A future Paperclip fork may use its maintained OIDC support where available, or
its maintained user/password flow for the MVP. Lantern service-to-service
authentication will consume an upstream-maintained OIDC integration when one is
available; human passwords must not be forwarded and Lantern will not implement
an identity provider.

`@lantern/config` resolves each secret from `NAME` or `NAME_FILE` and fails
closed when both, neither, an unreadable/non-regular/over-permissive file, or an
invalid value is supplied. Resolved values redact themselves during JSON and
runtime inspection. `OPENAI_API_KEY` is read by Eve role hosts and is absent
from the worker and server containers. Manifests contain secret references,
never values.

Database authority is split by process: `lantern_migrator` owns migrations,
one-shot pg-boss schema initialization, and role provisioning; `lantern_api`
and `lantern_worker` can mutate Lantern's public schema; the API can enqueue and
the worker can operate/supervise queues without either performing queue DDL;
`lantern_dashboard` can only read Lantern tables; and `lantern_payload` owns the
separate Payload database. The role provisioner also installs default grants so
later migrations do not silently revoke runtime access. The Compose bootstrap
makes the migrator PostgreSQL's initialization principal; a managed production
database should instead supply a narrowly privileged migration identity.

## Observability, logging, and audit

Lantern has two deliberately separate evidence channels:

- **Operational logs** are structured Pino JSON written to stdout/stderr by the
  server, worker, CMS, models, queue, and adapters. Docker's `local` driver or
  systemd-journald owns files, rotation, retention, and collection.
- **Audit events** are selected business, security, and lifecycle facts stored
  in the control PostgreSQL database, with application/run/actor/request/trace
  scope, redacted JSON metadata, a generated full-text document, and a GIN
  index.

Writing every diagnostic to PostgreSQL would create a recursion trap when the
database is failing and turn high-volume debug output into transactional load.
PostgreSQL therefore contains durable events such as application and ceiling
changes, budget transitions, approval decisions, and run lifecycle—not every
dependency stack trace. Audit writes are never silently ignored: request-path
and worker audit failures are both logged to the independent operational
channel (`audit.write_failed`) and never change the outcome of the domain
operation they describe. Authoritative run state remains in its domain tables.

```mermaid
flowchart LR
  subgraph processes[Lantern processes]
    api[Server + Better Auth]
    worker[Worker + pg-boss + OpenAI]
    cms[Payload CMS]
    adapters[Paperclip / Growth OS / skill adapters]
  end

  api -->|JSON stdout/stderr| runtime[Docker local driver<br/>or journald]
  worker -->|JSON stdout/stderr| runtime
  cms -->|JSON stdout/stderr| runtime
  adapters -->|normalized diagnostics| runtime
  runtime --> rotate[bounded rotation and retention]
  runtime -. optional shipper .-> backend[Loki / OpenSearch / SIEM]

  api -->|important action| audit[(audit_events)]
  worker -->|run lifecycle| audit
  audit --> gin[GIN full-text index]
  gin --> search[authenticated API / psql utility]
```

Request middleware accepts only bounded safe request IDs, creates missing IDs,
propagates trace/correlation context with `AsyncLocalStorage`, returns
`X-Request-Id`, strips query strings from recorded paths, and logs completion
status and latency. Worker records add company, application, run, job, role,
trace, and correlation context without passing logger parameters through every
call. Startup, shutdown, process-fatal, health, queue, model-budget, provider,
retry, dead-letter, and retention actions use named `eventType` values. Cleanup
steps run independently, so one shutdown failure does not prevent the remaining
resources from closing.

Secrets are removed through both recursive metadata sanitization and logger
redaction. Request bodies, model prompts/results, cookies, authorization values,
OpenAI keys, Payload keys, and OpenSoul bearer tokens are not logged. Error
objects retain type, message, stack, and causal information. When a primary
operation and its cleanup/failure-recording step both fail, both causes are
logged and preserved in an `AggregateError` rather than replacing the original.

### Integrated subsystem handling

| Subsystem                           | Native behavior                                                                 | Lantern integration                                                                                                                                                                          |
| ----------------------------------- | ------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| pg-boss                             | EventEmitter errors, warnings, worker state, optional persisted warnings/stats  | Adapts all three event types into the worker logger; persists bounded warning and queue-stat history for 30 days; logs queue/job lifecycle without payloads                                  |
| Payload                             | Pino-compatible logger                                                          | Receives Lantern's shared child logger; CMS mutation hooks log IDs/slugs and operation, never document content                                                                               |
| Better Auth / OpenSoul auth pattern | Custom logger callback                                                          | Routes levels into Lantern; arbitrary callback arguments are reduced to types and Error diagnostics so sessions/credentials cannot leak                                                      |
| OpenAI Node SDK                     | Configurable logger and log level                                               | Uses a child logger; defaults to `warn`; Lantern logs request ID, model, usage, and cost but not prompts or output                                                                           |
| Growth OS                           | JSON CLI output and stderr diagnostics                                          | Runs only as a bounded child process; parses stdout as the contract, normalizes stderr, redacts injected environment secrets, and logs exit/timeout/parse failures                           |
| OpenSoul adapter                    | HTTP client; inspected upstream uses Pino/Pino HTTP and a local pretty log file | Lantern logs bounded request lifecycle and status only. A future deployed fork must emit JSON stdout and must not retain an unrotated private file                                           |
| BrandCrew and imported skills       | Source donor; inspected bot uses Python `logging.FileHandler`                   | Not a running Lantern subsystem. Imported files receive provenance/hash audit logs. A future Python adapter must bridge structured stdout instead of inheriting BrandCrew's unrotated file   |
| Nginx and PostgreSQL                | Native service logs                                                             | Gateway emits JSON access records without query strings; PostgreSQL emits connections, disconnections, lock waits, and statements slower than one second to the same rotated runtime channel |

Audit search uses PostgreSQL `websearch_to_tsquery` and stable `(occurred_at,
id)` cursor pagination, preventing equal-timestamp rows from being skipped.
Retention defaults to 180 days and runs daily in the worker; a standalone
operator script supports maintenance when the worker is unavailable.

The API and worker initialize the shared OpenTelemetry SDK. Hand-written spans
cover HTTP requests, run execution, model calls, memory projection, and external
actions; Prometheus instruments queue age/depth/dead letters, request and
provider latency/errors, model cost, run outcomes, and projection lag. An
optional OTLP/HTTP exporter is the replaceable trace-collector seam. Trace,
span, request, correlation, run, application, and job identifiers are added to
structured logs when available.

`operational_alerts` is current state, distinct from the append-oriented audit
history. Producers use stable failure fingerprints; PostgreSQL upserts repeated
occurrences into one open row and Payload presents the row with its application
or run target. Alert-write failure is logged but cannot mask the primary
provider, projection, or execution failure.

## Store listing read model

M08 begins with a provider-neutral read-side seam, not a storefront mutation
adapter. `StoreListingSnapshot` normalizes Apple and Google listing metadata,
localizations, screenshot artifact references, aggregate ratings, and bounded
author-free reviews. Full provider responses remain immutable evidence/raw
artifacts; the normalized JSON is capped so the authenticated API retains its
existing request-size boundary.

```mermaid
flowchart LR
  Provider[Official store adapter or reviewed MCP] --> Evidence[Immutable evidence and raw artifacts]
  Evidence --> Snapshot[Versioned StoreListingSnapshot]
  Snapshot --> Proposal[Evidence-linked exact proposal diff]
  Proposal --> Check{Base revision still latest?}
  Check -->|yes| Ready[Current read-side proposal]
  Check -->|no| Stale[Refuse and refresh]
  Ready -. G2 and M08-S02 required .-> Write[Approval-gated store mutation]
```

PostgreSQL serializes snapshot and proposal creation by locking the owning
application row. Snapshot revisions are append-only and bind provider revision,
normalized content, citations, and canonical SHA-256. Evidence, opportunity,
and screenshot artifact references use composite application-scoped foreign
keys or explicit same-application validation. Screenshot metadata must match
the referenced artifact digest. A proposal can be created only against the
latest revision, stores a deterministic `microdiff` preview and target digest,
and is reported as stale if a later snapshot arrives. The same current-revision
check is an explicit seam for the future M08-S02 write transaction.

Authenticated application routes and Payload expose this workspace. They can
record normalized snapshots and proposals but contain no Apple/Google mutation
client, method grant, approval mapping, or execution adapter. Official ASC and
Google Play MCP textual ingestion now enter through queued worker capabilities
that validate application-bound connections before provider access and
atomically persist evidence plus canonical snapshots. Competitor `source_claim`
sensors, screenshots, and live-provider parity remain later M08-S01 work;
external writes remain blocked on G2.

```mermaid
sequenceDiagram
  participant P as Payload command relay
  participant Q as PostgreSQL run queue
  participant W as Lantern worker
  participant A as App Store Connect API
  participant D as PostgreSQL domain stores
  P->>Q: queue store_listing.collect.apple
  W->>Q: claim application-scoped run
  W->>W: revalidate app ID, capability, grant, secretRef
  W->>A: GET app, app info, version, localizations
  A-->>W: bounded JSON API pages
  W->>D: atomic immutable evidence plus versioned snapshot
```

AppTweak is a separate advisory sensor, not another listing-state authority.
Payload queues a bounded application-scoped request with a caller-generated
idempotency key and explicit provider-credit ceiling. The worker revalidates the
connection, uses a worker-only token, and calls the official direct API because
this is a repeated deterministic collection path; the AppTweak MCP remains a
zero-credit discovery surface for endpoint/schema research. Null metrics remain
`no_data`. Normalized estimates become immutable `source_claim` Evidence and
linked expiring Observations, never facts, Opportunities, or listing mutations.

The current safety boundary is per request: deterministic code refuses a call
whose conservative provider-credit estimate exceeds the operator-approved
ceiling and rejects a response whose reported maximum exceeds it. Lantern does
not yet maintain a cumulative AppTweak-credit ledger or application allowance,
so this collector remains operator-initiated and must not be scheduled for
autonomous use until that per-application accounting seam exists.

```mermaid
sequenceDiagram
  participant P as Payload operator UI
  participant Q as pg-boss
  participant W as Lantern worker
  participant T as AppTweak API
  participant D as PostgreSQL domain stores
  P->>Q: queue keyword metrics + stable idempotency key + credit ceiling
  W->>Q: claim application-scoped run
  W->>W: validate provider, account, health, capability, grant, ceiling
  W->>T: GET current keyword metrics with worker-only token
  T-->>W: bounded values, nulls, actual and maximum credits
  W->>D: immutable source_claim Evidence
  W->>D: idempotent evidence-linked Observations
```

## Compromises

- Payload remains the deployed operator UI and exact-digest approval authority
  while the Paperclip product fork is not production-deployed. The Lantern-side
  signed task bridge exists; the upstream thin client and end-to-end deployment
  test do not. Defer the fork until after G2 unless org UI blocks progress.
- PostgreSQL stores managed products in the `applications` table and uses
  `application_id` throughout application-scoped records.
- pg-boss is the local durable transport, while the research design prefers
  XMPP for organization-wide peer discovery. The transport port preserves the
  seam; XMPP is not a prerequisite for Eve.
- PostgreSQL reflection currently returns source records without model
  synthesis. Mnemon-ranked recall is rehydrated and re-authorized from canonical
  PostgreSQL rows before it enters agent context. Server and worker each own
  both a `postgres-js` pool and a Mnemon `pg` pool; document connection-budget
  math before scaling process counts, and unify drivers only if pressure shows.
- Marketing Eve roles, campaigns, review, Payload publishing, localized
  variants, schedules, VOC, and measurement collectors are implemented at mixed
  claim levels. Many store/analytics collectors and Payload publish paths remain
  **fixture-tested**, not real-service or VPS-proven. G2 (independently measured
  owned-content loop) is **not closed** until G2-S00 live drills pass. Store
  writes, lifecycle, social, paid, and engineering/QA departments remain
  policy-gated future work.
- The M04-S05 object-storage path is implemented and locally tested, but still
  needs a real Garage/S3 smoke test and orphan-retention operations before it is
  production proven.
- The M08-S01a-d store-listing workspace, Apple/Google textual ingestion, and
  AppTweak keyword source-claim ingestion are
  implemented and locally tested, but neither provider path has been exercised
  with production credentials. They must not be described as live store
  synchronization, ASO intelligence, screenshot synchronization, or
  approval-gated mutation.
- Eve session create has no caller idempotency key; stuck `creating` bindings
  need an explicit reconcile procedure before production Eve claims.
- Business audit records written at HTTP orchestration boundaries are not yet
  in the same database transaction as every underlying domain mutation. Domain
  tables remain authoritative and audit failure is visible as a logged
  `audit.write_failed` event rather than an API error. Closing this dual-write
  seam (transactional audit or outbox) is G2/G3 hardening, not perpetual MVP
  debt—later write channels multiply the gap.
- There is no bundled metrics, trace, or log collector. Docker and journald
  provide bounded local log retention, Prometheus endpoints remain private, and
  OTLP/HTTP plus structured stdout are explicit seams for a VPS-level collector.
  PostgreSQL provides deduplicated alert state but does not yet deliver paging
  notifications. Browser telemetry is also not collected yet; UI failures are
  surfaced to the operator and corresponding API failures are recorded
  server-side.

## Future work

Near-term work follows the milestone Immediate order—not the older “ship GA4
next / Paperclip fork first” narrative:

1. **G2-S00 production-proofing** (architectural gate before store writes):
   credentialed Eve role turn with cost/evidence; clean VPS / mid-turn RunWisp
   restart; live Payload draft → approve → publish → public-URL evidence →
   compensating unpublish; at least one live GA4 or Search Console collector
   write. ASC/Play remain explicitly fixture-only until live credentials exist.
2. **M04-S05 `ArtifactBlobStore` live proof**: run the implemented
   `pnpm smoke:artifact-s3` production-adapter path against Garage or hosted
   S3/B2/Wasabi. The utility is tested; the credentialed result is still
   pending.
3. **M08**: complete official ASC + Play MCP snapshot ingestion and AppTweak
   `source_claim` intelligence on the implemented read model, then add
   approval-gated metadata writes after G2 (Fastlane where required).
4. Then lifecycle (Dittofeed), experiments (GrowthBook + PostHog adapters; no
   in-house stats engine), social (official canary then Postiz), paid (adport +
   Ads MCPs), and in-house product feedback.

The Paperclip fork and thin client remain scheduled work but are not on the G2
critical path. Dependency-ordered slices, named adapters, and the
production-proofing backlog live in the
[autonomous mobile-app company milestone plan](autonomous-mobile-app-company-milestone-plan.md).

The later autonomous company adds engineering, review, QA, release, support,
finance, and operations as capabilities using the same `Run`, `AgentMessage`,
`Evidence`, `ExternalAction`, memory, budget, and adapter contracts. XMPP becomes
valuable when independent departmental agents need discovery and remote task
recovery; it should be introduced through `AgentTransport`, not by rewriting
domain services.

Operational hardening still includes recording a full encrypted restore on a
clean Ubuntu host, resource limits, TLS/secret management, an installed
collector, paging delivery and alert rules, Eve `creating`-binding reconcile
drills, transactional audit/outbox, and a clean-checkout VPS acceptance run.
