# Canonical acceptance and automatic review accounting

## Outcome and reuse

Reduce supervisor bookkeeping without adding another workflow engine. Reuse
`scripts/development-validation.mjs` for acceptance and the existing private,
append-only accounting ledger for timing and metrics. Standard-library Node only;
no new dependencies, providers or model-routing changes.

The accepted base is `fb4915a`. Inspection also found task 112's network-diagnostic
fix on `workflow/112-gell-someways`, actively owned in review. Preserve that work;
this slice does not modify its helper, tests, procedure or project guide.

## Canonical acceptance

Replace the Lantern profile's duplicated helper-test/quality/build recipes with
one invocation of the existing serialized runner:

```text
node scripts/development-validation.mjs --reason workflow --from <base> --review-report <review-report>
```

The caller substitutes fixed evidence values and supplies its disposable test
DATABASE_URL as required by the project. The profile remains a recipe; no shell
evaluation or generic executor is introduced. Build, PostgreSQL, quality, exact
source binding and clean-review acceptance remain implemented in the runner.

## Accounting shortcuts

Keep existing commands and schemas compatible. Add:

```text
accounting.mjs begin <profile> <taskId> <absolute-runDir> <estimate.json>
accounting.mjs import-review <profile> <runDir> <roundId> <attemptId> <wrapper-report.json>
```

`begin` reuses initRun then records planning start at the manifest's actual start
time with attempt `planning-1`. Return that attempt id. Do not overwrite an
existing run. Preserve a partially initialized directory on failure for manual
inspection; do not automatically restart timing. Existing `end`, `close` and
`summary` remain the phase/run interface; closure means timing only.

`import-review` reads one existing `ocr-review` wrapper and sibling `ocr.json`;
it never runs OCR or changes board/task/acceptance state. Reject previews,
unsupported/group reports, malformed structures, foreign range/session pairs and
files/symlinks outside the explicit repository root. Historical ranges are valid
within the run's project; do not require them to equal current HEAD. Validate
bounded file sizes and nullable nonnegative safe token counts. Map unknown
severity labels to unknown. Null/missing comments remain unknown counts, not
zero. Failed preflight with no raw artifact/session records a failed review with
unknown counts and no invented provider usage. Import explicit wrapper status;
never promote partial/failed evidence based on empty comments. Raw coverage
certification stays with the existing OCR classifier/acceptance runner.

Round and attempt ids are explicit: unchanged-input resumes retain roundId and
use a new attemptId; new committed ranges get a new round. Normalize only
metadata/counts and reported tokens, never messages, source or provider bodies.
Cache reads are already included when the provider says so; never add/derive
total or costs. No native conversation-log parser.

## Retry and persistence contract

Persist review and optional usage events through the existing ledger lock and
exclusive event writer, with a preflight of the entire batch before any writes.
Deterministic event identity binds canonical report path, round and attempt;
source provenance binds a digest of wrapper/raw bytes. Native session id is the
usage sourceId, preventing duplicated session totals across copied reports.

An identical retry is a no-op retaining first-observed timestamps. Conflicting
content/identity refuses before appending anything. If a crash writes the review
but not usage, retry appends only the missing identical event. Preserve stale
locks for explicit inspection; never auto-break them. Reuse the ledger's
validation/order/source rules rather than reimplementing a second event store.

## Adverse cases and validation

- Begin creates one scoped run with active planning; existing/partial runs refuse.
- Import actual-shaped wrapper/raw fixtures through the production entrypoint.
  Assert ledger summary and durable events, not only helper calls.
- Complete findings, clean, incomplete/null comments and failed preflight preserve
  their distinct status/count/usage meanings. Unknown severities remain visible.
- Two resumed sessions in one round retain two attempts, latest cumulative
  findings once, and disjoint reported usage. Same-session copied totals refuse.
- Identical replay is a no-op; changed artifact reuse refuses; partial batch
  recovery appends only missing usage. Invalid second event leaves no first event.
- Wrong cwd/project, external/symlink artifacts, malformed status/session/range,
  negative/unsafe usage, missing raw complete evidence and previews refuse.
- Existing accounting/helper tests pass; run Node tests, formatting and lint before
  committed OCR. Inspect excluded docs locally. Final integrated acceptance uses
  the canonical build/PostgreSQL/quality runner and fixed clean OCR evidence.

Do not duplicate task statuses here. Kanban remains the mutable task authority;
reports are immutable evidence and this document is the bounded specification.
