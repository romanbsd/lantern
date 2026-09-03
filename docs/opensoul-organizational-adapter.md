# OpenSoul organizational adapter

## Purpose and boundary

OpenSoul is Lantern's organizational control-plane peer. It can assign a task,
poll the corresponding run, and request cancellation. Lantern remains the
authority for application scope, run state, provider/model execution, budget,
evidence, policy, approvals, and external actions.

The pinned upstream at `vendor/opensoul` changed from the API shape originally
inspected by Lantern: it is now a marketing-focused Paperclip distribution.
Consequently, Lantern does not import OpenSoul server modules or couple its
database to Paperclip tables. The signed HTTP contract in this document is the
anti-corruption boundary that a small Lantern-maintained OpenSoul fork adapter
must call.

The current pin is upstream commit
`32c1d1cbcb84bffbca39068367ef1ec33daa33c2`. It is an inspection and contract
test reference, not yet a production-approved fork. Fork review and deployment
remain necessary before enabling an OpenSoul service on a VPS.

## Runtime flow

```mermaid
sequenceDiagram
  participant O as OpenSoul HTTP
  participant A as Lantern HTTP
  participant D as Lantern PostgreSQL
  participant Q as pg-boss
  participant W as Lantern worker
  participant P as Model / provider

  O->>A: Signed POST /internal/opensoul/tasks
  A->>D: Claim expiring nonce
  A->>D: Persist ID bindings and pending task intent
  A->>D: Atomic Run + command message + pg-boss job
  A->>D: Attach OpenSoul task to Run
  A-->>O: 202 task snapshot
  Q-->>W: Claim durable job
  W->>P: Bounded model/provider call
  W->>D: Progress, result, cost, evidence
  O->>A: Signed GET task snapshot
  A->>D: Read authoritative projections
  A-->>O: Run, progress, cost, evidence refs
```

Neither HTTP process executes models, Growth OS, store tooling, publishing, or
other providers. The Lantern HTTP process only validates, persists, queues,
reads, and cancels. Provider credentials remain worker-only.

## Durable identity mapping

- `opensoul_company_bindings` binds one external company to a Lantern company.
- `applications.opensoul_application_id` binds the OpenSoul/Paperclip project
  identity to the canonical Lantern application.
- `opensoul_agent_bindings` binds an external agent identity to a Lantern role
  within one application.
- `opensoul_tasks` binds an external task to exactly one Lantern run and stores
  the normalized command needed for restart recovery.
- `opensoul_request_nonces` durably rejects replay across processes and
  restarts; expired rows are pruned opportunistically.

Bindings are establish-once. Reusing a company, project, agent, task, or run
identity with conflicting scope or content returns `409` and never queues work.
Adding another application is data configuration: create and activate the
application, then the first valid OpenSoul task establishes its project and
agent bindings.

## Signed service protocol

Configure the same current secret and service identity in Lantern and the
OpenSoul adapter:

```text
LANTERN_OPENSOUL_SIGNING_SECRET
LANTERN_OPENSOUL_PREVIOUS_SIGNING_SECRET  # optional rotation overlap
LANTERN_OPENSOUL_SERVICE_ID=opensoul
```

Each request includes:

```text
X-Lantern-Service-Id
X-Lantern-Issued-At       # ISO 8601
X-Lantern-Expires-At      # ISO 8601, no more than five minutes after issue
X-Lantern-Nonce           # UUID, single use
X-Lantern-Signature       # sha256=<hex HMAC>
```

The body digest is SHA-256 of Lantern canonical JSON (`null` for no body). The
HMAC-SHA256 input is these newline-separated fields:

```text
lantern-opensoul-v1
service-id
UPPERCASE-METHOD
exact-path-and-query
issued-at
expires-at
nonce
body-sha256
```

The server accepts the current or previous secret using constant-time digest
comparison, but records the nonce only after the signature and expiry pass.
Invalid or expired credentials return `401`; a valid replay returns `409`.

## Endpoints

`POST /internal/opensoul/tasks` accepts company, application, OpenSoul company,
project, agent and task IDs plus a known Lantern capability, role, recipient,
input, idempotency key, and optional deadline. It returns `202` with a task
snapshot.

`GET /internal/opensoul/tasks/:taskId?companyId=:companyId` returns the bound
run, ordered non-command agent messages, estimated and settled cost micros, and
evidence IDs/digests. Evidence content is intentionally not mirrored.

`POST /internal/opensoul/tasks/:taskId/cancel` accepts `{ "companyId": "..." }`
and requests cancellation through `AgentRunCoordinator` and pg-boss.

Every method is signed independently, including its exact query string/body.

## Restart and race recovery

Task intake is a deliberate two-transaction saga because pg-boss run creation
already owns its atomic run/message/job transaction. Lantern first commits the
pending OpenSoul task intent. It then finds or creates the run using the
application/capability/idempotency tuple and attaches it to the task. Concurrent
requests re-read the winning run. On server startup, `recoverPending()` performs
the same operation for every unattached intent and fails startup visibly if a
task cannot be recovered.

This avoids a cross-module transaction that would couple the OpenSoul bridge to
pg-boss internals while closing both crash windows: an intent without a run is
recoverable, and a run created before attachment is rediscovered by its
idempotency key.

## Approval compromise

OpenSoul's current approval semantics do not authorize Lantern's immutable
external-action request digest. OpenSoul therefore has no approval endpoint and
the task snapshot explicitly reports `approvalAuthority: "payload"`. Payload
remains the only approval UI. A future fork may expose approval only after it
stores and returns the exact Lantern SHA-256 digest, actor, expiry, and decision;
task approval by itself must never authorize publishing or another provider
write.

## Operations and future fork work

Initialize the reference pin with `git submodule update --init vendor/opensoul`.
Use `scripts/opensoul-task.mjs` to smoke-test submit, get, and cancel requests.

Before VPS deployment:

1. create and security-review a Lantern-maintained OpenSoul/Paperclip fork;
2. add a thin adapter that maps its company/project/agent/task IDs to this
   protocol and never invokes Lantern providers locally;
3. change the submodule remote to that fork while retaining an upstream remote;
4. add a Compose/systemd service and an end-to-end restart test;
5. add exact-digest approval UX only if it can preserve Lantern's authority.
