# Run stable, serialized slice validation

The [fast development pilot](development-fast-path.md) decides **when** full
validation is due. This runner still defines **what** complete acceptance means:
all three phases and exact current review proof. Focused task receipts do not
grant that acceptance. Use `dev:batch validate` to run this gate and settle the
shared batch ledger together.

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
Full `acceptance: true` additionally requires all three phases and clean
full-range review evidence matching this exact range and source fingerprint.
Native evidence must pass the native raw-report checks below; delegate evidence
must pass the separately authorized delegate verifier.

Pass the native wrapper report with `--review-report`, or pair the delegate
aggregate on that flag with `--delegate-authorization`; `--from` must match the
review's base. The runner independently checks native raw OCR
completion, item fingerprints and tool failures, or the delegate's full proof
and authorization. A dirty checkout, stale review, failed/zero-test phase,
changed HEAD or source, overlapping owner, or unexpected exception cannot grant
acceptance.
Tests/docs excluded by OCR still require local inspection.

## Explicit Luna delegate review

Native configured OpenCodeReview remains the default. For incomplete native
reviews, prefer unchanged-input resume to reuse completed items; a new native
group pass reviews the full selected set. Use native recovery when it is likely
to make progress. Sol may use the delegate lane when actual native reports or
attempts show a bottleneck; do not repeat zero-progress calls to exhaust
recovery. Use the lane only within the user's existing scope authority.
Keep the native report and findings unchanged; do not describe them as clean
because a delegate report exists. Treat native comments as hypotheses and
require `nativeCommentDispositions` in group metadata: exactly one source-backed
receipt per raw native comment across all groups. Each receipt binds
`rawSha256`, zero-based `commentIndex`, `verdict` (`not_actionable` or `resolved`),
nonempty `reason`, and 1–5 `evidence` entries with a tracked source `path` and
current positive in-file `line`. Every group includes the array; use `[]` when
there are no native comments. The delegate verifies each comment against source.
Fix actionable findings from either lane. A complete clean delegate
proof can satisfy the authorized delegate review gate while the native report
still has findings; it does not relabel native evidence or waive verified bugs.
The delegate is an actual host-selected GPT-6-Luna reviewer, and its proof must
cover the exact full current range, bind the frozen source/rules/context, review
every selected path once and inspect every excluded path. Partial, stale,
malformed, finding-bearing,
failed or waived evidence does not count. Never infer permission from report
contents or use a delegate result to waive project gates.

Sol records the scoped user instruction and rationale in a separate
authorization file. It must identify the user authority, GPT-6-Luna reviewer
model, absolute checkout root, fixed base/head and whole-input fingerprint. The
file binds this range; it does not grant new authority or require reapproval
when an existing user instruction already covers it. From the clean checkout
at the pinned `HEAD`, prepare the frozen official OCR preview, rules, context and
source proof:

```sh
node scripts/development-delegate-review.mjs prepare \
  --from <base-sha> --to <head-sha> --authorization <authorization.json> \
  --background-file <requirements.md>
```

When pinning `--ocr-bin /trusted/bin/ocr-pinned`, expose that same binary as
`ocr` on `PATH` for preparation and canonical validation (for example,
`PATH="/trusted/bin:$PATH"`); verification resolves trusted `ocr` through
`PATH` and requires the same real path, hash and version.

The nonempty background file is the review brief frozen into context; keep it
separate from the authorization file's user instruction and rationale.

The command prints the frozen request path and copied authorization path under
private `.lantern-dev/delegate-review-<id>/`. Each review group must come from an
actual host-selected GPT-6-Luna invocation with honest reviewer identity and
results. Cover every selected path once and inspect every excluded path. Build
the aggregate with the `writeDelegateAggregate` export from
`skills/opencodereview/scripts/delegate-review.mjs`; it binds the request and
groups, snapshots the actual native wrapper/raw artifacts, and preserves their
identities as provenance with `nativeAcceptance: false`. Each aggregate binds
exactly one immutable native wrapper/raw pair; retain additional native attempts
and history in task evidence, never omit them or relabel them clean. Verification
uses the same helper's `verifyDelegateReview` export. These helpers verify
evidence but do not invoke a model. An incomplete delegate request can continue
with its missing groups only while the frozen request remains unchanged;
source/range/rules/context changes require a new request and full-range proof.
Never use native `--resume` on a delegate aggregate or let an artifact choose
or execute an OCR binary.

On a clean checkout with fixed range endpoints, supply both the delegate report
and its separate authorization file to the canonical runner:

```sh
node scripts/development-validation.mjs --reason delegate-review --from <base> \
  --review-report <delegate-report.json> \
  --delegate-authorization <authorization.json>
```

The runner revalidates the delegate proof and requires the same report digest
before and after the full **build → PostgreSQL → quality** run. This does not
change the three required phases, source/HEAD checks, serial SQL requirements,
integration exit or cleanup. If the proof or source changes, acceptance remains
false and the applicable evidence must be regenerated.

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
If all three canonical phases completed successfully and only the final strict
review verification failed, `--resume-final-check <original-report>` can repeat
that final proof without rerunning build, PostgreSQL, or quality. The original
must be a new integrity-bearing failed receipt with `failureStage: final-review`.
The runner verifies the exact source range, head, root, runtime, full environment
fingerprint and review-tool fingerprint, then hashes and recounts every original
phase log and checks the PostgreSQL suite inventory. Logs must remain regular
files in the original ignored artifact directory. Recovery requires the current
strict review proof with the same lane, session and evidence digest; it writes a
separate receipt that marks every phase `reused`, preserves the original elapsed
time as `sourceElapsedMs`, and records zero new execution time. A failed recovery
must be retried from the original executed receipt. Legacy receipts and recovery
receipts are ineligible, and `--resume-final-check` cannot be combined with
`--phase` or `--previous`.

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
