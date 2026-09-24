# Parallel implementation plan: M15-S01b operator repository bindings

Status: **implemented and locally unit/PostgreSQL tested only**. No
credentialed GitHub canary, deployed Payload exercise, or end-to-end operator
run has been performed.

## Outcome and ownership

Authenticated Payload operators manage the application-scoped GitHub
repository bindings that M15-S01a collects from. Payload is a read model and
command relay; PostgreSQL plus `RepositoryBindingCommandService` is the single
authority. Implemented as migration `0055_repository_binding_management.sql`.

Out of scope: GitHub App install/OAuth UI, credential storage, GitHub writes or
write scopes, automatic issues, scheduled cadence, credentialed canary, coding
agents.

## Commands

All flow through `OperatorCommandService` and carry an explicit
`applicationId`:

| Command                          | Service                                              |
| -------------------------------- | ---------------------------------------------------- |
| `repository_ci.binding.create`   | `RepositoryBindingCommandService.createBinding`      |
| `repository_ci.binding.update`   | `RepositoryBindingCommandService.updateBinding`      |
| `repository_ci.binding.enabled`  | `RepositoryBindingCommandService.setBindingEnabled`  |
| `repository_ci.collection.queue` | `CollectionQueueService.queueRepositoryCiCollection` |

## Invariants enforced in code

- Repository identity is the immutable
  `github://installations/<installation-id>/repositories/<repository-id>`;
  owner/name are display only. `connectionId` and `repositoryIdentity` are not
  accepted by update (strict schema), a DB check ties identity to
  `repository_id`, and a trigger rejects any change to application, provider,
  connection, or identity columns. Actor columns are bounded to 200 chars.
- `repositoryBindingConnectionRejection` is the one connection policy: same
  application, application scope, provider `github`, enabled, `accountIdentity`
  exactly equal to the binding identity, grants
  `evidence.collect.repository_ci.github` and `repo:read`, non-null
  `secretRef`. Create and enable apply it under the request lock for new
  request ids only, so a same-content retry replays even if the connection has
  since lost eligibility; queue applies it again at enqueue.
- Branch/workflow entries are validated; empty, invalid, duplicate, and
  oversized lists are rejected; accepted lists are sorted before digesting.
- Every mutation lands in `repository_binding_mutations` keyed by
  `(application_id, request_id)` under an advisory lock, with the canonical
  request digest. Same id + same content replays; same id + different content
  fails closed (409). Update and enable/disable require `expectedVersion`; the
  versioned `UPDATE` predicate decides races. Update replaces the whole
  policy, so omitted fields are rejected rather than defaulted. A trigger
  makes the ledger append-only; only application deletion cascades it.
- Disabled bindings cannot enqueue. Queue run input is
  `{provider, bindingId, expectedRepositoryIdentity, pageSize, pageLimit,
itemLimit, freshnessHours}` through the normal run path with idempotency key
  `repository-ci:<applicationId>:<requestId>`.
- Mutations and replays are audited with ids, identity, version, and counts;
  never secret references or provider content.
- The Setup projection returns bindings, latest cursor status, latest run, and
  server-filtered eligible connections without `secretRef`.

## UI

Setup → Connections → "GitHub repositories": list with identity, connection,
enabled state, version, collection status and latest run; create form choosing
an eligible connection; policy edit; enable/disable; "Collect now" (disabled
while the binding is disabled). Each logical operation keeps one request id
across ambiguous retries and resets it only after confirmed success or a
payload change.

## Evidence

- Contracts: normalization, rejection table, strict immutable fields, bounds.
- Server: connection-policy matrix, create/update/enable/queue behavior,
  digest stability, audit content, relay routing, fail-closed wiring.
- PostgreSQL: replay from a fresh store, digest conflict, duplicate repository,
  concurrent same-version update (one winner), cross-application isolation,
  stale version, FK/identity checks, Setup projection without secrets.
- CMS: status rendering, request-id retention across rejection, fresh id after
  success or payload change, expectedVersion and default bounds.

## Known limits

- One GitHub connection per application (existing unique index) and the exact
  identity rule mean at most one bound repository per application today.
- The `0055` backfill of pre-existing S01a bindings is not exercised by a test.
- The pre-existing Setup `integrationConnections` projection still carries
  `secretRef` to the browser; this slice does not widen it.
