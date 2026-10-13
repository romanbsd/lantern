# W02e — Isolate persistent Workflow storage and recovery by role

This is an opt-in adapter boundary, **not production fleet enablement or W02
closure**. Do not switch active sessions between worlds. The next gate is a
two-role authenticated Eve-host interruption drill, then native Ubuntu/RunWisp
run binding, accounting and side-effect proof.

**Locally accepted at source `065fdc6` on 2026-10-13.** The earlier incomplete
verification sections below are historical; the final acceptance section
supersedes them. Production persistent-world selection remains disabled.

## Prepare an empty Workflow installation

Use Lantern's common PostgreSQL database. Stop Eve workers, back up state, install
frozen dependencies and build workspace exports before preparation:

```sh
node scripts/prepare-eve-workflow.mjs --role-isolation
```

The command requires explicit `DATABASE_URL`; it does not read `.env` or substitute
`WORKFLOW_POSTGRES_URL`. W02d's pinned pg-boss preservation patch remains required.
Existing unowned Workflow records or unknown row policies cause refusal, not
automatic adoption. Isolation changes are one transaction; upstream bootstrap
has its own migration transaction and may already have completed if isolation
refuses. Inspect ownership rather than deleting legacy state to proceed.

Preparation installs FORCE row-level policies on all nine runtime tables. Runs
have a persistent `lantern_role_key`; child records require a run visible to the
same role. Stream chunks also have role ownership because streams can exist
without a run. A versioned manifest detects policy, role-column/default/check and
canonical role-list changes at world creation. Re-preparation refreshes the owned
role constraints; adding/removing canonical roles requires this explicit
maintenance step. Constraints reject incompatible existing records atomically.
Runtime credentials must not be superuser or BYPASSRLS. Graphile retains its
upstream table-owner worker permission model; do not disable Workflow's policies
to make Graphile start. Grant runtime SELECT only on `lantern_role_isolation`.

## Select the adapter deliberately

Marketing-role definitions support build-time `LANTERN_EVE_PERSISTENT_WORLD=1`
to select `@lantern/eve-world`. Undefined/`0` retains the existing world; other
values refuse. This flag is not enabled by this slice and must not be used for a
production rollout before the remaining drill passes.

`scripts/start-eve-worker` derives `LANTERN_EVE_ROLE` from its server-selected role
argument. The adapter accepts only the eight canonical marketing roles. It uses
normal `DATABASE_URL`, a fixed per-role pool context and job prefix, and refuses
unsafe credentials, mismatched caller pools, or absent/changed policies. A pool
may be reused within one role, never switched between roles. Separate processes
share database/credentials, not a JavaScript pool object.

Eve's installed SDK loads custom worlds through a CommonJS resolver before ESM
import; this package includes a default export condition as well as import/types.
Its asynchronous factory is exercised through that real package-name loader.

## Recover without hiding failure

Upstream startup scans all active runs and catches enqueue errors. The adapter
instead scans its policy-filtered run view, enqueues the original IDs with stable
role/run idempotency keys, and propagates errors. Concurrent start calls share one
promise; failed recovery is not automatically replayed. A newly instantiated
world can reconcile the same durable state. Queue initialization/delivery remain
upstream capabilities, not a new broker. No alternate user turn or uncertain
external mutation is submitted.

Operational events use `@lantern/observability`: world ready, recovered count,
initialization refusal and recovery failure. Errors are sanitized; provider
bodies, stream content and database credentials are never logged by the adapter.
Owned pools close once after world cleanup; caller pools remain caller-owned.

## Scope and compromises

This partitions execution state against accidental cross-role reads, mutations
and restart routing. A PostgreSQL session setting is **not authentication against
an actor with arbitrary SQL access**; runtime adapters are trusted and agents do
not receive database credentials or SQL tools. Canonical application binding,
authorization, approvals, budgets and memory policy remain Lantern's authority.
Role partitioning does not replace those checks or isolate a compromised host.
Privileged maintenance must stop workers first. Do not modify row policies while
existing worlds are running; creation-time attestation is not a continuous monitor.

## Adverse-case evidence

