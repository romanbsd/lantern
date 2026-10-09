# Run stable, serialized slice validation

Use only a **disposable PostgreSQL database** whose name contains a standalone
`test` segment. Suites create/drop schemas; the lock regression also creates and
drops its own uniquely named database, and Mnemon tests create restricted roles.
The fixture account therefore needs database and role creation privileges.
No production credentials, remote cache, provider calls or `TEST_DATABASE_URL`
are required. Production authorization and freshness rules are unchanged.

## Finish review before expensive final gates

Run focused tests, commit the implementation, complete OCR, batch verified fixes,
and review the fix range. Only then run the full gates on unchanged source:

```sh
export DATABASE_URL=postgres://lantern:lantern-fixture@127.0.0.1:55442/lantern_test
node scripts/development-validation.mjs --reason initial --from HEAD~1
```

The database URL above is for an explicitly disposable local fixture, not an
application deployment. The default runner executes **build → PostgreSQL →
quality**, sequentially and without cached gates. Build comes first because
workspace exports point to `dist`; tests must consume the current implementation.
Build receives that same guarded database for both CMS and Lantern, plus ephemeral
fixture secrets unless explicit secrets were supplied. The quality child receives
no integration flag or database URLs, so it cannot accidentally run all database
suites in parallel. Strict VCR remains a separate isolated process in `quality.sh`.

To start the local fixture when it does not already exist:

```sh
docker run -d --name lantern-validation-pg \
  -e POSTGRES_USER=lantern -e POSTGRES_PASSWORD=lantern-fixture \
  -e POSTGRES_DB=lantern_test -p 127.0.0.1:55442:5432 pgvector/pgvector:pg18
docker exec lantern-validation-pg pg_isready -U lantern -d lantern_test
```

If the name/port is occupied, inspect the existing container before proceeding;
do not replace or remove an unrelated database. Wait for readiness before running.

## Read the consolidated result

One private report and separate phase logs are retained under
`.lantern-dev/validation-suite-<id>/`. Reports contain the committed range, source
fingerprint, rerun reason, each phase's exit/time/counts, SQL suite inventory and
review linkage. Unit/coverage and VCR test counts remain separate summaries.
Secrets and connection strings are not copied into reports.

`status: passed` means the requested phases passed. **It is not slice acceptance.**
Full `acceptance: true` additionally requires all three phases and a supplied clean
OCR report/raw coverage matching this exact range and source fingerprint:

Add `--review-report` followed by the actual `reportPath` returned by
`review-slice`, with `--from` matching that review's base.
The runner independently checks raw OCR completion, item fingerprints and tool
failures. A dirty checkout, stale review, failed/zero-test phase, changed HEAD or
source, overlapping owner, or unexpected exception cannot grant acceptance.
Tests/docs excluded by OCR still require local inspection.

## Iterate without claiming complete acceptance

```sh
node scripts/development-validation.mjs --reason fixture-repair \
  --from HEAD~1 --phase postgres
```

Focused phases allow a dirty checkout but always have `acceptance: false`.
If production library source changed, build it before a PostgreSQL-only run.
Full runs require a clean committed checkout. Source changes during either kind
invalidate successful evidence and stop later phases; hard failures stay failed.
Every invocation executes the requested gates anew. To explain a rerun, supply
`--previous` with the prior validation-suite report and a new non-secret reason
code; the link never reuses old phase success as new evidence.

## Ownership and failure recovery

A per-checkout directory lock prevents simultaneous builds/tests from writing
shared outputs. A distinct session-level PostgreSQL advisory lock prevents other
validation runners from using the same database concurrently. It is not the
migration-bootstrap lock: child suites retain their existing bootstrap locking.
SQL suites are selected by actual imports/calls to `databaseUrlForTests` using the
existing TypeScript parser (including named aliases and namespace calls), not
string matches in comments or fixture templates. Their reported file count must
match the inventory and required PostgreSQL cases cannot be skipped;
they run with one worker and file parallelism disabled. Direct ad-hoc test commands
do not acquire the runner's ownership lock—do not run those against its fixture.

Locks release in `finally`; a killed parent can leave the directory lock behind.
Read `.lantern-dev/validation.lock/owner.json`, confirm the recorded process and
children have stopped, then remove **only that lock directory**. Never auto-break a
lock just because a PID looks old, and never delete the artifact parent directory.
The database session lock releases when its connection closes.

## D04 changes and behavioral evidence

The original nine-file serialized drill reproduced eight failed cases on a fresh
database. Verified corrections preserve independent expectations:

- Migration upgrade tests compare all pending immutable migration filenames and
  verify a second application is empty, rather than hard-coding the old last file.
- Collector tests inspect historical evidence in immutable SQL storage, not the
  current-belief API that deliberately excludes expired records. Market dashboard
  expectations respect the stored expiry; no production expiry filter changed.
- GA4 artifact expectations include the exact requested date range already
  returned by the fixture provider.
- Lifecycle readiness uses an explicit evaluation clock with unconditional timer
  cleanup. Measurement tests assert both audit dual-write events and the complete
  requested allocation, confidence and guardrail contract.
- Mnemon tests no longer bypass row-level security. A unique restricted role uses
  the shared pool, asserts `NOSUPERUSER`/`NOBYPASSRLS`, and exercises tenant-separated
  graph construction. Roles/schemas are removed during fixture cleanup.

Runner regressions cover phase order, database URL guard/redaction, overlap,
unchanged-input review validation, missing/failed test evidence, source drift,
partial acceptance refusal, rerun linkage and actual SQL lock release/contention.
Final execution evidence is recorded in [development workflow](development-workflow.md).

## Current verification and review blocker

Snapshot `6172f7e` passed the full runner: build 97.5s, PostgreSQL 149.6s
(506 cases across 71 files, zero skips), quality 395.0s (3,854 cases, 90 explicitly
skipped cases, plus 23 strict VCR cases). Function coverage remained 85.18%.
This is local fixed-snapshot evidence, not live-service or VPS proof.

Initial OCR completed and its three findings were corrected together. The fix
review timed out on its single source file; one unchanged-input resume also timed
out and recorded tool failures while trying to read untracked dependencies through
Git. Configured provider/model and prescribed effort/concurrency/timeout were not
changed. Zero comments from those failed reviews are **not** clean review evidence.
The full runner's `status` is passed but `acceptance` is false, with no review
supplied. D04 remains **implemented/tested, review-blocked**, not accepted or
merged to master. Do not silently raise the review timeout or waive tool failures.

Private evidence in the isolated `.worktrees/development-efficiency/.lantern-dev`
checkout:

- Full gate: `validation-suite-b1b3787e-d3e9-427b-bad5-708b2c62087e/report.json`.
- Initial completed OCR: `review-7ef28bdb-c8b7-4e4a-910e-581a6b23941c/report.json`.
- Fix review timeout: `review-a451cf6c-085c-4a83-953f-63091d4e5819/report.json`.
- Bounded resume failure: `review-439a34bd-ab04-42e4-80dc-a4541afd4a28/report.json`.

The strict wrapper drops session metadata when a failed OCR report has
`comments: null`. A separately validated `resume-context.json` recovered only
the matching raw session ID; original failed reports were not edited. Next work
should retain such diagnostics without granting acceptance and diagnose the
reviewer's deadline/untracked-dependency read behavior. An earlier correction
review was intentionally stopped after a lint issue and is also not accepted.
