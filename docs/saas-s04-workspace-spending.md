# SaaS-S04: enforce workspace spending admission

Card209; depends on accepted S03 (`c3eb505`). Parent: [SaaS plan](saas-mvp-plan.md).
This slice does not activate public signup or customer execution.

## Outcome and limitations

Enforce a server-controlled monthly workspace ceiling across its applications,
in addition to existing application/portfolio limits. Reuse the PostgreSQL pool
and `budget_reservations`: held estimates plus settled amounts, released amounts
excluded. No second amount ledger, billing service or new dependency.

This is reservation-based admission, not a guaranteed provider-invoice ceiling.
Eve limits depend on reported usage and allow an in-flight crossing call to
finish. Record actual overruns and explicitly estimated settlements truthfully;
block subsequent admissions rather than falsifying amounts. Reconcile model
registration estimates with trusted session limits, not only an8000-token call.

New account-owned workspaces remain paused and unfunded. Missing controls for an
account-owned company deny admission. A trusted non-account company without
controls retains legacy uncapped workspace behavior, but company suspension
still refuses new work. Explicit controls opt any company into managed mode.
Customers cannot increase limits, activate companies or choose server secrets.

## Shared state and authority

Add versioned workspace-spending contracts, a controls row keyed by existing
company ID (nonnegative bigint ceiling, revision UUID, update time), and immutable
reservation attribution to company and UTC calendar month. Attribution references
the canonical reservation, never copies its monetary amounts. Derive company
from the application/run, not input scope. Backfill old attribution from database
`created_at` in UTC; never from caller `occurredAt` or application timezone.

One `PostgresWorkspaceSpendingStore` owns controls/status, aggregate checks and
once-only managed Eve start admission. A shared transaction helper resolves the
application company, takes its fixed advisory lock, then reads current company
and controls. Missing application context is an error, never legacy permission.
Read server time after lock acquisition. No HTTP/customer clock overrides.

Lock order is company advisory, application row, existing portfolio/application
month locks, then call/reservation/binding locks. Controls mutation follows the
same company lock. All scope mappings must remain canonical. Adjust reserve,
settle/release, the outer billed-tool recovery transaction and billed-tool
dispatch; adding the company lock only after those callers lock applications is
incorrect. Quote/status are advisory, never authority to dispatch.

Controls changes and activation/suspension use one validated, audited operator
service and a small trusted-host CLI, following `scripts/account-access.mjs`.
Allow lowering a ceiling below committed exposure: preserve history and refuse
new dispatch. Audit failure rolls configuration mutation back. Log rejection,
overrun and persistence errors with stable codes and scope, without provider data.

## Reserve, dispatch and late accounting

Under the company lock, new reserve checks current workspace exposure plus the
new estimate, then existing application limits, and inserts reservation plus UTC
attribution atomically. Request identity/replay is retained: returning an old
reservation does not authorize another provider dispatch or move its period.

Before actual model start, a required Eve budget-port method checks current
company controls, matching reserved run/application/attribution, current UTC
period and aggregate exposure including existing holds. Persist the admitted
revision/period/reservation on the existing creating Eve binding atomically and
only once. A second start admission refuses; ambiguous startup stays held and
is never automatically replayed. Prefer one typed JSON column on the binding to
a new general dispatch framework. Dispatch commit is the linearization point;
suspension afterward cannot recall already admitted provider work.

Managed paid resume is refused for this MVP, including through staff paths.
There is no customer resume API in S05. Read-only stream continuation and terminal
recovery are not new paid admissions and must preserve existing output/cost.
Legacy uncapped operator resume is unchanged. A later slice may add durable
turn intent and additional exposure; a run-stable old hold is not unlimited credit.

Extend existing billed-tool dispatch admission, not a parallel execution path.
Take company lock before its existing application/call locks; include current
workspace check in the immutable admission and refuse before `executing` when
denied. Preserve existing capability, approval, connection, kill and reservation
guards. Old admission history can remain explicitly without workspace metadata;
it cannot authorize current dispatch. No new external call inside SQL transactions.

