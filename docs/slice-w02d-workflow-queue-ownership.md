# W02d — Prepare Workflow without adopting Lantern's queue

This is a persistent-world prerequisite, **not fleet enablement or W02 closure**.
Stop Eve workers before preparing their database. Back up existing Workflow state.
Use Lantern's normal PostgreSQL database and credentials, not a second database.

## Prepare the database

After a frozen dependency installation and workspace build, run:

```sh
node scripts/prepare-eve-workflow.mjs
```

Supply `DATABASE_URL` through the deployment environment. The command deliberately
does not load `.env`, accept `WORKFLOW_POSTGRES_URL`, or use upstream default
credentials. It verifies the exact installed 5.0.3 queue and migration safety
fingerprints before connecting, holds a database advisory lock while bootstrapping,
and bounds the subprocess to 60 seconds. The lock wait permits 70 seconds so a
second preparation can wait for a healthy first bootstrap. Repeated preparation uses the upstream
migration journal. The lock serializes this command, not arbitrary upstream CLIs.

Run this command as an explicit operator migration, not on every worker startup.
It prepares `workflow`, `workflow_drizzle`, Graphile storage and upstream public
enum types. It does not select the world for any marketing role or modify Lantern
business records, fleet desired state, budgets, approvals, or application policy.
An unrelated existing `workflow` schema without a compatible migration journal
is not adopted: upstream migration failure is reported; inspect ownership first.

## Why the pinned patch is necessary

Unmodified `@workflow/world-postgres` 5.0.3 treats an existing `pgboss` schema as its
legacy queue. Migration 0008 copies pending jobs and drops that schema. Queue
startup independently adopts jobs and drops either the schema or its staging
table. Lantern's pg-boss queue belongs to another subsystem.

The registered patch changes migration 0008 to a no-op and removes runtime
legacy adoption. Existing `pgboss` jobs and `workflow._pgboss_pending_jobs` remain
untouched and are never enqueued into Graphile. Their preservation is intentional;
any actual legacy conversion needs a separate ownership-verified procedure.
Migration 0008 retains its journal position. Do not edit its fingerprint or remove
the patch just to make an upgrade pass. Review upstream ownership behavior and
rerun the preservation tests before updating these pinned artifacts. The compiled
queue's upstream source map still describes the original source; the patch is the
authoritative difference.

The W02c restart drill retains its stricter empty-fixture ownership guard. It is
not a production preparation command and must not run against Lantern's live DB.

## Failure matrix and evidence

| Boundary                   | Required behavior                                        | Regression                     |
| -------------------------- | -------------------------------------------------------- | ------------------------------ |
| Missing/invalid DB URL     | Refuse before connecting                                 | `prepare-eve-workflow.test.ts` |
| Wrong version / lost patch | Refuse before connecting                                 | Same unit suite                |
| Existing pg-boss jobs      | Bootstrap/startup preserve complete rows; no adoption    | PostgreSQL suite               |
| Existing legacy staging    | Preserve complete rows through replay/startup            | PostgreSQL suite               |
| Repeat bootstrap           | Journal remains exactly 26 migrations                    | PostgreSQL suite               |
| Caller-owned pool          | World shutdown leaves pool usable                        | PostgreSQL suite               |
| Child/bootstrap failure    | Nonzero exit, sanitized operational error, no child body | Command boundary               |

The integration suite runs the installed upstream bootstrap via the production
command, starts/closes the installed world, and independently reads original
jobs, staging, Graphile jobs and the migration journal. It creates/drop only
owned random databases under the guarded test database account. These are real
PostgreSQL tests, not a mock migration or substitute queue implementation.

## Remaining production boundary

Next: prove role-isolated startup recovery, queue routing, and session storage on
the common database before selecting PostgreSQL for all roles. A job prefix alone
does not establish recovery isolation: installed `@workflow/world` 5.0.3
`dist/recovery.js` lists all pending/running runs, then applies the starting
worker's namespace to each delivery. The next boundary must persist role ownership,
filter recovery by that ownership, and refuse cross-role session reads/writes.
Test two different roles with concurrent active sessions, restart one, and prove
only its original session resumes without another effect or accidental takeover.
Do not assume a queue namespace also partitions storage.

Then exercise native Ubuntu/RunWisp restart
with protected callbacks, real run/budget/audit linkage and exact side-effect
counts. Graceful restart evidence is not abrupt host-loss recovery evidence.

Wave 1 remains **1/8 closed (12.5%)**, W02 open, **0/6 live release gates** certified.

## Accepted validation

Accepted implementation: `fda1dc87c21f6b7ca2f484d02f44d17f630852ac`.
The initial range `8e438db..dcac876` completed OCR after two unchanged resumes;
both budget-exhausted partial attempts remained incomplete, never clean. All four
verified findings were fixed together: direct `pg` dependency, lock wait aligned
with child timeout, classified installation failures, and one version constant.

The correction range `dcac876..fda1dc8` has complete, clean configured-provider
OCR in `.lantern-dev/review-b1d6ab59-82d5-4f13-81db-39ae5cc7361f/report.json`.
The patch, tests, lockfile and docs excluded by OCR were inspected locally.
Full serialized validation against an owned disposable PostgreSQL 18 fixture is
`.lantern-dev/validation-suite-10a805fb-75b3-4e83-bbda-980c831dd4f3/report.json`:
`status: passed`, `acceptance: true`.

- Production build, formatting, lint, typecheck, dependency checks and coverage passed.
- PostgreSQL: **516 passed, zero skipped**, 74 suites.
- Main suite: **4,048 passed, 96 expected skipped**, 464 files.
- Strict VCR: **23 passed, zero skipped**, 15 files.

The final acceptance run used frozen source and required no broad-gate rerun.
This documents acceptance of preparation/preservation, not production rollout,
native recovery, or live provider execution. The disposable container was removed;
private review and validation artifacts remain under `.lantern-dev`.
