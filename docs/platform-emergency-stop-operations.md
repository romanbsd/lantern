# Operate the platform emergency stop

The platform stop holds **new external-action claims across all applications**.
It does not cancel actions already claimed, undo provider effects, or replace
application controls, capability kills, approvals, and budgets. The separately
registered shutdown-safe lifecycle pause capability remains claimable so an
operator can stop an active provider journey.

The stop is a PostgreSQL singleton, not a process-local flag. Migration 0067
initializes it **off** to preserve existing approved-action behavior. A missing
state row fails closed; a failed database read does not authorize autonomy.
The current state and every mutation request are retained in PostgreSQL.

## Check the state

On the trusted host, use the same `DATABASE_URL` as Lantern's operational
database after deploying migrations 0067–0068 and building `@lantern/db`:

```bash
pnpm --filter @lantern/db platform-stop status
```

The JSON includes `stopped`, `version`, `updatedAt`, actor, reason, and the last
request ID. Do not expose the database credential or this CLI to an untrusted
shell. `--actor` records the operator identity asserted by that trusted shell;
it is not a separate authentication mechanism.

## Stop new claims

```bash
stop_request_id=$(node -p 'crypto.randomUUID()')
pnpm --filter @lantern/db platform-stop stop \
  --actor "$(id -un)" \
  --reason 'Provider incident under investigation' \
  --request-id "$stop_request_id"
pnpm --filter @lantern/db platform-stop status
```

Save `stop_request_id` until the outcome is known. If the CLI response is
ambiguous, retry the **same command with the same request ID**; the ledger
replays it. Reusing that ID with a different actor, reason, or target state is
rejected. Inspect approved and executing external actions separately: approved
work is held, but already executing work may have reached a provider.

## Release after recovery

Reconcile uncertain provider outcomes first. A human operator must explicitly
release the stop with a new request ID; services and agents cannot release it.

```bash
resume_request_id=$(node -p 'crypto.randomUUID()')
pnpm --filter @lantern/db platform-stop resume \
  --actor "$(id -un)" \
  --reason 'Incident reconciled; operator approved resumption' \
  --request-id "$resume_request_id"
pnpm --filter @lantern/db platform-stop status
```

Release does not override a per-application or per-capability kill. Held
approved actions become claimable again only if their other current gates
allow it. The CLI prints the recorded command result and the current state,
which can differ if another operator changed the stop after the command.

## Limits

This is a global claim gate and an autonomy-preview source, not full
dispatch-time autonomy-policy evaluation. The capability-autonomy HTTP router
is now mounted; see [policy and pause operations](capability-autonomy-operations.md).
The stop is checked when a worker claims an action; it cannot atomically recall
an action already in flight. The database role must be restricted to trusted
Lantern services/operators, because direct database writes are outside CLI
authentication. For reliability scorecards, see
[capability reliability operations](capability-reliability-operations.md).
