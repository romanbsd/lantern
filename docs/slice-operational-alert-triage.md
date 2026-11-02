# Evidence-linked operational alert triage

Task 254 adds a reusable staff workflow for historical failed-run alerts. It does
not delete alerts, retry work, mute safety alerts, or infer recovery from an
unrelated successful run. Existing one-off pilot cleanup is separate evidence.

## Outcome

An application-scoped alert page shows open alerts and resolved history, original
and latest occurrence times, and links to the failed run and recorded recovery.
For `agent_run.permanent_failure` only, it offers explicit verified recovery
candidates and a Resolve with recovery command. Other alert kinds remain visible
with inspect guidance. Empty, unsupported and unavailable are distinct states.

One application service, reached through `OperatorCommandService`, owns the
mutation. Existing trusted operator identity and application authorization stay
in force. Payload renders and relays; PostgreSQL owns state.

## Deterministic recovery predicate

The original alert must belong to the requested application and its company,
reference a failed run in that same scope, and still match the occurrence count
shown in the preview. The selected recovery must be completed after the latest
alert occurrence, in the same company/application, with the same capability and
role. It must also share a nonempty mission ID with the original run, or have
identical canonical logical input. Same capability alone is insufficient. Fail
closed on malformed or missing scope/context. Candidate reads and mutation use
the same predicate. Do not guess recovery for publication or policy alerts.
Mission IDs count only when they are nonempty JSON strings and match exactly.
If a mission ID key is present but blank or malformed, identical-input fallback
is disabled for that run.
The identical-input fallback requires a nonempty JSON object; null, scalars,
arrays, and the empty object provide no evidence of related work.

## Persistence and retries

Reuse `operational_alerts` and `audit_events`; no new database is needed. Lock the
alert, revalidate current run evidence, and persist resolution and its audit in
one transaction. Keep provider details intact and add a namespaced disposition.
Record application/company, alert ID, original/recovery run IDs, actor, reason,
occurrence count and request ID. Do not expose raw run inputs or provider output.
Only success after commit is presented as resolved. Audit failure rolls back.

Each logical UI operation has one retained request ID. Repeated identical requests
return their immutable receipt. Reusing an ID with different intent is refused.
If the alert reopens, an old retry must not resolve its new occurrence. History
must remain inspectable after reopening; use durable audit receipts rather than
assuming the mutable details object retains prior episodes. A stale preview,
different recovery, missing receipt or ambiguous response never grants a retry
of the underlying agent/provider action.

## Validation and boundaries

Test real PostgreSQL commit/rollback, duplicate and concurrent resolution,
reopening/stale preview, request-ID mismatch, missing and cross-application or
cross-company evidence, unrelated missions/inputs, role/capability mismatch,
noncompleted recovery and recovery predating the alert. Negative fixtures must
satisfy other preconditions. Assert both alert state and immutable audit evidence.

Test contract validation, command routing/actor propagation, UI links/history,
unsupported guidance and retained retry identity. Run owning CMS lint and affected
package typechecks, build changed exports before tests, and obtain independent
committed-range review. Routine focused acceptance follows the repository batch
policy; deploying the UI remains a separate release check. Do not clear existing
pilot alerts or expand live publishing authority as part of implementation.
