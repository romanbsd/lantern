# SaaS S05: use a private research workspace

This is an implementation specification, not a public-launch certificate.
S01–S04 must be accepted first. Billing, public activation, invitations, credential
onboarding, arbitrary agents and external publishing are outside this slice.

## Customer outcome

A signed-in owner can inspect their application's usage, workspace spending and
latest research jobs, request one bounded research task, read its summary and
cancel their work. New applications stay draft and unfunded until a trusted
operator enables them. Queue acceptance never guarantees provider admission.

Reuse Better Auth, the existing PostgreSQL pools, canonical run coordinator,
pg-boss queue, Eve host, budget ledger and usage observations. No new dependency,
queue, monetary ledger, fleet, scheduler or generic command relay is needed.

## Customer API

All routes derive user identity from the real Better Auth session. Ownership is
joined through `account_workspaces` on every read and mutation; client company,
actor, role, capability, recipient, price and secret fields are never accepted.
Mutation routes require the existing trusted-origin protection.

| Method and path under `/api/account/applications` | Behavior                                                                                        |
| ------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `GET /:applicationId/activity`                    | Advisory readiness and workspace spending; latest 25 owned customer research jobs and `hasMore` |
| `POST /:applicationId/research`                   | Strict `{requestId: UUID, objective: string}`; 201 new run, 200 matching replay                 |
| `GET /:applicationId/runs/:runId`                 | Safe customer research detail, never arbitrary run JSON                                         |
| `POST /:applicationId/runs/:runId/cancel`         | Strict empty object; durable cancellation before queue cleanup                                  |

Objectives are trimmed, nonempty and at most 8,000 characters. The server fixes
role `researcher`, capability `marketing.research`, schema identity, recipient
and current role revision. Generate a stable bounded idempotency key from owner
and request UUID; use the coordinator's canonical same-request check. Replays
precede current funding/concurrency checks but still require current ownership.
Changed input with the same key is a 409, not a second job.

Return 401 for a missing session, 404 for inaccessible scope, 400 for malformed
input, 409 for deterministic admission refusal/conflict and 503 for an unavailable
queue. Never disclose whether a foreign application/run exists. No customer
resume, replay, funding, staff command, integration-secret or fleet endpoint.

Customer run projections require the exact company/application, logged-in human
creator, researcher role, research capability and no parent run. Do not expose
operator jobs, sibling customer data or delegated/internal child jobs. Include
only run/application IDs, status, timestamps, own bounded objective and a
validated `AgentResult.summary`. Bound summaries to 4,000 characters with an
explicit truncation marker. Unsupported/invalid historical output has a null
summary, not raw JSON. Never expose raw errors, provider/session IDs, artifacts,
memory payloads, system prompts or secret references.

Use the existing `/api/account/usage` projection for lifetime tokens and settled
cost provenance. Workspace spending is a separate current-UTC-month read:
decimal-string micros, limit/revision, committed held-plus-settled exposure and
remaining floored at zero. Missing controls remain unknown, not an invented zero.

### Shared response contracts

Use strict versioned DTOs in `packages/contracts/src/account-runs.ts`:

- `AccountResearchRequest`: request UUID and objective as specified above.
- `AccountResearchRun`: `id`, `applicationId`, canonical run `status`, `objective`,
  nullable `summary`, `summaryTruncated`, `createdAt`, nullable `startedAt` and
  `completedAt`. No additional canonical run fields.
- `AccountResearchReadiness`: `allowed` and `reason`; allowed is true exactly
  for `ready`. Reasons also include `application_inactive`, `company_paused`,
  `models_disabled`, `controls_missing`, `unfunded`, `platform_stopped`,
  `capability_killed`, `authority_revoked`, `run_inactive`,
  `research_in_progress` and `queue_unavailable`.
- `AccountResearchSpending`: UTC `period`, nullable `controlRevision` and
  `monthlyLimitMicros`, `committedMicros`, nullable `remainingMicros`.
- `AccountResearchActivity`: `schemaVersion: "1.0.0"`, `applicationId`,
  `readiness`, `spending`, `runs` (maximum 25) and `hasMore`.
- Queue response is `{run, replayed}`; detail and cancellation return `{run}`.

## Authoritative mutation and dispatch seams

Extract `createQueuedInTransaction` from `PostgresRunStore`'s existing canonical
creation path; `createQueued` remains its transaction wrapper. Do not duplicate
run/message/pg-boss insert logic. Narrow the coordinator's store type to its
actually used methods if needed for an explicit transaction-bound facade.

`PostgresAccountRunStore` owns customer-scoped transactions. Queue ordering:

1. Resolve owned scope, acquire the S04 company advisory lock, then revalidate
   ownership and company scope under row locks before application locks.
2. Lock application, inspect current lifecycle/model controls, workspace funding,
   platform stop and capability kill state. Missing authoritative controls fail
   closed. Readiness is advisory; the worker still reserves both budget scopes.
