# SaaS-S03: account for model usage

Card208; depends on accepted S02. Parent: [SaaS plan](saas-mvp-plan.md).

## Outcome and authority

Persist normalized model-usage observations from the actual EveHost production
path, atomically with its existing durable checkpoint. Provide an owner-scoped
customer usage read. Reuse PostgreSQL, its existing pool, canonical runs and the
existing budget ledger. No billing system, proxy, extra service or dependency.

The installed Eve0.81.1 SDK exposes optional incremental step usage and optional
cumulative session usage, which includes delegated work. `step.started.modelId`
is observable; `step.completed` does not itself identify the model. SDK-internal
HTTP retries and tool-internal models are opaque. Do not invent per-provider
attempt identities or assert that SDK-reported amounts are verified invoices.
There is no remaining direct OpenAI executor to wire in this repository; future
execution paths must implement the same accounting boundary before admission.

Token accounting is required now. Billing, customer execution and public signup
activation remain outside this slice. Existing staff and customer auth stay
separate. No backward-compatibility shim or new cross-customer memory sharing.

## Contracts and durable state

Add a strict version1 normalized observation DTO: kind `step` or `cumulative`,
requested model, nullable observed model/step index, four nullable safe integer
token counters, nullable safe integer reported cost micros, trusted pricing
context and its canonical digest. Explicit source is Eve. Price context contains
the configured model and input/output rates, not customer-set prices. Never store
raw events, messages, prompts, provider bodies, generation IDs or credentials.
Missing/malformed/negative/fractional/unsafe counters become unknown, never an
observed zero; explicit valid zero remains zero. Cost conversion guards overflow.

Migration0099 adds immutable observations with company/application/run, session,
turn, stream index, normalized fact digest and database observation time. Derive
company from the canonical run, not caller/model input. Composite foreign keys
enforce ownership. Unique application/run/index prevents double consumption;
restrictive references and mutation refusal preserve history. No fact-only API.

Extend EveUsage with optional versioned accounting metadata: `hasUsage`,
`tokenCoverage` (`complete|partial|unknown`), `costSource`
(`eve_reported|configured_rate_estimate|precall_estimate|unknown`) and
`costComplete`. Persist it on the binding in a nullable JSON column. Legacy
missing metadata is unknown; do not backfill old zero counters as reported.
Numeric counters can be known lower bounds when coverage is partial.

Checkpoint locks the binding and commits fact, interpreted usage and cursor in
one transaction. Same cursor/same fact digest returns current binding without
reapplying additive usage; changed fact conflicts. Older cursors cannot insert
facts or advance usage. Status/output-only final checkpoint at the same cursor
remains valid. Failure of either fact or binding write rolls both back. Preserve
completed output and settled cost through cancellation and recovery.

## Normalize and consume production events

Use one pure normalizer/reducer, not separate billing arithmetic in the router.
Capture optional raw fields before current addUsage defaults erase absence.
Track matching step-start model when available; after recovery without that
context, observed model stays unknown. Requested model is not proof of a child
model. All arithmetic must remain safe; invalid/overflowed values are unknown,
not wrapped, silently truncated or relabeled as reported zero.

Step quantities increment known totals. A complete cumulative token snapshot
replaces earlier totals; only later steps add to it. Never add snapshots to all
prior steps. Cache counters are separate breakdowns, not extra input/output.
Validate cost independently from tokens: valid cumulative reported cost zero is
usable even when token fields are missing; complete tokens do not imply cost.

Reported step cost can be used directly. Otherwise estimate a step from trusted
rates only with known input/output counts and the observed model matching the
priced model. A cumulative snapshot without cost cannot be priced with parent
rates when it contains unknown child work. Complete matching cumulative
input/output totals and fully priced observed steps can establish a complete
configured-rate estimate. Missing/gapped step history cannot establish that.

On a new terminal result with incomplete cost, persist at least the trusted
pre-call estimate (`max(known cost, estimate)`), explicitly `precall_estimate`,
before settling. Do not inflate a complete configured-rate estimate merely
because the SDK omitted costUsd. New empty runtime state is distinguished from
unknown legacy/recovered history. Recovery of an already-terminal binding uses
its persisted original cost and never reprices an already settled reservation.
Ambiguous startup remains held/reconciliation-required, not replayed or called
an observed charge. Observation/checkpoint persistence must succeed before settle.

## Read customer usage

`GET /api/account/usage` uses real Better Auth only, before the staff guard. The
service derives owner/company from account_workspaces. Optional application UUID
must be owned or404; injected operator resolvers and caller scope headers are
not customer credentials. Strict bounded query, no provider calls or mutation.

Start with lifetime run token totals: cumulative sessions cannot honestly be
apportioned into monthly token deltas. Group the existing binding/run view in
SQL, not raw event histories or per-application query fan-out. Return per-app and
workspace totals, explicit unknown-run coverage, and decimal integer strings
for aggregate quantities. No observations means unknown/no_data, not reported0.
Use existing model-attributed reservations joined to immutable run ownership for
settled cost versus held estimates, with reported/estimated/unknown provenance.
Never sum usage snapshots into a competing monetary ledger. Fixed UTC workspace
spending periods are S04. Presentation is S05, not another dashboard here.

## Bounded implementation and adverse cases

Production paths: contracts `model-usage.ts`, `eve.ts`, index; DB
`model-usage-store.ts`, `eve-run-binding-store.ts`, schema, index, migration0099;
runtime `model-usage.ts`, `eve-host.ts`; server `account-usage-service.ts`,
`routes/account-usage.ts`, app. Root owns this spec and master plan. Shared
contracts/persistence/reducer come first; financial/runtime and auth/read wiring
follow serially. No incidental refactor or unapproved dependency changes.

Tests: runtime `model-usage.test.ts`, `eve-host.test.ts` and the existing
`eve-recovery-ledger.integration.test.ts` recovery fixture; DB binding unit and
integration suites plus `model-usage-store.test.ts` for SQL bindings/projections;
server usage service/route unit and `account-usage.integration.test.ts`.
Focused manifest includes only ONE guarded PG file; run additional SQL suites
separately/serially. The new server PG test must exercise actual fake-client
EveHost → real checkpoint/ledger → real-auth customer reader, not just SQL inserts.

Cover zero/missing/malformed/unsafe usage, independent cost/token validity,
mixed/unknown model prices, cumulative replacement plus later steps, exact event
replay/conflicts/stale cursors, final status at same cursor, trigger-injected
atomic rollback, legacy unknown history, terminal recovery without paid restart,
cancellation/late output and cost, two actual owners and foreign-filter refusal,
unauthenticated/operator-resolver-only refusal, and no raw response leakage.

Build exports, run cheap full static and focused checks before committed
independent review; then canonical build, serial PostgreSQL and quality gates.
Do not weaken thresholds or exclude new code to make the gate pass. This slice
does not enable customer paid work or claim public/production readiness.
