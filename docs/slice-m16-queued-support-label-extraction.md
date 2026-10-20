# Queue deterministic support-label extraction

## Operator outcome and boundaries

An operator can enqueue, or explicitly schedule, a bounded scan of one support
endpoint. Existing pg-boss runs and schedules execute it; no new poller, queue,
provider, model, table or credential is needed. Reuse the installed maintained
pg-boss transport and PostgreSQL stores at their existing lockfile pins. No new
dependency is justified by this local deterministic operation.

Capability `support.product_signals.extract_labels` accepts strict
`{endpointId,limit?}`: UUID endpoint and integer limit 1–25, default 10. Application
and company scope come from the canonical run, not arbitrary input. Unknown
fields, mappings, actor overrides, statements and model settings are refused.
Output contains bounded `signalIds`, candidate/processed/refused counts and an
explicit nullable `stoppedReason`. Counts describe processing, not newly created
signals, distinct customers, validation, demand or causal impact. Replays must
not be reported as new signal creation.

Task192's exact label mapping, fixed source-claim statements, confidence0 and
deterministic extractor are unchanged. Every output remains an unvalidated
proposal unless a human has separately changed its canonical disposition. No
automatic schedule creation, validation, clustering, roadmap/release action,
customer reply, memory promotion, provider/model call or deployment is included.

## Shared application mutation service

Extract only the existing label-extraction application operation into
`packages/agent-runtime/src/support-label-extraction.ts`, whose dependencies
already permit contracts, DB and observability. The server already depends on
agent-runtime; do not introduce runtime→server imports, a new package or a move
of unrelated signal methods. A small exported application function receives the
existing applications/signal store/audit ports and is called by both transports.

The existing server wrapper always supplies its authenticated human actor and
retains its event/metadata contract. The worker supplies a service actor such as
`support-label-extractor:<runId>` and run/company context from execution. Record
the actual runId in the audit. The deterministic extractor is not the human or
service actor. The shared function owns validation, application lookup, canonical
store call and audit; never add a second unaudited store-mutation path.

## Bounded, fair candidate selection

Use a store method scoped to application and endpoint. Select eligible
case/kind pairs before applying LIMIT, ordered deterministically by observation
and evidence/kind identifiers. Consider all three fixed mappings; one case can
carry more than one kind but is never multiple cases of the same kind.

Reuse the canonical source-eligibility SQL predicate from Task192 rather than
copying it: active company/application, current enabled healthy application
connection and endpoint revision, account/inbox consistency, existing webhook
capability/read grant, recorded current receipt, source retention and privacy,
nonfuture age-limited timestamps, metadata-only conversation update and exact
allowed label. Use safe JSON comparisons instead of unsafe casts of untrusted
content. Mutation revalidates everything after selection, under locks.

Exclude every already represented same-application endpoint/conversation/kind
from candidate selection before LIMIT, across signal statuses and extractor
revisions, including existing manual signals. Immutable signal-evidence links
retain the normalized provider conversation and endpoint identity; the endpoint
pins its connection. Verify that endpoint mutations cannot rebind connections
before relying on this fact. Do not require old source evidence still be current
or unexpired for this permanent deduplication. Rejected/superseded cases must not
reappear automatically. Canonical request UUID remains Task192's permanent
case/kind identity; source/delivery/message/revision cannot fork it.

Latest/equal-time, invalid/private/message/attachment/unknown-label, old/future,
foreign-scope, unhealthy/revoked-grant, and already represented rows cannot crowd
the bounded eligible page. No new cursor framework is needed for this outcome.

## Automated execution guards

Keep human explicit extraction behavior unchanged. Add trusted internal
execution context to the existing store method for automated calls, never to
the user input schema. Each automated mutation/replay atomically verifies a
same-company/application run, exact capability and current running status.
Honor platform emergency stop and this capability's kill control, including the
missing-kill-row insertion race through the existing advisory lock helper.

Follow existing lock order: capability kill advisory lock → platform stop shared
lock → company shared lock → application lock, plus scoped run/source/binding
locks in a consistent order. Shared company locking suffices for status
stability; do not take an exclusive company lock after an application lock.
Missing stop state fails closed. Scope mismatches are errors before reading
candidates or mutating/auditing a foreign application.

Check cancellation between candidates and preserve completed local work in the
returned bounded output/progress. A stop/kill/cancel racing after selection must
prevent subsequent mutations and produce an explicit stopped result. Known
source-policy or case-conflict refusal can be reason-coded, warned and counted;
unexpected persistence/audit failures must propagate into the existing runtime
failure lifecycle. Do not silently catch errors or retry ambiguous actions.
There are no provider calls or costs in this capability.

Log/audit identifiers, counts, codes, actor and run scope only, never labels,
source statements, raw conversation data or credentials. Successful signal
mutation uses the shared audit's dual-write, not duplicate direct success logs.

## Production wiring and evidence

Register the capability in the actual worker factory and known-capability list.
Use the existing generic run/schedule command path and existing pg-boss queue;
do not add an HTTP mutation path or enable schedules by default.

Unit/contract tests cover strict bounds, all three mappings via the existing
extractor, honest human/service/run attribution, fixed metadata, known refusal
versus unexpected errors, cancellation/stop between results, and registration.
Independent expectations must not call the selector/extractor to build their own
expected candidate list or fixed statements.

A real PostgreSQL suite uses the actual Chatwoot normalizer and receipt producer
(provider references are hashed, not raw ids), an isolated schema and unique
pg-boss schema, coordinator, registered handler and AgentWorkerRuntime. Assert
the real queued run completes and canonical signal/evidence/event/audit state is
correct. Replay and recurring execution produce no duplicate signal/events.
Prove candidates past ineligible/already-processed records remain reachable
before LIMIT; compare against an independent expected set. Exercise separate
apps sharing provider identifiers, foreign endpoint/company/run refusal, current
privacy/grants, cancellation/global stop/capability kill, failed persistence and
fresh-case competing runs with independent connections. Manual Task192's full
PostgreSQL suite must remain green. Serialize fixture bootstrap; never claim a
race from one shared max1 connection.

Before review, run repository formatting/lint/types/unused-export and focused
tests as well as affected SQL. Build shared exports first. Freeze and commit the
owned range, obtain independent exact-range review, and run full canonical
build → serialized PostgreSQL → quality for this execution/policy change.
Archive evidence and clean merged task resources before closure.

## Remaining outcome work

Queued label proposals are not semantic conversation mining or automated
clustering. Human validation and release-linked predictions, predeclared metrics,
post-change observations, attribution uncertainty and measured learning remain
separate work under the support-to-product outcome. Do not close that parent or
production gates from this delivery alone.
