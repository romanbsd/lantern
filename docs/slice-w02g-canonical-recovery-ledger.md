# W02g — Keep completed work through a canonical recovery

This slice does not enable the production persistent world, exercise RunWisp
process interruption or close W02. It fixes an output/cursor checkpoint gap and
proves the canonical worker, binding, budget and audit seams against PostgreSQL.
The Eve stream and queue delivery are deterministic test ports, not native
host or provider evidence. No live provider requests or external writes.

## Outcome and owned seams

When an Eve stream disconnects after producing output but before its session
boundary, a fresh host/worker must continue the original session from its saved
cursor, preserve completed output and known cost, and complete the original run.
It must not create a replacement turn or reservation. Consequential lifecycle
events must remain scoped and present in the durable audit and message stores.

`EveHost.consume` is the authoritative event interpreter. Save output, failure
and turn identity in the same binding checkpoint as the cursor; restore them
only on active-session continuation. A nullable `completedMessage` binding
field (migration 0087) keeps text independent of a structured result, including
scalar/string results: newer text replaces earlier text but never overrides a
structured result. A new `turn.started` clears old output
and failure state. Reuse existing stores and migrations, not a parallel ledger.

Apply migration 0087 through the normal migration runner before starting the
updated worker. In the pinned PostgreSQL driver, `sql.json(null)` binds SQL
NULL: `COALESCE` cannot clear old structured output or failure. All three
interpreted nullable fields use explicit presence checks (`CASE`): omitted
fields preserve state, explicit null clears it, and stale cursors cannot
resurrect old values. The upgrade regression retains the historical 0085→0086
boundary while deriving the full later pending migration list from disk.

## Adverse-case matrix

| Case                                                   | Required result                                                         |
| ------------------------------------------------------ | ----------------------------------------------------------------------- |
| Disconnect after structured result or text message     | Durable output and cursor; original-session continuation; no start/send |
| Failure checkpoint commits but acknowledgement is lost | Preserve failure; never reinterpret boundary as successful work         |
| A new turn follows an old checkpoint                   | Clear prior output/error without discarding session-wide usage          |
| Settlement fails after terminal output                 | Retain binding; retry settles same reservation without Eve dispatch     |
| Cancellation arrives after provider completion         | Preserve output, settled spend and cancelled-after-execution audit      |
| Different application requests existing run binding    | Refuse without replacing session or changing original ledger            |
| Binding exists without known session identity          | Fail closed; do not create a replacement or replay tool effects         |

## Validation boundary

Run focused unit tests and the guarded PostgreSQL integration suite first.
Then complete configured OCR for the committed source range before running
one serialized build/PostgreSQL/quality acceptance pass with attached review.
Production/native recovery still requires the separately governed Ubuntu
RunWisp interruption, application/run context, cancellation and ambiguous
external-effect proof. Delivery wave remains 1/8; live certificates remain 0/6.

## Accepted local evidence

Locally accepted source: `5e696cc` (initial `8333a85`, reviewed corrections
`5e696cc`). Initial unit regressions reproduced four failures. Real PostgreSQL
null-clearing regressions then reproduced two failures before the correction.
All 62 final focused tests passed, including nine canonical recovery scenarios.

Initial configured OCR completed all five selected files after two unchanged
budget resumes, with zero tool failures and four findings. All were verified
and addressed: explicit JSON-null clearing, documenting omitted/null semantics,
complete typed server fixtures, and the historical migration expectation.
Tests/docs were inspected locally. Clean correction-range OCR:
`.lantern-dev/review-81a5694f-46bc-4389-8129-0a6dc2f11ece/report.json`.
No provider/model overrides or coverage waivers.

The stable serialized acceptance report has `status: passed` and
`acceptance: true`, with that clean review attached:
`.lantern-dev/validation-suite-1dbec958-de51-4c54-a3de-3f98acc3283b/report.json`.

- Production build: passed (88.1 seconds).
- PostgreSQL: 531 tests in 77 suites, no skips/failures (130.7 seconds).
- Quality: 4,123 passed, 103 expected skips, plus 23 VCR tests (291.5 seconds).
- Coverage: 86.85% statements, 80.91% branches, 85.31% functions, 88.04% lines.

The caller path uses real canonical run/binding/budget/audit stores and fresh
host/worker instances. The queue and Eve stream remain deterministic ports;
this is not an OS-process interruption or native-host certificate. The output
and ledger assertions do not establish replay safety for real external tools.

Next gate: exercise the governed native RunWisp/Ubuntu host with the canonical
application/run context and accounting/audit path, original-session recovery,
cancellation/late results, and refusal of ambiguous external-effect replay.
Keep production persistent world disabled until that gate passes. W02 stays
open; the fixed wave remains 1/8 (12.5%) and live certificates remain 0/6.