| Case                                             | Required result                           |
| ------------------------------------------------ | ----------------------------------------- |
| Unknown role, bad URL, wrong caller pool         | Refuse before dispatch                    |
| Superuser/BYPASSRLS or changed policy            | Refuse world creation                     |
| Unowned legacy state / unknown policies          | Refuse isolation adoption; preserve state |
| Foreign run read/getMany                         | Not found/null, never foreign data        |
| Foreign child/stream write or owner reassignment | PostgreSQL refusal                        |
| Two roles, new instance of one role              | Recover only its original ID              |
| Concurrent startup / repeated recovery           | Retained logical queue identity           |
| Queue permission fault                           | Rejected startup, not silent success      |
| World shutdown with borrowed pool                | Pool stays usable                         |

The PostgreSQL suite creates runs with the actual SDK, independently reads
ownership and decoded Graphile payloads, exercises streams and negative cases,
and loads the adapter through Eve's real SDK. It does not execute a model,
external action, native service or interrupted HTTP session. Those remain the
next operational acceptance boundary.

[PostgreSQL RLS documentation](https://www.postgresql.org/docs/current/ddl-rowsecurity.html)
explains owner/superuser bypass and FORCE policies. Exact integration behavior is
established by the pinned-package tests, not inferred from documentation.

Progress remains delivery wave **1/8 closed (12.5%)** and live gates **0/6 certified**.

## Original verification status — before recovery closeout (2026-10-13)

Implementation commit: `d44bd15`. This slice is **not accepted** yet.

- Focused checks after review fixes: 17 unit tests and all 3 real-PostgreSQL
  cases passed. Changed-file ESLint and the new package TypeScript build passed.
- Initial workspace ESLint/Knip passed; full quality, production build and the
  complete PostgreSQL acceptance suite have not been run for this slice.
- OCR retained valid coverage for 4 of 11 selected files. The core two-file
  group completed but had a failed dependency read: OCR attempted to Git-read
  `node_modules/@workflow/world-postgres/dist/index.js`, which is not tracked.
  An unchanged native resume and explicit one-file narrowing did not recover
  tool-complete evidence. Provider/model and review limits were not overridden.
- Verified findings were fixed: trim the opt-in flag, attest role-column/check
  state and refresh owned constraints on preparation, and retain safe wrapped
  SQLSTATE codes on initialization/recovery failures. Exact fixed pool options
  remain intentional; the adapter does not adopt an arbitrary general pool.

Local review artifacts: seed
`.lantern-dev/review-03899a5c-efe0-4357-96a2-4118ef51157b/report.json`, final failed
group recovery
`.lantern-dev/review-groups-1a34d522-ee47-4a24-9cd4-28164b3b3233/report.json`.
They describe the original committed range, not clean evidence for the fixes.
Resolve dependency retrieval in OCR before correction review and full serialized
acceptance. Do not restart identical failed reviews, waive missing coverage, or
enable this world in production on the strength of focused checks.

### Dependency retrieval follow-up — 2026-10-13

[D11's installed-source reader](development-dependency-review.md) is accepted at
`c5e7ae6`. OCR exercised it successfully twice, with no tool failures in D11's
completed review. All 519 current PostgreSQL tests passed during D11 acceptance,
including this slice's three cases. This improves available evidence but does
**not** retrospectively clean W02e's incomplete reports or review its fixes.
Preserve completed original coverage; finish remaining immutable-range review
and separately review the W02e correction range before accepting this slice.
Authenticated host interruption and native RunWisp accounting remain future work.

### Recovery correction batch — 2026-10-13

Committed source: `7b95acc`. This remains **implemented and focused-tested, not
accepted**. The persistent-world opt-in remains disabled.

- Original implementation review now has complete 11/11 coverage, seven findings
  and no failed tool calls. The earlier correction range has complete 3/3
  coverage with two findings. Complete coverage with findings is not clean review.
- The new batch drains in-flight startup recovery before closing queue resources
  and owned pools, refuses startup after closure, and uses the resolved Workflow
  namespace for recovery topics. Borrowed pools remain caller-owned.
- Preparation restores the canonical role default, NOT NULL and named enum
  check, but refuses unexpected role-column types or unknown role-related
  constraints without replacing the isolation marker. Unrelated vendor checks
  are outside the role manifest. Shared role-keyed table names remove duplicated
  schema authoring.
- Preparation distinguishes `WORKFLOW_ISOLATION_UNAVAILABLE`,
  `WORKFLOW_ISOLATION_REFUSED` and `WORKFLOW_ISOLATION_FAILED` from upstream
  bootstrap failure, without exposing raw connection details.
- The production shell launcher test verifies server-selected role export,
  arguments, working directory and exec PID preservation using a stub Eve CLI.
  It is not authenticated Eve-host or native RunWisp proof.
- Focused validation: 23 unit tests and six real-PostgreSQL cases pass. Workspace
  ESLint, Knip and the Eve-world TypeScript build pass. A sandbox-denied loopback
  listener initially caused misleading fixture timeouts; the permitted run passes.

The new batch's OCR run and unchanged native resume both exhausted the configured
1,000,000-token per-run budget. Each completed 0/3 selected files; neither had
failed tool calls. Combined reported usage was 2,249,877 tokens (including cache
reads), so this run did **not** achieve the intended review-efficiency target.
Provider/model, effort, concurrency and timeout were unchanged. No further
identical retries or expensive final acceptance gates were run after zero
progress. Do not interpret empty findings as clean review.

Retained local evidence:

- Original 11/11 review: `.lantern-dev/review-groups-d42d3434-d628-4f3c-83f1-0b65aeb3f314/report.json`.
- Earlier corrections: `.lantern-dev/review-551d9355-356b-4a35-8a70-a13f30563565/report.json`.
- Current batch: `.lantern-dev/review-35a20649-713d-4059-b632-0e903ddc5741/report.json`.
- Unchanged resume: `.lantern-dev/review-33267979-036d-4cc7-a963-558d1dd3ac1a/report.json`.
- Unit results: `.lantern-dev/w02e-focused-unit-permitted.json`.
- PostgreSQL results: `.lantern-dev/w02e-focused-pg-repaired.json`.

Next: diagnose the budget-bound review using its retained checkpoints and bounded
file groups, without overriding the configured provider/model or waiving coverage.
Then complete correction review and serialized build → PostgreSQL → quality on
stable source. Only afterward proceed to the two-role authenticated interruption
drill. W02 stays open; delivery wave remains 1/8 (12.5%), live gates 0/6.

### Final local acceptance — 2026-10-13

Accepted source: `065fdc6`. Recovery used the existing single-file grouping mode
on the unchanged `7b95acc` checkout, not a provider/model override. The retained
factory review was reused; only the timed-out SQL group needed a native resume.
The resulting review covered all 3/3 correction files with three findings and
zero failed tools:
`.lantern-dev/review-groups-cecf0cff-c126-47b3-9296-c38699319748/report.json`.

All verified findings were addressed at `dba24cf`: derive the complete table set
from its role-keyed subset, document refusal versus repair, and validate that the
built module exports a nonblank SQL string before dispatch. Missing, invalid or
rejected imports are sanitized `WORKFLOW_ISOLATION_UNAVAILABLE` failures, not
database failures. Regression tests exercise this loader, which is used by the
production preparation path; its production import location is fixed.

The correction review covered 2/2 files with one documentation finding. That
comment was relocated and inherited test/document formatting corrected at
`065fdc6`; the final review covered 1/1 production file cleanly, with no failed
tools. Retained reports:

- `.lantern-dev/review-ac91ab2e-dd5c-40cd-a35f-eb3b50c0cae3/report.json`.
- `.lantern-dev/review-1503129d-e980-471c-bfe7-175cd838dfeb/report.json`.
- `.lantern-dev/validation-suite-2e95906f-4feb-4d53-92f6-07515589878f/report.json`.

The stable serialized report records `acceptance: true` for source `065fdc6`:
production build passed; 522 PostgreSQL tests across 76 suites passed without
skips; quality passed with 4,095 unit tests (102 tests skipped in that process)
and all 23 isolated VCR tests. PostgreSQL cases are run
separately, not waived. Workspace formatting, lint, typechecks, Knip and shell
checks passed. Coverage: statements 86.85%, branches 80.89%, functions 85.31%,
lines 88.04%. Phase times: build 85.8s, PostgreSQL 152.3s, quality 325.2s.

This closes the local adapter acceptance blocker, not W02 or production
enablement. Recovery completed coverage but did not demonstrate the proposed
review-efficiency savings; the failed attempts remain retained evidence. Next
is a two-role authenticated host interruption drill using an isolated fixture,
followed by native Ubuntu/RunWisp application binding, accounting and side-effect
proof. Never auto-unlock or replay ambiguous external work to pass that drill.