3. Detect an authorized replay before refusing current funding or busy state.
   Permit at most one active customer research root job per workspace across
   applications (`queued`, `running`, `waiting`). Check under the company lock
   with one SQL join/EXISTS, not per-application query fan-out.
4. Invoke the canonical coordinator through the transaction-bound store/transport.
   Use a savepoint for a creation uniqueness race so replay lookup cannot use an
   aborted transaction. Persist run, command, queue job and audit atomically.

Do not defer authorization to the enqueue callback after run FK inserts; that
inverts the established company/application lock order. Queue/audit failure must
leave no orphan run, command or boss job. Pass only the minimal enqueue/cancel
transport from the existing production composition root; no second control plane.

Cancellation revalidates exact ownership and run scope in a transaction, calls
the canonical cancellation method and audits the change. It remains available
when paused, stopped or unfunded. Commit before queue cancellation. On queue
cleanup failure, log and report unavailability without undoing durable cancellation.
Do not cancel terminal successful work or erase already completed output/cost.

Implement current customer execution policy once in a narrow shared DB helper,
not independently in routes, UI and workers. Consume it for activity/admission
and at S04's final Eve dispatch seam. For customer-owned applications require
active application/company, enabled model actions, a present clear platform stop
and no capability kill. Revalidate human authority against current ownership or
an explicit staff grant; a former owner must not become a legacy operator after
ownership disappears. Non-customer trusted service execution keeps its existing
semantics. Do not re-admit completed/bound result recovery or truthful settlement.
Final dispatch refusals must occur before a provider start, including when a
control changes after queueing/reservation. Keep S04 financial checks authoritative.
Deterministic policy/budget refusals are non-retryable worker outcomes; do not
turn a control-plane rejection into automatic paid-work retries.

## UI behavior

Extend the existing customer workspace, using shared contracts and the existing
money formatter. An application-keyed activity child shows readiness, current
workspace cap/exposure, lifetime token coverage, latest jobs and plain-text
summaries. Use manual refresh; no polling infrastructure is required.

Show explicit draft, disabled, paused, unfunded, busy, stopped, unavailable and
unknown states. Remaining budget is advisory, not a promise of a successful next
reservation. Never expose customer controls for increasing caps or changing model
prices. Keep lifetime usage and current-month spending labels distinct.

One logical research submission retains its UUID and exact objective through an
ambiguous retry. Disable duplicate submissions synchronously with an in-flight
ref and freeze pending input. Only a definite rejection or resolved request may
clear it. Key private state by workspace/application, clear on logout/session
loss, and ignore late responses from a previous scope. Render no provider HTML.

## Adverse cases and acceptance

| Case                                                                  | Required independent assertion                                   |
| --------------------------------------------------------------------- | ---------------------------------------------------------------- |
| Two actual Better Auth users, sibling/foreign app/run IDs             | Own data only; refusal has no foreign mutation or output         |
| Spoofed scope/role/actor/price/secret fields; missing origin          | Rejected before queue/provider/audit effects                     |
| Missing/paused/zero controls, model disabled, stop or capability kill | Deterministic refusal; no provider start                         |
| Controls change after enqueue or reservation                          | Final model admission refuses before provider dispatch           |
| Concurrent duplicate or two different-app requests                    | One logical run/message/job; busy or replay, never duplicate     |
| Same key with changed objective                                       | Conflict with original run/input preserved                       |
| Queue or audit fails                                                  | Transaction rolls back run, message and job                      |
| Owner revoked while waiting                                           | Revalidated refusal, not stale job/cookie authority              |
| Cancel while paused or repeated cancel; late output                   | Durable cancellation and truthful completed accounting preserved |
| Invalid output, foreign/raw URLs/errors or missing usage              | Bounded safe projection; unknown remains explicit                |
| UI double click, ambiguous retry, logout or app switch                | Stable request identity and no stale private rendering           |

Exercise the production path using real PostgreSQL, real auth cookies, canonical
queue/coordinator/worker and a scripted Eve client (no paid provider requests).
Assert resulting domain rows, usage and budget settlement, not only mock calls or
HTTP codes. Keep all PostgreSQL validation serialized.

Owned paths: contracts `account-runs.ts` and exports; DB customer policy,
account-run store, run store, workspace spending dispatch seam and exports;
coordinator store port; server account-run service/router, app and production
composition; CMS account client/workspace/activity; focused contract, unit, SQL,
HTTP and UI tests; this spec and the master plan. Exact task manifest freezes
paths before implementation. No unrelated refactors or dependency changes.

Run focused/static checks, independent committed-range review and the high-risk
canonical build/serialized PostgreSQL/quality gate. Close only after accepted
integration, evidence retention and worktree cleanup or explicit active retention.
Local fixture proof is not public activation, live spending or production proof.
