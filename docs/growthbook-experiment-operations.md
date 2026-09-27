# GrowthBook experiment operations (M14-S03a)

GrowthBook evaluates flags and experiments for mobile clients. Lantern snapshots
that state, proposes a narrow change, and writes only after an exact human
approval. Lantern does not evaluate feature flags.

## Pinned API

Reviewed `growthbook/growthbook` commit
`23393a06b7fe8ae8475a3e2349deb442100ca503` (2026-09-24T20:28:29Z). The spec at
that commit is `docs/openapi.yaml`. The older path
`packages/back-end/src/api/openapi/openapi.yaml` is not in the tree.

| Operation         | Endpoint                             | Body                                                                                                                              |
| ----------------- | ------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------- |
| Create experiment | `POST /api/v1/experiments`           | Draft experiment with stable variation IDs, approved phase, targeting, and hash settings.                                         |
| Link feature      | `POST /api/v2/features`              | Disabled feature with one environment-scoped `experiment-ref` rule and approved served variation values.                          |
| Change allocation | `POST /api/v1/experiments/{id}`      | `{ phases }` only. Closed phases are copied. A running experiment appends a phase. A draft may update the current phase in place. |
| Change targeting  | `POST /api/v1/experiments/{id}`      | Same phases write. The only intended delta is `targetingCondition` on the current or appended phase.                              |
| Stop              | `POST /api/v1/experiments/{id}/stop` | `results` and `reason`. Temporary rollout is not sent.                                                                            |
| Rollback          | `POST /api/v2/features/{id}/revert`  | `revision` and `comment`. `ignoreWarnings`, `skipSchemaValidation`, and `skipHooks` are never sent.                               |

There is no phase or targeting subresource in this spec. The phases post is
the narrowest verified write. It is not a full experiment document replacement:
every other experiment field is omitted.

Feature revert publishes a new revision. Before dispatch, the adapter reads
the selected historical revision; after dispatch, it verifies the new revision
contains the selected rules, default value, environment settings, and
prerequisites. A readback failure remains an uncertain outcome and is never
replayed.

Create is one approved logical action with two provider writes. The adapter
persists an immutable intent event before each write, then response and
readback events. It verifies the standalone experiment before linking the
feature, and inserts the Lantern-to-GrowthBook binding only after the feature
readback matches. If either response or readback is ambiguous, the action
enters reconciling and neither write is automatically replayed. The step
events retain the request digests and provider experiment ID for investigation.

Unsupported, and refused rather than emulated: deleting experiment history,
arbitrary JSON patches, bandits, saved-group mutation, namespace mutation,
SDK evaluation, automatic rollout after an accepted decision, PostHog
mutation, and writes with the read-only measurement credential.

## Credentials

Connection capabilities:

- `growthbook.experiments.read`
- `growthbook.experiments.write`
- `growthbook.features.read`
- `growthbook.features.write`
- `growthbook.features.rollback`

The external-action capability is `growthbook.experiment_actions`. The write
secret JSON is `{ "baseUrl", "apiKey" }` only. A measurement credential fails
that parser because it carries extra fields. The API key is never stored in
PostgreSQL, evidence, action requests, or logs.

`accountIdentity` on the write connection must be `{projectId}/{environmentId}`.

GrowthBook's revert endpoint requires Revert access for every affected
environment. Do not grant
delete, saved-group, namespace, or approval-bypass permissions for this
adapter. When the organization requires approval inside GrowthBook, either
allow REST reverts without a second approval or hold `FlagsBypassApprovals`.
Lantern's own approval still happens first.

## Preview and approval

`growthbook_experiment.propose` resolves the application and connection, reads
the remote snapshot, runs deterministic policy, stores an immutable snapshot
and proposal, records preview evidence (digests and paths, not raw targeting),
and creates one `pending_approval` external action. A material change needs a
new preview. Remote revision or assignment-digest drift refuses the proposal
and, at execution time, refuses before the write.

An accepted M10 decision does not execute a write. Its Lantern experiment UUID
must resolve through the authoritative binding created by a verified create
action; the connection, project, environment, feature, and provider experiment
ID must all match the fresh remote snapshot. An unbound decision is refused
with `decision_remote_binding_missing`. An operator may also propose a change
without linking a decision. `stop` is restricted to `stop_experiment`; `scale` to
`change_allocation`; and `continue` to an explicit `add_phase` allocation
change. Refused or stale (older than 72 hours) decisions cannot propose.

## Assignment digest and reconciliation

The assignment digest is the SHA-256 of canonical JSON containing the feature
id, experiment id, status, variation id/key/value, and the active phase
coverage, hash attribute, hash version, targeting condition, and traffic
split. Audit logs store the digest, not the targeting document.

Known failures before dispatch may be retried. A timeout or network loss after
dispatch is `outcomeUnknown` and the external action enters reconciling.
Expired leases are not replayed. A reconciler may mark success only when a
later read shows the requested state. HTTP 200 alone is not success.

## Proof status

Local policy, adapter, and proposal-service tests passed in this worktree.
They are not current GrowthBook proof. No disposable-project recording was
made, so there is no committed VCR fixture. A canary against a disposable
project would still not prove production rollout safety.