Old-month held intents cannot start in a new UTC month: refuse rather than
re-attribute or silently change retry identity. Settlements/releases still work
after suspension, rollover or overrun. Released-to-settled late accounting keeps
the original attribution. Never cancel or release an uncertain paid operation
merely to free capacity. Persist outcomes before accounting as before.

## Bounded implementation

Contracts/store/migration and common transaction helper first, then financial
callers, model dispatch, trusted CLI and shared session-exposure configuration.
Root owns lock/replay policy and integration; bounded Luna implements the frozen
shared seam. No incidental provider changes, payments or customer UI here.

Owned production paths: contracts `workspace-spending.ts`, `billed-tools.ts`,
index; DB `workspace-spending-store.ts`, `budget-store.ts`,
`billed-tool-call-store.ts`, `billed-tool-admission.ts`,
`billed-tool-recovery-store.ts`, schema, index and migration0100; runtime
`eve-host.ts`, `marketing-session-limits.ts`, `marketing-role-packs.ts`,
`marketing.ts`; Eve marketing `lib/role-agent.ts`; server
`workspace-spending-service.ts`; `scripts/workspace-spending.mjs`.
Include DB `account-access-store.ts` so future workspaces atomically receive
explicit zero-limit controls; migration seeds existing account-owned workspaces.
Limit any necessary reader label adaptation to existing billed-tool diagnostics;
freeze exact paths in the task manifest before implementation.

## Trusted-host operations

After building the workspace and applying migrations, an operator can inspect
exposure or change the ceiling and active state through the canonical service:

```sh
node --env-file=.env scripts/workspace-spending.mjs status --company-id <uuid>
node --env-file=.env scripts/workspace-spending.mjs set --company-id <uuid> --monthly-limit-micros 100000000 --active true --reason pilot_funding
node --env-file=.env scripts/workspace-spending.mjs set --company-id <uuid> --monthly-limit-micros 100000000 --active false --reason operator_pause
```

Amounts are integer millionths of USD; 100000000 means USD 100. This is a
trusted-host administrative utility, not an HTTP/customer allocation endpoint.
Activating a company does not enable its draft applications or bypass their
controls, approvals, capability policies or execution gates. Existing account
workspaces and newly registered workspaces receive explicit zero controls.

New holds are attributed using the database's UTC clock after admission locks;
historical backfill uses the recorded reservation `created_at`. Do not replace
the canonical model reservation's transaction timestamp: its existing immutable
attribution trigger uses that timestamp to establish new-reservation identity.
Recheck exposure after inserting the hold to cover a UTC month boundary during
the transaction. Dispatch separately rejects an expired attributed hold.

Eve registration estimates reserve the larger of trusted whole-session token
limits priced at configured rates and the configured session cost limit. These
are soft SDK bounds, not a guaranteed maximum provider invoice.

## Verification and exit

Prepare adverse cases before implementation: two apps competing for one ceiling;
independent companies; zero/missing controls; suspension and ceiling decrease
between reserve and dispatch; replayed/released/expired holds; once-only Eve
admission and uncertain startup; managed resume refusal before provider calls;
late settlement/overrun/release after suspension; timezone changes and UTC month
expiry; immutable attribution; audit and mid-transaction rollback; compatible
recovery lock ordering; strict CLI input; current read metadata versus history.

Run real PostgreSQL concurrency through canonical budget/tool/model callers, not
only a pure arithmetic helper. Existing S03 real-auth usage fixtures need explicit
trusted operator funding/activation; customer registration must not acquire it.
Include existing budget, Eve recovery-ledger and billed-tool admission/recovery
suites early and serialize guarded PostgreSQL runs. Keep unrelated preconditions
valid in refusal tests, and assert intended codes, state and no provider call.

Build changed exports, static/focused preflight, scoped commits, independent
current-range review, then complete high-risk canonical build/PostgreSQL/quality
acceptance and integration. No customer paid work is enabled by this slice alone.
